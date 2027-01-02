// Work that goes on in the background: one import, and one queue for Stockfish.
// The states are those the page already knows from the Python version.

import { Engine, EngineClosed, scorePosition } from "./engine.js";
import { ImportProblem } from "./imports.js";
import { readBoards } from "./pgn.js";
import { gradeGame } from "./quality.js";

export const SECONDS_PER_POSITION = 10; // upper limit for hard positions
export const DEFAULT_DEPTH = 14;
// The rules Stockfish knows; odds games are standard chess from another start.
const PLAYABLE = ["chess", "chess960", "oddschess"];
export const canAnalyze = (game) => PLAYABLE.includes(game.rules) && game.move_count > 0;

const describe = (error) => (error?.name === "QuotaExceededError"
  ? "The browser's storage for this site is full. Free some disk space, then try again."
  : error?.message || String(error));

// --- Imports ---------------------------------------------------------------

/**
 * Runs imports, one at a time across all profiles and tabs: both sites ask for
 * serial requests. exclusively(work) resolves to false if another tab is busy.
 */
export class Imports {
  constructor(archive, exclusively) {
    this.archive = archive;
    this.exclusively = exclusively;
    this.jobs = new Map();
    this.active = null;
    this.running = null; // promise of the active import
  }

  status(profile) {
    return this.jobs.get(profile) ?? { state: "idle" };
  }

  /** Run load(log), which resolves to {counts, complete}, then index what it brought. */
  start(profile, source, load) {
    if (this.active) throw new Error(`A sync for '${this.active}' is still running`);
    this.active = profile;
    const job = { source, state: "running", lines: [], index: null, positions: null, error: null };
    this.jobs.set(profile, job);
    this.running = this.run(profile, job, load);
    return job;
  }

  async run(profile, job, load) {
    let final = "failed";
    try {
      const ran = await this.exclusively(async () => {
        const { counts, complete } = await load((line) => job.lines.push(line));
        job.index = counts;
        job.state = "indexing";
        let line = null; // one line that counts up, rather than one per step
        job.positions = await this.archive.indexPositions(profile, (done, total) => {
          line ??= job.lines.push("") - 1;
          job.lines[line] = `Indexing positions: ${done} of ${total} games`;
        });
        final = complete ? "done" : "incomplete";
      });
      if (ran === false) throw new ImportProblem("Another tab is syncing. Wait until it has finished.");
    } catch (error) {
      if (!(error instanceof ImportProblem)) console.error(error);
      job.error = describe(error);
    }
    this.active = null;
    job.state = final;
  }
}

// --- Stockfish -------------------------------------------------------------

/**
 * Analyzes games, several at once if `engines` allows. Each has an engine of its own,
 * which stays open while there is work. Games the user picked go before batches of
 * filtered games.
 */
export class AnalysisQueue {
  constructor(archive, createWorker, engines = 1) {
    this.archive = archive;
    this.createWorker = createWorker;
    this.engines = engines; // how many games at once
    this.selected = [];
    this.batched = [];
    this.active = new Set(); // tasks being worked on
    this.jobs = new Map(); // "profile/id" -> the page's view of a game's analysis
    this.batches = new Map();
    this.runners = 0;
    this.open = 0; // engines
    this.opening = Promise.resolve(); // one engine starts at a time, so that it is known whether the first one could
    this.working = null; // promise that resolves when nothing is left to do
    this.paused = false;
    this.sleepers = new Set(); // wake paused runners
  }

  /** Let someone else have the processor. The positions being searched are finished first. */
  pause() {
    this.paused = true;
  }

  resume() {
    this.paused = false;
    this.wake();
  }

  wake() {
    for (const wake of this.sleepers) wake();
    this.sleepers.clear();
  }

  async whilePaused(task) {
    const started = performance.now();
    while (this.paused && !task.cancelled) await new Promise((resolve) => { this.sleepers.add(resolve); });
    task.waited += performance.now() - started;
    if (task.cancelled) throw new EngineClosed();
  }

  status(profile, id) {
    return this.jobs.get(`${profile}/${id}`) ?? null;
  }

  batchStatus(profile) {
    const batch = this.batches.get(profile);
    if (!batch) return null;
    const tasks = [...this.active].filter((task) => task.batch === batch), [task] = tasks;
    return { ...batch, paused: this.paused, running: tasks.length, // and how much of those is done, in games
      partial: tasks.reduce((sum, { job }) => sum + (job.total ? job.done / job.total : 0), 0),
      current: task ? { game: task.label, done: task.job.done, total: task.job.total } : null };
  }

  /** Queue one game ahead of any batch. */
  add(profile, id, depth) {
    const job = this.status(profile, id);
    if (job?.state === "running") return job;
    if (job?.state === "queued") { // already waiting: move it to the front, at the deeper of the two depths
      const task = [...this.selected, ...this.batched].find((item) => item.job === job);
      job.depth = Math.max(job.depth, depth);
      if (this.batched.includes(task)) {
        this.batched.splice(this.batched.indexOf(task), 1);
        this.selected.push(task);
      }
      return job;
    }
    return this.put(this.selected, { profile, id, batch: null, label: "" }, depth);
  }

  /**
   * Queue the newest of these games. which: "new" for those without any analysis, "deeper"
   * for those with a less deep one, and "all" for both.
   */
  async addBatch(profile, games, depth, maxGames, which = "all") {
    if (this.batches.get(profile)?.state === "running") throw new Error("A batch is still running. Cancel it first.");
    const batch = { depth, which, total: 0, already_analyzed: 0, state: "running", done: 0, failed: 0, seconds: 0, error: null };
    this.batches.set(profile, batch); // before waiting for anything, so that a second click is refused
    const depths = await this.archive.analyzedDepths(profile);
    if (batch.state !== "running") return;
    for (const game of games) {
      if (!canAnalyze(game)) continue;
      const known = depths.get(game.id);
      if (known >= depth || (known && which === "new")) { batch.already_analyzed++; continue; }
      if (!known && which === "deeper") continue;
      if (batch.total === maxGames || ["queued", "running"].includes(this.status(profile, game.id)?.state)) continue;
      batch.total++;
      this.put(this.batched, { profile, id: game.id, batch, label: `${game.white} – ${game.black}` }, depth);
    }
    if (!batch.total) batch.state = "done";
  }

  put(list, task, depth) {
    task.waited = 0; // milliseconds spent paused
    task.job = { state: "queued", done: 0, total: 0, error: null, depth };
    this.jobs.set(`${task.profile}/${task.id}`, task.job);
    list.push(task);
    this.start();
    return task.job;
  }

  /** As many runners as there is work for, at most one per engine. */
  start() {
    while (this.runners < Math.min(this.engines, this.active.size + this.selected.length + this.batched.length)) {
      this.runners++;
      const run = this.work();
      const all = Promise.all([this.working, run]).then(() => { if (this.working === all) this.working = null; });
      this.working = all;
    }
  }

  /** Drop a profile's waiting games and stop the running ones at once. */
  cancel(profile) {
    for (const name of ["selected", "batched"]) {
      this[name] = this[name].filter((task) => {
        if (task.profile === profile) task.job.state = "cancelled";
        return task.profile !== profile;
      });
    }
    const batch = this.batches.get(profile);
    if (batch?.state === "running") batch.state = "cancelled";
    for (const task of this.active) {
      if (task.profile !== profile) continue;
      task.cancelled = true;
      task.engine?.close(); // it can't hear "stop" while it is thinking
    }
    this.wake();
  }

  openEngine() {
    const engine = this.opening.then(() => Engine.open(this.createWorker));
    this.opening = engine.catch(() => {});
    return engine;
  }

  async work() {
    let engine = null, task;
    const close = () => {
      if (engine) this.open--;
      engine?.close();
      engine = null;
    };
    await null; // so that a whole batch is queued before the first game starts
    while ((task = this.selected.shift() ?? this.batched.shift())) {
      this.active.add(task);
      const { job } = task;
      job.state = "running";
      const started = performance.now();
      let broken = false;
      try {
        await this.whilePaused(task);
        if (!engine || engine.closed) {
          close();
          broken = true; // until it has started
          const opened = await this.openEngine();
          broken = false;
          engine = opened;
          this.open++;
        }
        if (task.cancelled) throw new EngineClosed();
        task.engine = engine;
        await this.analyze(task);
        job.state = "done";
      } catch (error) {
        if (broken && !task.cancelled && this.open) { // no room for one more, but the others can go on
          this.engines = this.open;
          job.state = "queued";
          this.active.delete(task);
          (task.batch ? this.batched : this.selected).unshift(task);
          break;
        }
        job.state = task.cancelled ? "cancelled" : "failed";
        if (!task.cancelled) {
          job.error = describe(error);
          console.error(error);
        }
        close(); // it may have crashed: start afresh
      }
      task.engine = null;
      this.active.delete(task);
      this.finish(task, (performance.now() - started - task.waited) / 1000, broken);
    }
    close();
    this.runners--;
    this.start(); // in case the last other runner has just left
  }

  finish({ job, batch, cancelled }, seconds, broken) {
    if (!batch || cancelled) return;
    if (broken && batch.state === "failed") { job.state = "cancelled"; return; } // said once already
    if (job.state === "done") {
      batch.done++;
      batch.seconds += seconds;
    } else {
      batch.failed++;
      batch.error = job.error;
    }
    if (broken && batch.state === "running") { // no engine: the other games would fail too
      batch.state = "failed";
      this.batched = this.batched.filter((task) => {
        if (task.batch === batch) task.job.state = "cancelled";
        return task.batch !== batch;
      });
    }
    if (batch.state === "running" && batch.done + batch.failed >= batch.total) batch.state = "done";
  }

  async analyze(task) {
    const { profile, id, job, engine } = task;
    const record = await this.archive.gameRecord(profile, id);
    const game = readBoards(record.pgn);
    if (!game.ucis.length) throw new Error("Only standard and Chess960 games with moves can be analyzed");
    const { depth } = job; // it may have been raised while the game was waiting
    job.total = game.boards.length;
    await engine.newGame(game.chess960);
    const scores = [];
    let capped = 0;
    for (let ply = 0; ply < game.boards.length; ply++) {
      await this.whilePaused(task);
      const result = await scorePosition(engine, game, ply, depth, SECONDS_PER_POSITION);
      if (task.cancelled) throw new EngineClosed();
      scores.push(result.score);
      if (result.capped) capped++;
      job.done++;
    }
    await this.archive.saveAnalysis(profile, id, record.pgn_sha256,
      { engine: engine.name, depth, capped, rows: gradeGame(game.boards, game.ucis, scores) });
  }
}

// Insights, puzzles and trends: against the Python version on a made-up archive,
// and the rules that matter one by one.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { openDatabase } from "../src/core/db.js";
import { readBoards } from "../src/core/pgn.js";
import { progress, puzzleStates, schedule } from "../src/core/puzzle-history.js";
import { gradeGame, gradeMove, phases, tenth, whole } from "../src/core/quality.js";
import { createService } from "../src/core/service.js";
import { compare, fatigue, groupSessions, tilt } from "../src/core/trends.js";
import { chesscomRecord, scriptedEngine, setUp } from "./helpers.js";

const DAY = 86400;
const MISSED_MATE = "1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Nc3 Nxh5"; // 4. Qxf7# was there
const seconds = (wall) => new Date(wall.replace(" ", "T")).getTime() / 1000; // local time

describe("against Python", () => {
  const reference = JSON.parse(readFileSync(new URL("./coaching.json", import.meta.url)));
  const now = seconds(reference.now);
  let methods, db, reply, asked;

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: now * 1000 });
    db = await openDatabase("coaching-reference");
    const createEngine = () => scriptedEngine(() => reply, (command) => asked.push(command));
    const service = createService({ db, createEngine, exclusively: async (work) => { await work(); } });
    ({ methods } = service);
    const { archive } = service;
    await methods.createProfile("Tester");
    await archive.storeGames("tester", reference.games.map(({ pgn, start_time, end_time, ...game }) => ({
      ...game, pgn: reference.pgns[pgn], start_time: start_time && seconds(start_time), end_time: seconds(end_time), sort_time: seconds(end_time),
      has_clk: false, own_moves: 0, own_clocks: [], move_count: 0, month: "2026-01",
    })), () => "keep");
    await archive.indexPositions("tester");
    const stored = await archive.games("tester");
    expect(stored.map((game) => game.id)).toEqual(reference.games.map((_, i) => i + 1)); // as in Python
    const boards = new Map(Object.entries(reference.pgns).map(([name, pgn]) => [name, readBoards(pgn)]));
    for (const { game, depth, scores } of reference.analyses) {
      const { boards: positions, ucis } = boards.get(reference.games[game].pgn);
      const rows = gradeGame(positions, ucis, scores.map(([cp, mate, best, line]) => ({ cp, mate, best, line })));
      expect(await archive.saveAnalysis("tester", game + 1, stored[game].pgn_sha256, { engine: "Made up", depth, capped: 0, rows })).toBe(true);
    }
    const backup = await methods.exportUserData("tester");
    const puzzle_attempts = reference.attempts.map(([position, result, ago, time_taken_ms]) => ({ position, result, attempted_at: now - ago, time_taken_ms }));
    await methods.importUserData("tester", { ...backup, puzzle_attempts });
  });
  afterAll(() => { db.close(); vi.useRealTimers(); });

  /** Times as the reference has them: wall clock, or seconds from now. */
  function tidy(value) {
    if (Array.isArray(value)) return value.map(tidy);
    if (!value || typeof value !== "object") return value;
    const two = (n) => String(n).padStart(2, "0");
    const wall = (at) => {
      const d = new Date(at * 1000);
      return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
    };
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
      ["end_time", "last_played"].includes(key) ? wall(item) : key === "due_at" && item !== null ? item - now : tidy(item)]));
  }

  describe.each(reference.queries.map((query) => [JSON.stringify(query.filters), query]))("%s", (_, { filters, ...expected }) => {
    test("insights", async () => { expect(await methods.insights("tester", filters)).toEqual(expected.insights); });
    test("trends", async () => {
      for (const [gap, found] of Object.entries(expected.trends)) expect(tidy(await methods.trends("tester", filters, gap)), gap).toEqual(found);
    });
    test("puzzles", async () => {
      for (const { status, limit, found } of expected.puzzles) expect(tidy(await methods.puzzles("tester", filters, status, limit)), status).toEqual(found);
    });
  });

  test("answers to puzzles", async () => {
    for (const { game_id: gameId, ply, guess, reply: says, depth, result } of reference.answers) {
      reply = says;
      asked = [];
      expect(await methods.checkPuzzle("tester", { gameId, ply, guess }), JSON.stringify([gameId, ply, guess])).toEqual(result);
      const go = asked.find((command) => command.startsWith("go "));
      if (go) expect(go).toContain(`depth ${depth[0]} `);
    }
  });
});

test("rounding like Python", () => {
  expect([6.25, 6.75, 6.35, 33.333, 0.05, 100, 0].map(tenth)).toEqual([6.2, 6.8, 6.3, 33.3, 0.1, 100, 0]); // 6.35 is stored a little lower
  expect([62.5, 63.5, 0.5, 1.5, 62.4, 62.6].map(whole)).toEqual(["62", "64", "0", "2", "62", "63"]);
});

describe("grading", () => {
  const grade = (before, after, white = true, best = false) => gradeMove(...[before, after].map((score) => ({ cp: null, mate: null, ...score })), white, best);

  test.each([
    [0, -30, true, null], [0, -60, true, "inaccuracy"], [0, -120, true, "mistake"], [0, -200, true, "blunder"], [0, 200, false, "blunder"],
    [900, 700, true, null], // still winning just as easily
    [0, 200, true, null], [0, -200, false, null], // got better
  ])("from %i to %i, White: %s", (before, after, white, severity) => {
    expect(grade({ cp: before }, { cp: after }, white).severity).toBe(severity);
  });

  test("centipawn loss, missed mates and wins", () => {
    expect(grade({ cp: 50 }, { cp: -40 }).cpl).toBe(90);
    expect(grade({ cp: 5000 }, { cp: 900 }).cpl).toBe(100); // capped at +10
    expect(grade({ cp: 50 }, { cp: -400 }, true, true)).toEqual({ cpl: 0, win_drop: 0, severity: null, missed: null });
    expect(grade({ mate: 3 }, { cp: 800 })).toMatchObject({ missed: "missed_mate", severity: null, cpl: 200 });
    expect(grade({ mate: -2 }, { cp: -10 }, false)).toMatchObject({ missed: "missed_mate", severity: "blunder" });
    expect(grade({ cp: 400 }, { cp: 50 }).missed).toBe("missed_win");
    expect(grade({ mate: 3 }, { mate: 5 }).missed).toBeNull(); // slower, but still mate
  });

  test("phases never go back", () => {
    const at = (fen) => readBoards(`[White "a"]\n[Black "b"]\n[SetUp "1"]\n[FEN "${fen}"]\n\n*`).boards[0];
    const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    expect(phases([start, "r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 0 7", "4k3/pppp4/8/8/8/8/PPPP4/R3K2R w - - 0 30", start].map(at)))
      .toEqual(["opening", "opening", "endgame", "endgame"]);
  });
});

describe("review schedule", () => {
  const at = (result, attempted_at) => ({ result, attempted_at, position: "p" });

  test("solved puzzles space out and misses start over", () => {
    const attempts = [], waits = [];
    let when = 1000;
    for (let i = 0; i < 7; i++) {
      attempts.push(at("solved", when));
      const { due } = schedule(attempts);
      waits.push((due - when) / DAY);
      when = due;
    }
    expect(waits).toEqual([3, 7, 16, 35, 90, 90, 90]);
    for (const miss of ["failed", "revealed"]) {
      const missed = [...attempts, at(miss, when)];
      expect(schedule(missed)).toEqual({ box: 0, due: when + 600 });
      expect(schedule([...missed, at("solved", when + 600)])).toEqual({ box: 1, due: when + 600 + 3 * DAY });
    }
  });

  test("solving early changes nothing", () => {
    expect(schedule([at("solved", 1000), at("solved", 2000)])).toEqual(schedule([at("solved", 1000)]));
    expect(schedule([at("failed", 1000), at("solved", 1100)])).toEqual({ box: 0, due: 1600 });
  });

  test("streak and accuracy", () => {
    expect(progress([])).toMatchObject({ attempts: 0, accuracy: null });
    const results = ["solved", "solved", "failed", "solved", "revealed", "solved", "solved", "solved"];
    expect(progress(results.map(at))).toEqual({ attempts: 8, solved: 6, streak: 3, best_streak: 3, accuracy: 75 });
    expect(puzzleStates([at("solved", 1000)]).get("p")).toEqual({ last_result: "solved", due_at: 1000 + 3 * DAY, due: true });
  });
});

describe("puzzles", () => {
  const LISTS = ["due", "failed", "solved", "all"];
  const NOW = Date.UTC(2026, 5, 1, 12);
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    return () => vi.useRealTimers();
  });

  /** One game with two puzzles: the missed mate, and Black's Nf6 for the other color. */
  async function analyzed(options = {}) {
    let reply = [0, null];
    const asked = [];
    const app = await setUp({ createEngine: () => scriptedEngine(() => reply, (command) => asked.push(command)), ...options });
    const { archive } = app.service;
    const record = chesscomRecord(1, "2026-01-10T12:00:00Z", { moves: MISSED_MATE });
    await app.imported("importPgn", "Tester", new Blob([record.pgn]));
    const [{ id }] = await app.list();
    const { boards, ucis } = readBoards(record.pgn);
    const score = (cp, mate, best, line) => ({ cp, mate, best, line });
    const scores = [score(20, null, "e2e4", "e4"), score(20, null, "e7e5", "e5"), score(20, null, "g1f3", "Nf3"), score(20, null, "b8c6", "Nc6"),
      score(20, null, "g1f3", "Nf3"), score(10, null, "g7g6", "g6 Qf3"), score(null, 1, "h5f7", "Qxf7#"), score(-900, null, "f6h5", "Nxh5"), score(-900, null, "d2d4", "d4")];
    const { pgn_sha256 } = await archive.gameRecord("tester", id);
    const save = (depth) => archive.saveAnalysis("tester", id, pgn_sha256, { engine: "x", depth, capped: 0, rows: gradeGame(boards, ucis, scores) });
    await save(10);
    const lists = async () => Object.fromEntries(await Promise.all(LISTS.map(async (status) => {
      const { total, counts, puzzles } = await app.core("puzzles", "tester", {}, status);
      expect([total, puzzles.length]).toEqual([counts[status], counts[status]]);
      return [status, total];
    })));
    const answer = (guess, timeTaken = 1500) => app.core("checkPuzzle", "tester", { gameId: id, ply: 7, guess, timeTaken });
    return { ...app, id, asked, lists, answer, save, says: (value) => { reply = value; } };
  }

  test("a puzzle shows the position but not the answer", async () => {
    const { core, id } = await analyzed();
    const { puzzles } = await core("puzzles", "tester", {});
    expect(puzzles).toMatchObject([{ game_id: id, ply: 7, number: 4, played: "Nc3", color: "white", last_result: null, due: false, moves: [{ san: "Nf6" }] }]);
    expect(puzzles[0].fens).toHaveLength(2);
    for (const secret of ["h5f7", "Qxf7", "missed", "mate"]) expect(JSON.stringify(puzzles)).not.toContain(secret);
    expect((await core("puzzles", "tester", { color: "black" })).counts.all).toBe(0);
  });

  test("answers", async () => {
    const { answer, asked, says, core } = await analyzed();
    const check = (guess) => answer(guess, null);
    expect(await check("h5f7")).toMatchObject({ verdict: "best", correct: true, best: "Qxf7#" });
    expect(await check("b1c3")).toEqual({ verdict: "played", correct: false, cpl: 1900 });
    says([-300, null]); // for Black, so +3 for White: good, but it was mate
    const wrong = await check("h5e5");
    expect(wrong).toEqual({ verdict: "wrong", correct: false, cpl: 700, text: "+3.00", misses_mate: true });
    expect(asked.filter((command) => command.startsWith("position")).at(-1)).toMatch(/moves e2e4 e7e5 f1c4 b8c6 d1h5 g8f6 h5e5$/);
    expect(asked.at(-1)).toContain("depth 9 ");
    says([null, -2]); // White still mates, only slower
    expect(await check("h5e5")).toMatchObject({ verdict: "good", correct: true, best: "Qxf7#" });
    expect(await check(null)).toMatchObject({ verdict: "shown", correct: false, best: "Qxf7#", best_text: "#1" });
    for (const illegal of ["a1a8", "zz", "h5f7q", ""]) await expect(check(illegal), illegal).rejects.toThrow("isn't legal");
    await expect(core("checkPuzzle", "tester", { gameId: 1, ply: 99, guess: "e2e4" })).rejects.toThrow("no such puzzle");
    expect((await core("puzzles", "tester", {})).progress.attempts).toBe(0); // no time given: practice
  });

  test("answers are kept, and decide which list a puzzle is in", async () => {
    const { answer, lists, core, save } = await analyzed({ name: "answers" });
    const later = (time) => vi.setSystemTime(Date.now() + time * 1000);
    expect(await lists()).toEqual({ due: 1, failed: 0, solved: 0, all: 1 });
    expect((await answer("b1c3", 4321)).state).toEqual({ last_result: "failed", due_at: NOW / 1000 + 600, due: false });
    expect(await lists()).toEqual({ due: 1, failed: 1, solved: 0, all: 1 });
    expect(await answer("h5f7", null)).not.toHaveProperty("state"); // trying again is practice
    expect((await lists()).failed).toBe(1);

    later(700);
    expect((await core("puzzles", "tester", {})).puzzles[0].due).toBe(true);
    expect((await answer("h5f7", 2000)).state).toEqual({ last_result: "solved", due_at: Date.now() / 1000 + 3 * DAY, due: false });
    expect(await lists()).toEqual({ due: 0, failed: 0, solved: 1, all: 1 });
    later(3 * DAY);
    expect(await lists()).toEqual({ due: 1, failed: 0, solved: 1, all: 1 }); // due for review
    expect((await answer("h5f7", 1000)).state.due_at).toBe(Date.now() / 1000 + 7 * DAY);
    later(1);
    const { state, progress: counters } = await answer(null, 900);
    expect(state.last_result).toBe("revealed");
    expect(counters).toEqual({ attempts: 4, solved: 2, streak: 0, best_streak: 2, accuracy: 50 });

    await save(14); // a deeper analysis finds the same position, so the history stays
    expect(await lists()).toEqual({ due: 1, failed: 1, solved: 0, all: 1 });
    // A second connection, like the page after a reload.
    const again = await setUp({ name: "answers" });
    const reloaded = await again.core("puzzles", "tester", {});
    expect([reloaded.progress, reloaded.puzzles[0].last_result]).toEqual([counters, "revealed"]);

    // And through a backup into an empty copy.
    const other = await analyzed();
    const backup = JSON.parse(JSON.stringify(await core("exportUserData", "tester")));
    expect(backup.puzzle_attempts.map((attempt) => [attempt.result, attempt.time_taken_ms])).toEqual([["failed", 4321], ["solved", 2000], ["solved", 1000], ["revealed", 900]]);
    expect((await other.core("importUserData", "tester", backup)).puzzle_attempts).toBe(4);
    expect(await other.core("puzzles", "tester", {}, "failed")).toEqual(await core("puzzles", "tester", {}, "failed"));
    expect((await other.core("importUserData", "tester", backup)).puzzle_attempts).toBe(0);
  });

  test("an answer that can't be judged isn't recorded", async () => {
    const { core, answer, lists } = await analyzed({ createEngine: () => {
      const worker = { terminate() {}, postMessage() { setTimeout(() => worker.onerror({ message: "no wasm" }), 0); } };
      return worker;
    } });
    await expect(answer("a2a3")).rejects.toThrow("Stockfish stopped");
    await expect(core("checkPuzzle", "tester", { gameId: 1, ply: 7, guess: "h5f7", timeTaken: -1 })).rejects.toThrow("time taken");
    await expect(core("puzzles", "tester", {}, "x")).rejects.toThrow("one of");
    expect(await lists()).toEqual({ due: 1, failed: 0, solved: 0, all: 1 });
  });

  test("insights notice new analyses, and changed games", async () => {
    const { core, imported } = await analyzed();
    expect(await core("insights", "tester", {})).toMatchObject({ summary: { games: 1, analyzed: 1 }, phases: [{ moves: 4, missed_mates: 1 }, {}, {}] });
    expect((await core("insights", "tester", { result: "loss" })).judged_by_score).toBe(false);
    await imported("importPgn", "Tester", new Blob([chesscomRecord(2, "2026-01-11T12:00:00Z").pgn]));
    expect((await core("insights", "tester", {})).summary).toMatchObject({ games: 2, analyzed: 1 });
  });
});

describe("sessions", () => {
  // Games of 5 minutes: start in minutes, result, and whether the filter counts them.
  const play = (...games) => games.map(([start, result = "win", counted = true]) => ({ start: start * 60, end: (start + 5) * 60, result, counted }));
  const starts = (sessions) => sessions.map((session) => session.map((game) => game.start / 60));
  const sizes = (buckets) => buckets.map((bucket) => bucket.length);

  test("the gap runs from the end of a game to the start of the next", () => {
    expect(starts(groupSessions(play([0], [25], [51]), 20))).toEqual([[0, 25], [51]]);
    expect(starts(groupSessions(play([51], [0], [25]), 21))).toEqual([[0, 25, 51]]);
    const long = { start: 0, end: 3600, result: "win", counted: true }; // others end before it does
    expect(groupSessions([long, ...play([10], [70])], 20)).toHaveLength(1);
    expect(groupSessions([], 20)).toEqual([]);
  });

  test("losses in a row, also of games that aren't counted", () => {
    const L = "loss", W = "win";
    expect(sizes(tilt([play([0, L], [6, L], [12, L], [18, L], [24, W], [30, W])]))).toEqual([2, 1, 1, 2]);
    expect(sizes(tilt([play([0, L], [6, L]), play([90, W])]))).toEqual([2, 1, 0, 0]); // a new session starts over
    expect(sizes(tilt([play([0, L, false], [6, L, false], [12, W])]))).toEqual([0, 0, 1, 0]);
  });

  test("game number in the session", () => {
    expect(sizes(fatigue([play([0], [6], [12, "win", false], [18], [24], [30], [36], [42])]))).toEqual([2, 3, 2]);
  });

  test("comparisons admit chance", () => {
    const group = (wins, losses) => [...Array(wins).fill({ result: "win" }), ...Array(losses).fill({ result: "loss" })];
    expect(compare("a", group(10, 9), "b", group(50, 50))).toBeNull();
    expect(compare("a", group(48, 52), "b", group(50, 50))).toBe("You score 48% a, against 50% b. That difference could be chance.");
    expect(compare("a", group(20, 80), "b", group(60, 40))).toBe("You score 20% a, against 60% b.");
  });

  test("the break has limits", async () => {
    const { core } = await setUp();
    expect(await core("trends", "tester", {}, 20)).toMatchObject({ sessions: { count: 0, average_games: null }, notes: [], opponents: { most_played: [] } });
    for (const gap of [0, 1441, "x"]) await expect(core("trends", "tester", {}, gap)).rejects.toThrow("1 to 1440");
  });
});

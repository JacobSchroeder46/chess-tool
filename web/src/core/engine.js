// Talks UCI with Stockfish in a Web Worker of its own.
//
// This is the lite single-threaded build. It needs no cross-origin isolation, so
// it runs on any host. To use the multi-threaded build where the page is isolated
// (self.crossOriginIsolated), publish it in vite.config.js as well, choose between
// the two in ui/core.js, and set the UCI option Threads in open() below.

import { normalizeMove } from "chessops/chess";
import { makeSanAndPlay } from "chessops/san";
import { parseUci } from "chessops/util";
import { positionFen, writeUci } from "./position.js";
import { CHECKMATE_CP } from "./quality.js";
import { timesReached } from "./records.js";

const HASH_MB = 32;
const LINE_MOVES = 6; // how much of the engine's line to keep

/** Thrown into whatever waits for an engine that was closed. */
export class EngineClosed extends Error {}

/** The last complete result line of a search: {depth, cp, mate, pv}, for the side to move. */
export function parseInfo(line) {
  const match = /^info .*?\bdepth (\d+) .*?\bscore (cp|mate) (-?\d+)(?! (?:lower|upper)bound) .*?\bpv (.+)$/.exec(line);
  if (!match) return null;
  const value = Number(match[3]);
  return { depth: Number(match[1]), cp: match[2] === "cp" ? value : null, mate: match[2] === "mate" ? value : null, pv: match[4].trim().split(/\s+/) };
}

export class Engine {
  /** createWorker() returns a Worker, or anything with the same methods. */
  static async open(createWorker) {
    const engine = new Engine(createWorker());
    try {
      const lines = await engine.ask("uci", "uciok");
      engine.name = lines.find((line) => line.startsWith("id name "))?.slice(8) ?? "Stockfish";
      engine.send(`setoption name Hash value ${HASH_MB}`);
      await engine.ask("isready", "readyok");
    } catch (error) {
      engine.close();
      throw error;
    }
    return engine;
  }

  constructor(worker) {
    this.worker = worker;
    this.waiting = null; // {until, lines, resolve, reject}
    worker.onmessage = ({ data }) => { if (typeof data === "string") for (const line of data.split("\n")) this.receive(line); };
    worker.onerror = (event) => {
      event.preventDefault?.();
      this.fail(new Error(`Stockfish stopped: ${event.message || "it couldn't be loaded"}`));
    };
  }

  send(command) {
    this.worker.postMessage(command);
  }

  /** Send a command and collect the lines up to the one starting with `until`. */
  ask(command, until, progress) {
    if (this.closed) return Promise.reject(this.closed);
    return new Promise((resolve, reject) => {
      this.waiting = { until, lines: [], resolve, reject, progress };
      this.send(command);
    });
  }

  receive(line) {
    if (!this.waiting) return;
    this.waiting.lines.push(line);
    this.waiting.progress?.(line);
    if (!line.startsWith(this.waiting.until)) return;
    const { resolve, lines } = this.waiting;
    this.waiting = null;
    resolve(lines);
  }

  fail(error) {
    this.closed = error;
    this.waiting?.reject(error);
    this.waiting = null;
  }

  /** Stop at once, also in the middle of a search. */
  close() {
    this.fail(new EngineClosed("Stockfish was closed"));
    this.worker.terminate();
  }

  async newGame(chess960) {
    this.send(`setoption name UCI_Chess960 value ${chess960}`);
    this.send("ucinewgame");
    await this.ask("isready", "readyok");
  }

  async search(position, depth, seconds) {
    this.send(position);
    const lines = await this.ask(`go depth ${depth} movetime ${seconds * 1000}`, "bestmove");
    const info = lines.map(parseInfo).findLast(Boolean);
    if (!info) throw new Error("Stockfish gave no evaluation");
    return info;
  }

  async searchLines(position, depth, seconds, count, progress) {
    this.send(`setoption name MultiPV value ${count}`);
    this.send(position);
    // Update the bar while the full set of candidates is still being ranked.
    let shown = 5;
    const preview = progress && ((line) => {
      if (Number(/\bmultipv (\d+)/.exec(line)?.[1] ?? 1) !== 1) return;
      const info = parseInfo(line);
      if (info && info.depth > shown) {
        shown = info.depth;
        progress(info);
      }
    });
    const lines = await this.ask(`go depth ${depth} movetime ${seconds * 1000}`, "bestmove", preview);
    // Stockfish can stop partway through a new depth. Never mix two
    // iterations, which could show the same candidate in two different slots.
    const depths = new Map();
    for (const line of lines) {
      const info = parseInfo(line);
      if (!info) continue;
      const rank = Number(/\bmultipv (\d+)/.exec(line)?.[1] ?? 1);
      if (!depths.has(info.depth)) depths.set(info.depth, new Map());
      depths.get(info.depth).set(rank, info);
    }
    const levels = [...depths.values()].reverse();
    const full = levels.find((level) => level.size >= count) ?? levels.sort((a, b) => b.size - a.size)[0];
    if (!full) throw new Error("Stockfish gave no evaluation");
    return [...full.entries()].sort(([a], [b]) => a - b).slice(0, count).map(([, info]) => info);
  }

  /** The move it would play: {best, info}. With a limited strength that isn't the first of info.pv. */
  async play(position, seconds) {
    this.send(position);
    const lines = await this.ask(`go movetime ${seconds * 1000}`, "bestmove");
    return { best: lines.at(-1).split(" ")[1], info: lines.map(parseInfo).findLast(Boolean) ?? null };
  }
}

/** No moves, not enough material, 75 moves without progress or five repetitions. */
export function isOver(boards, ply) {
  const pos = boards[ply];
  return pos.isEnd() || pos.halfmoves >= 150 || (pos.halfmoves >= 16 && timesReached(boards, ply) >= 5);
}

/**
 * Evaluate the position at one ply of a game. Resolves to {score, capped}: the
 * score as in quality.js, and whether the time limit cut the search short.
 */
export async function scorePosition(engine, { boards, ucis, chess960 }, ply, depth, seconds) {
  const pos = boards[ply];
  const over = { best: null, line: null };
  if (pos.isCheckmate()) return { score: { cp: pos.turn === "white" ? -CHECKMATE_CP : CHECKMATE_CP, mate: 0, ...over }, capped: false };
  if (isOver(boards, ply)) return { score: { cp: 0, mate: null, ...over }, capped: false };

  // With the moves up to here, the engine knows about repetitions.
  const moves = ply ? ` moves ${ucis.slice(0, ply).join(" ")}` : "";
  const started = performance.now();
  const info = await engine.search(`position fen ${positionFen(boards[0])}${moves}`, depth, seconds);
  const timedOut = performance.now() - started >= seconds * 900;
  const sign = pos.turn === "white" ? 1 : -1;
  const after = pos.clone(), line = [];
  let best = null;
  for (const uci of info.pv.slice(0, LINE_MOVES)) {
    const parsed = parseUci(uci);
    const move = parsed && normalizeMove(after, parsed);
    if (!move || !after.isLegal(move)) break;
    if (!line.length) best = writeUci(after, move, chess960);
    line.push(makeSanAndPlay(after, move));
  }
  return {
    score: {
      cp: info.cp === null ? null : sign * info.cp || 0, mate: info.mate === null ? null : sign * info.mate,
      best, line: line.join(" ") || null,
    },
    capped: info.depth < depth && timedOut,
  };
}

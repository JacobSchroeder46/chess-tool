import { spawn } from "node:child_process";
import { execPath } from "node:process";
import { createInterface } from "node:readline";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { Engine, isOver, parseInfo, scorePosition } from "../src/core/engine.js";
import { legalMoves } from "../src/core/legal.js";
import { readBoards } from "../src/core/pgn.js";
import { chesscomRecord, legalReply, ndjson, setUp } from "./helpers.js";

const HEAD = '[White "a"]\n[Black "b"]\n';
const MATE = "1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7#"; // 3... Nf6 allows mate

/** Stands in for the Stockfish worker: always answers with a legal move and +0.20. */
function fakeEngine({ delay = 0, broken = false } = {}) {
  let move;
  const worker = {
    log: [], terminated: false,
    terminate() { this.terminated = true; },
    postMessage(line) {
      this.log.push(line);
      const answer = (...lines) => setTimeout(() => { if (!this.terminated) for (const data of lines) this.onmessage({ data }); }, delay);
      if (line === "uci") {
        if (broken) setTimeout(() => this.onerror({ message: "no wasm" }), 0);
        else answer("id name Fake 1", "uciok");
      }
      if (line === "isready") answer("readyok");
      if (line.startsWith("position")) move = legalReply(line);
      if (line.startsWith("go")) {
        const depth = /depth (\d+)/.exec(line)[1];
        answer(`info depth ${depth} seldepth 3 multipv 1 score cp 20 nodes 5 pv ${move}`, `bestmove ${move}`);
      }
    },
  };
  return worker;
}

const site = (records) => (url) => (url.endsWith("/archives") ? { archives: ["https://api.chess.com/pub/player/tester/games/2026/01"] } : { games: records });
const games = (count, moves) => Array.from({ length: count }, (_, i) => chesscomRecord(i + 1, `2026-01-1${i}T12:00:00Z`, { moves }));

async function setUpQueue(records, engines = () => fakeEngine()) {
  const made = [];
  const app = await setUp({ sites: site(records), createEngine: () => { made.push(engines(made.length)); return made.at(-1); } });
  await app.imported("syncChesscom");
  const batch = async () => (await app.core("batchStatus", "tester")).batch;
  const finished = () => vi.waitUntil(async () => (await batch()).state !== "running", { timeout: 5000, interval: 5 });
  const ids = (await app.list()).map(({ id }) => id).reverse(); // oldest first
  return { ...app, made, batch, finished, ids };
}

test("result lines of the engine", () => {
  expect(parseInfo("info depth 12 seldepth 20 multipv 1 score cp -35 nodes 9 nps 9 hashfull 1 time 9 pv e7e5 g1f3"))
    .toEqual({ depth: 12, cp: -35, mate: null, pv: ["e7e5", "g1f3"] });
  expect(parseInfo("info depth 3 seldepth 3 multipv 1 score mate -2 nodes 9 pv a7a6")).toMatchObject({ cp: null, mate: -2 });
  for (const line of ["info depth 9 score cp 20 lowerbound nodes 9 pv a2a3", "info string hello", "info depth 5 currmove e2e4 currmovenumber 1", "bestmove e2e4"]) {
    expect(parseInfo(line), line).toBeNull();
  }
});

describe("the end of a game", () => {
  const over = (pgn) => { const { boards } = readBoards(pgn); return isOver(boards, boards.length - 1); };
  const shuffle = (times) => Array.from({ length: times }, () => "Nf3 Nf6 Ng1 Ng8").join(" ");
  test("five repetitions, not three", () => {
    expect([over(`${HEAD}\n${shuffle(2)} *`), over(`${HEAD}\n${shuffle(4)} *`)]).toEqual([false, true]);
  });
  test("mate and bare kings", () => {
    expect(over(`${HEAD}\n${MATE} *`)).toBe(true);
    expect(over(`${HEAD}[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/4p3/4K3 w - - 0 1"]\n\n1. Kxe2 *`)).toBe(true);
  });
});

test("castling and the time limit in a result", async () => {
  const setup = '[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/8/4K2R w K - 0 1"]\n\n*';
  const says = (depth, pv, took = 0) => ({ search: () => new Promise((done) => { setTimeout(done, took, { depth, cp: 10, mate: null, pv }); }) });
  const standard = await scorePosition(says(8, ["e1g1", "e8e7", "a1a1"]), readBoards(`${HEAD}${setup}`), 0, 8, 1);
  expect(standard).toEqual({ score: { cp: 10, mate: null, best: "e1g1", line: "O-O Ke7" }, capped: false });
  const chess960 = await scorePosition(says(8, ["e1h1"]), readBoards(`${HEAD}[Variant "Chess960"]\n${setup}`), 0, 8, 1);
  expect(chess960.score).toMatchObject({ best: "e1h1", line: "O-O" }); // as the engine and the board write it there
  // Less deep than asked only counts as cut short if the time was used up: near a mate the engine stops early.
  expect((await scorePosition(says(5, ["e1g1"]), readBoards(`${HEAD}${setup}`), 0, 8, 1)).capped).toBe(false);
  expect((await scorePosition(says(5, ["e1g1"], 110), readBoards(`${HEAD}${setup}`), 0, 8, 0.1)).capped).toBe(true);
});

describe("the queue", () => {
  test("one game, then deeper", async () => {
    const { core, ids, made } = await setUpQueue(games(1));
    const analyzed = () => vi.waitUntil(async () => ["done", "failed"].includes((await core("analysisStatus", "tester", ids[0])).job.state));
    expect((await core("analyze", "tester", ids[0], "10")).job).toMatchObject({ depth: 10, error: null });
    await analyzed();
    const { analysis } = await core("analysisStatus", "tester", ids[0]);
    expect(analysis).toMatchObject({ engine: "Fake 1", depth: 10, depths: [10], capped: 0 });
    expect(analysis.evals.map((item) => item.text)).toEqual(["+0.20", "-0.20", "+0.20", "-0.20", "+0.20"]); // from White's side
    expect(made[0].terminated).toBe(true); // closed when there was nothing left to do
    expect((await core("analyze", "tester", ids[0], 9)).job).toBeNull(); // the deeper one is there already
    await core("analyze", "tester", ids[0], 12);
    await analyzed();
    expect((await core("game", "tester", ids[0])).analysis.depths).toEqual([10, 12]);
    await expect(core("analyze", "tester", ids[0], 31)).rejects.toThrow("from 6 to 30");
  });

  test("a batch takes the newest matching games not analyzed yet", async () => {
    const { core, ids, finished, batch, made } = await setUpQueue(games(4));
    await core("analyzeBatch", "tester", { last_games: 3 }, 1, 8);
    await finished();
    expect(await batch()).toMatchObject({ state: "done", total: 1, done: 1, already_analyzed: 0, current: null });
    expect((await core("game", "tester", ids[3])).analysis.depth).toBe(8);
    await core("analyzeBatch", "tester", { last_games: 3 }, 20, 8);
    await expect(core("analyzeBatch", "tester", {}, 20, 8)).rejects.toThrow("still running");
    await finished();
    expect(await batch()).toMatchObject({ total: 2, done: 2, already_analyzed: 1 });
    expect((await core("game", "tester", ids[0])).analysis).toBeNull();
    expect(made).toHaveLength(2); // one engine per batch, not per game
    await core("analyzeBatch", "tester", { result: "loss" }, 20, 8);
    expect(await batch()).toMatchObject({ state: "done", total: 0 });
  });

  test("cancel stops at once and keeps finished games; a selected game goes first", async () => {
    const { core, ids, finished, batch, made } = await setUpQueue(games(4), () => fakeEngine({ delay: 5 }));
    await core("analyzeBatch", "tester", {}, 20, 8);
    await core("analyze", "tester", ids[0], 8); // the oldest, so last in the batch
    await vi.waitUntil(async () => (await batch()).done === 2, { interval: 1, timeout: 5000 });
    expect((await core("game", "tester", ids[0])).analysis).not.toBeNull();
    await vi.waitUntil(async () => (await batch()).current, { interval: 1 });
    const status = await core("cancelAnalysis", "tester");
    expect(status.batch.state).toBe("cancelled");
    expect(made[0].terminated).toBe(true);
    await finished();
    await new Promise((resolve) => { setTimeout(resolve, 60); });
    expect(await batch()).toMatchObject({ state: "cancelled", done: 2, failed: 0 });
    expect((await core("analysisStatus", "tester", ids[1])).job.state).toBe("cancelled");
    // And it works again afterwards.
    await core("analyzeBatch", "tester", {}, 20, 8);
    await finished();
    expect(await batch()).toMatchObject({ state: "done", total: 2, done: 2, already_analyzed: 2 });
  });

  test("an engine that doesn't start stops the batch and says why", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { core, finished, batch } = await setUpQueue(games(3), () => fakeEngine({ broken: true }));
    await core("analyzeBatch", "tester", {}, 20, 8);
    await finished();
    expect(await batch()).toMatchObject({ state: "failed", failed: 1, done: 0, error: "Stockfish stopped: no wasm" });
    quiet.mockRestore();
  });
});

describe("Stockfish 19", () => {
  /** The published engine file, run by Node as a process instead of by a browser as a worker. */
  function realEngine() {
    const process = spawn(execPath, ["node_modules/stockfish/bin/stockfish-19-lite-single.js"], { stdio: ["pipe", "pipe", "inherit"] });
    const worker = {
      postMessage: (line) => process.stdin.write(`${line}\n`),
      terminate: () => process.kill(),
    };
    createInterface({ input: process.stdout }).on("line", (data) => worker.onmessage({ data }));
    process.on("error", (error) => worker.onerror(error));
    onTestFinished(() => { process.kill(); });
    return worker;
  }

  test("grades a real game", { timeout: 15_000 }, async () => {
    const { core, ids, finished, batch } = await setUpQueue(games(1, MATE), realEngine);
    await core("analyzeBatch", "tester", {}, 1, 10);
    await finished();
    expect(await batch()).toMatchObject({ state: "done", done: 1, error: null });
    const { analysis } = await core("game", "tester", ids[0]);
    expect(analysis.engine).toMatch(/^Stockfish 19/);
    expect(analysis.evals.at(-1)).toMatchObject({ text: "1-0", best: null });
    expect(analysis.evals.at(-2)).toMatchObject({ text: "#1", best: "Qxf7#", best_move_uci: "h5f7", tags: ["blunder"] });

    const engine = await Engine.open(realEngine);
    engine.close();
    await expect(engine.search("position startpos", 5, 1)).rejects.toThrow("closed");
  });
});

test("legal moves for the board", () => {
  const find = (moves, uci) => moves.find((move) => move.uci === uci);
  const castle = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1";
  expect(legalMoves(castle)).toHaveLength(26);
  expect(find(legalMoves(castle), "e1g1")).toEqual({ from: "e1", to: "g1", promotion: null, uci: "e1g1", san: "O-O", fen: "r3k2r/8/8/8/8/8/8/R4RK1 b kq - 1 1" });
  expect(find(legalMoves(castle, "chess", true), "e1h1")).toMatchObject({ to: "h1", san: "O-O" });
  expect(legalMoves("8/P6k/8/8/8/8/8/K7 w - - 0 1").filter((move) => move.promotion).map((move) => move.san).sort()).toEqual(["a8=B", "a8=N", "a8=Q", "a8=R"]);
  expect(ndjson([])).toBe("\n");
});

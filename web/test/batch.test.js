// Analyzing several games at once, which games a batch takes, and the marks in the list.
import { describe, expect, test, vi } from "vitest";
import { chesscomRecord, legalReply, setUp } from "./helpers.js";

/** An engine that answers after a while, and counts how many of them search at the same time. */
function engines({ delay = 2, room = Infinity } = {}) {
  const stats = { made: 0, busy: 0, most: 0, closed: 0 };
  const create = () => {
    const broken = ++stats.made > room;
    let move, over = false;
    const worker = {
      terminate() { if (!over) stats.closed++; over = true; },
      postMessage(line) {
        const answer = (...lines) => setTimeout(() => { if (!over) for (const data of lines) worker.onmessage({ data }); }, delay);
        if (line === "uci") broken ? setTimeout(() => worker.onerror({ message: "no memory" }), 0) : answer("id name Fake", "uciok");
        if (line === "isready") answer("readyok");
        if (line.startsWith("position")) move = legalReply(line);
        if (!line.startsWith("go")) return;
        stats.most = Math.max(stats.most, ++stats.busy);
        setTimeout(() => { stats.busy--; }, delay);
        answer(`info depth ${/depth (\d+)/.exec(line)[1]} score cp 20 nodes 5 pv ${move}`, `bestmove ${move}`);
      },
    };
    return worker;
  };
  return { stats, create };
}

async function library(count, options) {
  const { stats, create } = engines(options);
  const records = Array.from({ length: count }, (_, i) => chesscomRecord(i + 1, `2026-01-1${i}T12:00:00Z`));
  const app = await setUp({ createEngine: create, sites: (url) => (url.endsWith("/archives") ? { archives: ["https://api.chess.com/pub/player/tester/games/2026/01"] } : { games: records }) });
  await app.imported("syncChesscom");
  const batch = async () => (await app.core("batchStatus", "tester")).batch;
  const finished = () => vi.waitUntil(async () => (await batch()).state !== "running", { timeout: 5000, interval: 2 });
  const coverage = (depth, params = {}) => app.core("analysisCoverage", "tester", params, depth);
  return { ...app, stats, batch, finished, coverage };
}

describe("several games at once", () => {
  test("every game once, each with its own engine", async () => {
    const { core, stats, batch, finished, coverage, service } = await library(7);
    await core("setEngines", 3);
    await core("analyzeBatch", "tester", {}, 20, 8, "new");
    await vi.waitUntil(async () => (await batch()).running === 3, { interval: 1 });
    expect((await batch()).partial).toBeLessThan(3);
    await finished();
    expect(await batch()).toMatchObject({ state: "done", total: 7, done: 7, failed: 0, running: 0, current: null });
    expect(stats).toMatchObject({ made: 3, most: 3 });
    expect(await coverage(8)).toMatchObject({ analyzed: 7, waiting: 0 });
    await service.analyses.working;
    expect(stats.closed).toBe(3);
    expect(service.analyses).toMatchObject({ runners: 0, open: 0, working: null });
  });

  test("cancelling stops all of them, and pausing holds all of them", async () => {
    const { core, stats, batch, service } = await library(6, { delay: 8 });
    await core("setEngines", 3);
    await core("analyzeBatch", "tester", {}, 20, 8, "new");
    await vi.waitUntil(() => stats.busy === 3, { interval: 1 });
    service.analyses.pause();
    await new Promise((resolve) => { setTimeout(resolve, 40); });
    expect(stats.busy).toBe(0);
    expect(await batch()).toMatchObject({ state: "running", paused: true });
    service.analyses.resume();
    await vi.waitUntil(() => stats.busy === 3, { interval: 1 });
    expect((await core("cancelAnalysis", "tester")).batch.state).toBe("cancelled");
    await service.analyses.working;
    expect(stats.closed).toBe(3);
    await core("analyzeBatch", "tester", {}, 2, 8, "new"); // and it works again
    await service.analyses.working;
    expect(await batch()).toMatchObject({ state: "done", done: 2 });
  });

  test("with room for only some engines, those do all the work", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { core, batch, finished } = await library(6, { room: 2 });
    await core("setEngines", 4);
    await core("analyzeBatch", "tester", {}, 20, 8, "new");
    await finished();
    expect(await batch()).toMatchObject({ state: "done", done: 6, failed: 0 });
    quiet.mockRestore();
  });

  test("without any engine the batch stops and says so once", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { core, batch, service } = await library(6, { room: 0 });
    await core("setEngines", 3);
    await core("analyzeBatch", "tester", {}, 20, 8, "new");
    await service.analyses.working;
    expect(await batch()).toMatchObject({ state: "failed", done: 0, failed: 1, error: "Stockfish stopped: no memory" });
    quiet.mockRestore();
  });
});

describe("which games", () => {
  test("new ones and deeper ones are separate choices", async () => {
    const { core, batch, finished, coverage, list } = await library(5);
    const run = async (...args) => { await core("analyzeBatch", "tester", {}, ...args); await finished(); return batch(); };
    expect(await run(2, 8, "new")).toMatchObject({ total: 2, already_analyzed: 0 });
    expect(await coverage(12)).toMatchObject({ games: 5, analyzed: 2, waiting: 3, shallower: 2 });
    // A higher depth does not go back to the games that are done.
    expect(await run(2, 12, "new")).toMatchObject({ total: 2, already_analyzed: 2 });
    expect((await list()).map((game) => game.analyzed)).toEqual([8, 8, 12, 12, null]);
    expect(await run(20, 12, "deeper")).toMatchObject({ total: 2, already_analyzed: 2 });
    expect((await list()).map((game) => game.analyzed)).toEqual([12, 12, 12, 12, null]);
    expect(await coverage(12)).toMatchObject({ analyzed: 4, waiting: 1, shallower: 0 });
    expect(await run(20, 12, "deeper")).toMatchObject({ state: "done", total: 0 });
    await expect(core("analyzeBatch", "tester", {}, 1, 8, "some")).rejects.toThrow("Choose which games");
  });

  test("the list can show either kind, also before the last N are taken", async () => {
    const { core, finished } = await library(5);
    await core("analyzeBatch", "tester", {}, 2, 8, "new");
    await finished();
    const total = async (params) => (await core("games", "tester", params, 50, 0)).total;
    expect([await total({ analyzed: "yes" }), await total({ analyzed: "no" }), await total({})]).toEqual([2, 3, 5]);
    const [first] = (await core("games", "tester", { analyzed: "no", last_games: 1 }, 50, 0)).games;
    expect(await core("analyzedGames", "tester", [first.id, 999])).toEqual([null, null]);
    await expect(total({ analyzed: "maybe" })).rejects.toThrow("analyzed");
  });
});

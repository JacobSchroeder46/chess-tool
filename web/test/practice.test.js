import { describe, expect, test, vi } from "vitest";
import { legalMoves } from "../src/core/legal.js";
import { LEVELS, PracticeSession, strengthOptions } from "../src/core/practice-session.js";
import { chesscomRecord, realEngine, scriptedEngine, setUp } from "./helpers.js";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const move = (fen, uci, chess960) => legalMoves(fen, "chess", chess960).find((item) => item.uci === uci);
const play = (session, ...ucis) => { for (const uci of ucis) session.play(move(session.fen, uci, session.chess960)); return session; };
const session = (more) => new PracticeSession({ fen: START, side: "white", level: "1600", ...more });

test("strengths as UCI options", () => {
  expect(strengthOptions("1350")).toEqual([["UCI_LimitStrength", true], ["UCI_Elo", 1350]]);
  expect(strengthOptions("max")).toEqual([["UCI_LimitStrength", false]]); // also undoes an earlier limit
  for (const level of LEVELS.slice(0, -1)) expect(Number(level)).toBeGreaterThanOrEqual(1320); // Stockfish ignores less
  for (const level of ["800", "", undefined, "1600\nquit"]) expect(() => strengthOptions(level)).toThrow("strength");
});

describe("a practice game", () => {
  test("turns and what the engine is asked", () => {
    const game = session();
    expect([game.ownTurn, game.canUndo, game.fen]).toEqual([true, false, START]);
    play(game, "e2e4");
    expect(game.ownTurn).toBe(false);
    play(game, "e7e5");
    expect(game.ownTurn).toBe(true);
    expect(game.request).toEqual({ fen: START, ucis: ["e2e4", "e7e5"], chess960: false, level: "1600" });
    game.over = { winner: null, text: "Stalemate" };
    expect(game.ownTurn).toBe(false);
    expect(() => play(game, "g1f3")).toThrow("over");
  });

  test("undo goes back to the player's turn", () => {
    const game = play(session(), "e2e4", "e7e5", "g1f3");
    game.undo(); // while the engine thinks: only the player's own move
    expect(game.moves.map(({ san }) => san)).toEqual(["e4", "e5"]);
    game.over = { winner: "black", text: "Checkmate" };
    game.undo(); // with the answer to it, and the game goes on
    expect([game.moves, game.over, game.ownTurn]).toEqual([[], null, true]);
    expect(game.undo()).toBe(false);
  });

  test("undo keeps the engine's first move", () => {
    const game = play(session({ side: "black" }), "e2e4");
    expect([game.canUndo, game.undo(), game.moves.length]).toEqual([false, false, 1]);
    play(game, "e7e5", "g1f3").undo();
    expect([game.moves.length, game.ownTurn]).toEqual([1, true]);
  });
});

describe("the opponent", () => {
  async function opponent(reply = () => [30, null]) {
    const log = [], made = [];
    const app = await setUp({
      sites: (url) => (url.endsWith("/archives") ? { archives: ["https://api.chess.com/pub/player/tester/games/2026/01"] }
        : { games: [1, 2].map((n) => chesscomRecord(n, `2026-01-1${n}T12:00:00Z`)) }),
      createEngine: () => { const engine = scriptedEngine(reply, (line) => log.push(line)); engine.terminate = vi.fn(); made.push(engine); return engine; },
    });
    return { ...app, log, made };
  }

  test("moves with the strength set, and hints at full strength", async () => {
    const { core, log, made } = await opponent();
    const game = play(session(), "e2e4");
    expect(await core("practiceStart", game.request)).toEqual({ over: null, paused: false });
    const { move: answer, over } = await core("practiceMove", game.request);
    expect(over).toBeNull();
    game.play(answer);
    expect([game.moves.length, game.ownTurn]).toEqual([2, true]);
    expect(log.filter((line) => /^setoption name UCI_(Lim|Elo)|^position|^go/.test(line))).toEqual([
      "setoption name UCI_LimitStrength value true", "setoption name UCI_Elo value 1600",
      `position fen ${START} moves e2e4`, "go movetime 500"]);
    log.length = 0;
    expect(await core("practiceHint", game.request)).toMatchObject({ text: "+0.30", move: { san: expect.any(String) } });
    expect(log[0]).toBe("setoption name UCI_LimitStrength value false");
    await core("practiceStop");
    await vi.waitUntil(() => made[0].terminate.mock.calls.length);
    expect(made).toHaveLength(1);
  });

  test("hints are from White's side, also for Black", async () => {
    const { core } = await opponent();
    expect((await core("practiceHint", play(session({ side: "black" }), "e2e4").request)).text).toBe("-0.30");
  });

  test("an answer nobody waits for any more is dropped", async () => {
    const { core } = await opponent();
    const { request } = play(session(), "e2e4");
    const old = core("practiceMove", request);
    const next = core("practiceMove", { ...request, ucis: ["d2d4"] });
    expect(await old).toBeNull();
    expect((await next).move.san).toBeTruthy();
    const last = core("practiceMove", request);
    await core("practiceStop");
    expect(await last).toBeNull();
  });

  test("knows how a game ends", async () => {
    const { core, made } = await opponent();
    const ask = async (fen, ...ucis) => (await core("practiceMove", { fen, ucis, chess960: false, level: "max" }));
    expect(await ask(START, "f2f3", "e7e5", "g2g4", "d8h4")).toEqual({ move: null, over: { winner: "black", text: "Checkmate" } });
    expect((await ask("7k/8/6K1/8/8/8/8/5Q2 w - - 0 1", "f1f7")).over).toEqual({ winner: null, text: "Stalemate" });
    expect((await ask("4k3/8/8/8/8/8/4p3/4K3 w - - 0 1", "e1e2")).over.text).toMatch("neither side");
    expect((await ask("4k3/8/8/8/8/8/8/R3K3 w - - 99 80", "a1a2")).over.text).toMatch("50-move");
    const shuffle = ["g1f3", "g8f6", "f3g1", "f6g8"];
    expect((await ask(START, ...shuffle, ...shuffle)).over.text).toMatch("repetition");
    expect((await ask(START, ...shuffle)).over).toBeNull();
    expect((await core("practiceStart", { fen: "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", chess960: false })).over.text).toBe("Stalemate");
    await expect(ask(START, "e2e5")).rejects.toThrow("legal");
    expect(made).toHaveLength(1); // only the one game that went on needed Stockfish
  });

  test("castles as the board writes it, also in Chess960", async () => {
    const fen = "4k3/8/8/8/8/8/8/4K2R w K - 0 1";
    expect(play(session({ fen }), "e1g1").request.ucis).toEqual(["e1g1"]);
    const { core } = await opponent();
    const { request } = play(session({ fen, chess960: true }), "e1h1");
    expect((await core("practiceMove", request)).move.san).toMatch(/^K/);
  });

  test("a batch waits while practicing and goes on afterwards", async () => {
    const { core, service, imported } = await opponent();
    await imported("syncChesscom");
    const batch = async () => (await core("batchStatus", "tester")).batch;
    const started = performance.now();
    await core("analyzeBatch", "tester", {}, 5, 8);
    expect(await core("practiceStart", session().request)).toEqual({ over: null, paused: true });
    const pausedAt = performance.now();
    await new Promise((resolve) => { setTimeout(resolve, 60); });
    const { current, done, state, paused } = await batch();
    expect([done, state, paused]).toEqual([0, "running", true]);
    await new Promise((resolve) => { setTimeout(resolve, 60); });
    expect((await batch()).current).toEqual(current); // no progress at all
    expect((await core("practiceMove", play(session(), "e2e4").request)).move).toBeTruthy();
    const pause = performance.now() - pausedAt;
    await core("practiceStop");
    await service.analyses.working;
    expect(await batch()).toMatchObject({ state: "done", done: 2, failed: 0, paused: false });
    // The break doesn't count towards the time left.
    expect((await batch()).seconds * 1000).toBeLessThan(performance.now() - started - pause / 2);
  });

  test("a paused batch can be cancelled", async () => {
    const { core, service, imported } = await opponent();
    await imported("syncChesscom");
    await core("practiceStart", session().request);
    await core("analyzeBatch", "tester", {}, 5, 8);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    await core("cancelAnalysis", "tester");
    await service.analyses.working;
    expect((await core("batchStatus", "tester")).batch).toMatchObject({ state: "cancelled", done: 0, failed: 0 });
  });

  test("how many of the filtered games are analyzed", async () => {
    const { core, service, imported, list } = await opponent();
    await imported("syncChesscom");
    const coverage = (params = {}) => core("analysisCoverage", "tester", params);
    expect(await coverage()).toMatchObject({ games: 2, analyzed: 0, waiting: 2 });
    await core("analyze", "tester", (await list())[0].id, 8);
    await service.analyses.working;
    expect(await coverage()).toMatchObject({ games: 2, analyzed: 1, waiting: 1 });
    expect(await coverage({ last_games: 1 })).toMatchObject({ games: 1, analyzed: 1, waiting: 0 });
    // The rest, without repeating the analyzed one at the greater depth.
    await core("analyzeBatch", "tester", {}, 500, 12, "new");
    await service.analyses.working;
    expect((await core("batchStatus", "tester")).batch).toMatchObject({ total: 1, done: 1, already_analyzed: 1 });
    expect(await coverage()).toMatchObject({ analyzed: 2, waiting: 0 });
  });
});

test("Stockfish 19 plays and hints", { timeout: 15_000 }, async () => {
  const { core } = await setUp({ createEngine: realEngine });
  const fen = "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1"; // Ra8 mates
  const request = { fen, ucis: [], chess960: false, level: "1350" };
  expect(await core("practiceHint", request)).toMatchObject({ move: { san: "Ra8#" }, text: "#1" });
  expect((await core("practiceMove", request)).move.fen).toContain(" b ");
  expect(await core("practiceMove", { ...request, level: "max" })).toMatchObject({ move: { san: "Ra8#" }, over: { winner: "white", text: "Checkmate" } });
});

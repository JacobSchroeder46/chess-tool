import { describe, expect, it } from "vitest";
import { INITIAL_FEN } from "chessops/fen";
import { parsePgn } from "chessops/pgn";
import { Engine } from "../src/core/engine.js";
import { legalMoves, typedMove } from "../src/core/legal.js";
import { LiveAnalysis } from "../src/core/live.js";
import { motifs } from "../src/core/motifs.js";
import { cleanStudy, expandLine } from "../src/core/studies.js";
import { studyPgn } from "../src/ui/study-pgn.js";
import { chesscomRecord, scriptedEngine, setUp } from "./helpers.js";

async function example() {
  const { core, list, imported } = await setUp();
  await imported("importPgn", "Tester", new Blob([chesscomRecord(17).pgn]));
  const [{ id }] = await list();
  const load = () => core("studyGame", "tester", id);
  const game = await load();
  const s = { root: game.fens[0], revision: game.revision, ply: 0, path: "d2d4 g8f6", flipped: true,
    chess960: false, pinned: true, due: 123, updated: 100, attempts: [], title: "Central control",
    marks: [{ from: "c2", to: "c4", color: "green" }, { from: "d4", to: "d4", color: "gold" }],
    reviews: [{ at: 95, guess: "c2c4", path: "c2c4 e7e6 b1c3", rating: "hard", grade: "Good alternative" }] };
  return { core, game, s, load, save: (record) => core("saveStudy", "tester", id, record) };
}

describe("saved decisions", () => {
  it("keeps sibling branches independent, scoped to one profile, and leaves the game intact", async () => {
    const { core, load, game, s, save } = await example();
    const original = await core("gamesPgn", "tester", {});
    await save(s);
    await save({ ...s, path: "d2d4 d7d5", pinned: false, reviews: [] });
    expect((await load()).studies).toHaveLength(2);
    expect(await core("gamesPgn", "tester", {})).toEqual(original);
    await core("createProfile", "Other");
    expect(await core("reviewInbox", "other", {})).toEqual([]);
    expect(await core("profileSummary", "other")).toMatchObject({ games: 0, positions: 0, drills: 0 });
    expect(await core("profileSummary", "tester")).toMatchObject({ games: 1, positions: 2, drills: 1 });
    const rows = await core("reviewInbox", "tester", {});
    expect(rows[0]).toMatchObject({ ...s, stale: false });
    await core("deleteStudy", "tester", game.id, s);
    expect((await load()).studies.map((r) => r.path)).toEqual(["d2d4 d7d5"]);
  });

  it("round trips a review with its drill, respects newer edits and accepts older backups", async () => {
    const { core, s, save } = await example();
    await save(s);
    const data = await core("exportUserData", "tester");
    const other = await example();
    const restore = () => other.core("importUserData", "tester", data);
    expect(await restore()).toMatchObject({ studies: 1 });
    await restore();
    expect((await other.load()).studies).toMatchObject([s]);
    await other.save({ ...s, updated: 101, note: "Later" });
    expect(await restore()).toMatchObject({ kept_newer: 1 });
    delete data.studies;
    await restore();
    expect((await other.load()).studies[0].note).toBe("Later");
  });

  it("rejects stale, mismatched, illegal or corrupted records before writing", async () => {
    const { core, s, save, load } = await example();
    await expect(save({ ...s, ply: 1 })).rejects.toThrow();
    await expect(save({ ...s, revision: "f".repeat(64) })).rejects.toThrow();
    expect(() => cleanStudy({ ...s, marks: [{ from: "i4", to: "e2", color: "red" }] })).toThrow();
    const data = await core("exportUserData", "tester");
    data.studies = [s, { ...s, path: "e2e5" }];
    await expect(core("importUserData", "tester", data)).rejects.toThrow();
    expect((await load()).studies).toEqual([]);
  });

  it("exports nested variations with marks, preserving the original main line", async () => {
    const { s, game } = await example();
    game.studies = [s, { ...s, path: "d2d4 d7d5" }];
    const pgn = studyPgn(game);
    const [tree] = parsePgn(pgn);
    expect([...tree.moves.mainline()].map((m) => m.san)).toEqual(game.moves.map((m) => m.san));
    expect(tree.moves.children[1].children.map((m) => m.data.san)).toEqual(["Nf6", "d5"]);
    expect(pgn).toContain("[%cal Gc2c4]");
    expect(pgn).toContain("[%csl Yd4]");
  });

  it("understands algebraic and coordinate moves, including promotions and castling", () => {
    const choices = legalMoves(INITIAL_FEN);
    expect(typedMove(" Nf3 ", choices)).toEqual(typedMove("g1f3", choices));
    expect(() => typedMove("Qh5", choices)).toThrow();
    const fen = "4k3/P7/8/8/8/8/8/4K2R w K - 0 1";
    expect(typedMove("a8=N", legalMoves(fen)).uci).toBe("a7a8n");
    expect(typedMove("0-0", legalMoves(fen)).uci).toBe("e1g1");
    expect(expandLine(fen, "e1h1", true)[0].san).toBe("O-O");
  });
});

describe("live lines", () => {
  it("uses the deepest complete group even when the last iteration only has a new top move", async () => {
    const fake = { send() {}, ask: async () => [
      "info depth 10 multipv 2 score cp 22 nodes 50 pv e2e4",
      "info depth 10 multipv 1 score cp 30 nodes 60 pv d2d4 d7d5",
      "info depth 11 multipv 1 score cp 35 nodes 70 pv e2e4",
      "bestmove e2e4",
    ] };
    const result = await Engine.prototype.searchLines.call(fake, "position startpos", 16, 1, 2);
    expect(result.map((r) => r.pv[0])).toEqual(["d2d4", "e2e4"]);
  });

  it("scores Black replies from White's perspective, caches exact lines and grades another move", async () => {
    let calls = 0;
    const engine = new LiveAnalysis(() => scriptedEngine(() => { calls++; return [70, null]; }));
    const request = { fen: INITIAL_FEN, ucis: ["e2e4"] };
    const progress = [];
    expect((await engine.evaluate(request, (best) => progress.push(best.cp)))[0]).toMatchObject({ cp: -70, text: "-0.70" });
    expect(progress).toEqual([-70]);
    await engine.evaluate(request);
    expect(calls).toBe(1);
    const reply = await engine.evaluate({ ...request, guess: "e7e5" });
    expect(reply.after.cp).toBe(70);
    expect(reply.grade.cpl).toBe(140);
    expect(calls).toBe(2);
    engine.stop();
  });

  it("discards a cancelled search while a new search starts", async () => {
    const engine = new LiveAnalysis(() => scriptedEngine(() => [15, null]));
    const old = engine.evaluate({ fen: INITIAL_FEN, ucis: [] });
    const next = engine.evaluate({ fen: INITIAL_FEN, ucis: ["d2d4"] });
    expect(await old).toBeNull();
    expect((await next)[0].cp).toBe(-15);
    engine.stop();
  });

  it("ends a mate or fivefold repetition without starting a worker", async () => {
    const engine = new LiveAnalysis();
    const run = (ucis) => engine.evaluate({ fen: INITIAL_FEN, ucis });
    expect(await run(["f2f3", "e7e5", "g2g4", "d8h4"])).toMatchObject([{ text: "0-1", moves: [] }]);
    expect(await run(Array(4).fill(["g1f3", "g8f6", "f3g1", "f6g8"]).flat())).toMatchObject([{ text: "½-½" }]);
  });
});

describe("themes in engine moves", () => {
  const names = (...args) => motifs(...args).map((m) => m.name);
  it("identifies both targets of a checking fork, excluding a single attack", () => {
    expect(names("r3k3/8/8/3N4/8/8/8/4K3 w - -", "d5c7")).toEqual(["Check", "Fork"]);
    expect(names("4k3/8/8/3N4/8/8/8/4K3 w - -", "d5c7")).toEqual(["Check"]);
  });
  it("checks the ray to the king for a pin", () => {
    expect(names("4k3/8/2n5/8/8/8/8/4KB2 w - -", "f1b5")).toContain("Pin");
    expect(names("4k3/3p4/2n5/8/8/8/8/4KB2 w - -", "f1b5")).not.toContain("Pin");
  });
  it("detects a back-rank mate, en passant and a discovered attack", () => {
    expect(names("6k1/5ppp/8/8/8/8/8/R3K3 w - -", "a1a8")).toContain("Back-rank mate");
    expect(names("4k3/8/8/3pP3/8/8/8/4K3 w - d6", "e5d6")).toContain("Capture");
    expect(names("r3k3/8/8/8/8/8/N7/R3K3 w - -", "a2b4")).toContain("Discovered attack");
    expect(names(INITIAL_FEN, "e2e6")).toEqual([]);
  });
});

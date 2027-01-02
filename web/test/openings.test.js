// The Openings tab: the tree of moves, traps and weaknesses.
import { readFileSync } from "node:fs";
import { INITIAL_FEN } from "chessops/fen";
import { describe, expect, test } from "vitest";
import { readBoards, replay } from "../src/core/pgn.js";
import { positionKey } from "../src/core/position.js";
import { gradeGame } from "../src/core/quality.js";
import { chesscomRecord, setUp } from "./helpers.js";

/**
 * An archive with these games, a day apart, the first one oldest: {moves, result,
 * color, rating of the opponent, cps}. With cps the game is analyzed: White's
 * evaluation after each ply, starting with the initial position, the last one repeating.
 */
async function archiveOf(games) {
  const app = await setUp();
  const pgns = games.map(({ moves, result = "1-0", color = "white", rating = 1600, headers = "" }, i) => {
    const { pgn } = chesscomRecord(i + 1, new Date(Date.UTC(2026, 0, 1 + i, 12)).toISOString(),
      { moves, result, ...(color === "white" ? {} : { white: "Rival", black: "Tester" }) });
    const [own, theirs] = color === "white" ? ["WhiteElo", "BlackElo"] : ["BlackElo", "WhiteElo"];
    return headers + pgn.replace(/\[(White|Black)Elo "\d+"\]\n/g, "").replace("[TimeControl", `[${own} "1500"]\n${rating ? `[${theirs} "${rating}"]\n` : ""}[TimeControl`);
  });
  await app.imported("importPgn", "Tester", new Blob([pgns.join("\n\n")]));
  const stored = (await app.service.archive.games("tester")).toSorted((a, b) => a.sort_time - b.sort_time);
  expect(stored).toHaveLength(games.length);
  for (const [i, { cps, best = "a1a1", line = "Best Line" }] of games.entries()) {
    if (!cps) continue;
    const { boards, ucis } = readBoards(pgns[i]);
    const scores = boards.map((_, ply) => ({ cp: cps[Math.min(ply, cps.length - 1)], mate: null, best, line }));
    await app.service.archive.saveAnalysis("tester", stored[i].id, stored[i].pgn_sha256, { engine: "x", depth: 10, capped: 0, rows: gradeGame(boards, ucis, scores) });
  }
  const tree = (color = "white", fen, params = {}) => app.core("openingTree", "tester", params, color, fen);
  /** The tree after following moves in it, as the page does. */
  const follow = async (sans, color = "white", params = {}) => {
    let found = await tree(color, undefined, params);
    for (const san of sans.split(" ")) {
      const next = found.moves.find((move) => move.san === san);
      if (!next) throw new Error(`${san} isn't among ${found.moves.map((move) => move.san)} of ${sans}`);
      found = await tree(color, next.fen, params);
    }
    return found;
  };
  const report = (color = "white", params = {}) => app.core("openingReport", "tester", params, color);
  return { ...app, ids: stored.map(({ id }) => id), tree, follow, report };
}

const summary = ({ moves }) => moves.map(({ san, games, score }) => [san, games, score]);
const text = (path) => path.map(({ san }) => san).join(" ");

describe("tree", () => {
  test("counts, results, ratings and evaluations of each move", async () => {
    const { tree, follow } = await archiveOf([
      { moves: "1. e4 e5 2. Nf3", result: "1-0", rating: 1500, cps: [20, 40, 30, 35] },
      { moves: "1. e4 e5 2. Nc3", result: "0-1", rating: 1601, cps: [20, 0] },
      { moves: "1. e4 c5", result: "1/2-1/2", rating: null },
      { moves: "1. d4 d5", result: "0-1", rating: 1700 },
      { moves: "1. d4 d5", color: "black", result: "0-1" },
    ]);
    const start = await tree();
    expect(start).toMatchObject({ fen: INITIAL_FEN, own_turn: true, games: 4, win: 25, draw: 25, loss: 50, score: 37.5, analyzed: 2, eval_cp: 20 });
    expect(start.moves).toMatchObject([
      { san: "e4", from: "e2", to: "e4", number: 1, color: "white", games: 3, share: 75, win: 33.3, draw: 33.3, loss: 33.3, score: 50,
        opponent_rating: 1551, analyzed: 2, eval_cp: 20, cpl: 10 }, // cpl of (0 + 20) / 2
      { san: "d4", games: 1, share: 25, score: 0, opponent_rating: 1700, analyzed: 0, eval_cp: null, cpl: null },
    ]);
    const afterE4 = await follow("e4");
    expect(afterE4.own_turn).toBe(false);
    expect(summary(afterE4)).toEqual([["e5", 2, 50], ["c5", 1, 50]]);
    expect(await follow("e4 c5")).toMatchObject({ games: 1, moves: [] }); // the game ends here

    // As Black, a win for Black is the player's win.
    expect(await tree("black")).toMatchObject({ own_turn: false, games: 1, score: 100, moves: [{ san: "d4", score: 100 }] });
  });

  test("transpositions merge", async () => {
    const { follow, list } = await archiveOf([
      { moves: "1. d4 Nf6 2. c4 e6 3. Nf3 Bb4+" }, { moves: "1. c4 Nf6 2. Nf3 e6 3. d4 d5", result: "0-1" },
      { moves: "1. Nf3 e6 2. d4 Nf6 3. c4 Bb4+", result: "1/2-1/2" }, { moves: "1. d4 Nf6 2. c4 g6 3. Nf3 Bg7" },
    ]);
    const orders = await Promise.all(["d4 Nf6 c4 e6 Nf3", "c4 Nf6 Nf3 e6 d4", "Nf3 e6 d4 Nf6 c4"].map((path) => follow(path)));
    for (const found of orders) {
      expect(found.games).toBe(3);
      expect(summary(found)).toEqual([["Bb4+", 2, 75], ["d5", 1, 0]]);
    }
    // "Show these games" uses the position filter, which has to find the same ones.
    expect(await list({ position: orders[0].fen, color: "white" })).toHaveLength(3);
  });

  test("an en passant square only separates positions if it can be used", async () => {
    const { follow } = await archiveOf([{ moves: "1. e4 e6 2. d4" }, { moves: "1. d4 e6 2. e4 d5" }]);
    expect((await follow("e4 e6 d4")).games).toBe(2);
  });

  test("a game that repeats a position counts once", async () => {
    const { tree } = await archiveOf([{ moves: "1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8 5. e4" }, { moves: "1. e4 e5" }]);
    const start = await tree();
    expect(start.games).toBe(2);
    expect(summary(start)).toEqual([["e4", 2, 100], ["Nf3", 1, 100]]); // the first game played both from here
  });

  test("filters and bad input", async () => {
    const { tree } = await archiveOf([{ moves: "1. e4 e5" }, { moves: "1. d4 d5", result: "0-1" }, { moves: "1. e4 c5" }]);
    expect(await tree("white", undefined, { result: "loss" })).toMatchObject({ games: 1, moves: [{ san: "d4" }], judged_by_score: false });
    expect(await tree("white", undefined, { last_games: 1 })).toMatchObject({ games: 1, moves: [{ san: "e4" }] });
    expect(await tree("white", undefined, { color: "black" })).toMatchObject({ games: 3 }); // the perspective decides
    expect(await tree("white", undefined, { opening: "nothing" })).toMatchObject({ games: 0, score: null, moves: [] });
    await expect(tree("green")).rejects.toThrow("white or black");
    await expect(tree("white", "nonsense")).rejects.toThrow("Not a FEN");
  });

  test("castling and Chess960", async () => {
    const headers = '[Variant "Chess960"]\n[SetUp "1"]\n[FEN "bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/BBQNNRKR w HFhf - 0 1"]\n';
    const { follow, service, tree } = await archiveOf([
      { moves: "1. e4 e5 2. Nf3 Nf6 3. Bc4 Bc5 4. O-O O-O" }, { moves: "1. f4 f5 2. Nf3 Nf6 3. g3 g6 4. O-O", headers },
    ]);
    expect((await follow("e4 e5 Nf3 Nf6 Bc4 Bc5")).moves).toMatchObject([{ san: "O-O", from: "e1" }]);
    const other = (await service.archive.games("tester")).find((game) => game.rules === "chess960");
    if (!other) return expect.fail("no Chess960 game");
    const { fens, moves } = replay((await service.archive.gameRecord("tester", other.id)).pgn);
    for (const [ply, { san }] of moves.entries()) expect((await tree("white", fens[ply])).moves.map((move) => move.san)).toContain(san);
  });

  test("agrees with playing through every game, on the reference archive", async () => {
    const reference = JSON.parse(readFileSync(new URL("./coaching.json", import.meta.url)));
    const { service, tree } = await archiveOf([]);
    const at = (wall) => Date.parse(`${wall.replace(" ", "T")}Z`) / 1000;
    await service.archive.storeGames("tester", reference.games.map(({ pgn, end_time, ...game }) => ({
      ...game, pgn: reference.pgns[pgn], end_time: at(end_time), sort_time: at(end_time), start_time: null, own_moves: 0, own_clocks: [], move_count: 0, month: "",
    })), () => "keep");
    await service.archive.indexPositions("tester");

    const expected = { white: new Map(), black: new Map() }; // position -> move -> games
    const played = new Map(Object.entries(reference.pgns).map(([name, pgn]) => [name, replay(pgn)]));
    for (const [id, { pgn, color }] of reference.games.entries()) {
      if (!color) continue;
      const { fens, moves } = played.get(pgn);
      moves.forEach(({ san }, ply) => {
        const key = positionKey(fens[ply]);
        if (!expected[color].has(key)) expected[color].set(key, { fen: fens[ply], moves: new Map() });
        const found = expected[color].get(key).moves;
        found.set(san, (found.get(san) ?? new Set()).add(id));
      });
    }
    let checked = 0;
    for (const color of ["white", "black"]) {
      for (const [i, { fen, moves }] of [...expected[color].values()].entries()) {
        if (i > 40 && i % 23) continue; // the first ones are the busiest
        const found = Object.fromEntries((await tree(color, fen)).moves.map((move) => [move.san, move.games]));
        expect(found, fen).toEqual(Object.fromEntries([...moves].map(([san, ids]) => [san, ids.size])));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(100);
  }, 20_000);
});

describe("traps", () => {
  const LEGAL = "1. e4 e5 2. Nf3 d6 3. Bc4 Bg4 4. Nc3 g6 5. Nxe5"; // 4... g6 loses at ply 8
  const drop = (ply, before, after) => [...Array(ply).fill(before), after];

  test("recurring drops of either side, most frequent first", async () => {
    const { report, ids } = await archiveOf([
      { moves: LEGAL, cps: drop(8, 30, 330) }, { moves: LEGAL, result: "0-1", cps: drop(8, 10, 270) }, { moves: LEGAL }, // not analyzed, but the same mistake
      { moves: "1. f3 e5 2. g4 Qh4#", result: "0-1", cps: drop(3, 0, -900) }, { moves: "1. f3 e5 2. g4 d5", cps: drop(3, 0, -900) },
      { moves: "1. d4 d5 2. Qd3 e5", cps: drop(3, 0, -900) }, // only once
    ]);
    const { traps, total, analyzed, games } = await report();
    expect({ total: total.traps, analyzed, games }).toEqual({ total: 2, analyzed: 5, games: 6 });
    expect(traps).toMatchObject([
      { own: false, games: 3, analyzed: 2, score: 66.7, cpl: 280, ply: 8, game_id: ids[1], opponent: "Rival", best: "Best", root: INITIAL_FEN },
      { own: true, games: 2, analyzed: 2, score: 50, cpl: 900, ply: 3, game_id: ids[4] },
    ]);
    expect(traps.map(({ path }) => text(path))).toEqual(["e4 e5 Nf3 d6 Bc4 Bg4 Nc3 g6", "f3 e5 g4"]);
    expect(traps[0].path.at(-1)).toMatchObject({ number: 4, color: "black", san: "g6" });
    expect((await report("black")).traps).toEqual([]);
    expect((await report("white", { result: "loss" })).total.traps).toBe(0); // one loss each
  });

  test("the threshold is 2.5 pawns, or as much in winning chances", async () => {
    const lost = async (before, after) => {
      const game = { moves: "1. f3 e5 2. g4 d5", cps: drop(3, before, after) };
      return (await (await archiveOf([game, game])).report()).total.traps;
    };
    expect(await lost(0, -249)).toBe(0);
    expect(await lost(0, -250)).toBe(1);
    expect(await lost(120, -120)).toBe(1); // 240 centipawns, but from winning to losing chances
    expect(await lost(700, 460)).toBe(0); // the same loss, still winning
  });

  test("by position, not move order, and only in the first 10 moves", async () => {
    const shuffle = "1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8 5. Nf3 Nf6 6. Ng1 Ng8 7. Nf3 Nf6 8. Ng1 Ng8 9. Nf3 Nf6 10. Ng1 Ng8";
    const early = await archiveOf([
      { moves: "1. e4 e5 2. f4 Nc6 3. Ke2", cps: drop(5, 0, -400) }, { moves: "1. f4 Nc6 2. e4 e5 3. Ke2", cps: drop(5, 0, -400) },
    ]);
    expect((await early.report()).traps).toMatchObject([{ games: 2, ply: 5 }]);
    const late = await archiveOf(Array(2).fill({ moves: `${shuffle} 11. g4 e5`, cps: drop(21, 0, -400) }));
    expect((await late.report()).total.traps).toBe(0);
  });
});

describe("opening weaknesses", () => {
  test("several sound alternatives and ungraded games are harmless", async () => {
    const { report } = await archiveOf(["Nf3", "c3", "Nc3", "Nf3", "c3", "Nc3"].map((move, i) =>
      ({ moves: `1. e4 c5 2. ${move}`, cps: i ? [0] : undefined })));
    expect(await report()).toMatchObject({ weaknesses: [], depth: { standard: 6, checked: 5, affected: 0, median: null } });
  });

  test("one repeated answer qualifies even in wins, only the first mistake counts", async () => {
    const game = { moves: "1. e4 c5 2. c3 Nc6 3. d4", cps: [0, 0, 0, -100, 0, -200] };
    const { report, ids } = await archiveOf([game, game, { ...game, cps: [0, 0, -300, -300] }, { moves: game.moves }]);
    const result = await report();
    expect(result.depth).toEqual({ standard: 4, checked: 3, affected: 2, median: 2 });
    expect(result.weaknesses).toMatchObject([{ kind: "mistake", reached: 3, games: 2, loss: 100,
      game_id: ids[1], ply: 2, responses: [{ san: "c3", games: 2, cpl: 100 }] }]);
    expect(text(result.weaknesses[0].path)).toBe("e4 c5");
  });

  test("groups transpositions as Black and ignores the opponent's mistakes", async () => {
    const as = (moves) => ({ moves, color: "black", cps: [0, -200, -200, -200, 0] });
    const { report } = await archiveOf([as("1. e4 e5 2. Nf3 Nc6"), as("1. Nf3 e5 2. e4 d6")]);
    expect((await report("black")).weaknesses).toMatchObject([{ ply: 3, games: 2,
      responses: [{ san: "Nc6" }, { san: "d6" }] }]);
  });

  test("includes move one and move ten, stops before move eleven", async () => {
    const moves = "1. a3 a6 2. b3 b6 3. c3 c6 4. d3 d6 5. e3 e6 6. f3 f6 7. g3 g6 8. h3 h6 9. a4 a5 10. b4 b5 11. c4";
    const { report } = await archiveOf([1, 1, 19, 19, 21, 21].map((ply) => ({ moves, cps: [...Array(ply).fill(0), -110] })));
    const { weaknesses, depth } = await report();
    expect(depth).toMatchObject({ affected: 4, median: 5.5 });
    expect(weaknesses).toMatchObject([{ ply: 0, path: [], responses: [{ san: "a3" }] }, { ply: 18 }]);
  });

  test("separate score signal excludes its own sample and respects filters and minimums", async () => {
    const { report } = await archiveOf(Array.from({ length: 30 }, (_, i) => ({
      moves: i < 10 ? "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. d3 d6 5. O-O" : "1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Nf3 Be7 5. Bg5",
      result: i < 4 || (i >= 10 && i < 21) ? "1-0" : "0-1",
    })));
    expect((await report()).weaknesses).toMatchObject([{ kind: "score", ply: 8, score: 40, baseline: 55, others: 20, games: 10 }]);
    expect((await report("white", { last_games: 29 })).weaknesses).toEqual([]);
    expect(await report("white", { result: "loss" })).toMatchObject({ judged_by_score: false, weaknesses: [] });
  });
});

test("new analyses and new games are noticed", async () => {
  const { tree, imported, service, ids } = await archiveOf([{ moves: "1. e4 e5" }]);
  expect((await tree()).analyzed).toBe(0);
  const { pgn, pgn_sha256 } = await service.archive.gameRecord("tester", ids[0]);
  const { boards, ucis } = readBoards(pgn);
  const scores = boards.map(() => ({ cp: 15, mate: null, best: "a1a1", line: "a1" }));
  await service.archive.saveAnalysis("tester", ids[0], pgn_sha256, { engine: "x", depth: 9, capped: 0, rows: gradeGame(boards, ucis, scores) });
  expect(await tree()).toMatchObject({ analyzed: 1, eval_cp: 15 });
  await imported("importPgn", "Tester", new Blob([chesscomRecord(9, "2026-03-01T12:00:00Z").pgn]));
  expect((await tree()).games).toBe(2);
});

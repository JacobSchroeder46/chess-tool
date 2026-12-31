import { expect, it } from "vitest";
import { INITIAL_FEN } from "chessops/fen";
import { openingBook } from "../src/core/book.js";
import { expandLine } from "../src/core/studies.js";
import { rankBook, suggest, openingDecision } from "../src/core/advisor.js";
import { replay } from "../src/core/pgn.js";
import { chesscomRecord } from "./helpers.js";

it("offers legal continuations beyond the profile, grouped by next move", () => {
  const book = openingBook(INITIAL_FEN);
  expect(book.total).toBeGreaterThan(3000);
  expect(new Set(book.choices.map((c) => c.moves[0].uci)).size).toBe(book.choices.length);
  const [najdorf] = openingBook(INITIAL_FEN, "najdorf").choices;
  expect(najdorf.moves.map((m) => m.san).join(" ")).toBe("e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6");
  expect(openingBook(najdorf.moves.at(-1).fen).title).toContain("Najdorf");
  expect(openingBook(najdorf.moves[0].fen, "Najdorf").choices[0].moves[0].san).toBe("c5");
});

it("recognizes a transposition and uses the actual clock and move number for continuations", () => {
  const book = (path) => openingBook(expandLine(INITIAL_FEN, path, false).at(-1).fen);
  const a = book("g1f3 d7d5 d2d4"), b = book("d2d4 d7d5 g1f3");
  expect(a.total).toBeGreaterThan(0);
  expect(a.choices.map((c) => c.name)).toEqual(b.choices.map((c) => c.name));
  expect(a.choices[0].moves[0]).toMatchObject({ number: 2, color: "black" });
});

const lineA = "1. d4 Nf6 2. c4 e6 3. Nc3 Bb4";
const lineB = "1. e4 c5 2. Nf3 d6 3. d4 cxd4";
function sample(moves, result = "0-1") {
  return Array.from({ length: 8 }, (_, i) => chesscomRecord(i, undefined, { moves, result }).pgn);
}

it("prefers familiar moves for either color and gives the same advice after swapping all results", () => {
  const rank = (pgns) => rankBook(INITIAL_FEN, pgns.map(replay), "white").candidates;
  expect(rank(sample(lineA))[0].moves[0].san).toBe("d4");
  expect(rank(sample(lineA))).toEqual(rank(sample(lineA, "1-0")));
  expect(rank(sample(lineB))[0].moves[0].san).toBe("e4");
  const afterE4 = expandLine(INITIAL_FEN, "e2e4")[0].fen;
  expect(rankBook(afterE4, sample(lineB).map(replay), "black").candidates[0].moves[0].san).toBe("c5");
  expect(rank(sample(lineA).slice(0, 4)).every((c) => !c.reason && !c.fit)).toBe(true);
});

const archive = {
  find: async () => sample(lineA).map((_, id) => ({ id, rules: "chess", eco: "E20" })),
  pgns: async () => new Map(sample(lineA).entries()),
  lines: async () => new Map(sample(lineA).map((_, i) => [i, { cpl: [null, 0, 0, 150, 0, 5] }])),
};

it("keeps a playable book move above the engine favorite but drops a costly favorite", async () => {
  const recommend = (cost) => suggest(archive, "tester", "white", INITIAL_FEN, {
    evaluate: async ({ ucis }) => [{ best: "e2e4", moves: [{ san: "e4" }], cp: ucis[0] === "d2d4" ? -cost : 0, mate: null }],
  }, () => false);
  const playable = await recommend(20);
  expect(playable.best).toBe("e4");
  expect(playable.picks[0].moves[0].san).toBe("d4");
  const risky = await recommend(300);
  expect(risky.excluded).toContainEqual({ san: "d4", loss: 300 });
  expect(risky.picks.some((c) => c.moves[0].san === "d4")).toBe(false);
});

it("takes an Insights opening to the recurring expensive decision before the move", async () => {
  const decision = await openingDecision(archive, "tester", {}, "E20", "white");
  expect(decision.path.map((m) => m.san)).toEqual(["d4", "Nf6"]);
  expect(decision.context).toContain("c4 in 8 of 8");
});

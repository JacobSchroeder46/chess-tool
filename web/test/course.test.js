// Openings against the ratings, leads and comebacks, and king safety.
import { describe, expect, it } from "vitest";
import { adjustedOpenings, expectedScore, judgeOpening } from "../src/core/adjusted.js";
import { summarizeCourse, summarizeKing } from "../src/core/game-course.js";
import { readBoards } from "../src/core/pgn.js";
import { positionFen } from "../src/core/position.js";
import { gradeGame } from "../src/core/quality.js";
import { openingArchive } from "./helpers.js";

describe("openings against the ratings", () => {
  const games = (eco, n, wins, theirs, color = "white") => Array.from({ length: n }, (_, i) => ({ eco, color, result: i < wins ? "win" : "loss",
    [`${color}_rating`]: 1500, [`${color === "white" ? "black" : "white"}_rating`]: theirs }));
  const report = (list, params = {}) => adjustedOpenings({ find: async () => list }, "tester", params);

  it("expects the Elo share of the points", () => {
    expect(expectedScore(1500, 1500)).toBe(0.5);
    expect(expectedScore(1500, 1900)).toBeCloseTo(0.0909, 4);
  });

  it("separates a low score against strong players from a low score", async () => {
    // 40% against 1700 is more than the ratings suggest, 40% against 1300 far less.
    const { openings } = await report([...games("C44", 50, 20, 1700), ...games("B20", 50, 20, 1300)]);
    expect(openings["C44 white"]).toMatchObject({ games: 50, score: 40, verdict: "above" });
    expect(openings["B20 white"]).toMatchObject({ games: 50, score: 40, verdict: "below" });
    // Measured against the player's usual results, so the differences cancel out.
    expect(openings["C44 white"].diff + openings["B20 white"].diff).toBeCloseTo(0, 5);
  });

  it("leaves small samples, missing ratings and result filters without a verdict", async () => {
    const few = await report([...games("C44", 5, 5, 1500), ...games("B20", 60, 30, 1500), ...games("A00", 3, 3, null)]);
    expect(few.openings["C44 white"].verdict).toBe(null);
    expect(few.openings["A00 white"]).toBeUndefined();
    expect(few.unrated).toBe(3);
    expect(await report(games("C44", 20, 20, 1500), { result: "win" })).toEqual({ openings: {}, unrated: 0, judged: false });
  });

  it("changes a verdict only where the ratings speak against it", () => {
    const poor = { verdict: "avoid", reasons: ["scores only 38%"] }, good = { verdict: "play", reasons: ["scores 60%"] };
    const rated = (diff, verdict = null) => ({ diff, verdict });
    expect(judgeOpening(poor, undefined)).toEqual(poor);
    expect(judgeOpening(poor, rated(3))).toEqual({ verdict: null, reasons: [] });
    expect(judgeOpening(poor, rated(-3))).toEqual(poor);
    expect(judgeOpening(good, rated(-2))).toEqual({ verdict: null, reasons: [] });
    expect(judgeOpening(good, rated(-12, "below"))).toEqual({ verdict: "avoid", reasons: ["scores 12 points below what the ratings suggest"] });
    expect(judgeOpening({ verdict: "avoid", reasons: ["scores only 38%", "opening CPL 80, your average is 40"] }, rated(5))).toEqual({ verdict: "avoid", reasons: ["opening CPL 80, your average is 40"] });
  });
});

const SPANISH = "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Nb8 d4 Nbd7 Nbd2 Bb7";

describe("leads and comebacks", () => {
  it("counts a lead that lasts, finds where it went, and keeps games with half an analysis out", async () => {
    const flat = (n, cp) => Array(n).fill(cp);
    const { core } = await openingArchive([
      { moves: SPANISH, cps: [0, 0, 0, 0, 250, 250, 240, 20], result: "0-1" }, // ahead until 4. Ba4
      { moves: SPANISH, cps: [0, 0, 0, 300, 0], result: "0-1" }, // one position only: a missed chance, not a lead
      { moves: SPANISH, cps: [0, 0, 0, 600, 600], result: "1-0" },
      { moves: SPANISH, cps: [0, 0, -300, -300, -700, -700, 0], result: "1-0" }, // a comeback
      { moves: SPANISH, cps: [...flat(5, 0), ...flat(20, -400)], result: "0-1" },
      { moves: SPANISH, cps: [0, 0, 0, 600, 600], rows: 8, result: "1-0" },
      { moves: SPANISH, result: "1-0" },
    ]);
    const { leads } = await core("courseReport", "tester", {});
    expect(leads).toMatchObject({ analyzed: 5, waiting: 2, ahead: { games: 2, win: 50 }, winning: { games: 1, win: 100 }, behind: { games: 2, win: 50 }, losing: { games: 1 }, lost: 1, saved: 1 });
    expect(leads.slips).toEqual({ opening: 1, middlegame: 0, endgame: 0, clock: 0, other: 0 });
    expect(leads.lostExamples).toMatchObject([{ opponent: "Rival", result: "loss", had: 240, ply: 6, number: 4, loss: 220 }]);
    expect(leads.savedExamples).toMatchObject([{ result: "win", worst: -700, ply: 4, number: 3 }]);
  });

  it("sees the lead from the player's side and knows a loss on time", () => {
    const pgn = `[White "A"]\n[Black "Tester"]\n\n${SPANISH.split(" ").map((san, i) => (i % 2 ? san : `${1 + i / 2}. ${san}`)).join(" ")} 1-0`;
    const { boards, ucis } = readBoards(pgn), fens = boards.map(positionFen);
    const rows = gradeGame(boards, ucis, boards.map((_, ply) => ({ cp: ply > 4 ? -300 : 0, mate: null, best: "a1a1", line: "x" })));
    const game = { color: "black", result: "loss", result_detail: "timeout", rules: "chess" };
    expect(summarizeCourse(game, { rows }, { fens }).lead).toEqual({ ahead: { ply: 5, winning: false, slip: null } });
    expect(summarizeCourse(game, null, { fens }).lead).toBe(null);
  });
});

describe("king safety", () => {
  const read = (moves, color, cps = {}) => {
    const { boards, ucis } = readBoards(`[White "A"]\n[Black "B"]\n\n${moves.split(" ").map((san, i) => (i % 2 ? san : `${1 + i / 2}. ${san}`)).join(" ")} *`);
    let cp = 0;
    const rows = gradeGame(boards, ucis, boards.map((_, ply) => ({ cp: cp = cps[ply] ?? cp, mate: null, best: "a1a1", line: "x" })));
    return summarizeKing({ color, rules: "chess" }, { rows }, { fens: boards.map(positionFen) });
  };

  it("finds castling on both sides, and costly pawn moves in front of the king", () => {
    const white = read(SPANISH, "white", { 17: -150 }); // 9. h3
    expect(white).toMatchObject({ castled: { wing: "kingside", ply: 9, move: 5 }, theirs: "kingside", moves: 11, center: { moves: 0 } });
    expect(white.shield).toEqual({ moves: 1, costly: 1, plies: [{ ply: 16, number: 9, loss: 150 }] });
    expect(white.safe).toMatchObject({ moves: 5, costly: 0 });
    expect(read(SPANISH, "black").castled).toEqual({ wing: "kingside", ply: 16, move: 8 });
  });

  it("does not mistake a king walk for castling, and looks at the center only after move ten", () => {
    const shuffle = "e4 e5 Ke2 Ke7 Ke1 Ke8 " + "Nf3 Nc6 Ng1 Nb8 ".repeat(4).trim();
    const king = read(shuffle, "white", { 21: -200 });
    expect(king).toMatchObject({ castled: null, theirs: null, moves: 11 });
    expect(king.center).toEqual({ moves: 1, costly: 1, plies: [{ ply: 20, number: 11, loss: 200 }] });
    const queenside = read("d4 d5 Nc3 Nc6 Bf4 Bf5 Qd2 Qd7 O-O-O O-O-O b3 b6", "white");
    expect(queenside).toMatchObject({ castled: { wing: "queenside", move: 5 }, theirs: "queenside", shield: { moves: 1 } });
  });

  it("compares only games long enough to castle", async () => {
    const { core } = await openingArchive([{ moves: SPANISH }, { moves: SPANISH, result: "0-1" }, { moves: "e4 e5 Nf3 Nc6" }]);
    const { king } = await core("courseReport", "tester", {});
    expect(king).toMatchObject({ games: 2, short: 1, typical: 5, castling: [{ key: "kingside", games: 2, score: 50 }], sides: [{ key: "same", games: 2 }] });
    expect((await core("courseReport", "tester", { result: "win" })).judged).toBe(false);
  });
});

it("reads a long game quickly", () => {
  const moves = SPANISH + " " + "Nf1 Nb6 N1h2 Nbd7 Nf1 Nb6 N1d2 Nbd7 ".repeat(8).trim();
  const { boards, ucis } = readBoards(`[White "A"]\n[Black "B"]\n\n${moves.split(" ").map((san, i) => (i % 2 ? san : `${1 + i / 2}. ${san}`)).join(" ")} *`);
  const rows = gradeGame(boards, ucis, boards.map(() => ({ cp: 30, mate: null, best: "a1a1", line: "x" }))), fens = boards.map(positionFen);
  const started = performance.now();
  for (let i = 0; i < 1000; i++) summarizeCourse({ color: "white", result: "win", rules: "chess" }, { rows }, { fens });
  const ms = performance.now() - started;
  console.log(`1,000 games of ${fens.length} positions: ${Math.round(ms)} ms`);
  expect(ms).toBeLessThan(2000);
});

// Openings → Repertoire health: four answers with their own samples.
import { INITIAL_FEN } from "chessops/fen";
import { expect, test } from "vitest";
import { positionKey } from "../src/core/position.js";
import { repertoireHealth } from "../src/core/repertoire-health.js";
import { openingArchive } from "./helpers.js";

const day = 86_400_000, SAVED = Date.UTC(2025, 0, 1), NOW = Date.UTC(2026, 5, 1);
const CLEAN = [0], costly = (from) => [...Array(from + 1).fill(0), -200];

async function archiveOf(games, rows, color = "white") {
  const app = await openingArchive(games);
  await app.core("importUserData", "tester", { format: "chess-archive-user-data", version: 1,
    games: [], saved_filters: [], puzzle_attempts: [], analyses: [],
    repertoire: rows.map(([path, moves, attempts = [], at = SAVED]) => ({ root: INITIAL_FEN, path, updated: Math.max(at, ...attempts.map((a) => a.at)), attempts,
      choices: moves.split(" ").map((uci) => ({ uci, plan: "" })) })) });
  const { archive } = app.service;
  return { ...app, archive, health: (params = {}) => repertoireHealth(archive, "tester", params, color, NOW) };
}
const tried = (answer, hit, ago) => ({ at: NOW - ago * day, answer, hit });
const PLAN = [["", "e2e4"], ["e2e4 e7e5", "g1f3"]];

test("nothing saved has nothing to report", async () => {
  const { health } = await archiveOf([{ moves: "e4 e5" }], []);
  expect(await health()).toEqual({ plans: 0 });
});

test("a reply is missing only where another reply has an answer, and the end of a line isn't one", async () => {
  const { health, ids } = await archiveOf([
    { moves: "e4 e5 Nf3 Nc6 Bb5" }, // covered, then the line ends
    { moves: "e4 c5 Nf3" }, { moves: "e4 c5 Nc3" }, // no answer to 1...c5
    { moves: "d4 d5 c4" }, // left the plan, so its replies say nothing about coverage
    { moves: "e4 e5" }, // ended on the opponent's move: no reply of ours was due
  ], PLAN);
  const { coverage, depth, used } = await health();
  expect(coverage).toMatchObject({ replies: 3, answered: 1, missing: 2 });
  expect(coverage.examples).toMatchObject([{ count: 2, ply: 2, move: 2, game: { id: ids[2] } }]);
  expect(used).toBe(5);
  // Every end counts toward the depth, but only the real end of a line is offered for extending.
  expect(depth).toMatchObject({ games: 5, ended: 3, median: 2, atGap: 2 });
  expect(depth.examples).toMatchObject([{ count: 1, ply: 4, move: 3 }]);
});

test("as Black an unanswered first move is a missing reply", async () => {
  const { health } = await archiveOf([{ moves: "e4 e5 Nf3", color: "black" }, { moves: "d4 d5 c4", color: "black" }], [["e2e4", "e7e5"]], "black");
  const { coverage } = await health();
  expect(coverage).toMatchObject({ replies: 2, answered: 1 });
  expect(coverage.examples).toMatchObject([{ count: 1, ply: 1, move: 1 }]);
});

test("recall keeps missed, due, new and fresh answers apart, and asks for the most-met first", async () => {
  const { health } = await archiveOf([{ moves: "e4 c5 Nf3 d6" }, { moves: "e4 c5 Nf3 d6" }, { moves: "e4 e6 d4 d5" }], [
    ["", "e2e4", [tried("e2e4", true, 0.5)]], // due tomorrow
    ["e2e4 e7e5", "g1f3", [tried("g1f3", true, 9), tried("f1c4", false, 3)]],
    ["e2e4 e7e6", "d2d4", [tried("d2d4", true, 4)]],
    ["e2e4 c7c6", "d2d4"],
    ["e2e4 c7c5", "g1f3"],
  ]);
  const { recall, focus } = await health();
  expect(recall).toMatchObject({ practiced: 3, recalled: 2, missed: 1, due: 2, fresh: 2, next: NOW + day / 2 });
  expect(recall.examples.map(({ state, met }) => [state, met])).toEqual([["due", 1], ["missed", 0], ["new", 2], ["new", 0]]);
  expect(focus.recall).toEqual(recall.examples.map(({ key }) => key));
});

test("execution looks at three moves after preparation, and waits for their grades", async () => {
  const LINE = "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5";
  const { health, ids } = await archiveOf([
    { moves: LINE, cps: CLEAN },
    { moves: LINE, cps: costly(6) }, // 4. Ba4, the second move after preparation
    { moves: LINE, cps: costly(10) }, // 6. Re1 is the fourth, so too late to count
    { moves: LINE }, // not analyzed
  ], PLAN);
  const { execution, focus } = await health();
  expect(execution).toMatchObject({ games: 3, clean: 2, waiting: 1, reached: 4, outside: 0 });
  expect(execution.examples).toMatchObject([{ count: 1, ply: 6, from: 4, loss: 200, game: { id: ids[1] } }]);
  // Practice starts on the last saved board and plays on from there.
  expect(focus.playOn).toEqual([{ key: expect.stringMatching(/^rnbqkbnr\/pppp1ppp/), from: 4, id: ids[1] }]);
  expect(focus.recall).toHaveLength(2);
});

test("a saved move that usually loses a lot is flagged", async () => {
  const { health } = await archiveOf([{ moves: "e4 e5 Nf3 Nc6", cps: costly(2) }, { moves: "e4 e5 Nf3 d6", cps: costly(2) }, { moves: "e4 e5 Nf3 Nf6", cps: CLEAN }], PLAN);
  const { doubtful } = await health();
  expect(doubtful).toMatchObject([{ count: 2, graded: 3, ply: 2, loss: 200 }]);
});

test("agrees with Depth and execution and with Opening deviations", async () => {
  const { health, core } = await archiveOf([
    { moves: "e4 e5 Nf3 Nc6 Bb5" }, { moves: "e4 e5 Bc4 Nc6" }, { moves: "e4 c5 Nf3 d6" }, { moves: "d4 d5" },
  ], PLAN);
  const { depth, execution } = await health();
  const ended = (await core("openingDepth", "tester", {}, "white", { retrospective: true })).events.find(({ key }) => key === "ended");
  expect([depth.games, depth.ended, depth.median]).toEqual([ended.games, ended.events, ended.median]);
  const report = await core("repertoireReport", "tester", "white", {});
  expect([execution.reached, execution.outside]).toEqual([report.reached, report.outside]);
});

test("a focused session keeps to eight positions", async () => {
  const replies = ["a7a6", "b7b6", "c7c6", "d7d6", "e7e6", "f7f6", "g7g6", "h7h6", "a7a5", "b7b5"];
  const { health } = await archiveOf([{ moves: "e4 a6 d4" }], [["", "e2e4"], ...replies.map((uci) => [`e2e4 ${uci}`, "d2d4"])]);
  const { focus } = await health();
  expect(focus.recall).toHaveLength(8);
  expect(focus.recall[0]).toBe(positionKey(INITIAL_FEN));
});

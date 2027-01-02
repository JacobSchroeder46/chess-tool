// Timed sessions, catching up, surprises, move explanations and progress in later games.
import { expect, it } from "vitest";
import { INITIAL_FEN } from "chessops/fen";
import { moveIdeas } from "../src/core/ideas.js";
import { pace } from "../src/core/daily.js";
import { change } from "../src/core/practice-progress.js";
import { dueAt } from "../src/core/repertoire.js";
import { openingArchive, setUp } from "./helpers.js";

const DAY = 86400000;
const backup = (repertoire, puzzle_attempts = []) => ({ format: "chess-archive-user-data", version: 1,
  games: [], saved_filters: [], analyses: [], puzzle_attempts, repertoire });
const entry = (path, uci, attempts = [], updated = attempts.at(-1)?.at ?? 1e12) => ({ root: INITIAL_FEN, path, updated, attempts, choices: [{ uci, plan: "" }] });
// One reply each to the twenty first moves, so twenty different saved positions.
const FIRST = ["a2a3", "a2a4", "b2b3", "b2b4", "c2c3", "c2c4", "d2d3", "d2d4", "e2e3", "e2e4", "f2f3", "f2f4", "g2g3", "g2g4", "h2h3", "h2h4", "b1a3", "b1c3", "g1f3", "g1h3"];
const overdue = (n, at) => FIRST.slice(0, n).map((move) => entry(move, "g8f6", [{ at, answer: "g8f6", hit: true }]));

it("fits a session to the time that is left and ends it when the time is used", async () => {
  const { core } = await setUp();
  await core("importUserData", "tester", backup(FIRST.map((move) => entry(move, "g8f6"))));
  const size = async (minutes, used) => Object.values((await core("dailyPlan", "tester", { minutes, used })).remaining).reduce((a, b) => a + b, 0);
  expect(pace([])).toBe(40);
  expect(await size(5, 0)).toBe(8);
  expect(await size(5, 4.9 * 60000)).toBe(1);
  expect(await size(15, 0)).toBe(20);
  const ended = await core("dailyPlan", "tester", { minutes: 5, used: 300000 });
  expect(ended).toMatchObject({ goal: null, next: null, remaining: {} });
  const task = await core("beginDaily", "tester", { minutes: 5, used: 0 });
  await core("answerDaily", "tester", task.id, "g8f6", 1000);
  expect(await core("dailyPlan", "tester", { minutes: 5, used: 60000 })).toMatchObject({ done: 1, remaining: { opening: 6 } });
  for (const goal of [{ minutes: 7, used: 0 }, { minutes: 5 }, { minutes: 5, used: -1 }, null]) await expect(core("dailyPlan", "tester", goal)).rejects.toThrow("daily goal");
  expect(pace(Array.from({ length: 6 }, () => ({ time_taken_ms: 10_000 })))).toBe(25);
});

it("takes a backlog in parts and leaves new positions for later", async () => {
  const { core } = await setUp();
  const at = Date.now() - 20 * DAY;
  await core("importUserData", "tester", backup([...overdue(18, at), entry(FIRST[18], "g8f6"), entry(FIRST[19], "g8f6")]));
  expect(await core("dailyPlan", "tester", 5)).toMatchObject({ waiting: 18, catchUp: true, away: 20, remaining: { opening: 5 } });
  // Everything fits: nothing to explain.
  expect(await core("dailyPlan", "tester", 20)).toMatchObject({ waiting: 18, catchUp: false });
  const task = await core("beginDaily", "tester", 5);
  await core("answerDaily", "tester", task.id, "g8f6", 1000);
  expect(await core("dailyPlan", "tester", 5)).toMatchObject({ waiting: 17, catchUp: true, away: 0, done: 1, remaining: { opening: 4 } });
});

it("lets an answer recalled after a long break wait longer", () => {
  const due = (...days) => (dueAt({ attempts: days.map((day) => ({ hit: day > 0, at: Math.abs(day) * DAY })) }) / DAY) - Math.abs(days.at(-1));
  expect(due(1, 2, 5)).toBe(7); // on time, as before
  expect(due(1, 21)).toBe(14);
  expect(due(1, 61)).toBe(30);
  expect(due(1, 61, -62, 63)).toBe(1); // missed, then learned again
});

it("describes moves from the board alone", () => {
  expect(moveIdeas(INITIAL_FEN, "e2e4")).toEqual(["Claims space in the center.", "Opens a way out for the bishop on f1."]);
  const italian = "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3";
  expect(moveIdeas(italian, "g8f6")).toEqual(["Develops the knight.", "Attacks the pawn on e4.", "Covers e4 and d5."]);
  expect(moveIdeas("r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4", "e1g1")[0]).toMatch(/^Castles kingside/);
  expect(moveIdeas("rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2", "b8c6")).toContain("Defends the pawn on e5.");
  expect(moveIdeas(INITIAL_FEN, "e2e5")).toEqual([]);
  expect(moveIdeas("nonsense", "e2e4")).toEqual([]);
});

it("finds replies without an answer, those met in games first", async () => {
  const { core } = await openingArchive([
    { moves: "e4 a5 d4 d6" }, { moves: "e4 a5 Nf3 d6" }, { moves: "e4 c5 Nf3 d6" }, { moves: "e4 e5 Nf3 d6" }, { moves: "d4 d5 c4 e6" },
  ]);
  expect(await core("surprises", "tester", {}, "white")).toEqual([]);
  await core("importUserData", "tester", backup([entry("", "e2e4"), entry("e2e4 c7c5", "g1f3")]));
  const found = await core("surprises", "tester", {}, "white");
  expect(found[0]).toMatchObject({ path: "e2e4 a7a5", san: "a5", games: 2 });
  expect(found[1]).toMatchObject({ path: "e2e4 e7e5", games: 1 });
  expect(found.some(({ path }) => path === "e2e4 c7c5")).toBe(false); // has an answer
  expect(found.find(({ path }) => path === "e2e4 e7e6")).toMatchObject({ games: 0, name: expect.any(String) });
  expect(found.some(({ path }) => path === "e2e4 c7c5 g1f3 d7d6")).toBe(true);
  expect(await core("surprises", "tester", {}, "black")).toEqual([]);
});

it("compares the same positions before and after their first practice", async () => {
  // Games a day apart from 1 January at noon. Practice on 4 January.
  const { core } = await openingArchive([
    { moves: "e4 c5 a3 d6", cps: [0, 0, 0, -150] }, { moves: "e4 c5 a3 d6", cps: [0, 0, 0, -150] }, { moves: "e4 c5 Nf3 d6", cps: [0] },
    { moves: "e4 c5 Nf3 d6", day: 5, cps: [0] }, { moves: "e4 c5 Nf3 e6", day: 6 }, { moves: "d4 d5 c4 e6", day: 7 },
  ]);
  const practiced = Date.UTC(2026, 0, 4);
  await core("importUserData", "tester", backup([entry("e2e4 c7c5", "g1f3", [{ at: practiced, answer: "g1f3", hit: true }]), entry("", "e2e4")]));
  const report = await core("practiceProgress", "tester", {}, undefined);
  expect(report).toMatchObject({ practiced: 1, undated: 0, openings: [{ name: "Sicilian Defense", color: "white", positions: 1, followed: "few",
    before: { decisions: 3, prepared: 1, graded: 3, costly: 2 }, after: { decisions: 2, prepared: 2, graded: 1, costly: 0 } }] });
  expect(report.total.after).toEqual(report.openings[0].after);
  expect(await core("practiceProgress", "tester", {}, "black")).toMatchObject({ practiced: 0, openings: [] });
});

it("only calls a change better or worse when chance is an unlikely reason", () => {
  expect(change(2, 7, 9, 10)).toBe("few");
  expect(change(5, 10, 6, 10)).toBe("unclear");
  expect(change(10, 10, 10, 10)).toBe("unclear");
  expect(change(4, 20, 16, 20)).toBe("better");
  expect(change(16, 20, 4, 20)).toBe("worse");
  expect(change(16, 20, 4, 20, false)).toBe("better");
});

it("accepts a plan written during the drill, and still no other edit, when saving play", async () => {
  const { core } = await setUp();
  const at = { root: INITIAL_FEN, path: "", color: "white", uci: "e2e4" }, edit = (props) => core("editRepertoire", "tester", { ...at, ...props });
  await edit({ kind: "save" });
  const [row] = await core("repertoire", "tester", "white");
  const { result } = await edit({ kind: "answer", updated: row.updated });
  const { saved } = await edit({ kind: "save", plan: "Open lines" });
  const play = { level: "1600", path: "e2e4 c7c5 g1f3 d7d6", grades: [{ best: "g1f3", loss: 0, depth: 13 }] };
  await expect(edit({ kind: "play", updated: result.at, play })).rejects.toThrow("changed");
  await edit({ kind: "play", updated: result.at, saved, play });
  expect((await core("repertoire", "tester", "white"))[0]).toMatchObject({ choices: [{ plan: "Open lines" }], attempts: [{ hit: true, play: { level: "1600" } }] });
});

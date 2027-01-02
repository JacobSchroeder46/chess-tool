import { expect, it } from "vitest";
import { INITIAL_FEN } from "chessops/fen";
import { readBoards } from "../src/core/pgn.js";
import { gradeGame } from "../src/core/quality.js";
import { chesscomRecord, openingArchive, setUp } from "./helpers.js";

// Variations of Qxf7 mate. The same board can be seen in more than one
// archive game. Include both successful moves and misses after training.
async function library() {
  const { core, imported, service: { archive } } = await setUp();
  const games = [
    ["Nc6", "Nc3", "2026-01-01"], ["a6", "Nc3", "2026-01-02"],
    ["b6", "Qxf7#", "2026-01-10"], ["c6", "Nc3", "2026-01-11"], ["Nc6", "Nc3", "2026-01-12"],
  ];
  const files = games.map(([second, fourth, date], i) => chesscomRecord(i + 1, date + "T12:00:00Z", {
    moves: `1. e4 e5 2. Bc4 ${second} 3. Qh5 Nf6 4. ${fourth}`, black: "Rival" + i,
  }).pgn);
  await imported("importPgn", "Tester", new Blob([files.join("\n\n")]));
  const records = await archive.games("tester");
  const keys = [];
  for (const [i, pgn] of files.entries()) {
    const game = records.find((g) => g.black === "Rival" + i);
    const { boards, ucis } = readBoards(pgn);
    const rows = gradeGame(boards, ucis, boards.map((_, ply) => ply === 6
      ? { best: "h5f7", line: "Qxf7#", cp: null, mate: 1 }
      : { best: null, line: null, cp: 0, mate: null } ));
    keys.push(rows[6].position);
    await archive.saveAnalysis("tester", game.id, game.pgn_sha256, { engine: "fixture", depth: 14, capped: 0, rows });
  }
  async function seed(seconds, index = 0) {
    const data = await core("exportUserData", "tester");
    data.puzzle_attempts.push({ position: keys[index], result: "failed", attempted_at: seconds, time_taken_ms: 1200 });
    await core("importUserData", "tester", data);
  }
  return { core, keys, seed, plan: () => core("dailyPlan", "tester", 5), start: () => core("beginDaily", "tester", 5) };
}

it("waits a full day, skips exposed and repeated positions, and never sends a solution before the answer", async () => {
  const { core, keys, seed, plan, start } = await library();
  await seed(Date.now() / 1000 - 86300);
  expect((await plan()).remaining.test).toBeUndefined();
  expect((await plan()).unlock).toBeGreaterThan(Date.now());
  expect((await plan()).remaining.puzzle).toBe(1);
  await seed(Date.now() / 1000 - 86500);
  expect((await plan()).remaining.test).toBe(2);
  await core("markSeen", "tester", keys[1]);
  expect((await plan()).remaining.test).toBe(1);
  const task = await start();
  expect(task.type).toBe("test");
  expect(task.fen.startsWith(keys[3])).toBe(true);
  expect(JSON.stringify(task)).not.toMatch(/h5f7|Qxf7|Mate/);
  await expect(core("answerDaily", "other", task.id, null, 300)).rejects.toThrow();
  expect(await core("answerDaily", "tester", task.id, "h5f7", 1000)).toMatchObject({ correct: true, test: "Mate" });
  await expect(core("answerDaily", "tester", task.id, null, 20)).rejects.toThrow();
  expect((await plan()).remaining.test).toBeUndefined();
  const file = await core("exportUserData", "tester");
  expect(file.puzzle_attempts.at(-1)).toMatchObject({ test: "Mate", result: "solved" });
  const copy = await library();
  await copy.core("importUserData", "tester", file);
  expect(await copy.plan()).toEqual(await plan());
  expect(await copy.core("skillReport", "tester")).toMatchObject([{ theme: "Mate", practice: 2, tests: 1, passed: 1 }]);
});

it("includes good decisions in later games and excludes earlier games and repeats of trained boards", async () => {
  const { core, seed } = await library();
  await seed(Date.UTC(2026, 0, 5) / 1000);
  const [skill] = await core("skillReport", "tester");
  expect(skill).toMatchObject({ theme: "Mate", practice: 1, solved: 0, repeats: 1, good: 1 });
  expect(skill.games.map((g) => [g.opponent, g.ply, g.good]).sort()).toEqual([
    ["Rival2", 6, true], ["Rival3", 6, false],
  ]);
  await core("createProfile", "Other");
  expect(await core("skillReport", "other")).toEqual([]);
  expect(await core("dailyPlan", "other", 10)).toMatchObject({ next: null, done: 0 });
});

it("does not turn an abandoned test back into a fresh one or allow two tabs to grade it", async () => {
  const { core, seed, start, plan, keys } = await library();
  await seed(Date.UTC(2026, 0, 5) / 1000);
  expect((await start()).type).toBe("test");
  expect((await plan()).remaining.test).toBe(1);
  const next = await start();
  const position = keys.find((key) => next.fen.startsWith(key));
  await seed(Date.now() / 1000, keys.indexOf(position));
  await expect(core("answerDaily", "tester", next.id, null, 50)).rejects.toThrow("already been answered");
  expect((await plan()).done).toBe(1);
});

it("gives feedback after Explore without crediting a solve or rescheduling an opening", async () => {
  const { core, plan, start } = await library();
  const puzzle = await start();
  expect(await core("answerDaily", "tester", puzzle.id, "h5f7", 600, true)).toMatchObject({ correct: true });
  expect((await core("exportUserData", "tester")).puzzle_attempts).toHaveLength(0);
  await core("editRepertoire", "tester", { path: "", root: INITIAL_FEN, color: "white", kind: "save", uci: "e2e4", plan: "" });
  const rows = await core("repertoire", "tester", "white");
  const opening = await start();
  expect(opening.type).toBe("opening");
  expect(await core("answerDaily", "tester", opening.id, "e2e4", 800, true)).toMatchObject({ correct: true });
  expect(await core("repertoire", "tester", "white")).toEqual(rows);
  expect((await plan()).done).toBe(0);
});

it("credits one board per local day, records opening recall, and keeps the daily goal across sources", async () => {
  const { core, plan, start, seed } = await library();
  const props = { path: "", root: INITIAL_FEN, color: "white" };
  await core("editRepertoire", "tester", { ...props, kind: "save", uci: "e2e4", plan: "Open the center" });
  const opening = await start();
  expect(opening.type).toBe("opening");
  expect(await core("answerDaily", "tester", opening.id, "e2e4", 800)).toMatchObject({
    correct: true, choices: [{ uci: "e2e4", plan: "Open the center" }],
  });
  const [row] = await core("repertoire", "tester", "white");
  await core("editRepertoire", "tester", { ...props, kind: "answer", updated: row.updated, uci: "e2e4" });
  const midnight = new Date().setHours(0, 0, 0, 0) / 1000;
  await seed(midnight - 1);
  expect((await plan()).done).toBe(1);
  await seed(midnight);
  expect((await plan()).done).toBe(2);
  await expect(core("dailyPlan", "tester", 1)).rejects.toThrow("daily goal");
});

// A first costly move on move 2 after 1. e4 c5, twice, and a repertoire that two of the games reach.
async function openings() {
  const app = await openingArchive([
    { moves: "e4 c5 a3 d6", cps: [0, 0, 0, -130] }, { moves: "e4 c5 h3 d6", cps: [0, 0, 0, -130] },
    { moves: "e4 e5 Nf3 Nc6", cps: [0] }, { moves: "e4 e5 Nf3 d6", cps: [0] }, { moves: "e4 e6 d4 d5", cps: [0] },
  ]);
  const save = (rows) => app.core("importUserData", "tester", { format: "chess-archive-user-data", version: 1,
    games: [], saved_filters: [], puzzle_attempts: [], analyses: [],
    repertoire: rows.map(([path, uci]) => ({ root: INITIAL_FEN, path, updated: 1e12, attempts: [], choices: [{ uci, plan: "" }] })) });
  return { ...app, save, plan: () => app.core("dailyPlan", "tester", 5), start: () => app.core("beginDaily", "tester", 5) };
}

it("brings back a recurring opening mistake, without giving away what was played", async () => {
  const { core, plan, start } = await openings();
  expect((await plan()).remaining).toEqual({ repair: 1 });
  const task = await start();
  expect(task).toMatchObject({ type: "repair", games: 2, reached: 2, line: [{ san: "e4" }, { san: "c5" }] });
  expect(JSON.stringify(task)).not.toMatch(/a2a3|h2h3|"a3"|"h3"/);
  // Closing without an answer keeps it in the plan.
  expect((await plan()).remaining).toEqual({ repair: 1 });
  const again = await start();
  const answer = await core("answerDaily", "tester", again.id, null, 900);
  expect(answer).toMatchObject({ correct: false, opening: { root: INITIAL_FEN, path: [{ san: "e4" }, { san: "c5" }] } });
  // Counted once today, and kept in the backup like any other attempt.
  expect(await plan()).toMatchObject({ done: 1, remaining: {} });
  expect((await core("exportUserData", "tester")).puzzle_attempts).toMatchObject([{ result: "revealed" }]);
});

it("leaves a board with a saved answer to opening recall", async () => {
  const { save, plan } = await openings();
  await save([["e2e4 c7c5", "g1f3"]]);
  expect((await plan()).remaining).toEqual({ opening: 1 });
});

it("asks for the saved positions that games reach most first", async () => {
  const { save, start } = await openings();
  await save([["e2e4 c7c6", "d2d4"], ["e2e4 e7e6", "d2d4"], ["e2e4 e7e5", "g1f3"], ["e2e4 c7c5", "g1f3"]]);
  const task = await start();
  expect(task.type).toBe("opening");
  expect(task.line.at(-1).san).toMatch(/^(e5|c5)$/); // two games each
});

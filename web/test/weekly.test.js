import { expect, it } from "vitest";
import { INITIAL_FEN } from "chessops/fen";
import { assess, comparePeriods, periods, weeklyReport } from "../src/core/weekly.js";
import { gradeGame } from "../src/core/quality.js";
import { readBoards } from "../src/core/pgn.js";
import { chesscomRecord, setUp } from "./helpers.js";

it("uses adjacent local dates across a year boundary, leap day and daylight saving changes", () => {
  for (const days of [7, 30]) {
    for (const month of [0, 2, 10]) {
      const now = new Date(2024, month, 12, 23).getTime();
      const dates = periods(days, 0, now);
      expect(dates.length).toBe(2 * days + 1);
      expect(dates.at(-1)).toBe(new Date(2024, month, 13).getTime());
      expect(dates[0]).toBe(new Date(2024, month, 13 - days * 2).getTime());
      expect(periods(days, 1, now).slice(days)).toEqual(dates.slice(0, days + 1));
      for (const timestamp of dates) expect(new Date(timestamp).getHours()).toBe(0);
    }
  }
  expect(() => periods(0, 1, Date.now())).toThrow("Invalid");
  expect(() => periods(7, -1, Date.now())).toThrow("Invalid");
});

it("counts first decisions independently across categories and days without mixing the two periods", () => {
  const dates = periods(7, 0, new Date(2026, 4, 5).getTime());
  const entry = (i, source, good) => ({ key: "same", at: dates[i], source, theme: "Fork", good });
  const events = [entry(8, "practice", true), entry(7, "practice", false), entry(9, "practice", true),
    entry(0, "practice", true), entry(7, "recall", true), entry(7, "tests", true),
    entry(8, "reviews", false), entry(14, "games", true)];
  const { current, previous } = comparePeriods(dates, [], events);
  expect(current.active).toBe(3);
  expect(current.activity.map((a) => a.count)).toEqual([1, 1, 1, 0, 0, 0, 0]);
  expect(current.reviews).toBe(1);
  expect(current.scores).toEqual({ practice: { hits: 0, n: 1 }, recall: { hits: 1, n: 1 },
    tests: { hits: 1, n: 1 }, games: { hits: 0, n: 0 } });
  expect(previous.scores.practice).toEqual({ hits: 1, n: 1 });
});

it("keeps trends conservative with uneven samples and ranks persistent and returning problems", () => {
  const score = (hits, n = 10) => ({ hits, n });
  expect(assess(score(0, 4), score(10)).advice).toBe("Small sample");
  expect(assess(score(9), score(0, 4))).toMatchObject({ advice: "Maintain", change: null });
  expect(assess(score(8), score(5))).toMatchObject({ advice: "Improving", change: 30 });
  expect(assess(score(5), score(6)).advice).toBe("Repeated difficulty");
  expect(assess(score(5), score(9))).toMatchObject({ advice: "Revisit", change: -40 });
  const dates = periods(7, 0, Date.now());
  const events = [];
  for (let i = 0; i < 10; i++) {
    for (const [theme, hits, prior] of [["Fork", 9, 5], ["Mate", 4, 9], ["Pin", 5, 5]]) {
      const obj = { source: "games", key: theme + i, theme, gameId: i + 1, loss: i * 50 };
      events.push({ ...obj, good: i < hits, at: dates[9] }, { ...obj, good: i < prior, at: dates[2] });
    }
  }
  const report = comparePeriods(dates, [], events);
  expect(report.skills.map((s) => s.advice)).toEqual(["Revisit", "Repeated difficulty", "Improving"]);
  expect(report.tasks.map((e) => e.key)).toEqual(["Mate9", "Pin9", "Fork9"]);
});

it("replays a game miss without recording a solve, and excludes trained boards and games without analysis from scores", async () => {
  const { core, imported, service: { archive } } = await setUp();
  const files = ["Nc6", "b6", "a6", "c6"].map((second, i) => chesscomRecord(i + 1, "2026-01-11T12:00:00Z",
    { moves: `1. e4 e5 2. Bc4 ${second} 3. Qh5 Nf6 4. ${i === 1 ? "Qxf7#" : "Nc3"}`, black: "Rival" + i }).pgn);
  await imported("importPgn", "Tester", new Blob([files.join("\n\n")]));
  const games = await archive.games("tester");
  const backup = await core("exportUserData", "tester");
  for (let i = 0; i < 3; i++) {
    const game = games.find((g) => g.black === "Rival" + i);
    const { boards, ucis } = readBoards(files[i]);
    const rows = gradeGame(boards, ucis, boards.map((_, ply) => ply === 6
      ? { best: "h5f7", line: "Qxf7#", cp: null, mate: 1 } : { best: null, line: null, cp: 0, mate: null }));
    await archive.saveAnalysis("tester", game.id, game.pgn_sha256, { engine: "fixture", depth: 13, capped: 0, rows });
    if (!i) backup.puzzle_attempts.push({ position: rows[6].position, attempted_at: Date.UTC(2026, 0, 3) / 1000, result: "failed" });
  }
  await core("importUserData", "tester", backup);
  const report = await weeklyReport(archive, "tester", 7, 0, new Date(2026, 0, 13).getTime());
  expect(report.current).toMatchObject({ games: 4, analyzed: 3, later: { hits: 1, n: 2 } });
  expect(report.previous.scores.practice).toEqual({ hits: 0, n: 1 });
  expect(report.tasks).toMatchObject([{ opponent: "Rival2", ply: 6 }]);
  const task = await core("beginDaily", "tester", 10, report.tasks[0]);
  expect(JSON.stringify(task)).not.toContain("Qxf7");
  const answer = await core("answerDaily", "tester", task.id, "h5f7", 300);
  expect(answer).toMatchObject({ correct: true, best: "Qxf7#" });
  expect(answer.state).toBeUndefined();
  expect((await core("exportUserData", "tester")).puzzle_attempts).toHaveLength(1);
  await core("createProfile", "Other");
  await expect(core("beginDaily", "other", 10, report.tasks[0])).rejects.toThrow("archive");
  await expect(core("beginDaily", "tester", 10, { ...report.tasks[0], revision: "changed" })).rejects.toThrow("changed");
});

it("rehearses a missed opening against current saved choices without changing the schedule", async () => {
  const { core } = await setUp();
  const edit = (action) => core("editRepertoire", "tester", { root: INITIAL_FEN, path: "", color: "white", ...action });
  const row = async () => (await core("repertoire", "tester", "white"))[0];
  await edit({ kind: "save", uci: "e2e4" });
  await edit({ kind: "answer", uci: null, updated: (await row()).updated });
  const before = await row();
  const report = await core("weeklyReport", "tester", 7, 0);
  expect(report.current.scores.recall).toEqual({ hits: 0, n: 1 });
  const task = await core("beginDaily", "tester", 10, report.tasks[0]);
  expect(await core("answerDaily", "tester", task.id, "e2e4", 200)).toMatchObject({ correct: true });
  expect(await row()).toEqual(before);
  await edit({ kind: "save", uci: "d2d4" });
  await expect(core("beginDaily", "tester", 10, report.tasks[0])).rejects.toThrow("changed");
});

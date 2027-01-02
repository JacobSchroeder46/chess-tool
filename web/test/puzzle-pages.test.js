import { describe, expect, test, vi } from "vitest";
import { readBoards } from "../src/core/pgn.js";
import { gradeGame } from "../src/core/quality.js";
import { puzzleLesson } from "../src/core/lesson.js";
import { personalLevels } from "../src/core/training.js";
import { chesscomRecord, setUp } from "./helpers.js";

// A different pair of pawn pushes gives each exercise a distinct position.
// The scripted evaluation makes White's Nf3 a blunder unless "quiet" is set.
async function library(size, { pairs = false, missing = 0, excluded = 0, quiet = 0 } = {}) {
  const app = await setUp();
  const { archive } = app.service;
  const files = Array.from({ length: size + missing + excluded }, (_, i) => {
    const j = pairs ? Math.floor(i / 2) : i;
    const first = ["a3", "a4", "b3", "b4", "c3"][j % 5];
    const reply = "abcdefgh"[Math.floor(j / 10)] + (j % 10 < 5 ? "6" : "5");
    const { pgn } = chesscomRecord(i + 1, undefined, { moves: `1. ${first} ${reply} 2. Nf3`, black: `Rival${i}` });
    return i < size + missing ? pgn : '[Variant "Atomic"]' + "\n" + pgn;
  });
  if (files.length) await app.imported("importPgn", "Tester", new Blob([files.join("\n")]));
  const games = await archive.games("tester");
  async function analyze(i) {
    const game = games[i];
    const { boards, ucis } = readBoards(files[i]);
    const rows = gradeGame(boards, ucis, boards.map((_, ply) => ({
      cp: ply === 3 && i >= quiet ? -600 : 0, mate: null, best: ply === 2 ? "d2d4" : null, line: ply === 2 ? "d4" : null,
    })));
    await archive.saveAnalysis("tester", game.id, game.pgn_sha256, { engine: "fixture", depth: 10, capped: 0, rows });
  }
  for (let i = 0; i < size; i++) await analyze(i);
  return { ...app, analyze, selection: (status = "all", filters = {}) => app.core("puzzleSelection", "tester", filters, status) };
}

describe("personal puzzle training", () => {
  test("memberships survive repeated games, share progress and stay within a profile", async () => {
    const { core, selection } = await library(6, { pairs: true });
    const edit = (change) => core("editTraining", "tester", change);
    const [a, b] = (await selection()).order;
    const { id, size } = await edit({ action: "create", name: "Warmup", positions: [a.position, a.position] });
    expect(size).toBe(1);
    const read = (level = "", theme = "") => core("puzzleSelection", "tester", {}, "all", theme, { set: id, level });
    expect((await read("New")).order).toEqual([a]);
    await expect(edit({ action: "create", name: "warmUP", positions: [] })).rejects.toThrow("already exists");
    await core("createProfile", "Other");
    expect((await core("puzzleLabels", "other", a.position)).sets).toEqual([]);
    await expect(core("editTraining", "other", { action: "delete", id })).rejects.toThrow("no longer");
    await edit({ action: "add", id, positions: [a.position, b.position] });
    await edit({ action: "rename", id, name: "Defense" });
    await core("checkPuzzle", "tester", { gameId: a.game_id, ply: a.ply, guess: "d2d4", timeTaken: 100 });
    expect(await read("Medium")).toMatchObject({ sets: [{ name: "Defense", size: 2 }], counts: { all: 1, solved: 1 } });
    await edit({ action: "label", id: a.position, difficulty: "Hard", themes: ["Center", "Center"] });
    expect(await read("Hard", "Center")).toMatchObject({ counts: { all: 1 }, themes: { Center: 1 } });
    expect((await read("", "Quiet move")).order).toEqual([b]);
    await edit({ action: "label", id: a.position, difficulty: "", themes: [] });
    expect((await read("Medium", "Quiet move")).order).toHaveLength(1);
    await edit({ action: "remove", id, positions: [a.position] });
    expect((await read()).order).toEqual([b]);
    await edit({ action: "delete", id });
    expect(await selection()).toMatchObject({ sets: [], counts: { all: 3, solved: 1 }, progress: { attempts: 1 } });
  });

  test("difficulty tracks consecutive solves separately for each position", () => {
    const level = (...results) => personalLevels(results.map((result) => ({ position: "a", result }))).get("a");
    expect(level("solved", "solved")).toBe("Easy");
    expect(level("solved", "solved", "revealed")).toBe("Hard");
    expect(level("failed", "solved")).toBe("Medium");
    expect(personalLevels([{ position: "a", result: "solved" }, { position: "b", result: "failed" },
      { position: "a", result: "solved" }])).toEqual(new Map([["a", "Easy"], ["b", "Hard"]]));
  });

  test("backup validates entries before merging, restores sets and labels, and retains newer edits", async () => {
    const { core, selection } = await library(1);
    const [{ position }] = (await selection()).order;
    const { id } = await core("editTraining", "tester", { action: "create", name: "My set", positions: [position] });
    await core("editTraining", "tester", { action: "label", id: position, themes: ["Plan"], difficulty: "Easy" });
    const data = await core("exportUserData", "tester");
    const { core: restore } = await library(1);
    const read = () => restore("puzzleSelection", "tester", {}, "all", "Plan", { set: id });
    for (const bad of [{ positions: ["bad fen"] }, { id: "invalid" }, { name: " " }]) {
      const set = data.training.find((r) => r.kind === "set");
      await expect(restore("importUserData", "tester", { ...data, training: [...data.training, { ...set, ...bad }] }))
        .rejects.toThrow("Invalid puzzle");
    }
    expect((await read()).sets).toEqual([]);
    await restore("importUserData", "tester", { ...data, training: undefined });
    expect(await restore("importUserData", "tester", data)).toMatchObject({ sets: 1, labels: 1 });
    expect(await read()).toMatchObject({ levels: { Easy: 1 }, sets: [{ size: 1 }] });
    await restore("editTraining", "tester", { action: "rename", id, name: "Newer" });
    await restore("importUserData", "tester", data);
    expect((await read()).sets[0].name).toBe("Newer");
  });

  test("a piece hint and saved comparisons validate the source and leave attempts alone", async () => {
    const { core, selection } = await library(1);
    const [{ game_id: gameId, position, ply }] = (await selection()).order;
    const puzzle = { gameId, position, ply, guess: "e2e4" };
    expect(await core("puzzleHint", "tester", puzzle)).toBe("Look at the pawn on d2.");
    const lesson = await core("puzzleLesson", "tester", puzzle);
    expect(lesson.branches.map((b) => [b.steps[0].san, b.text, b.depth])).toEqual([
      ["d4", "+0.00", 10], ["Nf3", "-6.00", 10], ["e4", null, null],
    ]);
    await expect(core("puzzleLesson", "tester", { ...puzzle, position: "stale" })).rejects.toThrow("Refresh");
    await expect(core("puzzleHint", "tester", { ...puzzle, ply: 2 })).rejects.toThrow("Refresh");
    expect((await selection()).progress.attempts).toBe(0);
  });

  test("a black mating move ends the line and the defensive reply is shown on the game branch", async () => {
    const { core, imported, service: { archive } } = await setUp();
    const { pgn } = chesscomRecord(1, undefined, { moves: "1. f3 e5 2. g4 Nc6", white: "Rival", black: "Tester" });
    await imported("importPgn", "Tester", new Blob([pgn]));
    const [game] = await archive.games("tester");
    const { boards, ucis } = readBoards(pgn);
    const rows = gradeGame(boards, ucis, boards.map((_, ply) => ply === 3
      ? { cp: null, mate: -1, best: "d8h4", line: "Qh4# e4" }
      : { cp: 0, mate: null, best: "e2e4", line: "e4" }));
    await archive.saveAnalysis("tester", game.id, game.pgn_sha256, { engine: "fixture", depth: 10, capped: 0, rows });
    const puzzle = { gameId: game.id, ply: 4, position: rows[3].position };
    const { branches } = await core("puzzleLesson", "tester", puzzle);
    expect(branches[0].steps).toHaveLength(1);
    expect(branches[0].steps[0]).toMatchObject({ color: "black", san: "Qh4#", tags: [{ name: "Mate" }] });
    expect(branches[1].steps.map((m) => m.san)).toEqual(["Nc6", "e4"]);
  });

  test("recheck compares changed best, game and guess using full history, keeping the old solution", async () => {
    const { service, selection } = await library(1);
    const [{ game_id: gameId, position, ply }] = (await selection()).order;
    const engine = { evaluate: vi.fn(async ({ ucis }) => ucis.length === 2
      ? [{ best: "e2e4", line: "e4 d5 exd5", cp: 80, mate: null, depth: 20 }]
      : [{ best: "d7d5", line: "d5", cp: ucis.at(-1) === "d2d4" ? 70 : -300, mate: null, depth: 18 }]) };
    const lesson = await puzzleLesson(service.archive, "tester", { gameId, position, ply, guess: "b1c3" }, engine);
    expect(engine.evaluate.mock.calls[0][0]).toMatchObject({ ucis: ["a2a3", "a7a6"], depth: 20 });
    expect(lesson.changed).toBe(true);
    expect(lesson.branches.map((b) => b.good)).toEqual([true, false, false, true]);
    expect(lesson.branches[0].steps.at(-1)).toMatchObject({ san: "exd5", material: 1, tags: [{ name: "Capture" }] });
    expect(lesson.branches[1].steps[1].san).toBe("d5");
    expect(lesson.branches[3]).toMatchObject({ name: "Best before", depth: 18 });
    expect((await selection()).progress.attempts).toBe(0);
  });
});

describe("paged puzzle selection", () => {
  test("coverage, occurrences, repeated positions, due and profile totals have distinct denominators", async () => {
    const { core, selection } = await library(8, { pairs: true, quiet: 4, missing: 50, excluded: 2 });
    expect(await core("analysisCoverage", "tester", {})).toEqual({ games: 60, analyzed: 8, waiting: 50, shallower: 0, max: 500 });
    const { order, occurrences } = await selection();
    expect([occurrences, order.length]).toEqual([4, 2]);
    const solved = await core("checkPuzzle", "tester", { gameId: order[0].game_id, ply: 3, guess: "d2d4", timeTaken: 900 });
    const due = await selection("due");
    expect(due.counts).toEqual({ all: 2, due: 1, solved: 1, failed: 0 });
    expect(due.order).toEqual(order.slice(1));
    expect(due.next_review).toBe(solved.state.due_at);
    const empty = await selection("all", { color: "black" });
    expect(empty).toMatchObject({ occurrences: 0, order: [], next_review: null, progress: { attempts: 1 } });
  });

  test.each([0, 30, 31, 61])("%i positions are all reachable with no skipped or repeated page boundaries", async (size) => {
    const { core, selection, service } = await library(size);
    const reads = vi.spyOn(service.archive, "pgns");
    const { order } = await selection("due");
    expect(order).toHaveLength(size);
    expect(reads).not.toHaveBeenCalled();
    expect(JSON.stringify(order)).not.toContain("d2d4");
    const ids = [];
    for (let start = 0; start < size; start += 30) {
      const page = await core("puzzlePage", "tester", order.slice(start, start + 30));
      expect(page).toHaveLength(Math.min(size - start, 30));
      ids.push(...page.map((p) => p.game_id));
    }
    expect(ids).toEqual(order.map((p) => p.game_id));
    expect(new Set(ids).size).toBe(size);
    expect(reads).toHaveBeenCalledTimes(Math.ceil(size / 30));
  });

  test("a solved first page and a newly analyzed game cannot move the next puzzle in a saved order", async () => {
    const { core, selection, analyze } = await library(31, { missing: 1 });
    const { order } = await selection("due");
    await core("checkPuzzle", "tester", { gameId: order[0].game_id, ply: 3, guess: "d2d4", timeTaken: 300 });
    await analyze(31);
    const updated = await selection("due");
    expect(updated.order).toHaveLength(31);
    expect(updated.order[0].game_id).not.toBe(order[0].game_id);
    expect(await core("puzzlePage", "tester", order.slice(30))).toMatchObject([{ game_id: order[30].game_id }]);
  });

  test("a stale position or a different profile cannot silently replace an exercise", async () => {
    const { core, selection } = await library(2);
    const { order } = await selection();
    await core("createProfile", "Other");
    await expect(core("puzzlePage", "other", order)).rejects.toThrow("Refresh");
    await expect(core("puzzlePage", "tester", [{ ...order[0], position: order[1].position }])).rejects.toThrow("Refresh");
    await expect(core("checkPuzzle", "tester", { gameId: order[0].game_id, ply: 3, guess: null, timeTaken: 1,
      expectedPosition: order[1].position })).rejects.toThrow("Refresh");
    expect((await selection()).progress.attempts).toBe(0);
  });
});

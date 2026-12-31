import { describe, expect, test, vi } from "vitest";
import { readBoards } from "../src/core/pgn.js";
import { gradeGame } from "../src/core/quality.js";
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

describe("paged puzzle selection", () => {
  test("coverage, occurrences, repeated positions, due and profile totals have distinct denominators", async () => {
    const { core, selection } = await library(8, { pairs: true, quiet: 4, missing: 50, excluded: 2 });
    expect(await core("analysisCoverage", "tester", {})).toEqual({ games: 60, analyzed: 8, waiting: 50, max: 500 });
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

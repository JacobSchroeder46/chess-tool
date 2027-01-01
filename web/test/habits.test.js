import { describe, expect, test } from "vitest";
import { readBoards } from "../src/core/pgn.js";
import { gradeGame } from "../src/core/quality.js";
import { chesscomRecord, setUp } from "./helpers.js";

describe("habitsReport heatmap, session fatigue and break rules", () => {
  test("builds 7x6 local heatmap, per-control fatigue curves, finer streaks and break-rule comparisons", async () => {
    const { core, service } = await setUp();

    // 7 blitz games in one tight session (5 min apart): L, L, L, W, L, W, W -> tests 0, 1, 2, 3+ streaks & Game 1..7+
    // Plus 2 rapid games in a separate session (2 hours later) -> tests consistent time-control fatigue!
    // Plus 1 daily game -> excluded from sessions & heatmap!
    const base = Date.parse("2026-03-10T18:00:00Z"); // single local day/hour block
    const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
    const moves = "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6";
    const blitzResults = ["0-1", "0-1", "0-1", "1-0", "0-1", "1-0", "1-0"];

    const records = blitzResults.map((res, i) => chesscomRecord(10 + i, iso(base + i * 5 * 60_000), {
      moves,
      result: res,
      time_class: "blitz",
      time_control: "180",
      white: "Tester",
      black: `Opp${i}`,
    }));
    // 2 rapid games 3 hours later
    records.push(
      chesscomRecord(30, iso(base + 180 * 60_000), {
        moves, result: "1-0", time_class: "rapid", time_control: "600",
        white: "Tester", black: "Rapid1",
      }),
      chesscomRecord(31, iso(base + 185 * 60_000), {
        moves, result: "0-1", time_class: "rapid", time_control: "600",
        white: "Tester", black: "Rapid2",
      }),
      chesscomRecord(40, iso(base + 240 * 60_000), {
        moves, result: "1-0", time_class: "daily", time_control: "1/86400",
        white: "Tester", black: "DailyOpp",
      }),
    );

    await service.archive.storeMonth("tester", "Tester", "2026-03", records, { sha256: "h1", game_count: records.length, checked_at: "2026-03-10" });
    await service.archive.indexPositions("tester");

    // Analyze blitz game #1 (Game 1 of session, 0 prior losses) and blitz game #4 (Game 4, 3 prior losses)
    const games = await service.archive.games("tester");
    const byUrl = (n) => games.find((g) => g.url?.endsWith(`/${n}`));
    const analyze = async (game, whiteLossCp) => {
      const pgn = (await service.archive.get("pgns", game.id)).pgn;
      const { boards, ucis } = readBoards(pgn);
      const scores = boards.map((_, ply) => {
        if (ply === 0) return { cp: 50, mate: null, best: "d2d4", line: "d4" };
        if (ply === 1) return { cp: 50 - whiteLossCp, mate: null, best: ucis[ply] ?? null, line: "e5" };
        return { cp: 0, mate: null, best: ucis[ply] ?? null, line: "Nf3" };
      });
      await service.archive.saveAnalysis("tester", game.id, game.pgn_sha256, {
        engine: "TestEngine", depth: 12, capped: 0, rows: gradeGame(boards, ucis, scores),
      });
    };
    await analyze(byUrl(10), 30);  // Game 1: 10 CPL average (30 / 3 own moves)
    await analyze(byUrl(13), 240); // Game 4 (after 3 losses): 80 CPL average + blunder

    const report = await core("habitsReport", "tester", {}, 20);
    expect(report.coverage.liveGames).toBe(9);
    expect(report.coverage.analyzedGames).toBe(2);
    expect(report.coverage.dailyExcluded).toBe(1);
    expect(report.heatmap.cells).toHaveLength(7);
    expect(report.heatmap.cells[0]).toHaveLength(6);

    // Total games across all heatmap cells equals 9 live games
    const heatTotal = report.heatmap.cells.flat().reduce((s, c) => s + c.games, 0);
    expect(heatTotal).toBe(9);
    const heatAnalyzed = report.heatmap.cells.flat().reduce((s, c) => s + c.analyzed, 0);
    expect(heatAnalyzed).toBe(2);

    // Per-control fatigue curves separate blitz (7 games -> Game 1..Game 7+) and rapid (2 games -> Game 1..2)
    expect(report.timeClasses.map((t) => t.name)).toEqual(["blitz", "rapid"]);
    expect(report.fatigueByControl.blitz.rows.map((r) => r.games)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(report.fatigueByControl.blitz.rows[0].analyzed).toBe(1);
    expect(report.fatigueByControl.blitz.rows[0].cpl).toBe(10);
    expect(report.fatigueByControl.blitz.rows[3].analyzed).toBe(1);
    expect(report.fatigueByControl.blitz.rows[3].cpl).toBe(80);
    expect(report.fatigueByControl.rapid.rows.map((r) => r.games)).toEqual([1, 1, 0, 0, 0, 0, 0]);

    // Finer streaks in blitz + rapid sessions:
    // Blitz: G1(0L)->L, G2(1L)->L, G3(2L)->L, G4(3L)->W, G5(0L)->L, G6(1L)->W, G7(0L)->W
    // Rapid: G1(0L)->W, G2(0L)->L
    // Counts: 0L=5, 1L=2, 2L=1, 3L=1, 4+L=0
    expect(report.streaks.map((s) => s.games)).toEqual([5, 2, 1, 1, 0]);

    // Break rule after 2+ losses: G3 (loss) and G4 (win) -> 2 games, 50% score, 1 analyzed (80 CPL)
    const after2 = report.breakRules.find((r) => r.threshold === 2);
    expect(after2.after.games).toBe(2);
    expect(after2.after.score).toBe(50);
    expect(after2.after.analyzed).toBe(1);
    expect(after2.after.cpl).toBe(80);
    expect(after2.otherwise.games).toBe(7);

    // Result filter sets judgedByScore = false
    const lossesOnly = await core("habitsReport", "tester", { result: "loss" }, 20);
    expect(lossesOnly.judgedByScore).toBe(false);
    expect(lossesOnly.coverage.liveGames).toBe(5);

    // Profile isolation
    await core("createProfile", "Other");
    const other = await core("habitsReport", "other", {}, 20);
    expect(other.coverage.liveGames).toBe(0);
  });
});

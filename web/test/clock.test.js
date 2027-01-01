import { describe, expect, test } from "vitest";
import { CONTROL_CONFIG, drillBudget, moveClockPairs, summarizeGameClocks } from "../src/core/clock.js";
import { readBoards, replay } from "../src/core/pgn.js";
import { gradeGame } from "../src/core/quality.js";
import { chesscomRecord, scriptedEngine, setUp } from "./helpers.js";

function makePgn({ white = "Tester", black = "Rival", result = "1-0", tc = "180", moves, linkId = "1", site = "Chess.com" }) {
  return [
    '[Event "Live Chess"]',
    `[Site "${site}"]`,
    `[White "${white}"]`,
    `[Black "${black}"]`,
    `[Result "${result}"]`,
    '[UTCDate "2026.03.04"]',
    '[UTCTime "12:00:00"]',
    `[TimeControl "${tc}"]`,
    '[ECO "C44"]',
    `[Link "https://www.chess.com/game/live/${linkId}"]`,
    "",
    `${moves} ${result}`,
  ].join("\n");
}

async function saveScores(service, gameId, pgn, scores, depth = 12) {
  const { archive } = service;
  const game = (await archive.games("tester")).find((g) => g.id === gameId);
  const { boards, ucis } = readBoards(pgn);
  const rows = gradeGame(boards, ucis, scores);
  const ok = await archive.saveAnalysis("tester", gameId, game.pgn_sha256, { engine: "TestEngine", depth, capped: 0, rows });
  expect(ok).toBe(true);
}

describe("clock parsing and alignment", () => {
  test("handles increments, no increment, missing tags, added time and daily games", () => {
    const incPgn = makePgn({
      tc: "180+2",
      moves: "1. e4 {[%clk 0:02:59]} e5 {[%clk 0:02:58]} 2. Nf3 {[%clk 0:03:00]} Nc6 {[%clk 0:02:50]}",
    });
    const incPairs = moveClockPairs(replay(incPgn).moves, "180+2", "blitz");
    // White move 1: before 180, after 179, inc 2 -> spent 3
    // White move 2: before 179, after 180, inc 2 -> spent 1
    expect(incPairs[0]).toEqual({ before: 180, after: 179, spent: 3 });
    expect(incPairs[2]).toEqual({ before: 179, after: 180, spent: 1 });

    const noIncPgn = makePgn({
      tc: "180",
      moves: "1. e4 {[%clk 0:02:55]} e5 {[%clk 0:02:50]} 2. Nf3 {[%clk 0:02:30]} Nc6 {[%clk 0:02:40]}",
    });
    const noIncPairs = moveClockPairs(replay(noIncPgn).moves, "180", "blitz");
    expect(noIncPairs[0]).toEqual({ before: 180, after: 175, spent: 5 });
    expect(noIncPairs[2]).toEqual({ before: 175, after: 150, spent: 25 });

    // Missing tag on White move 2 invalidates White move 2 AND White move 3, but White move 4 recovers.
    const missingPgn = makePgn({
      tc: "180",
      moves: "1. e4 {[%clk 0:02:55]} e5 {[%clk 0:02:58]} 2. Nf3 Nc6 {[%clk 0:02:50]} 3. Bb5 {[%clk 0:02:40]} a6 {[%clk 0:02:45]} 4. Ba4 {[%clk 0:02:35]} b5 {[%clk 0:02:40]}",
    });
    const missPairs = moveClockPairs(replay(missingPgn).moves, "180", "blitz");
    expect(missPairs[0]).toEqual({ before: 180, after: 175, spent: 5 });
    expect(missPairs[2]).toEqual({ before: null, after: null, spent: null });
    expect(missPairs[4]).toEqual({ before: null, after: 160, spent: null });
    expect(missPairs[6]).toEqual({ before: 160, after: 155, spent: 5 });

    // Added time (+15s on White move 2 with 0 increment) excludes move 2 cleanly.
    const addedPgn = makePgn({
      tc: "180",
      moves: "1. e4 {[%clk 0:02:00]} e5 {[%clk 0:02:58]} 2. Nf3 {[%clk 0:02:15]} Nc6 {[%clk 0:02:50]} 3. Bb5 {[%clk 0:02:10]} a6 {[%clk 0:02:45]}",
    });
    const addedPairs = moveClockPairs(replay(addedPgn).moves, "180", "blitz");
    expect(addedPairs[0]).toEqual({ before: 180, after: 120, spent: 60 });
    expect(addedPairs[2]).toEqual({ before: null, after: 135, spent: null });
    expect(addedPairs[4]).toEqual({ before: 135, after: 130, spent: 5 });

    // Daily games return null pairs because daily tags record time spent.
    const dailyPgn = makePgn({
      tc: "1/86400",
      moves: "1. e4 {[%clk 0:10:00]} e5 {[%clk 0:05:00]}",
    });
    const dailyPairs = moveClockPairs(replay(dailyPgn).moves, "1/86400", "daily");
    expect(dailyPairs).toEqual([
      { before: null, after: null, spent: null },
      { before: null, after: null, spent: null },
    ]);
  });

  test("personalizes drill budget for low clock vs plenty of time", () => {
    expect(drillBudget(CONTROL_CONFIG.blitz, 120)).toBe(15);
    expect(drillBudget(CONTROL_CONFIG.blitz, 11.2)).toBe(12);
    expect(drillBudget(CONTROL_CONFIG.blitz, 2.5)).toBe(5);
    expect(drillBudget(CONTROL_CONFIG.bullet, 7.1)).toBe(8);
    expect(drillBudget(CONTROL_CONFIG.rapid, 40)).toBe(25);
  });

  test("keeps ungraded moves out of quality averages", () => {
    const pgn = makePgn({
      tc: "180",
      moves: "1. e4 {[%clk 0:02:58]} e5 {[%clk 0:02:58]} 2. Nf3 {[%clk 0:02:40]} Nc6 {[%clk 0:02:55]}",
    });
    const summary = summarizeGameClocks({ color: "white", time_class: "blitz", time_control: "180", has_clk: true }, null, pgn);
    expect(summary.usable).toBe(true);
    expect(summary.decisions).toHaveLength(2);
    expect(summary.decisions.every((d) => !d.graded && d.cpl === null)).toBe(true);
  });
});

describe("clock history", () => {
  async function archiveOf(...pgns) {
    const { core, imported } = await setUp();
    await imported("importPgn", "Tester", { text: async () => pgns.join("\n\n") });
    await core("createProfile", "Other");
    return (report, through, filters = {}, profile = "tester") =>
      core("clockReview", profile, filters, "blitz", report, through);
  }

  test("uses the last opponent reading, counts repeated states once per game and respects filters", async () => {
    const moves = "1. e4 {[%clk 0:02:50]} e5 {[%clk 0:00:30]} 2. Nf3 {[%clk 0:02:40]} Nc6 {[%clk 0:00:25]} "
      + "3. Bb5 {[%clk 0:00:30]} a6 {[%clk 0:00:10]} 4. Ba4 {[%clk 0:00:28]}";
    const review = await archiveOf(makePgn({ moves }), makePgn({ moves, linkId: "2", result: "1/2-1/2", black: "Second" }));
    const { rows } = await review("both");
    expect(rows.map((r) => r.moves)).toEqual([2, 4, 0, 2]);
    expect(rows[0].examples[0]).toMatchObject({ ply: 0, opponentClock: 180 });
    expect(rows[1]).toMatchObject({ games: 2, graded: 0, avgCpl: null, outcomes: { win: 50, score: 75 } });
    expect(rows[3].examples[0]).toMatchObject({ before: 30, opponentClock: 10 });
    expect((await review("both", null, { result: "win" })).rows[1]).toMatchObject({ games: 1, outcomes: null });
    expect((await review("trouble", null, { opponent: "Second" })).traces).toHaveLength(1);
    expect((await review("trouble", null, {}, "other")).traces).toHaveLength(0);
    expect((await review("opening", 2, { last_games: 1 })).eligible).toBe(1);
  });

  test("does not borrow stale opponent clocks across missing readings or added time", async () => {
    const review = await archiveOf(makePgn({
      moves: "1. e4 {[%clk 0:02:50]} e5 2. Nf3 {[%clk 0:02:40]} Nc6 {[%clk 0:00:25]} "
        + "3. Bb5 {[%clk 0:02:30]} a6 {[%clk 0:01:00]} 4. Ba4 {[%clk 0:02:10]} Nf6 {[%clk 0:00:20]} 5. O-O {[%clk 0:02:00]}",
    }));
    const { rows, skipped } = await review("both");
    expect(skipped).toBe(3);
    expect(rows[1].examples[0]).toMatchObject({ number: 5, opponentClock: 20 });
    expect((await review("opening", 5)).eligible).toBe(1);
  });

  test("drops incomplete own prefixes but keeps earlier intact cutoffs and crossings", async () => {
    const review = await archiveOf(
      makePgn({ moves: "1. e4 {[%clk 0:02:50]} e5 2. Nf3 Nc6 3. Bb5 {[%clk 0:01:00]} a6 4. Ba4 {[%clk 0:00:12]}" }),
      makePgn({ linkId: "2", moves: "1. e4 {[%clk 0:02:50]} e5 2. Nf3 {[%clk 0:03:30]} Nc6 3. Bb5 {[%clk 0:00:30]}" }),
      makePgn({ linkId: "3", moves: "1. e4 {[%clk 0:00:30]} e5 2. Nf3 Nc6" }),
    );
    expect(await review("opening", 1)).toMatchObject({ eligible: 3, flagged: 1, gaps: 0 });
    expect(await review("opening", 3)).toMatchObject({ eligible: 0, short: 1, gaps: 2 });
    expect(await review("trouble")).toMatchObject({ gaps: 2, traces: [{ crossing: { ply: 0 }, earlier: [] }] });
    await expect(review("opening", 0)).rejects.toThrow(/1 to 30/);
  });

  test("ranks net shares by side and exact control, retains time gains and flags strictly above 30%", async () => {
    const review = await archiveOf(
      makePgn({ tc: "180+2", moves: "1. e4 {[%clk 0:03:01]} e5 2. Nf3 {[%clk 0:03:02]}" }),
      makePgn({ linkId: "2", moves: "1. e4 {[%clk 0:02:59]} e5 2. Nf3 {[%clk 0:02:06]}" }),
      makePgn({ linkId: "3", white: "Rival", black: "Tester", moves: "1. e4 e5 {[%clk 0:01:20]} 2. Nf3 Nc6 {[%clk 0:01:00]}" }),
    );
    expect(await review("opening", 2)).toMatchObject({
      eligible: 3, flagged: 1, rows: [
        { color: "black", share: 66.7, examples: [{ ply: 1, spent: 100 }] },
        { color: "white", share: 30, flagged: 0, examples: [{ ply: 2, spent: 53 }] },
        { color: "white", share: -1.1, avgNet: -2, examples: [{ ply: 0, spent: 1 }] },
      ],
    });
  });

  test("takes only the first crossing even when increment restores the reserve", async () => {
    const review = await archiveOf(makePgn({ tc: "180+2",
      moves: "1. e4 {[%clk 0:00:30]} e5 2. Nf3 {[%clk 0:00:31]} Nc6 3. Bb5 {[%clk 0:00:27]}",
    }));
    expect(await review("trouble")).toMatchObject({ traces: [{ crossing: { number: 1 }, elapsed: 152, net: 150 }] });
  });

  test("does not invent an opening from a custom start or a crossing from a low starting clock", async () => {
    const setup = makePgn({ moves: "1. e4 {[%clk 0:00:20]}" })
      .replace('[ECO "C44"]', '[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"]');
    const review = await archiveOf(setup, makePgn({ linkId: "2", tc: "30+5", moves: "1. e4 {[%clk 0:00:20]}" }));
    expect(await review("trouble")).toMatchObject({ traces: [], startedLow: 1, custom: 1 });
    expect(await review("opening", 1)).toMatchObject({ custom: 1, eligible: 1 });
  });
});

describe("timeManagement report and filters", () => {
  test("separates controls, excludes daily games, handles unanalyzed games and identifies quick/long/low-clock errors", async () => {
    let engineReply = [0, null];
    const { core, service, imported } = await setUp({
      createEngine: () => scriptedEngine(() => engineReply),
    });

    // Game 1 (Blitz, White, 180+2):
    // Move 1 (ply 0): 180s left -> 179.5s (spent 2.5s -> quick with plenty of time) -> BLUNDER!
    // Move 2 (ply 2): 179.5s left -> 161.5s (spent 20s -> long think) -> BLUNDER!
    // Move 3 (ply 4): 161.5s left -> 25s (spent 138.5s -> long think, good move)
    // Move 4 (ply 6): 25s left -> 20s (spent 7s -> low clock <= 30s) -> BLUNDER!
    const blitzPgn = makePgn({
      linkId: "101",
      tc: "180+2",
      moves: "1. e4 {[%clk 0:02:59.5]} e5 {[%clk 0:02:58]} 2. Qh5 {[%clk 0:02:41.5]} Nc6 {[%clk 0:02:55]} 3. Bc4 {[%clk 0:00:25]} Nf6 {[%clk 0:02:50]} 4. Qxf7# {[%clk 0:00:20]}",
    });

    // Game 2 (Rapid, Black, 600+0, unanalyzed)
    const rapidPgn = makePgn({
      linkId: "102",
      white: "Rival",
      black: "Tester",
      result: "0-1",
      tc: "600",
      moves: "1. d4 {[%clk 0:09:55]} d5 {[%clk 0:09:52]} 2. c4 {[%clk 0:09:40]} e6 {[%clk 0:09:10]}",
    });

    // Game 3 (Bullet, Black, 60+0, analyzed, Black to move blunder under low clock)
    const bulletPgn = makePgn({
      linkId: "103",
      white: "FastOpp",
      black: "Tester",
      result: "1-0",
      tc: "60",
      moves: "1. e4 {[%clk 0:00:59]} e5 {[%clk 0:00:12]} 2. Nf3 {[%clk 0:00:58]} f6 {[%clk 0:00:08]}",
    });

    // Game 4 (Daily, excluded from live metrics)
    const dailyPgn = makePgn({
      linkId: "104",
      tc: "1/86400",
      moves: "1. e4 {[%clk 0:15:00]} e5 {[%clk 0:05:00]}",
    });

    // Game 5 (Blitz, no clock tags)
    const noClkPgn = makePgn({
      linkId: "105",
      tc: "180",
      moves: "1. e4 e5 2. Nf3 Nc6",
    });

    // Import via PGN file
    const allPgn = [blitzPgn, rapidPgn, bulletPgn, dailyPgn, noClkPgn].join("\n\n");
    await imported("importPgn", "Tester", { text: async () => allPgn });

    const games = await service.archive.games("tester");
    const byLink = (id) => games.find((g) => g.url?.endsWith(`/${id}`));

    // Score Game 1 (Blitz White): 7 moves -> 8 positions
    await saveScores(service, byLink("101").id, blitzPgn, [
      { cp: 30, mate: null, best: "d2d4", line: "d4 d5 c4" },          // ply 0 (before 1. e4)
      { cp: -220, mate: null, best: "e7e5", line: "e5 Nf3" },          // ply 1 (after 1. e4 -> blunder for White!)
      { cp: 20, mate: null, best: "g1f3", line: "Nf3 Nc6 Bb5" },       // ply 2 (before 2. Qh5)
      { cp: -250, mate: null, best: "b8c6", line: "Nc6 Bc4" },         // ply 3 (after 2. Qh5 -> blunder on long think!)
      { cp: 40, mate: null, best: "f1c4", line: "Bc4 Nf6" },           // ply 4 (before 3. Bc4 -> played best)
      { cp: 40, mate: null, best: "g8f6", line: "Nf6 Qxf7" },          // ply 5
      { cp: 350, mate: null, best: "d2d3", line: "d3 Bc5" },           // ply 6 (before 4. Qxf7#, pretend best was d2d3 and played dropped eval)
      { cp: 0, mate: null, best: null, line: null },                   // ply 7 (after move 4 -> missed win / blunder under low clock!)
    ]);

    // Score Game 3 (Bullet Black): 4 moves -> 5 positions
    await saveScores(service, byLink("103").id, bulletPgn, [
      { cp: 20, mate: null, best: "e2e4", line: "e4 e5" },             // ply 0
      { cp: 20, mate: null, best: "e7e5", line: "e5 Nf3" },            // ply 1 (before 1...e5 -> played best)
      { cp: 20, mate: null, best: "g1f3", line: "Nf3 Nc6" },           // ply 2
      { cp: 20, mate: null, best: "b8c6", line: "Nc6 Bb5 a6" },        // ply 3 (before 2...f6 -> Black had 12s left!)
      { cp: 350, mate: null, best: "f3e5", line: "Nxe5 fxe5" },        // ply 4 (after 2...f6 -> blunder for Black under low clock!)
    ]);

    const report = await core("timeManagement", "tester", {});
    expect(report.coverage.matchingGames).toBe(5);
    expect(report.coverage.liveGames).toBe(4);
    expect(report.coverage.dailyGames).toBe(1);
    expect(report.coverage.gamesWithClocks).toBe(3); // blitz1, rapid, bullet
    expect(report.coverage.missingClockGames).toBe(1); // noClkPgn
    expect(report.coverage.gamesUsable).toBe(2); // blitz1, bullet

    expect(report.controls.map((c) => c.control)).toEqual(["bullet", "blitz", "rapid"]);

    // Rapid (unanalyzed): still shows clock counts and avgSpent, but null CPL/errorRate and empty drillPool
    const rapid = report.controls.find((c) => c.control === "rapid");
    expect(rapid.gamesWithClocks).toBe(1);
    expect(rapid.clockDecisions).toBe(2);
    expect(rapid.gradedDecisions).toBe(0);
    expect(rapid.avgSpent).toBe(25); // (8 + 42) / 2
    expect(rapid.avgCpl).toBeNull();
    expect(rapid.drillPool).toEqual([]);

    // Blitz: check quickWithTime, costlyLongThink, lowClockErrors
    const blitz = report.controls.find((c) => c.control === "blitz");
    expect(blitz.games).toBe(2);
    expect(blitz.gamesWithClocks).toBe(1);
    expect(blitz.gradedDecisions).toBe(4);
    expect(blitz.patterns.quickWithTime.count).toBe(1);
    expect(blitz.patterns.quickWithTime.total).toBe(1);
    expect(blitz.patterns.costlyLongThink.count).toBe(1); // move 2 blunder (20s), move 3 good (138.5s)
    expect(blitz.patterns.costlyLongThink.total).toBe(2);
    expect(blitz.patterns.lowClockErrors.count).toBe(1); // move 4 with 25s left
    expect(blitz.patterns.lowClockErrors.total).toBe(1);
    expect(blitz.drillPool.length).toBe(3);

    const trouble = await core("clockReview", "tester", {}, "blitz", "trouble");
    expect(trouble.traces).toHaveLength(1);
    expect(trouble.traces[0]).toMatchObject({
      net: 155, credit: 6, elapsed: 161, longThinks: 1,
      crossing: { ply: 4, after: 25, opponentClock: 175 },
      earlier: [{ ply: 2, spent: 20 }, { ply: 0, spent: 2.5 }],
      error: { ply: 6, before: 25, playable: true },
    });
    const race = await core("clockReview", "tester", {}, "blitz", "both");
    expect(race.rows[0]).toMatchObject({ games: 1, moves: 3, graded: 3, errors: 2, outcomes: { games: 1, score: 100 } });
    expect(race.rows[2]).toMatchObject({ games: 1, moves: 1, graded: 1, errors: 1, outcomes: { score: 100 } });
    const blackRace = await core("clockReview", "tester", {}, "bullet", "both");
    expect(blackRace.rows[2].examples[0]).toMatchObject({ ply: 3, before: 12, opponentClock: 58, budget: 10 });
    expect(blackRace.rows[2].examples[0]).not.toHaveProperty("san");
    const chart = await core("clockReview", "tester", {}, "blitz", "chart");
    expect(chart.map((d) => d.spent)).toEqual([2.5, 7, 20, 138.5]);
    expect(chart[0]).toMatchObject({ phase: "opening", major: true, choices: 20, ply: 0, cpl: 250 });
    expect(chart[3]).toMatchObject({ major: false, cpl: 0, playable: true });
    expect(chart.filter((d) => d.major)).toHaveLength(3);
    expect(await core("clockReview", "tester", {}, "rapid", "chart")).toEqual([]);
    expect(await core("clockReview", "tester", { opponent: "FastOpp" }, "blitz", "chart")).toEqual([]);
    const blackChart = await core("clockReview", "tester", {}, "bullet", "chart");
    expect(blackChart[0]).toMatchObject({ ply: 3, color: "black", major: true, playable: true, spent: 4 });
    expect(blackChart[0]).not.toHaveProperty("best");
    expect(blackChart[0]).not.toHaveProperty("san");

    // Ensure no example leaks played move SAN or engine best move
    for (const ex of blitz.drillPool) {
      expect(ex).not.toHaveProperty("played");
      expect(ex).not.toHaveProperty("san");
      expect(ex).not.toHaveProperty("best");
      expect(ex).not.toHaveProperty("best_line");
    }

    // Bullet (Black to move)
    const bullet = report.controls.find((c) => c.control === "bullet");
    expect(bullet.gradedDecisions).toBe(2);
    expect(bullet.patterns.lowClockErrors.count).toBe(1);
    const blackEx = bullet.patterns.lowClockErrors.examples[0];
    expect(blackEx.color).toBe("black");
    expect(blackEx.ply).toBe(3); // pre-move ply for 2...f6
    expect(blackEx.before).toBe(12);
    expect(blackEx.spent).toBe(4);
    expect(blackEx.budget).toBe(10); // bullet drillSeconds=10, before=12 -> 10

    // Respects game filters (daily only -> no live controls)
    const dailyOnly = await core("timeManagement", "tester", { time_class: "daily" });
    expect(dailyOnly.coverage.dailyGames).toBe(1);
    expect(dailyOnly.coverage.liveGames).toBe(0);
    expect(dailyOnly.controls).toEqual([]);

    // Respects opponent filter
    const fastOnly = await core("timeManagement", "tester", { opponent: "FastOpp" });
    expect(fastOnly.controls.map((c) => c.control)).toEqual(["bullet"]);

    // --- Test clock-pressure drill lifecycle (Black to move) ---
    const beforeSummary = await core("profileSummary", "tester");
    const started = await core("beginClockDrill", "tester", {
      gameId: blackEx.gameId,
      ply: blackEx.ply,
      position: blackEx.position,
    });
    expect(started.color).toBe("black");
    expect(started.fen.split(" ")[1]).toBe("b");
    expect(started.lastMove).toMatchObject({ from: "g1", to: "f3", san: "Nf3" });
    expect(started.beforeClock).toBe(12);
    expect(started).not.toHaveProperty("played");
    expect(started).not.toHaveProperty("best");
    expect(started).not.toHaveProperty("best_line");

    // 1) Timeout answer
    const timedOut = await core("answerClockDrill", "tester", {
      gameId: blackEx.gameId,
      ply: blackEx.ply,
      position: blackEx.position,
      guess: null,
      timedOut: true,
    });
    expect(timedOut.verdict).toBe("timeout");
    expect(timedOut.timedOut).toBe(true);
    expect(timedOut.correct).toBe(false);
    expect(timedOut.played.san).toBe("f6");
    expect(timedOut.played.beforeClock).toBe(12);
    expect(timedOut.played.spent).toBe(4);
    expect(timedOut.best.san).toBe("Nc6");
    expect(timedOut.best.line).toBe("Nc6 Bb5 a6");

    // 2) Best move answer
    const bestAns = await core("answerClockDrill", "tester", {
      gameId: blackEx.gameId,
      ply: blackEx.ply,
      position: blackEx.position,
      guess: "b8c6",
      timedOut: false,
    });
    expect(bestAns.verdict).toBe("best");
    expect(bestAns.correct).toBe(true);
    expect(bestAns.played.san).toBe("f6");
    expect(bestAns.best.san).toBe("Nc6");

    // 3) Alternative legal move checked by engine
    engineReply = [-10, null]; // good for Black -> acceptable alternative
    const altAns = await core("answerClockDrill", "tester", {
      gameId: blackEx.gameId,
      ply: blackEx.ply,
      position: blackEx.position,
      guess: "g8f6",
      timedOut: false,
    });
    expect(altAns.verdict).toBe("good");
    expect(altAns.correct).toBe(true);
    expect(altAns.played.san).toBe("f6");
    expect(altAns.best.san).toBe("Nc6");

    // 4) Compare lines (puzzleLesson) works directly from returned lesson payload
    const lesson = await core("puzzleLesson", "tester", altAns.lesson, false);
    expect(lesson.branches.length).toBeGreaterThanOrEqual(2);

    // 5) Timed practice MUST NOT touch puzzle_history, repertoire, or profile summary counts
    const afterSummary = await core("profileSummary", "tester");
    expect(afterSummary).toEqual(beforeSummary);
    const puzzleData = await core("puzzles", "tester", {}, "all", 30);
    expect(puzzleData.progress.attempts).toBe(0);
  });

  test("handles profile isolation and non-causal takeaways on sufficient samples", async () => {
    const { core, service, imported } = await setUp();
    await core("createProfile", "Other");

    // Build 1 blitz game with 10 own moves: 5 with plenty of time (>90s, 0 errors) and 5 with low clock (<=30s, 3 blunders)
    const moves = [
      "1. e4 {[%clk 0:02:50]} e5 {[%clk 0:02:55]}",
      "2. Nf3 {[%clk 0:02:40]} Nc6 {[%clk 0:02:50]}",
      "3. Bb5 {[%clk 0:02:30]} a6 {[%clk 0:02:45]}",
      "4. Ba4 {[%clk 0:02:20]} Nf6 {[%clk 0:02:40]}",
      "5. O-O {[%clk 0:00:25]} Be7 {[%clk 0:02:35]}", // ply 8: before 140s -> good
      "6. Re1 {[%clk 0:00:22]} b5 {[%clk 0:02:30]}",  // ply 10: before 25s (low) -> blunder
      "7. Bb3 {[%clk 0:00:18]} d6 {[%clk 0:02:25]}",  // ply 12: before 22s (low) -> blunder
      "8. c3 {[%clk 0:00:14]} O-O {[%clk 0:02:20]}",  // ply 14: before 18s (low) -> blunder
      "9. h3 {[%clk 0:00:10]} Na5 {[%clk 0:02:15]}",  // ply 16: before 14s (low) -> good
      "10. Bc2 {[%clk 0:00:06]} c5 {[%clk 0:02:10]}", // ply 18: before 10s (low) -> good
    ].join(" ");
    const pgn = makePgn({ linkId: "201", tc: "180", moves });
    await imported("importPgn", "Tester", { text: async () => pgn });

    const [game] = await service.archive.games("tester");
    const { boards, ucis } = readBoards(pgn);
    const scores = boards.map((_, ply) => {
      const nextUci = ucis[ply] ?? null;
      // Make White's moves at plies 10, 12, 14 blunders (so row 11, 13, 15 drop from +50 to -250)
      if ([11, 13, 15].includes(ply)) return { cp: -250, mate: null, best: nextUci, line: "e5" };
      if ([10, 12, 14].includes(ply)) return { cp: 50, mate: null, best: "d2d4", line: "d4" };
      return { cp: 20, mate: null, best: nextUci, line: "e4" };
    });
    await saveScores(service, game.id, pgn, scores);

    const testerReport = await core("timeManagement", "tester", {});
    const otherReport = await core("timeManagement", "other", {});
    expect(otherReport.coverage.matchingGames).toBe(0);

    const blitz = testerReport.controls[0];
    expect(blitz.takeaways.length).toBeGreaterThan(0);
    expect(blitz.takeaways[0]).toContain("3/5");
    expect(blitz.takeaways[0]).toContain("0/5");
    expect(blitz.takeaways[0].toLowerCase()).not.toContain("caused");
  });

  test("groups classical into other live, excludes unparseable controls, and skips added-time/missing-tag moves in report", async () => {
    const { core, service, imported } = await setUp();
    const classicalPgn = [
      '[Event "Rated Classical game"]',
      '[Site "https://lichess.org/cls30100"]',
      '[White "Tester"]', '[Black "ClassicalOpp"]', '[Result "1-0"]',
      '[UTCDate "2026.03.04"]', '[UTCTime "12:00:00"]', '[TimeControl "1800+0"]',
      '[Variant "Standard"]', '[ECO "C44"]', "",
      "1. e4 {[%clk 0:29:50]} e5 {[%clk 0:29:55]} 2. Nf3 Nc6 {[%clk 0:29:40]} 3. Bb5 {[%clk 0:29:10]} a6 {[%clk 0:29:30]} 4. Ba4 {[%clk 0:29:40]} b5 {[%clk 0:29:20]} 5. Bb3 {[%clk 0:29:30]} Nf6 {[%clk 0:29:10]} 1-0",
    ].join("\n");
    await imported("importPgn", "Tester", { text: async () => classicalPgn });
    await service.archive.storeMonth("tester", "Tester", "2026-03", [
      chesscomRecord(302, "2026-03-04T13:00:00Z", { time_class: "blitz", time_control: "-" }),
    ], { sha256: "x", game_count: 1, checked_at: "2026-03-04" });
    const report = await core("timeManagement", "tester", {});
    expect(report.coverage.liveGames).toBe(2);
    expect(report.coverage.gamesWithClocks).toBe(1);
    expect(report.coverage.missingClockGames).toBe(1);
    const other = report.controls.find((c) => c.control === "other");
    expect(other).toBeTruthy();
    // White moves: 1 (usable), 2 (missing tag -> skipped), 3 (after missing tag -> skipped), 4 (added +30s -> skipped), 5 (usable)
    expect(other.clockDecisions).toBe(2);
    expect(other.skippedMoves).toBe(3);
  });
});

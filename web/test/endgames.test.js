import { describe, expect, test } from "vitest";
import { findAdvantageSlip, isPlayableFen } from "../src/core/endgames.js";
import { readBoards } from "../src/core/pgn.js";
import { gradeGame } from "../src/core/quality.js";
import { scriptedEngine, setUp } from "./helpers.js";

function fenPgn({ linkId, white = "Tester", black = "Rival", result = "1-0", fen, moves, end = "2026.03.10", tc = "600" }) {
  return [
    '[Event "Live Chess"]',
    '[Site "Chess.com"]',
    `[White "${white}"]`,
    `[Black "${black}"]`,
    `[Result "${result}"]`,
    `[UTCDate "${end}"]`,
    '[UTCTime "12:00:00"]',
    `[TimeControl "${tc}"]`,
    '[SetUp "1"]',
    `[FEN "${fen}"]`,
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
  expect(await archive.saveAnalysis("tester", gameId, game.pgn_sha256, { engine: "TestEngine", depth, capped: 0, rows })).toBe(true);
}

describe("endgame conversion packs and edge cases", () => {
  test("ply zero, halfmove preservation, multiple ending types, Black perspective, slip + recovery, mate/stalemate and duplicates", async () => {
    let engineReply = [50, null];
    const { core, service, imported } = await setUp({
      createEngine: () => scriptedEngine(() => engineReply),
    });

    // 1) Starts at ply 0 in R+P with halfmove=14, then trades rooks into K+P!
    // Analyzed: White enters R+P ahead (+350), slips on ply 2 to +80, recovers on ply 4 to +400, wins.
    const multiPgn = fenPgn({
      linkId: "501",
      black: "MultiOpp",
      result: "1-0",
      fen: "8/8/4k3/3r4/P2R4/4K3/8/8 w - - 14 40",
      moves: "40. Rxd5 Kxd5 41. Kf4 Ke6 42. Kg5",
    });

    // 2) Black's perspective in R+P: Black enters ahead (-350 cp -> +350 for Black), slips on Black's move (ply 1) and draws.
    const blackPgn = fenPgn({
      linkId: "502",
      white: "WhiteOpp",
      black: "Tester",
      result: "1/2-1/2",
      fen: "4k3/4p3/4p3/8/8/8/3r4/3RK3 w - - 0 40",
      moves: "40. Rxd2 Kf7 41. Rd7",
    });

    // 3) Duplicate K+P board (two games starting from identical K+P FEN, both unanalyzed, ahead by material +2)
    const kpFen = "4k3/8/8/8/3PP3/4K3/8/8 w - - 6 50";
    const dup1Pgn = fenPgn({
      linkId: "503",
      black: "DupOpp1",
      result: "1/2-1/2",
      fen: kpFen,
      moves: "50. Kf4 Ke7",
    });
    const dup2Pgn = fenPgn({
      linkId: "504",
      black: "DupOpp2",
      result: "0-1",
      fen: kpFen,
      moves: "50. Kd4 Ke7",
    });

    // 4) Entry board is ALREADY stalemate (K+P stalemate on ply 0) -> counted in games/winning, skipped as finished!
    const stalematePgn = fenPgn({
      linkId: "505",
      black: "StaleOpp",
      result: "1/2-1/2",
      fen: "7k/5K2/6P1/7P/8/8/8/8 b - - 0 60",
      moves: "",
    });

    // 5) Entry into tablebase_le_7 (K+Q vs K+N, 4 pieces, no pawns) -> checks tablebase caveat
    const tbPgn = fenPgn({
      linkId: "506",
      black: "TbOpp",
      result: "1/2-1/2",
      fen: "4k3/8/8/8/3Q4/4K3/8/6n1 w - - 0 55",
      moves: "55. Qg4 Kf7",
    });

    // 6) Checkmate position on final move entering K+P (already checkmate at entry -> finished!)
    const mateEntryPgn = fenPgn({
      linkId: "507",
      black: "MateOpp",
      result: "1-0",
      fen: "7k/5Q2/5K2/6P1/8/8/8/7q w - - 0 60",
      moves: "60. Qxh1+ Kg8 61. Qa8+ Kh7", // actually let's make a clean ply-0 checkmate in K+P
    });
    const kpMatePgn = fenPgn({
      linkId: "507",
      black: "MateOpp",
      result: "1-0",
      fen: "7k/5KP1/6P1/8/8/8/8/8 b - - 0 60",
      moves: "",
    });
    void mateEntryPgn;

    const allPgn = [multiPgn, blackPgn, dup1Pgn, dup2Pgn, stalematePgn, tbPgn, kpMatePgn].join("\n\n");
    await imported("importPgn", "Tester", { text: async () => allPgn });

    const games = await service.archive.games("tester");
    const byLink = (id) => games.find((g) => g.url?.endsWith(`/${id}`));

    // Analyze multiPgn (6 positions: ply 0..5)
    // ply 0: R+P (+350), ply 1: tablebase_le_7 after 40. Rxd5 (+350), ply 2: K+P after 40...Kxd5 (+350),
    // ply 3: after 41. Kf4 (+80 -> SLIP!), ply 4: before 42. Kg5 (+400 -> RECOVERED!), ply 5: (+450)
    await saveScores(service, byLink("501").id, multiPgn, [
      { cp: 350, mate: null, best: "d4d5", line: "Rxd5 Kxd5" },
      { cp: 350, mate: null, best: "e6d5", line: "Kxd5 Kf4" },
      { cp: 350, mate: null, best: "a4a5", line: "a5 Ke6 Ke4" },
      { cp: 80, mate: null, best: "d5e6", line: "Ke6 Kg5" },
      { cp: 400, mate: null, best: "f4g5", line: "Kg5 Ke7" },
      { cp: 450, mate: null, best: null, line: null },
    ]);

    // Analyze blackPgn (4 positions: ply 0..3)
    // ply 0: White to move (R+P, eval -350 -> Black +350 ahead!),
    // ply 1: Black to move before 40...Kf7 (eval -350 -> Black +350),
    // ply 2: after 40...Kf7 (eval -50 -> Black +50 -> SLIP for Black!),
    // ply 3: after 41. Rd7 (eval -40)
    await saveScores(service, byLink("502").id, blackPgn, [
      { cp: -350, mate: null, best: "d1d2", line: "Rxd2 Kf7" },
      { cp: -350, mate: null, best: "e6e5", line: "e5 Rd5" },
      { cp: -50, mate: null, best: "d2d7", line: "Rd7 Kf6" },
      { cp: -40, mate: null, best: null, line: null },
    ]);

    const [ins, report] = await Promise.all([
      core("insights", "tester", {}),
      core("endgameReport", "tester", {}),
    ]);

    // Counts MUST match insights().endgames 100% for every class!
    for (const row of ins.endgames) {
      const cls = report.classes.find((c) => c.endgame === row.endgame);
      expect(cls.games, row.endgame).toBe(row.games);
      expect(cls.winning, row.endgame).toBe(row.winning);
      expect(cls.converted, row.endgame).toBe(row.converted);
    }

    // Multiple ending types: game 501 appears in BOTH R+P and K+P
    const rp = report.classes.find((c) => c.endgame === "R+P");
    const kp = report.classes.find((c) => c.endgame === "K+P");
    expect(rp.items.some((i) => i.gameId === byLink("501").id)).toBe(true);
    expect(kp.items.some((i) => i.gameId === byLink("501").id)).toBe(true);

    // Ply 0 and slip + recovery on game 501 (R+P)
    const multiRp = rp.items.find((i) => i.gameId === byLink("501").id);
    expect(multiRp.entryPly).toBe(0);
    expect(multiRp.transitionPly).toBeNull();
    expect(multiRp.slip).toMatchObject({ ply: 2, recovered: true, recoveredPly: 4 });

    // K+P entry on game 501 is at ply 2 (after 40...Kxd5) with transitionPly = 1
    const multiKp = kp.items.find((i) => i.gameId === byLink("501").id);
    expect(multiKp.entryPly).toBe(2);
    expect(multiKp.transitionPly).toBe(1);

    // Black's perspective on game 502
    const blackRp = rp.items.find((i) => i.gameId === byLink("502").id);
    expect(blackRp.color).toBe("black");
    expect(blackRp.ahead).toBe(true);
    expect(blackRp.slip).toMatchObject({ ply: 1, recovered: false });

    // Stalemate & checkmate entries in K+P are skipped as finished; duplicate K+P board skipped as duplicateBoard
    expect(kp.exclusions.finished).toBe(2);
    expect(kp.exclusions.duplicateBoard).toBe(1);

    // Unanalyzed games still have material evidence and are playable
    const dupItem = kp.items.find((i) => i.gameId === byLink("503").id);
    expect(dupItem.evidence).toBe("material");
    expect(dupItem.material).toBe(2);
    expect(dupItem.ahead).toBe(true);
    expect(dupItem.drillable).toBe(true);

    // Filters exclude non-matching games consistently
    const blackOnly = await core("endgameReport", "tester", { color: "black" });
    expect(blackOnly.classes.find((c) => c.endgame === "R+P").games).toBe(1);
    expect(blackOnly.classes.find((c) => c.endgame === "K+P").games).toBe(0);

    // --- Begin drill on ply 0 (halfmove preservation + no spoilers) ---
    const beforeSummary = await core("profileSummary", "tester");
    const started = await core("beginEndgameDrill", "tester", {
      gameId: byLink("501").id,
      endgameClass: "R+P",
      point: "entry",
      side: "own",
      level: "1600",
    });
    expect(started.ply).toBe(0);
    expect(started.startFen).toContain(" 14 40"); // halfmove clock preserved!
    expect(started.availablePoints).toEqual(["slip", "entry"]); // no transition at ply 0
    expect(started).not.toHaveProperty("gameResult");
    expect(started).not.toHaveProperty("best");
    expect(started).not.toHaveProperty("played");
    await core("practiceStop");

    // --- Defend other side on Black's game (opponent moves first) ---
    const defendBlack = await core("beginEndgameDrill", "tester", {
      gameId: byLink("502").id,
      endgameClass: "R+P",
      point: "slip",
      side: "opponent", // Tester was Black, so opponent = White!
      level: "1600",
    });
    expect(defendBlack.ownColor).toBe("black");
    expect(defendBlack.playerSide).toBe("white");
    expect(defendBlack.turn).toBe("black"); // Black (Stockfish) moves first!
    // Request Stockfish's opening reply
    const firstReply = await core("practiceMove", {
      fen: defendBlack.rootFen,
      ucis: defendBlack.prefixUcis,
      chess960: defendBlack.chess960,
      level: "1600",
    });
    expect(firstReply.move).toBeTruthy();
    expect(firstReply.move.uci.length).toBeGreaterThanOrEqual(4);
    await core("practiceStop");

    // --- Review drill: cutoff vs stopped vs completed + tablebase caveat + fresh Stockfish check ---
    engineReply = [120, null];
    const cutoffReview = await core("reviewEndgameDrill", "tester", {
      gameId: byLink("502").id,
      endgameClass: "R+P",
      point: "slip",
      ply: defendBlack.ply,
      position: defendBlack.position,
      playerSide: "white",
      drillUcis: [firstReply.move.uci],
      over: null,
      stopped: false,
      fresh: false,
    });
    expect(cutoffReview.attempt.status).toBe("cutoff");
    expect(cutoffReview.attempt.cutoffEval).toBeTruthy();
    expect(cutoffReview.branches.map((b) => b.id)).toEqual(["best", "game", "practice"]);
    expect(cutoffReview.gameResult).toBe("draw");

    // Stopped before any moves -> unfinished
    const stoppedReview = await core("reviewEndgameDrill", "tester", {
      gameId: byLink("502").id,
      endgameClass: "R+P",
      point: "slip",
      ply: defendBlack.ply,
      position: defendBlack.position,
      playerSide: "black",
      drillUcis: [],
      over: null,
      stopped: true,
      fresh: false,
    });
    expect(stoppedReview.attempt.status).toBe("unfinished");

    // Unanalyzed tablebase_le_7 game with fresh Stockfish check
    const tbGame = byLink("506");
    const tbStart = await core("beginEndgameDrill", "tester", {
      gameId: tbGame.id,
      endgameClass: "tablebase_le_7",
      point: "entry",
      side: "own",
      level: "1600",
    });
    await core("practiceStop");
    const tbReview = await core("reviewEndgameDrill", "tester", {
      gameId: tbGame.id,
      endgameClass: "tablebase_le_7",
      point: "entry",
      ply: tbStart.ply,
      position: tbStart.position,
      playerSide: "white",
      drillUcis: [],
      over: null,
      stopped: true,
      fresh: true,
    });
    expect(tbReview.analyzed).toBe(false);
    expect(tbReview.evidence).toBe("material");
    expect(tbReview.fresh).toBe(true);
    expect(tbReview.tablebaseCaveat).toContain("piece count only");
    expect(tbReview.branches[0].id).toBe("fresh");
    expect(tbReview.branches[0].steps.length).toBeGreaterThan(0);

    // Ordinary puzzle & recall history counters MUST remain untouched!
    const afterSummary = await core("profileSummary", "tester");
    expect(afterSummary).toEqual(beforeSummary);
  });

  test("pack prioritizes missed conversions and includes a won example, and enforces profile isolation", async () => {
    const { core, imported } = await setUp();
    await core("createProfile", "Other");

    // 3 distinct missed conversions + 1 won conversion in K+P (all unanalyzed, +2 pawns ahead)
    const fens = [
      ["601", "0-1", "4k3/8/8/8/3PP3/4K3/8/8 w - - 0 50", "50. Kf4 Ke7"],
      ["602", "1/2-1/2", "3k4/8/8/8/3PP3/4K3/8/8 w - - 0 50", "50. Kf4 Ke7"],
      ["603", "0-1", "5k2/8/8/8/3PP3/4K3/8/8 w - - 0 50", "50. Kf4 Ke7"],
      ["604", "1-0", "2k5/8/8/8/3PP3/4K3/8/8 w - - 0 50", "50. Kf4 Ke7"],
    ];
    const pgn = fens.map(([linkId, result, fen, moves]) => fenPgn({ linkId, result, fen, moves })).join("\n\n");
    await imported("importPgn", "Tester", { text: async () => pgn });

    const report = await core("endgameReport", "tester", {});
    const kp = report.classes.find((c) => c.endgame === "K+P");
    expect(kp.games).toBe(4);
    expect(kp.winning).toBe(4);
    expect(kp.converted).toBe(1);
    expect(kp.pack).toHaveLength(3);
    expect(kp.pack.filter((i) => i.result !== "win")).toHaveLength(2);
    expect(kp.pack.filter((i) => i.result === "win")).toHaveLength(1);

    const otherReport = await core("endgameReport", "other", {});
    expect(otherReport.totalGames).toBe(0);
    expect(otherReport.classes.every((c) => c.games === 0)).toBe(true);
  });

  test("pauses background analysis queue during drill and resumes on practiceStop", async () => {
    const { core, service, imported } = await setUp({
      createEngine: () => scriptedEngine(() => [20, null]),
    });
    const pgn = fenPgn({
      linkId: "701",
      result: "1/2-1/2",
      fen: "4k3/8/8/8/3PP3/4K3/8/8 w - - 0 50",
      moves: "50. Kf4 Ke7 51. Ke5 Kf7",
    });
    await imported("importPgn", "Tester", { text: async () => pgn });
    const [game] = await service.archive.games("tester");

    // Start a drill -> queue must be paused; practiceStop -> queue must resume!
    await core("beginEndgameDrill", "tester", {
      gameId: game.id,
      endgameClass: "K+P",
      point: "entry",
      side: "own",
      level: "1600",
    });
    expect(service.analyses.paused).toBe(true);
    await core("practiceStop");
    expect(service.analyses.paused).toBe(false);
  });

  test("detects playable vs checkmate/stalemate/50-move FENs and slip helper handles no-slip", () => {
    expect(isPlayableFen("4k3/8/8/8/3PP3/4K3/8/8 w - - 0 50")).toBe(true);
    expect(isPlayableFen("7k/5K2/6P1/7P/8/8/8/8 b - - 0 60")).toBe(false); // stalemate
    expect(isPlayableFen("7k/5KP1/6P1/8/8/8/8/8 b - - 0 60")).toBe(false); // checkmate
    expect(isPlayableFen("4k3/8/8/8/3PP3/4K3/8/8 w - - 100 90")).toBe(false); // 50-move rule
    expect(findAdvantageSlip([], 0, "white", [])).toBeNull();
  });
});

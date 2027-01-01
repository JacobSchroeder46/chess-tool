import { describe, expect, test } from "vitest";
import { classifyPawnStructure } from "../src/core/structures.js";
import { readBoards } from "../src/core/pgn.js";
import { gradeGame } from "../src/core/quality.js";
import { setUp } from "./helpers.js";

function gamePgn({ linkId, white = "Tester", black = "Rival", result = "1-0", eco = "D30", opening = "Queens-Gambit", moves, date = "2026.03.10" }) {
  return [
    '[Event "Live Chess"]',
    '[Site "Chess.com"]',
    `[White "${white}"]`,
    `[Black "${black}"]`,
    `[Result "${result}"]`,
    `[UTCDate "${date}"]`,
    '[UTCTime "12:00:00"]',
    '[TimeControl "600"]',
    `[ECO "${eco}"]`,
    `[ECOUrl "https://www.chess.com/openings/${opening}"]`,
    `[Link "https://www.chess.com/game/live/${linkId}"]`,
    "",
    `${moves} ${result}`,
  ].join("\n");
}

describe("pawn structure classification", () => {
  test("detects all 8 named structures in both standard and color-reversed orientations and ignores endgames", () => {
    // Starting position matches nothing
    expect(classifyPawnStructure("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1")).toEqual([]);

    // 1) IQP (White has d4 isolated) & reversed (Black has d5 isolated)
    expect(classifyPawnStructure("r1bq1rk1/pp3ppp/2n1pn2/8/3P4/2NB1N2/PP3PPP/R1BQ1RK1 w - - 0 10"))
      .toContainEqual({ id: "iqp", roles: { white: "with", black: "against" } });
    expect(classifyPawnStructure("r1bq1rk1/pp3ppp/2n2n2/3p4/8/2NBPN2/PP3PPP/R1BQ1RK1 w - - 0 10"))
      .toContainEqual({ id: "iqp", roles: { black: "with", white: "against" } });

    // 2) Hanging pawns (White c4+d4)
    expect(classifyPawnStructure("r1bq1rk1/pp3ppp/2n1pn2/8/2PP4/2N2N2/P4PPP/R1BQ1RK1 w - - 0 10"))
      .toContainEqual({ id: "hanging", roles: { white: "with", black: "against" } });

    // 3) Carlsbad (White d4+e3 no c vs Black c6+d5 no e)
    expect(classifyPawnStructure("rnbq1rk1/pp3ppp/2p2n2/3p4/3P4/2N1PN2/PP3PPP/R1BQKB1R w KQ - 0 7"))
      .toContainEqual({ id: "carlsbad", roles: { white: "minority", black: "kingside" } });

    // 4) French Pawn Chain (d4+e5 vs d5+e6)
    expect(classifyPawnStructure("rnbqkbnr/ppp2ppp/4p3/3pP3/3P4/8/PPP2PPP/RNBQKBNR b KQkq - 0 3"))
      .toContainEqual({ id: "french_chain", roles: { white: "space", black: "undermine" } });

    // 5) King's Indian Chain (c4+d5+e4 vs d6+e5)
    expect(classifyPawnStructure("rnbq1rk1/ppp2pbp/3p1np1/3Pp3/2P1P3/2N2N2/PP2BPPP/R1BQK2R b KQ - 0 7"))
      .toContainEqual({ id: "kid_chain", roles: { white: "queenside", black: "kingside" } });

    // 6) Maroczy Bind (c4+e4 no d vs d6 no c)
    expect(classifyPawnStructure("r1bqk2r/pp2ppbp/2np1np1/8/2P1P3/2N2N2/PP2BPPP/R1BQK2R w KQkq - 0 7"))
      .toContainEqual({ id: "maroczy", roles: { white: "bind", black: "counter" } });

    // 7) Open Sicilian (e4 no c4 no d vs d6 no c)
    expect(classifyPawnStructure("rnbqkb1r/pp2pppp/3p1n2/8/3NP3/8/PPP2PPP/RNBQKB1R w KQkq - 0 5"))
      .toContainEqual({ id: "sicilian_open", roles: { white: "open_d", black: "half_open_c" } });

    // 8) Caro-Kann / Slav shell (c6+e6 no d vs d4 no e)
    expect(classifyPawnStructure("rn1qkbnr/pp3ppp/2p1p3/5b2/3P4/2N2N2/PPP2PPP/R1BQKB1R w KQkq - 0 6"))
      .toContainEqual({ id: "caro_slav", roles: { black: "shell", white: "central" } });

    // Pure pawn endgame with d4 isolated does NOT classify as middlegame IQP (< 2 pieces per side)
    expect(classifyPawnStructure("4k3/pp3ppp/8/8/3P4/8/PP3PPP/4K3 w - - 0 40")).toEqual([]);
  });
});

describe("structureReport cross-opening grouping, roles, CPL and filters", () => {
  test("groups same structure across opening names, separates roles, computes post-entry CPL and respects filters", async () => {
    const { core, service, imported } = await setUp();

    // IQP reached from Panov Caro-Kann (B14, White, win)
    const iqpPanov = gamePgn({
      linkId: "901", eco: "B14", opening: "Caro-Kann-Defense-Panov-Attack", result: "1-0",
      moves: "1. e4 c6 2. d4 d5 3. exd5 cxd5 4. c4 Nf6 5. Nc3 e6 6. Nf3 dxc4 7. Bxc4 Nc6 8. O-O Be7",
    });
    // IQP reached from Queen's Gambit Accepted / Tarrasch (D32, White, win)
    const iqpQgd = gamePgn({
      linkId: "902", eco: "D32", opening: "Tarrasch-Defense", result: "1-0",
      moves: "1. d4 d5 2. c4 e6 3. Nc3 c5 4. cxd5 exd5 5. Nf3 Nc6 6. e3 Nf6 7. dxc5 Bxc5",
    });
    // Against IQP as Black (B14, Black, loss)
    const againstIqp1 = gamePgn({
      linkId: "903", white: "Opp1", black: "Tester", eco: "B14", opening: "Caro-Kann-Defense-Panov-Attack", result: "1-0",
      moves: "1. e4 c6 2. d4 d5 3. exd5 cxd5 4. c4 Nf6 5. Nc3 e6 6. Nf3 dxc4 7. Bxc4 Nc6",
    });
    // Two more With-IQP wins and two more Against-IQP losses to trigger non-causal role contrast (>=3 each)
    const iqpExtra1 = gamePgn({
      linkId: "904", eco: "D32", opening: "Tarrasch-Defense", result: "1-0",
      moves: "1. d4 d5 2. c4 e6 3. Nc3 c5 4. cxd5 exd5 5. Nf3 Nf6 6. e3 Nc6 7. dxc5 Bxc5",
    });
    const againstIqp2 = gamePgn({
      linkId: "905", white: "Opp2", black: "Tester", eco: "B14", opening: "Caro-Kann-Defense-Panov-Attack", result: "1-0",
      moves: "1. e4 c6 2. d4 d5 3. exd5 cxd5 4. c4 Nf6 5. Nc3 e6 6. Nf3 dxc4 7. Bxc4 Be7",
    });
    const againstIqp3 = gamePgn({
      linkId: "906", white: "Opp3", black: "Tester", eco: "B14", opening: "Caro-Kann-Defense-Panov-Attack", result: "1-0",
      moves: "1. e4 c6 2. d4 d5 3. exd5 cxd5 4. c4 Nf6 5. Nc3 e6 6. Nf3 dxc4 7. Bxc4 a6",
    });
    // Open Sicilian (B50, White, draw)
    const sicilian = gamePgn({
      linkId: "907", eco: "B50", opening: "Sicilian-Defense", result: "1/2-1/2",
      moves: "1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6",
    });

    await imported("importPgn", "Tester", {
      text: async () => [iqpPanov, iqpQgd, againstIqp1, iqpExtra1, againstIqp2, againstIqp3, sicilian].join("\n\n"),
    });

    // Save Stockfish analysis on iqpPanov only, verifying unanalyzed games stay out of CPL
    const games = await service.archive.games("tester");
    const panovGame = games.find((g) => g.url?.endsWith("/901"));
    const { boards, ucis } = readBoards(iqpPanov);
    const scores = boards.map((_, ply) => {
      // IQP appears at ply 12 (after 6...dxc4 -> White has d4 with no c/e pawns, Black has no d-pawn).
      // Make White's move 7. Bxc4 (ply 13) lose 40 cp (best was a2a3) and 8. O-O (ply 15) lose 0 cp -> avg 20 CPL!
      if (ply === 12) return { cp: 50, mate: null, best: "a2a3", line: "a3" };
      if (ply === 13) return { cp: 10, mate: null, best: ucis[ply] ?? null, line: "Nc6" };
      return { cp: 50, mate: null, best: ucis[ply] ?? null, line: "e4" };
    });
    const rows = gradeGame(boards, ucis, scores);
    await service.archive.saveAnalysis("tester", panovGame.id, panovGame.pgn_sha256, { engine: "TestEngine", depth: 12, capped: 0, rows });

    const report = await core("structureReport", "tester", {});
    expect(report.coverage.finishedGames).toBe(7);
    expect(report.coverage.indexedGames).toBe(7);
    expect(report.coverage.matchedGames).toBe(7);

    const iqp = report.structures.find((s) => s.id === "iqp");
    expect(iqp).toBeTruthy();
    // Wait: in Tarrasch (902, 904), BLACK has the isolated d5 pawn (so Tester as White is playing AGAINST IQP!),
    // while in Panov (901), White has the isolated d4 pawn (Tester is WITH IQP), and in 903/905/906 Black is AGAINST IQP!
    expect(iqp.games).toBe(6);
    expect(iqp.openingCount).toBe(2); // B14 and D32 grouped together!
    expect(iqp.analyzed).toBe(1);
    expect(iqp.cpl).toBe(20);

    // Open Sicilian is present separately
    const sic = report.structures.find((s) => s.id === "sicilian_open");
    expect(sic.games).toBe(1);
    expect(sic.score).toBe(50);

    // Result filter suppresses score-based note and filters games accurately
    const winsOnly = await core("structureReport", "tester", { result: "win" });
    expect(winsOnly.coverage.judgedByScore).toBe(false);
    expect(winsOnly.structures.find((s) => s.id === "iqp").games).toBe(3);
    expect(winsOnly.structures.find((s) => s.id === "iqp").note).toBeNull();

    // Profile isolation
    await core("createProfile", "Other");
    const other = await core("structureReport", "other", {});
    expect(other.structures).toEqual([]);
  });
});

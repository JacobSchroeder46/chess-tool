// Openings → Depth and execution: each event has its own sample and exclusions.
import { INITIAL_FEN } from "chessops/fen";
import { describe, expect, test } from "vitest";
import { median } from "../src/core/opening-depth.js";
import { readBoards } from "../src/core/pgn.js";
import { gradeGame } from "../src/core/quality.js";
import { chesscomRecord, setUp } from "./helpers.js";

const clock = (left) => `{[%clk 0:${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}]}`;

/**
 * Games a day apart from 1 January, oldest first, in blitz with 180 seconds:
 * {moves: "e4 e5 ...", spent: [own think times, null without a tag], cps, rows, color}.
 * cps are White's scores from the initial position on, the last one repeating.
 */
async function archiveOf(games) {
  const app = await setUp();
  const pgns = games.map(({ moves, spent = [], color = "white", control = "180", headers = "", day = null }, i) => {
    let left = 180, own = 0;
    const text = moves.split(" ").map((san, ply) => {
      const white = ply % 2 === 0, mine = white === (color === "white");
      let tag = ` ${clock(180)}`;
      if (mine) {
        const used = spent[own++];
        if (used === null) tag = "";
        else tag = ` ${clock(left -= used ?? 1)}`;
      }
      return `${white ? `${1 + ply / 2}. ` : `${(ply + 1) / 2}... `}${san}${tag}`;
    }).join(" ");
    const { pgn } = chesscomRecord(i + 1, new Date(Date.UTC(2026, 0, day ?? 1 + i, 12)).toISOString(),
      { moves: text, ...(color === "white" ? {} : { white: "Rival", black: "Tester" }) });
    return headers + pgn.replace('[TimeControl "180"]', `[TimeControl "${control}"]`);
  });
  await app.imported("importPgn", "Tester", new Blob([pgns.join("\n\n")]));
  const stored = (await app.service.archive.games("tester")).toSorted((a, b) => a.sort_time - b.sort_time);
  expect(stored).toHaveLength(games.length);
  for (const [i, { cps, rows }] of games.entries()) {
    if (!cps) continue;
    const { boards, ucis } = readBoards(pgns[i]);
    const scores = boards.map((_, ply) => ({ cp: cps[Math.min(ply, cps.length - 1)], mate: null, best: "a1a1", line: "x" }));
    await app.service.archive.saveAnalysis("tester", stored[i].id, stored[i].pgn_sha256,
      { engine: "x", depth: 10, capped: 0, rows: gradeGame(boards, ucis, scores).slice(0, rows) });
  }
  const report = async (options, color = "white", params = {}) => {
    const found = await app.core("openingDepth", "tester", params, color, options);
    return { ...found, ...Object.fromEntries(found.events.map((event) => [event.key, event])) };
  };
  const plan = (rows) => app.core("importUserData", "tester", { format: "chess-archive-user-data", version: 1,
    games: [], saved_filters: [], puzzle_attempts: [], analyses: [],
    repertoire: rows.map(([path, moves, at = Date.UTC(2025, 0, 1)]) => ({ root: INITIAL_FEN, path, updated: at, attempts: [],
      choices: moves.split(" ").map((uci) => ({ uci, plan: "" })) })) });
  return { ...app, ids: stored.map(({ id }) => id), report, plan };
}

const positions = (event) => event.ranges.flatMap(({ groups }) => groups);
const plies = (event) => positions(event).map(({ games }) => games[0].events[event.key].ply);
const SHUFFLE = Array.from({ length: 24 }, (_, i) => ["Nf3", "Nf6", "Ng1", "Ng8"][i % 4]).join(" ");

test("median", () => {
  expect([[], [4], [9, 1], [3, 1, 2]].map(median)).toEqual([null, 4, 5, 2]);
});

describe("preparation", () => {
  const LINE = "e4 e5 Nf3 Nc6 Bb5 a6";
  const PLAN = [["", "e2e4"], ["e2e4 e7e5", "g1f3"]];

  test("running out and leaving are different events, and both keep games without one", async () => {
    const { report, plan, ids } = await archiveOf([
      { moves: LINE }, // follows two moves, then has no answer on move 3
      { moves: "e4 e5 Bc4 Nc6" }, // leaves the plan on move 2
      { moves: "e4 e5 Nf3" }, // ends while still prepared
      { moves: "d4 d5" }, // leaves on move 1
      { moves: LINE },
    ]);
    await plan(PLAN);
    const { ended, departed, plans } = await report();
    expect(plans).toBe(2);
    expect(ended).toMatchObject({ games: 5, events: 2, median: 3, left: 2, short: 1, reached: 0, skipped: {} });
    expect(departed).toMatchObject({ games: 5, events: 2, median: 1.5, short: 3, reached: 0, skipped: {} });
    expect(positions(ended)).toMatchObject([{ count: 2, move: 3, games: [{ id: ids[4], events: { ended: { ply: 4 }, departed: null } }, { id: ids[0] }] }]);
    expect(positions(departed).map(({ games: [{ events }] }) => events.departed)).toEqual([
      { ply: 0, san: "d4", planned: ["e4"] }, { ply: 2, san: "Bc4", planned: ["Nf3"] }]);
  });

  test("uses the plan in effect when the game began, unless asked for today's", async () => {
    const { report, plan } = await archiveOf([{ moves: LINE }, { moves: LINE }, { moves: LINE }]);
    await plan([["", "e2e4", Date.UTC(2026, 0, 2, 20)], ["e2e4 e7e5", "g1f3", Date.UTC(2026, 5, 1)]]);
    const dated = await report();
    // Only the last game began after move one was saved. Move two was saved later still.
    expect(dated.ended).toMatchObject({ games: 1, events: 1, median: 2, skipped: { plan: 2 } });
    expect((await report({ retrospective: true })).ended).toMatchObject({ games: 3, events: 3, median: 3, skipped: {} });
  });

  test("starts at the first prepared board, accepts transpositions and ignores repeated ones", async () => {
    const { report, plan } = await archiveOf([
      { moves: "Nf3 d5 d4 Nf6 c4 e6 Nc3" }, // c4 was prepared after d4 first
      { moves: "Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 d4" },
    ]);
    await plan([["d2d4 d7d5 g1f3 g8f6", "c2c4"], ["", "g1f3"], ["g1f3 g8f6", "f3g1"]]);
    const { ended } = await report();
    // In the first game move 2 has no answer yet. In the second every board is
    // known until 4. d4, which leaves the plan from a board seen before.
    expect(plies(ended)).toEqual([2]);
    expect(ended).toMatchObject({ games: 2, events: 1, short: 1 });
    await plan([["g1f3 d7d5", "d2d4", Date.UTC(2025, 1, 1)]]);
    expect(plies((await report()).ended)).toEqual([6]); // 3. c4 counts as prepared by transposition
  });

  test("the first own decision belongs to the player's color", async () => {
    const { report, plan } = await archiveOf([{ moves: "e4 c5 Nf3 d6 d4 cxd4", color: "black" }, { moves: "e4", color: "black" }]);
    await plan([["e2e4", "c7c5"]]);
    const { ended, games, unplayed } = await report({}, "black");
    expect({ games, unplayed }).toEqual({ games: 1, unplayed: 1 });
    expect(ended).toMatchObject({ games: 1, events: 1, median: 2 });
    expect(plies(ended)).toEqual([3]);
  });
});

describe("first long think", () => {
  test("needs every clock up to it, and a gap afterwards doesn't matter", async () => {
    const moves = "e4 e5 Nf3 Nc6 Bc4 Bc5 O-O Nf6";
    const { report } = await archiveOf([
      { moves, spent: [1, 2, 15, 1] }, // exactly the limit, on move 3
      { moves, spent: [1, 20, null, 1] }, // the gap comes later
      { moves, spent: [1, null, 1, 40] }, // which one was first is unknown
      { moves, spent: [1, 14, 1, 1] },
      { moves, spent: [null, null, null, null] },
      { moves, control: "1/86400", spent: [40] },
    ]);
    const { slow } = await report();
    expect(slow).toMatchObject({ games: 3, events: 2, median: 2.5, short: 1, reached: 0, skipped: { gap: 1, clock: 1, daily: 1 } });
    expect(positions(slow).map(({ games: [{ events }] }) => events.slow)).toEqual([
      { ply: 2, spent: 20, before: 179 }, { ply: 4, spent: 15, before: 177 }]);
  });
});

describe("first costly move", () => {
  test("quiet losses count once, and incomplete analysis is set aside", async () => {
    const moves = "e4 e5 Nf3 Nc6 Bc4 Bc5";
    const { report } = await archiveOf([
      { moves, cps: [0, 0, 0, -100, 0, -300] }, // only the first one
      { moves, cps: [0, 0, 0, 0, 0, -99] },
      { moves, cps: [0], rows: 3 }, // the analysis stops before move 2
      { moves, cps: [0, 0, 0, -150], rows: 5 }, // it stops after the first costly move
      { moves },
      { moves, cps: [0, 0, 300] }, // the opponent's mistake
    ]);
    const { costly } = await report();
    expect(costly).toMatchObject({ games: 4, events: 2, median: 2, short: 2, skipped: { partial: 1, analysis: 1 } });
    expect(positions(costly)).toMatchObject([{ count: 2, games: [{ events: { costly: { ply: 2, loss: 150 } } }, { events: { costly: { loss: 100 } } }] }]);
  });

  test("agrees with Opening weaknesses on the same games", async () => {
    const { report, core } = await archiveOf([1, 5, 9].map((ply) => ({ moves: SHUFFLE, cps: [...Array(ply).fill(0), -120] })));
    const { depth } = await core("openingReport", "tester", {}, "white");
    const { costly } = await report();
    expect([costly.games, costly.events, costly.median]).toEqual([depth.checked, depth.affected, depth.median]);
  });
});

test("the number of moves, ranges, filters and other starting positions", async () => {
  const headers = '[SetUp "1"]\n[FEN "4k3/pppppppp/8/8/8/8/PPPPPPPP/4K3 w - - 0 1"]\n';
  const { report } = await archiveOf([
    { moves: SHUFFLE, cps: [...Array(21).fill(0), -120] }, // on move 11
    { moves: SHUFFLE, cps: [...Array(19).fill(0), -120] }, // on move 10
    { moves: SHUFFLE, cps: [0] },
    { moves: "e4 e5", headers },
  ]);
  const ten = await report(), fifteen = await report({ through: 15 });
  expect(ten).toMatchObject({ games: 3, custom: 1, costly: { games: 3, events: 1, reached: 2, short: 0 } });
  expect(fifteen.costly).toMatchObject({ events: 2, reached: 0, short: 1, median: 10.5 }); // 12 moves were played
  expect(fifteen.costly.ranges.map(({ from, to, games }) => [from, to, games])).toEqual([[1, 5, 0], [6, 10, 1], [11, 15, 1]]);
  expect((await report({}, "white", { last_games: 2 })).costly).toMatchObject({ games: 1 });
  expect((await report({}, "black")).games).toBe(0);
  await expect(report({ through: 12 })).rejects.toThrow("Choose move");
});

test("compares the other events with the end of preparation only in games that have both", async () => {
  const moves = "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6";
  const { report, plan } = await archiveOf([
    { moves, cps: [0, -150] }, // before
    { moves, cps: [0, 0, 0, -150], spent: [1, 30] }, // on the same decision
    { moves, cps: [0, 0, 0, 0, 0, 0, 0, -150] }, // two moves later
    { moves, cps: [0] },
  ]);
  await plan([["", "e2e4"]]);
  const { after } = await report();
  expect(after.costly).toEqual({ games: 3, earlier: 1, same: 1, later: 1, gap: 2 });
  expect(after.slow).toEqual({ games: 1, earlier: 0, same: 1, later: 0, gap: null });
});

test("routes lead to the exact decision and ignore games of other profiles", async () => {
  const { core, ids } = await archiveOf([{ moves: "e4 e5 Nf3 Nc6 Bb5" }]);
  const [route, gone] = await core("depthRoutes", "tester", [{ id: ids[0], ply: 2, plies: [2, 4] }, { id: 999, ply: 0, plies: [] }]);
  expect(route.path.map(({ san }) => san)).toEqual(["e4", "e5"]);
  expect(route).toMatchObject({ root: INITIAL_FEN, played: { san: "Nf3", number: 2, color: "white" } });
  expect(route.positions[2]).toBe(route.path[1].fen.split(" ").slice(0, 4).join(" "));
  expect(Object.keys(route.positions)).toEqual(["2", "4"]);
  expect(gone).toBeNull();
  await core("createProfile", "Other");
  expect(await core("depthRoutes", "other", [{ id: ids[0], ply: 2, plies: [2] }])).toEqual([null]);
  await expect(core("depthRoutes", "tester", Array(26).fill({ id: ids[0], ply: 0, plies: [] }))).rejects.toThrow("fewer");
});

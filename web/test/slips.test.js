// Slips of the finger, resigning too early, links to games and the number of due reviews.
import { describe, expect, it } from "vitest";
import { findLinked, readLink } from "../src/core/links.js";
import { gameMoments } from "../src/core/moments.js";
import { nextTo, pieceAt } from "../src/core/slips.js";
import { lichessRecord, openingArchive, setUp } from "./helpers.js";

const SPANISH = "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Nb8 d4 Nbd7";
const flat = (n, cp) => Array(n).fill(cp);
// 3. Bb5 throws the game away, where the square next to it was best.
const slip = { moves: SPANISH, cps: [...flat(5, 20), -600], best: { 4: { best: "f1c4", line: "Bc4 Nf6" } }, result: "0-1" };

describe("possible slips", () => {
  const fen = "4k3/8/8/8/3Q4/8/4P3/4K3 w - - 0 1";
  it("are moves of the right piece to the square next to the best one", () => {
    expect([pieceAt(fen, "d4"), pieceAt(fen, "e2"), pieceAt(fen, "a1")]).toEqual(["Q", "P", null]);
    expect(nextTo(fen, "d4d7", "d4d8")).toBe(true);
    expect(nextTo(fen, "d4e4", "d4c4")).toBe(false); // two squares away
    expect(nextTo(fen, "d4d8", "d4d8")).toBe(false);
    expect(nextTo(fen, "e2e3", "e2e4")).toBe(false); // for pawns and kings that says nothing
    expect(nextTo(fen, "e1d1", "e1d2")).toBe(false);
    expect(nextTo(fen, "d4d7", null)).toBe(false);
  });

  it("count as slips only once the player says so, and then leave puzzles, training and losses", async () => {
    const { core, ids } = await openingArchive([slip, { moves: SPANISH, cps: [...flat(17, 20), -500], result: "0-1" }]);
    const report = async () => core("courseReport", "tester", {}), puzzles = async () => (await core("puzzleSelection", "tester", {}, "all")).distinct;
    const places = ({ losses }) => losses.groups.map(({ where, games }) => [where, games]);
    const before = await report();
    expect(before.slips).toMatchObject({ open: 1, marked: 0, examples: [{ ply: 4, number: 3, san: "Bb5", best: "Bc4", gameId: ids[0] }] });
    expect(places(before).some(([where]) => where === "slip")).toBe(false);
    expect(await puzzles()).toBe(2);
    const moments = async () => gameMoments(await core("studyGame", "tester", ids[0]));
    expect(await moments()).toMatchObject({ moments: [{ near: true, slip: null, best: "Bc4" }], slips: [] });

    const { key } = before.slips.examples[0];
    await core("markSlip", "tester", key, true);
    const after = await report();
    expect(after.slips).toMatchObject({ open: 0, marked: 1, examples: [] });
    expect(places(after)).toContainEqual(["slip", 1]);
    expect(after.losses.groups.reduce((sum, group) => sum + group.games, 0)).toBe(2);
    expect(await puzzles()).toBe(1);
    expect((await core("dailyPlan", "tester", 10)).remaining).toEqual({ puzzle: 1 });
    expect(await moments()).toMatchObject({ moments: [], slips: [{ san: "Bb5" }] });

    // A mistake stays a mistake, and both answers can be taken back.
    await core("markSlip", "tester", key, false);
    expect((await report()).slips).toMatchObject({ open: 0, marked: 0 });
    expect(await puzzles()).toBe(2);
    await core("markSlip", "tester", key, null);
    expect((await report()).slips).toMatchObject({ open: 1, marked: 0 });
    await expect(core("markSlip", "tester", key, "yes")).rejects.toThrow("Invalid");
  });

  it("are part of a backup, and the newest answer wins", async () => {
    const a = await openingArchive([slip]), { key } = (await a.core("courseReport", "tester", {})).slips.examples[0];
    await a.core("markSlip", "tester", key, true);
    const old = await a.core("exportUserData", "tester"), b = await openingArchive([slip]);
    await b.core("importUserData", "tester", old);
    expect((await b.core("courseReport", "tester", {})).slips.marked).toBe(1);
    await new Promise((resolve) => { setTimeout(resolve, 3); });
    await b.core("markSlip", "tester", key, null);
    await b.core("importUserData", "tester", old);
    expect((await b.core("courseReport", "tester", {})).slips).toMatchObject({ open: 1, marked: 0 });
  });
});

describe("resigning", () => {
  it("was early if the last position was not lost yet", async () => {
    const { core, ids } = await openingArchive([
      { moves: SPANISH, cps: [20], result: "0-1" }, { moves: SPANISH, cps: [...flat(17, 20), -220], result: "0-1" }, { moves: SPANISH, cps: [...flat(17, 20), -600], result: "0-1" },
      { moves: SPANISH, cps: [20], result: "1-0" }, { moves: SPANISH, result: "0-1" }, { moves: SPANISH, cps: [20], rows: 9, result: "0-1" },
      { moves: SPANISH, cps: [-200], color: "black", result: "1-0" }, // good for Black
    ]);
    const { resigned } = await core("courseReport", "tester", {});
    expect(resigned).toMatchObject({ resigned: 4, early: 3, even: 2 });
    expect(resigned.examples.map(({ gameId, chance }) => [gameId, chance])).toEqual([[ids[6], 68], [ids[0], 52], [ids[1], 31]]);
    expect(resigned.examples[1]).toMatchObject({ ply: 20, number: 11, clock: 170 });
  });
});

describe("links to games", () => {
  it("are found in what the apps share", () => {
    const lichess = { site: "lichess", id: "q7ZvsdUF" }, chesscom = { site: "chesscom", id: "123456789" };
    for (const text of ["https://lichess.org/q7ZvsdUF", "lichess.org/q7ZvsdUFabcd", "https://lichess.org/q7ZvsdUF/black#34", "See https://lichess.org/q7ZvsdUF?x=1 now", "https://lichess.org/embed/game/q7ZvsdUF"]) expect(readLink(text), text).toEqual(lichess);
    for (const text of ["https://www.chess.com/game/live/123456789", "https://www.chess.com/live/game/123456789?username=x", "Check out this #chess game: a vs b - https://www.chess.com/live/game/123456789", "https://www.chess.com/analysis/game/live/123456789/analysis",
      "https://www.chess.com/game/123456789", "https://www.chess.com/de/game/daily/123456789"]) expect(readLink(text), text).toEqual(chesscom);
    expect(readLink("https://www.chess.com/game/live/00000001-aaaa-bbbb-cccc-000000000000").id).toBe("00000001-aaaa-bbbb-cccc-000000000000");
    for (const text of ["", "hello", "https://lichess.org/training", "https://lichess.org/analysis", "https://lichess.org/practice/x", "https://lichess.org/@/somebody", "https://www.chess.com/member/game", "https://www.chess.com/member/abc1234567",
      "https://example.com/game/live/123456789", "https://notlichess.org/q7ZvsdUF"]) expect(readLink(text), text).toBe(null);
  });

  it("lead to the game, also by the address of its site", () => {
    const games = [{ id: 1, source: "chesscom", uuid: "u", url: "https://www.chess.com/game/live/123456789" }, { id: 2, source: "lichess", uuid: "lichess:q7ZvsdUF", url: "https://lichess.org/q7ZvsdUF" }];
    expect(["chess.com/live/game/123456789", "lichess.org/q7ZvsdUF", "lichess.org/aaaaaaaa", "chess.com/live/game/12345678"].map((text) => findLinked(games, readLink(text))?.id)).toEqual([1, 2, undefined, undefined]);
  });

  it("bring one game from Lichess", async () => {
    let record = lichessRecord("abcd1234");
    const { core, imported, requests } = await setUp({ sites: () => record }), link = { site: "lichess", id: "abcd1234" };
    expect(await core("findGame", "tester", link)).toBe(null);
    expect(await imported("importLink", link)).toMatchObject({ state: "done", index: { new: 1 } });
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toMatch(/^https:\/\/lichess\.org\/game\/export\/abcd1234\?/);
    expect(JSON.stringify(requests)).not.toContain("ester"); // only the game is named
    const id = await core("findGame", "tester", link);
    expect((await core("game", "tester", id)).moves).toHaveLength(4);
    expect(await imported("importLink", link)).toMatchObject({ state: "done", index: { new: 0, already_here: 1 } });
    record = lichessRecord("zzzz1234", undefined, { white: "Someone", black: "Else" });
    expect(await imported("importLink", { site: "lichess", id: "zzzz1234" })).toMatchObject({ state: "failed", error: expect.stringContaining("Tester didn't play this game") });
    record = lichessRecord("zzzz1234", undefined, { result: "*" });
    expect((await imported("importLink", { site: "lichess", id: "zzzz1234" })).error).toContain("isn't finished");
    record = null;
    expect((await imported("importLink", { site: "lichess", id: "zzzz1234" })).error).toContain("no game with this link");
    expect((await core("syncSources", "tester")).lichess).toBe(""); // one game does not start a regular sync
  });
});

it("counts the reviews that are due", async () => {
  const { core } = await openingArchive([{ moves: SPANISH, cps: [...flat(17, 20), -500], result: "0-1" }]);
  expect(await core("reviewsDue", "tester")).toBe(0);
  const [{ position, game_id: gameId, ply }] = (await core("puzzleSelection", "tester", {}, "all")).order;
  const data = await core("exportUserData", "tester");
  data.puzzle_attempts.push({ position, result: "failed", attempted_at: Date.now() / 1000 - 20 * 86400, time_taken_ms: 900 });
  await core("importUserData", "tester", data);
  expect(await core("reviewsDue", "tester")).toBe(1);
  expect((await core("dailyPlan", "tester", 10)).waiting).toBe(1);
  await core("checkPuzzle", "tester", { gameId, ply, guess: null, timeTaken: 500 });
  expect(await core("reviewsDue", "tester")).toBe(0);
});

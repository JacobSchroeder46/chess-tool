// What mattered in a game, where losses start, moves against the ratings, and the backup reminder.
import { describe, expect, it } from "vitest";
import { againstRatings } from "../src/core/adjusted.js";
import { describeMoment, gameMoments, standing } from "../src/core/moments.js";
import { backupDue } from "../src/core/reminder.js";
import { turningPoint } from "../src/core/turning.js";
import { openingArchive } from "./helpers.js";

const SPANISH = "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Nb8 d4 Nbd7 Nbd2 Bb7";
const flat = (n, cp) => Array(n).fill(cp);

describe("the turning point of a game", () => {
  const white = (ply) => ply % 2 === 1;
  it("is the most costly own move after the last position that was still a game", () => {
    expect(turningPoint([50, 52, 50, 20, 22, 10], white)).toEqual({ ply: 2, single: true });
    // Thrown away, given back, and then lost for good: only the last time counts.
    expect(turningPoint([50, 15, 60, 20, 18], white)).toEqual({ ply: 2, single: true });
    expect(turningPoint([50, 44, 44, 35, 35, 28, 28, 21], white)).toEqual({ ply: 2, single: false });
  });
  it("is missing if the player never fell behind for good", () => {
    expect(turningPoint([50, 20, 55, 48], white)).toBe(null);
    expect(turningPoint([50, 50, 20], white)).toBe(null); // only the opponent's move changed it
  });
});

describe("where losses start", () => {
  it("counts every analyzed loss once, with the position to practice", async () => {
    const { core } = await openingArchive([
      { moves: SPANISH, cps: [...flat(17, 20), -500], result: "0-1" }, // 9. h3
      { moves: SPANISH, cps: [...flat(7, 20), -60, -60, -130, -130, -190, -190, -320], result: "0-1" }, // little by little
      { moves: SPANISH, cps: [0], result: "0-1" }, // resigned or flagged in an even position
      { moves: SPANISH, cps: [...flat(17, 20), -500], result: "1-0" },
      { moves: SPANISH, result: "0-1" },
      { moves: SPANISH, cps: [20, 20, 20, -500], rows: 8, result: "0-1" }, // half an analysis
    ]);
    const { losses } = await core("courseReport", "tester", {});
    expect(losses).toMatchObject({ lost: 5, analyzed: 3 });
    expect(losses.groups.reduce((sum, group) => sum + group.games, 0)).toBe(3);
    const examples = losses.groups.flatMap((group) => group.examples);
    expect(examples).toHaveLength(2);
    const [blunder] = examples.filter((item) => item.single);
    expect(blunder).toMatchObject({ ply: 16, number: 9, loss: 520, from: 52, to: 14, playable: true, opponent: "Rival" });
    // The position can be practiced, and that leaves no score behind.
    const task = { gameId: blunder.gameId, revision: blunder.revision, key: blunder.key, ply: blunder.ply };
    const exercise = await core("beginDaily", "tester", 10, task);
    expect(exercise.fen.startsWith(blunder.key)).toBe(true);
    expect(await core("answerDaily", "tester", exercise.id, "h2h3", 500)).toMatchObject({ correct: false });
    expect((await core("profileSummary", "tester")).puzzles).toBe(0);
  });
});

describe("moments of a game", () => {
  it("describes the costly moves of the player in order, and counts the fine ones", async () => {
    const { core, ids } = await openingArchive([
      { moves: SPANISH, cps: [...flat(7, 30), -110, 40, ...flat(7, 40), 260, -500], result: "0-1" }, // 4. Ba4, then a chance that 9. h3 misses
      { moves: SPANISH, cps: [20], result: "1-0" }, { moves: SPANISH, result: "1-0" },
    ]);
    const game = await core("studyGame", "tester", ids[0]), found = gameMoments(game);
    expect(found).toMatchObject({ moves: 11, fine: 9, turn: 16 });
    expect(found.moments.map(({ ply, san, number, chance }) => [ply, san, number, chance])).toEqual([[6, "Ba4", 4, false], [16, "h3", 9, true]]);
    expect(found.moments.map(describeMoment)).toEqual(["Lost ground while even", "Missed a chance, from better to worse"]);
    expect(gameMoments(await core("studyGame", "tester", ids[1]))).toMatchObject({ moves: 11, fine: 11, moments: [], turn: null });
    expect(gameMoments(await core("studyGame", "tester", ids[2]))).toBe(null);
  });
  it("has one word for every evaluation", () => {
    expect([100, 91, 90, 66, 65, 50, 36, 35, 11, 10, 0].map(standing)).toEqual(["winning", "winning", "better", "better", "even", "even", "even", "worse", "worse", "losing", "losing"]);
  });
});

describe("moves against the ratings", () => {
  const games = (n, wins, theirs) => Array.from({ length: n }, (_, i) => ({ color: "white", result: i < wins ? "win" : "loss", white_rating: 1500, black_rating: theirs }));
  it("compares a group with the player's other games", () => {
    const strong = games(50, 20, 1700), weak = games(50, 20, 1300), compare = againstRatings([...strong, ...weak]);
    expect(compare(strong)).toMatchObject({ games: 50, score: 40, verdict: "above" });
    expect(compare(weak)).toMatchObject({ verdict: "below" });
    expect(compare(weak.slice(0, 4)).verdict).toBe(null);
    expect(compare(games(3, 1, null))).toBe(null);
    expect(againstRatings([])(strong)).toBe(null);
  });
  it("is part of the opening tree, except when a result is chosen", async () => {
    const { core } = await openingArchive([{ moves: SPANISH }, { moves: "d4 d5 c4 e6", result: "0-1" }]);
    const rated = async (params) => (await core("openingTree", "tester", params, "white")).moves.map((move) => move.rated);
    expect(await rated({})).toMatchObject([{ games: 1, score: 0, verdict: null }, { games: 1, score: 100, verdict: null }]);
    expect(await rated({ result: "win" })).toEqual([undefined]);
  });
});

describe("the backup reminder", () => {
  const day = 86_400_000, now = 100 * day, due = (times) => backupDue({ full: null, since: null, later: null, ...times }, now);
  it("waits a week for the first copy and a month for the next", () => {
    expect(due({})).toBe(null);
    expect(due({ since: now - 6 * day })).toBe(null);
    expect(due({ since: now - 8 * day })).toEqual({ days: 8, never: true });
    expect(due({ since: now - 90 * day, full: now - 29 * day })).toBe(null);
    expect(due({ since: now - 90 * day, full: now - 31 * day })).toEqual({ days: 31, never: false });
  });
  it("can be put off for two weeks", () => {
    expect(due({ since: now - 50 * day, later: now - 13 * day })).toBe(null);
    expect(due({ since: now - 50 * day, later: now - 15 * day })).toEqual({ days: 50, never: true });
  });
});

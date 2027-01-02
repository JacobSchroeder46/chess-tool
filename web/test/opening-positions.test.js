// Openings → Positions after moves 5, 10 and 15.
import { expect, test } from "vitest";
import "../src/core/book.js"; // loads slowly, so not within a test's time limit
import { openingArchive } from "./helpers.js";

// 15 moves by each side. The Italian Game is the deepest name these reach.
const line = (opening, plies = 30, shuffle = "Ng1 Ng8 Nf3 Nf6") =>
  [...opening.split(" "), ...Array(10).fill(shuffle.split(" ")).flat()].slice(0, plies).join(" ");
const ITALIAN = "e4 e5 Nf3 Nc6 Bc4 Nf6"; // Italian Game: Two Knights Defense
const SICILIAN = "e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 Nf6";
/** White's score after every ply, from [ply, score] changes. */
const scores = (...changes) => Array.from({ length: 31 }, (_, ply) => changes.findLast(([from]) => from <= ply)?.[1] ?? 0);

async function archiveOf(games) {
  const app = await openingArchive(games);
  return { ...app, report: (options, color = "white", params = {}) => app.core("openingPositions", "tester", params, color, options) };
}

test("each checkpoint has its own sample, from the player's side", async () => {
  const moves = line(ITALIAN);
  const { report } = await archiveOf([
    { moves, cps: scores([10, 50], [20, -100], [30, -101]) },
    { moves, cps: scores([10, -150], [20, 250]) },
    { moves: line(ITALIAN, 20), cps: scores() }, // ends right after Black's tenth move
    { moves: line(ITALIAN, 19), result: "0-1", cps: scores() }, // before it
    { moves, cps: scores(), rows: 12 }, // the analysis stops after move 5
    { moves },
  ]);
  const { checkpoints, waiting, games } = await report();
  expect({ waiting, games }).toEqual({ waiting: 1, games: 6 });
  expect(checkpoints).toEqual([
    { move: 5, games: 5, playable: 4, share: 80, typical: 0, ended: 0, ended_lost: 0, partial: 0 },
    { move: 10, games: 3, playable: 3, share: 100, typical: 0, ended: 1, ended_lost: 1, partial: 1 },
    { move: 15, games: 2, playable: 1, share: 50, typical: 74.5, ended: 2, ended_lost: 1, partial: 1 },
  ]);
  const black = await archiveOf([{ moves, color: "black", cps: scores([10, 150], [20, -300]) }]);
  expect((await black.report({}, "black")).checkpoints.map(({ typical, playable }) => [typical, playable])).toEqual([[-150, 0], [300, 1], [300, 1]]);
  await expect(report({ move: 7 })).rejects.toThrow("Choose move");
});

test("lines go by the deepest named position, across move orders, with their variations", async () => {
  const cps = scores();
  const { report } = await archiveOf([
    { moves: line(ITALIAN), cps },
    { moves: line("Nf3 Nc6 e4 e5 Bc4 Nf6"), cps: scores([10, -200]) }, // the same board by another order
    { moves: line("e4 e5 Nf3 Nc6 Bc4 Bc5", 30, "Ng1 Nb8 Nf3 Nc6"), cps },
    { moves: line(SICILIAN, 30, "Nb3 Ng8 Nd4 Nf6"), cps },
  ]);
  const { lines } = await report();
  expect(lines.map(({ name, games, points, open }) => [name, games, points[0].share, open])).toEqual([["Italian Game", 3, 66.7, true], ["Sicilian Defense", 1, 100, true]]);
  const italian = await report({ line: "Italian Game", move: 5 });
  expect(italian).toMatchObject({ games: 3, checkpoints: [{ games: 3, playable: 2 }, {}, {}], slips: { total: 1 } });
  expect(italian.lines.map(({ name, games }) => [name, games])).toEqual([["Italian Game: Two Knights Defense", 2], ["Italian Game: Giuoco Piano", 1]]);
  const knights = await report({ line: "Italian Game: Two Knights Defense" });
  expect(knights).toMatchObject({ games: 2, lines: [] });
  expect(await report({ line: "Nothing" })).toMatchObject({ games: 0, checkpoints: [{ share: null, typical: null }, {}, {}], lines: [] });
});

test("slips open on the move that lost most, and quiet ones have no costly move", async () => {
  const moves = line(ITALIAN);
  const { report, ids } = await archiveOf([
    { moves, cps: scores([11, -40], [13, -100], [17, -120]) }, // 40, 60 and 20: quiet
    { moves, cps: scores([12, -20], [15, -180]) }, // 160 at once, on White's eighth move
    { moves, cps: scores([3, -150]) }, // already worse at move 5
    { moves, cps: scores([3, -150], [20, 0]) }, // recovered
    { moves, cps: scores() },
  ]);
  const { slips } = await report();
  expect(slips).toMatchObject({ total: 2, quiet: 1, already: 1, recovered: 1, matching: 2, examples: [
    { id: ids[1], before: 0, now: -180, ply: 14, loss: 160, quiet: false },
    { id: ids[0], before: 0, now: -120, ply: 12, loss: 60, total: 120, losses: 3, quiet: true },
  ] });
  expect((await report({ quiet: true })).slips).toMatchObject({ total: 2, matching: 1, examples: [{ id: ids[0] }] });
  expect((await report({ move: 5 })).slips).toMatchObject({ total: 2, already: 0, examples: [{ before: null, ply: 2, loss: 150 }, { ply: 2 }] });
});

test("periods keep empty months, filter the examples and widen with the span", async () => {
  const moves = line(ITALIAN), bad = scores([11, -150]), good = scores();
  const { report, ids } = await archiveOf([{ moves, cps: bad, day: 10 }, { moves, cps: good, day: 11 }, { moves, cps: bad, day: 70 }]);
  const { time, slips } = await report();
  expect(time).toMatchObject({ unit: "month", undated: 0, older: 0 });
  expect(time.periods.map(({ year, month, games, share }) => [year, month, games, share])).toEqual([[2026, 0, 2, 50], [2026, 1, 0, null], [2026, 2, 1, 0]]);
  expect(slips.total).toBe(2);
  const january = await report({ period: time.periods[0].key });
  expect(january.slips).toMatchObject({ total: 1, examples: [{ id: ids[0] }] });
  expect(january.checkpoints[1].games).toBe(3); // only the examples are narrowed
  expect((await report({ period: "month-1" })).period).toBeNull();

  const long = await archiveOf([{ moves, cps: good, day: -700 }, { moves, cps: good, day: 1 }]);
  expect((await long.report()).time).toMatchObject({ unit: "quarter" });
  const ages = await archiveOf([{ moves, cps: good, day: -5000 }, { moves, cps: good, day: 1 }]);
  const { time: years } = await ages.report();
  expect(years).toMatchObject({ unit: "year", older: 1 });
  expect(years.periods).toHaveLength(12);
});

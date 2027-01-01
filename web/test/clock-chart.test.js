import { describe, expect, test } from "vitest";
import { legalChoiceCount } from "../src/core/clock-review.js";
import { legalMoves } from "../src/core/legal.js";
import { chartData, nearestPoint } from "../src/ui/clock-chart-data.js";

describe("legal choices at the decision", () => {
  test.each([
    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -",
    "r3k2r/8/8/8/8/8/8/R3K2R b KQkq -",
    "4k3/8/8/3pP3/8/8/8/4K3 w - d6",
    "1r2k3/P7/8/8/8/8/8/4K3 w - -",
    "4k3/8/8/8/8/8/p7/1R2K3 b - -",
    "4k3/8/8/8/8/8/4r3/4K3 w - -",
  ])("counts moves including checks, special moves and underpromotions for %s", (position) => {
    expect(legalChoiceCount(position)).toBe(legalMoves(position).length);
  });
  test("keeps unrecognized positions out of choice bands", () => {
    expect(legalChoiceCount("bad")).toBeNull();
  });
});

describe("move chart", () => {
  const points = [10, 11, 30, 31, null].map((choices, i) => ({
    choices, gameId: i < 2 ? 1 : 2, phase: i < 2 ? "opening" : "endgame",
    spent: [0, 0, 2.1, 2.1, 600][i], cpl: [0, 0, 60, 100, 2000][i], major: i > 2,
  }));
  test("combines filters without changing the original moves or treating unknown counts as zero", () => {
    expect(chartData(points, "", "few").moves).toEqual(points.slice(0, 1));
    expect(chartData(points, "", "some").moves).toEqual(points.slice(1, 3));
    expect(chartData(points, "endgame", "many", true).moves).toEqual([points[3]]);
    expect(chartData(points, "opening", "", true)).toMatchObject({ games: 0, moves: [], mean: null });
    expect(chartData(points, "", "", true)).toMatchObject({ games: 1, mean: 1050, errors: 2 });
    expect(chartData(points)).toMatchObject({ games: 2, mean: 432, errors: 2, moves: points });
  });

  test("keeps all marks in bounds, including zero-only samples, and cycles identical moves", () => {
    const zero = chartData(points, "opening");
    expect(zero.coords).toEqual([[0, 1], [0, 1]]);
    const { coords, xTicks, yTicks } = chartData(points);
    expect(coords.flat().every((n) => n >= 0 && n <= 1)).toBe(true);
    expect(xTicks.at(-1)).toBeGreaterThanOrEqual(600);
    expect(yTicks.at(-1)).toBeGreaterThanOrEqual(2000);
    const pick = (index) => nearestPoint(coords, 0, 180, 320, 180, index);
    expect([pick(-1), pick(0), pick(1)]).toEqual([0, 1, 0]);
    expect(nearestPoint(coords, 320, 0, 320, 180, -1)).toBe(4);
  });

  test("picks by screen distance on different aspect ratios", () => {
    const coords = [[0, 0.25], [0.25, 0]];
    expect(nearestPoint(coords, 0, 0, 300, 150, -1)).toBe(0);
    expect(nearestPoint(coords, 0, 0, 150, 300, -1)).toBe(1);
  });
});

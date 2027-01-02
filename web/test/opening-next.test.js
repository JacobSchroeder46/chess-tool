import { describe, expect, test } from "vitest";
import { INITIAL_FEN } from "chessops/fen";
import { nextSteps } from "../src/core/opening-next.js";
import { positionKey } from "../src/core/position.js";

const NOW = Date.UTC(2026, 5, 1), day = 86_400_000;
const START = positionKey(INITIAL_FEN);
const row = (key, due, attempts = 1) => ({ key, due, attempts: Array(attempts).fill({ hit: true }) });
const mistake = { kind: "mistake", root: INITIAL_FEN, path: [], responses: [] };
const report = (more) => ({ games: 10, analyzed: 10, weaknesses: [], ...more });
const kinds = (...args) => nextSteps(...args).map((step) => step.kind);

describe("next steps", () => {
  test("reviews come first, and only practiced positions are reviews", () => {
    const steps = nextSteps([row("a", NOW - 1), row("b", 0, 0), row("c", NOW + day)], report({ weaknesses: [mistake] }), null, NOW);
    expect(steps.map((s) => s.kind)).toEqual(["review", "repair", "learn"]);
    expect(steps[0].rows.map((r) => r.key)).toEqual(["a"]);
    expect(steps[2].rows.map((r) => r.key)).toEqual(["b"]);
  });

  test("a mistake is skipped once it has an answer, or is on the board already", () => {
    expect(kinds([row(START, NOW + day)], report({ weaknesses: [mistake] }), null, NOW)).toEqual(["extend"]);
    expect(kinds([row("a", NOW + day)], report({ weaknesses: [mistake] }), START, NOW)).toEqual(["extend"]);
  });

  test("a poor score alone is not something to repair", () => {
    expect(kinds([], report({ weaknesses: [{ ...mistake, kind: "results" }] }), null, NOW)).toEqual(["start"]);
  });

  test("an empty repertoire starts one, and games without analysis ask for it", () => {
    expect(kinds([], report({ analyzed: 0 }), null, NOW)).toEqual(["start", "analyze"]);
    expect(kinds([], report({ games: 0, analyzed: 0 }), null, NOW)).toEqual(["start"]);
  });

  test("when up to date it names the earliest review", () => {
    expect(nextSteps([row("a", NOW + 3 * day), row("b", NOW + day)], report(), null, NOW)).toEqual([{ kind: "extend", next: NOW + day }]);
  });
});

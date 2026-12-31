import { describe, expect, test } from "vitest";
import { clockAt, clockTicks, evalPoint, graphData, mateStarts, plyAt, shownSeries, startingTime } from "../src/ui/graph-data.js";
import { neighbor, shortcutFor } from "../src/ui/shortcuts.js";

describe("the graph", () => {
  const evaluation = (eval_cp, mate_in = null, text = "") => ({ eval_cp, mate_in, text });
  const game = (more) => ({
    time_class: "blitz", time_control: "180+2", analysis: null,
    moves: [["white", 181], ["black", 170.5], ["white", null], ["black", 90]].map(([color, clock]) => ({ color, clock })), ...more,
  });

  test("evaluations stay within the edges", () => {
    expect([35, -120, 800, 2500, -9000, null].map((cp) => evalPoint(evaluation(cp)).value)).toEqual([0.35, -1.2, 8, 8, -8, 0]);
    expect(evalPoint(evaluation(2500, null, "+25.00"))).toEqual({ value: 8, mate: false, text: "+25.00" });
  });

  test("mates are at the edge of the side that wins, also on the board", () => {
    expect([evaluation(null, 3), evaluation(null, -2), evaluation(10_000, 0), evaluation(-10_000, 0)].map(evalPoint)
      .map(({ value, mate }) => [value, mate])).toEqual([[8, true], [-8, true], [8, true], [-8, true]]);
    const evals = [evaluation(20), evaluation(null, 3), evaluation(null, 2), evaluation(900), evaluation(null, 1), evaluation(null, -4)].map(evalPoint);
    expect(mateStarts(evals)).toEqual([1, 4, 5]); // one mark for each stretch
  });

  test("clocks from the start, without moves that have none", () => {
    const { plies, evals, clocks } = graphData(game());
    expect([plies, evals]).toEqual([4, null]);
    expect(clocks).toEqual({
      white: [{ ply: 0, seconds: 180 }, { ply: 1, seconds: 181 }],
      black: [{ ply: 0, seconds: 180 }, { ply: 2, seconds: 170.5 }, { ply: 4, seconds: 90 }],
    });
    expect([0, 1, 2, 3, 4].map((ply) => clockAt(clocks.black, ply))).toEqual([180, 180, 170.5, 170.5, 90]);
    expect(clockAt([{ ply: 2, seconds: 5 }], 1)).toBeNull();
    expect(["600", "180+2", "1/86400", "-", null, "40/7200:3600"].map(startingTime)).toEqual([600, 180, null, null, null, null]);
  });

  test("daily games and games without clocks have no clock line", () => {
    expect(graphData(game({ time_class: "daily" })).clocks).toBeNull(); // time spent, not time left
    expect(graphData(game({ moves: [{ color: "white", clock: null }] })).clocks).toBeNull();
    expect(graphData(game({ moves: [] }))).toEqual({ plies: 0, evals: null, clocks: null });
  });

  test("the choice, as far as there is something to show", () => {
    const both = { evals: [1], clocks: {} };
    expect(["eval", "clocks", "both"].map((choice) => shownSeries(choice, both)))
      .toEqual([{ evals: true, clocks: false }, { evals: false, clocks: true }, { evals: true, clocks: true }]);
    expect(shownSeries("eval", { evals: null, clocks: {} })).toEqual({ evals: false, clocks: true });
    expect(shownSeries("clocks", { evals: null, clocks: null })).toEqual({ evals: false, clocks: false });
  });

  test("from a place in the plot to a ply", () => {
    expect([-50, 30, 79, 81, 130, 999].map((x) => plyAt(x, 30, 100, 1 + 1))).toEqual([0, 0, 1, 1, 2, 2]);
    expect([plyAt(50, 0, 0, 40), plyAt(50, 0, 100, 0)]).toEqual([0, 0]);
  });

  test("clock axis", () => {
    expect(clockTicks(180)).toEqual([0, 60, 120, 180]);
    expect(clockTicks(605)).toEqual([0, 300, 600]);
    for (const longest of [0, 3, 59, 60, 181, 900, 5400, 1e6]) {
      const ticks = clockTicks(longest);
      expect(ticks.length).toBeLessThanOrEqual(4);
      expect(ticks.at(-1)).toBeLessThanOrEqual(longest);
    }
  });
});

describe("shortcuts", () => {
  const inside = (name) => ({ closest: (selector) => (selector.split(", ").includes(name) ? {} : null) });
  const press = (key, state = {}, event = {}) => shortcutFor({ key, target: inside("body"), ...event }, { view: "games", game: true, ...state });

  test("every key", () => {
    expect(["f", "F", " ", "j", "k", "a", "?", "ArrowLeft", "ArrowRight", "Home", "End"].map((key) => press(key)))
      .toEqual(["flip", "flip", "play", "next-game", "previous-game", "analyse", "help", "prev", "next", "first", "last"]);
    for (const key of ["x", "Enter", "Escape", "Tab", "constructor", "ArrowUp"]) expect(press(key), key).toBeNull();
  });

  test("never while typing or with a modifier key", () => {
    for (const name of ["input", "textarea", "select"]) {
      for (const key of ["f", " ", "j", "k", "a", "?", "ArrowLeft"]) expect(press(key, {}, { target: inside(name) }), `${key} in ${name}`).toBeNull();
    }
    expect(press("f", {}, { target: { isContentEditable: true } })).toBeNull();
    for (const modifier of ["ctrlKey", "metaKey", "altKey", "defaultPrevented"]) expect(press("a", {}, { [modifier]: true }), modifier).toBeNull();
  });

  test("puzzles and practice keep their position", () => {
    for (const state of [{ puzzle: true }, { practice: true }]) {
      for (const key of ["ArrowLeft", "ArrowRight", "Home", "End", " ", "j", "k", "a"]) expect(press(key, state), key).toBeNull();
      expect([press("f", state), press("?", state)]).toEqual(["flip", "help"]);
    }
  });

  test("Openings has its own, and an open help window blocks the others", () => {
    expect(["ArrowLeft", "Home", "ArrowRight", "f", " ", "j", "a", "?"].map((key) => press(key, { view: "openings" })))
      .toEqual(["tree-back", "tree-reset", null, null, null, null, null, "help"]);
    expect([press("j", { help: true }), press("?", { help: true })]).toEqual([null, "help"]);
  });

  test("without a game only the list can be used", () => {
    expect(["j", "k", " ", "f", "a", "ArrowLeft"].map((key) => press(key, { game: false }))).toEqual(["next-game", "previous-game", null, null, null, null]);
  });

  test("Space presses a button reached with the keyboard", () => {
    expect(press(" ", {}, { target: inside("button") })).toBeNull();
    expect(press(" ", { clicked: true }, { target: inside("button") })).toBe("play");
    expect(press("j", {}, { target: inside("button") })).toBe("next-game");
  });

  test("a held key repeats steps only", () => {
    expect(["ArrowRight", "j", " ", "a", "f", "?"].map((key) => press(key, {}, { repeat: true }))).toEqual(["next", null, null, null, null, null]);
  });

  test("the next game in the list, across pages", () => {
    const more = { newer: true, older: true }, alone = { newer: false, older: false };
    expect(neighbor([7, 5, 3], 5, 1, alone)).toEqual({ index: 2 });
    expect(neighbor([7, 5, 3], 5, -1, alone)).toEqual({ index: 0 });
    expect([neighbor([7, 5, 3], 3, 1, more), neighbor([7, 5, 3], 7, -1, more)]).toEqual([{ page: 1 }, { page: -1 }]);
    expect([neighbor([7, 5, 3], 3, 1, alone), neighbor([7, 5, 3], 7, -1, alone), neighbor([], 7, 1, alone)]).toEqual([null, null, null]);
    expect(neighbor([7, 5, 3], undefined, 1, more)).toEqual({ index: 0 });
  });
});

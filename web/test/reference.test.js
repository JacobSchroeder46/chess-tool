// Compares reading, hashing and grading with the Python version, on made-up games.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { periodStart } from "../src/core/filters.js";
import { moveColumns, moveDurations, readBoards, readPositions, replay, splitPgn } from "../src/core/pgn.js";
import { parsePosition } from "../src/core/position.js";
import { gradeGame, gradeMove, scoreText, whiteChance } from "../src/core/quality.js";

const reference = JSON.parse(readFileSync(new URL("./reference.json", import.meta.url)));
const score = ([cp, mate = null], best = "a2a3", line = "a3") => ({ cp, mate, best, line });

describe.each(Object.entries(reference.games))("%s", (_, expected) => {
  test("positions", () => {
    const found = readPositions(expected.pgn);
    expect(found.fens.map((fen, i) =>
      [fen, found.zobrist[i], found.pawn_hash[i], found.material[i], found.piece_count[i], found.endgame[i]]))
      .toEqual(expected.positions);
    expect([Boolean(found.skipped), found.incomplete]).toEqual([expected.skipped, expected.incomplete]);
  });

  test("replay", () => {
    const found = replay(expected.pgn);
    expect({ ...found, warning: Boolean(found.warning) }).toEqual(expected.replay);
  });

  test("clocks", () => {
    const { headers, movetext } = splitPgn(expected.pgn);
    expect(moveColumns(headers, movetext, "black", "blitz")).toEqual(expected.columns);
    expect(moveDurations(replay(expected.pgn).moves, headers.TimeControl, "blitz")).toEqual(expected.durations);
  });
});

test("hashes of typed positions", () => {
  for (const [text, hash] of Object.entries(reference.hashes)) expect(parsePosition(text), text).toBe(hash);
  for (const bad of ["", "e4", "xyz/8 w", "99999999999999999999"]) expect(() => parsePosition(bad), bad).toThrow();
});

test("grades of single moves", () => {
  for (const { before, after, white, grade } of reference.grades) {
    expect(gradeMove(score(before), score(after), white), JSON.stringify([before, after, white])).toEqual(grade);
  }
  for (const { score: value, text, chance } of reference.texts) {
    expect(scoreText(score(value))).toBe(text);
    expect(whiteChance(score(value))).toBeCloseTo(chance, 9);
  }
  expect(scoreText(score([0], null, null))).toBe("½-½");
});

test("grades of a whole game", () => {
  const { pgn, scores, rows } = reference.graded_game;
  const { boards, ucis } = readBoards(pgn);
  expect(gradeGame(boards, ucis, scores.map((cp) => score([cp])))).toEqual(rows);
});

test("start of a period", () => {
  for (const { period, now, start } of reference.periods) {
    const [year, month, day, hour, minute] = now;
    const found = new Date(periodStart(period, new Date(year, month - 1, day, hour, minute)) * 1000);
    const two = (n) => String(n).padStart(2, "0");
    expect(`${found.getFullYear()}-${two(found.getMonth() + 1)}-${two(found.getDate())} ${two(found.getHours())}:${two(found.getMinutes())}`,
      `${period} before ${now}`).toBe(start);
  }
});

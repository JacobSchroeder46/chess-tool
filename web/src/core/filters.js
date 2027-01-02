// The filters of the game list: checking them and applying them to games.
// Names and meaning are those of FilterParams and Filters in the Python version,
// so saved filters can move between the two.

import { ECO } from "./pgn.js";
import { parsePosition } from "./position.js";
import { DRAW_CODES } from "./records.js";

const LOW_CLOCK_SECONDS = 60;
const SCRAMBLE_MOVES = 20;
export const SCRAMBLE_WINS = { clock_moves: SCRAMBLE_MOVES, clock_seconds: LOW_CLOCK_SECONDS, result: "win" };

const TERMINATIONS = {
  checkmate: ["checkmated"], timeout: ["timeout"], resignation: ["resigned"], abandoned: ["abandoned"], draw: DRAW_CODES,
};

// --- Checking --------------------------------------------------------------

const text = (max) => (value) => {
  if (typeof value !== "string" || value.length > max) throw new Error(`should be text of at most ${max} characters`);
  return value.trim();
};
const oneOf = (...values) => (value) => {
  if (!values.includes(value)) throw new Error(`should be one of ${values.join(", ")}`);
  return value;
};
const number = (min, max, whole = true) => (value) => {
  const result = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof result !== "number" || !(result >= min && result <= max) || (whole && !Number.isInteger(result))) {
    throw new Error(`should be a ${whole ? "whole " : ""}number from ${min} to ${max}`);
  }
  return result;
};
const flag = (value) => {
  if (![true, false, "true", "false"].includes(value)) throw new Error("should be true or false");
  return value === true || value === "true";
};
const date = (value) => {
  const valid = /^\d{4}-\d\d-\d\d$/.test(value) && new Date(`${value}T00:00:00Z`);
  if (!valid || isNaN(valid) || valid.toISOString().slice(0, 10) !== value) throw new Error("should be a date like 2026-12-31");
  return value;
};
const period = (value) => {
  if (!/^[1-9]\d{0,3}[dmy]$/.test(value)) throw new Error("should look like 30d, 6m or 1y");
  return value;
};
const position = (value) => {
  parsePosition(text(200)(value));
  return value.trim();
};

const FIELDS = {
  time_class: text(20), color: oneOf("white", "black"), result: oneOf("win", "loss", "draw"), opening: text(100),
  has_clk_tags: flag, tag: text(50), scramble: flag, position,
  last_games: number(1, 1_000_000), last_period: period, start_date: date, end_date: date,
  clock_moves: number(1, 1000), clock_seconds: number(0, 1_000_000, false),
  opp_rating_min: number(0, 5000), opp_rating_max: number(0, 5000),
  rating_diff_min: number(-5000, 5000), rating_diff_max: number(-5000, 5000),
  moves_min: number(0, 1000), moves_max: number(0, 1000), termination: oneOf(...Object.keys(TERMINATIONS)),
  endgame: oneOf("K+P", "R+P", "opposite_colored_bishops", "tablebase_le_7"), pieces_max: number(2, 32),
  source: oneOf("chesscom", "lichess"), opponent: text(100), analyzed: oneOf("yes", "no"),
};

/** Keep the known filters that are set, as typed values. Throws on a bad one. */
export function cleanFilters(params) {
  const result = {};
  for (const [name, check] of Object.entries(FIELDS)) {
    const value = params[name];
    if (value === undefined || value === null || value === "") continue;
    try {
      result[name] = check(value);
    } catch (error) {
      throw new Error(`${name}: ${error.message}`);
    }
    if (result[name] === "" || (name === "scramble" && !result[name])) delete result[name];
  }
  return result;
}

// --- Applying --------------------------------------------------------------

/** "30d", "6m" or "1y" before now, in seconds. Months are calendar months. */
export function periodStart(period, now = new Date()) {
  const amount = Number(period.slice(0, -1)), unit = period.slice(-1);
  const start = new Date(now);
  if (unit === "d") {
    start.setDate(start.getDate() - amount);
  } else {
    const day = start.getDate();
    start.setDate(1);
    start.setMonth(start.getMonth() - amount * (unit === "y" ? 12 : 1));
    const lastDay = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
    start.setDate(Math.min(day, lastDay)); // 31 March - 1m = 28 February
  }
  return start.getTime() / 1000;
}

function localMidnight(date, days = 0) {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(year, month - 1, day + days).getTime() / 1000;
}

export const opponentOf = (game) => (game.color === "white" ? game.black : game.color === "black" ? game.white : null);

export function ratings(game) {
  if (!game.color) return { own: null, theirs: null };
  const other = game.color === "white" ? "black" : "white";
  return { own: game[`${game.color}_rating`], theirs: game[`${other}_rating`] };
}

/**
 * Build a function that says whether a game matches cleaned filters. last_games
 * needs the whole list, see selectGames. `withPosition` holds the ids of the
 * games that reach the position in the filter, and `analyzed` has those with an analysis.
 */
export function matcher(filters, withPosition, now = new Date(), analyzed = null) {
  const f = filters;
  const tests = [];
  const range = (min, max, value) => {
    if (min === undefined && max === undefined) return;
    tests.push((game) => {
      const found = value(game);
      return found !== null && found !== undefined && !(found < min) && !(found > max);
    });
  };
  for (const name of ["time_class", "color", "result", "source"]) if (f[name]) tests.push((game) => game[name] === f[name]);
  if (f.opening) {
    const wanted = f.opening.toLowerCase();
    tests.push(ECO.test(f.opening) ? (game) => Boolean(game.eco?.toLowerCase().startsWith(wanted))
      : (game) => Boolean(game.opening?.toLowerCase().includes(wanted)));
  }
  if (f.opponent) tests.push((game) => opponentOf(game)?.toLowerCase() === f.opponent.toLowerCase());
  if (f.has_clk_tags !== undefined) tests.push((game) => game.has_clk === f.has_clk_tags);
  if (f.tag) tests.push((game) => game.tags.some((tag) => tag.toLowerCase() === f.tag.toLowerCase()));
  if (f.scramble) tests.push((game) => game.low_clock_moves >= SCRAMBLE_MOVES && game.result === "win");
  if (f.position) tests.push((game) => withPosition.has(game.id));
  if (f.analyzed) tests.push((game) => analyzed.has(game.id) === (f.analyzed === "yes"));
  if (f.last_period) range(periodStart(f.last_period, now), undefined, (game) => game.sort_time);
  if (f.start_date) range(localMidnight(f.start_date), undefined, (game) => game.sort_time);
  if (f.end_date) {
    const end = localMidnight(f.end_date, 1);
    tests.push((game) => game.sort_time < end);
  }
  if (f.clock_moves !== undefined || f.clock_seconds !== undefined) {
    const seconds = f.clock_seconds ?? LOW_CLOCK_SECONDS, moves = f.clock_moves ?? 1;
    tests.push((game) => game.time_class !== "daily" && game.own_clocks.filter((left) => left <= seconds).length >= moves);
  }
  range(f.opp_rating_min, f.opp_rating_max, (game) => ratings(game).theirs);
  range(f.rating_diff_min, f.rating_diff_max, (game) => {
    const { own, theirs } = ratings(game);
    return own === null || theirs === null ? null : theirs - own;
  });
  range(f.moves_min, f.moves_max, (game) => game.move_count);
  if (f.termination) tests.push((game) => TERMINATIONS[f.termination].includes(game.result_detail));
  if (f.endgame) tests.push((game) => game.endgames.includes(f.endgame));
  range(undefined, f.pieces_max, (game) => game.min_pieces);
  return (game) => tests.every((test) => test(game));
}

export const newestFirst = (a, b) => b.sort_time - a.sort_time || b.id - a.id;

/** The matching games, newest first. */
export function selectGames(games, filters, withPosition, now, analyzed) {
  const found = games.filter(matcher(filters, withPosition, now, analyzed)).sort(newestFirst);
  return filters.last_games ? found.slice(0, filters.last_games) : found;
}

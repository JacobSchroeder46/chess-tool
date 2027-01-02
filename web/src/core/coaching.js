// Insights and puzzles from the games that match a filter, like coaching.py.
//
// Everything is computed when asked, from the deepest analysis of each game. Games
// without an analysis still count for results, but not for centipawn loss (CPL).

import { normalizeMove } from "chessops/chess";
import { parseUci } from "chessops/util";
import { Engine, scorePosition } from "./engine.js";
import { cleanFilters } from "./filters.js";
import { readBoards, replay } from "./pgn.js";
import { positionFen, positionKey, writeUci } from "./position.js";
import * as history from "./puzzle-history.js";
import { motifs } from "./motifs.js";
import { personalLevels, trainingData } from "./training.js";
import { acceptable } from "./lesson.js";
import { capped, gradeMove, scoreText, tenth, whole } from "./quality.js";

const MIN_GAMES = 5; // below this an opening gets no verdict
const MIN_ANALYZED = 3; // analyzed games needed before opening CPL counts
const POOR_SCORE = 40, GOOD_SCORE = 55; // score in %, a draw being half a win
const HIGH_CPL_FACTOR = 1.25; // against the player's own average opening CPL...
const HIGH_CPL_FLOOR = 40; // ...but never flagged below this
const WINNING_CP = 200; // an endgame entered with this much is one to win...
const WINNING_MATERIAL = 2; // ...or with this many pawns of material, if not analyzed
const MIN_PHASE_MOVES = 30;

const SHORT_MATE = 5; // a missed mate that cost nothing is only a puzzle if it was this short
const MISSED_MATE_WEIGHT = 30; // so that missed mates in won positions aren't ranked last
const RECENCY_HALF_LIFE = 180 * 86400; // a mistake half a year older counts half as much

const PHASES = ["opening", "middlegame", "endgame"];
const ENDGAMES = {
  "K+P": "pawn endgames", "R+P": "rook endgames", opposite_colored_bishops: "opposite-colored bishop endgames",
  tablebase_le_7: "endings with few pieces",
};
const FAULTS = { inaccuracy: "inaccuracies", mistake: "mistakes", blunder: "blunders", missed_mate: "missed_mates", missed_win: "missed_wins" };
const LISTS = ["due", "failed", "solved", "all"];

const percent = (part, total) => (total ? tenth((100 * part) / total) : null);
const average = (total, count) => (count ? tenth(total / count) : null);
const sum = (items, value) => items.reduce((total, item) => total + value(item), 0);

/** Win, draw and loss percentages, and the score with draws as half a win. */
export function results(games) {
  const counts = { win: 0, draw: 0, loss: 0 };
  for (const { result } of games) counts[result]++;
  const { win, draw, loss } = counts, total = win + draw + loss;
  return {
    games: total, win: percent(win, total), draw: percent(draw, total), loss: percent(loss, total),
    score: percent(win + draw / 2, total),
  };
}

/** Filtering on the result makes every win rate meaningless, so don't judge by it then. */
export const judgesByScore = (filters) => !(filters.result || filters.scramble);

/** Compare by several values, the first that differs deciding. */
export const orderBy = (values) => (a, b) => {
  const left = values(a), right = values(b);
  const i = left.findIndex((value, n) => value !== right[n]);
  return i < 0 ? 0 : left[i] < right[i] ? -1 : 1;
};

export function groupBy(items, key) {
  const groups = new Map();
  for (const item of items) {
    const name = key(item);
    if (groups.has(name)) groups.get(name).push(item);
    else groups.set(name, [item]);
  }
  return [...groups.values()];
}

// --- One game --------------------------------------------------------------

/**
 * What insights and puzzles need to know about one game: the player's own moves by
 * phase, the endgames reached, and the positions worth a puzzle. `rows` are those of
 * its deepest analysis or null, `positions` its position index or null.
 */
export function summarizeGame(game, rows, positions) {
  const phases = {}, puzzles = [], endgames = {};
  for (const [ply, row] of (rows ?? []).entries()) {
    if (row.mover !== game.color) continue;
    const phase = phases[row.phase] ??= { moves: 0, cpl: 0, ...Object.fromEntries(Object.values(FAULTS).map((name) => [name, 0])) };
    phase.moves++;
    phase.cpl += row.cpl;
    for (const fault of [row.severity, row.missed]) if (fault) phase[FAULTS[fault]]++;

    const before = rows[ply - 1];
    if (before.best_move_uci && (row.severity === "blunder" || row.missed === "missed_win"
      || (row.missed === "missed_mate" && (row.severity || Math.abs(before.mate_in) <= SHORT_MATE)))) {
      puzzles.push({ ply, position: before.position, win_drop: row.win_drop, missed: row.missed,
        themes: motifs(before.position, before.best_move_uci).map((tag) => tag.name) });
    }
  }
  const sign = game.color === "white" ? 1 : -1;
  positions?.endgame.forEach((name, ply) => {
    if (name === "none" || name in endgames) return; // how it was entered is what counts
    const row = rows?.[ply];
    endgames[name] = row ? sign * capped({ cp: row.eval_cp, mate: row.mate_in }) >= WINNING_CP
      : sign * positions.material[ply] >= WINNING_MATERIAL;
  });
  return { phases, puzzles, endgames };
}

// --- Insights --------------------------------------------------------------

export async function insights(archive, profile, params) {
  const [found, summaries] = await Promise.all([archive.find(profile, params), archive.summaries(profile)]);
  // Oldest entry first, which decides between names that are equally common.
  const chosen = found.sort((a, b) => a.id - b.id).map((game) => ({ ...game, ...summaries.get(game.id) }));
  const games = chosen.filter((game) => game.color && game.result);
  const analyzed = chosen.filter((game) => Object.keys(game.phases ?? {}).length);
  const judgeScore = judgesByScore(cleanFilters(params));
  const phases = PHASES.map((phase) => phaseSummary(phase, analyzed));
  const endgames = endgameConversion(games);
  return {
    summary: { ...results(games), analyzed: analyzed.length, cpl: averageCpl(analyzed) },
    openings: openingSummary(games, analyzed, judgeScore), judged_by_score: judgeScore,
    phases, endgames, focus: focusPoints(phases, endgames), min_games: MIN_GAMES,
  };
}

/** Average centipawn loss of these games, over all phases or one. */
function averageCpl(games, phases = PHASES) {
  const parts = games.flatMap((game) => phases.map((phase) => game.phases[phase]).filter(Boolean));
  return average(sum(parts, (part) => part.cpl), sum(parts, (part) => part.moves));
}

/** One entry per ECO code and color, most played first. */
function openingSummary(games, analyzed, judgeScore) {
  const ownAverage = averageCpl(analyzed, ["opening"]);
  return groupBy(games.filter((game) => game.eco), (game) => `${game.eco} ${game.color}`).map((group) => {
    const [{ eco, color }] = group;
    const withCpl = group.filter((game) => Object.keys(game.phases ?? {}).length);
    const names = groupBy(group.filter((game) => game.opening), (game) => game.opening);
    const entry = {
      eco, color, name: names.sort((a, b) => b.length - a.length)[0]?.[0].opening ?? eco, ...results(group),
      analyzed: withCpl.length, cpl: averageCpl(withCpl), opening_cpl: averageCpl(withCpl, ["opening"]),
    };
    return { ...entry, ...openingVerdict(entry, ownAverage, judgeScore) };
  }).sort(orderBy((entry) => [-entry.games, entry.eco, entry.color]));
}

/** "avoid" for a poor score or a high opening CPL, "play" for a good score without that. */
function openingVerdict(entry, ownAverage, judgeScore) {
  if (entry.games < MIN_GAMES) return { verdict: null, reasons: [] };
  const reasons = [];
  if (judgeScore && entry.score <= POOR_SCORE) reasons.push(`scores only ${whole(entry.score)}%`);
  if (entry.analyzed >= MIN_ANALYZED && entry.opening_cpl !== null && ownAverage !== null
    && entry.opening_cpl >= Math.max(HIGH_CPL_FLOOR, HIGH_CPL_FACTOR * ownAverage)) {
    reasons.push(`opening CPL ${whole(entry.opening_cpl)}, your average is ${whole(ownAverage)}`);
  }
  if (reasons.length) return { verdict: "avoid", reasons };
  if (judgeScore && entry.score >= GOOD_SCORE) return { verdict: "play", reasons: [`scores ${whole(entry.score)}%`] };
  return { verdict: null, reasons: [] };
}

function phaseSummary(phase, analyzed) {
  const parts = analyzed.map((game) => game.phases[phase]).filter(Boolean);
  const moves = sum(parts, (part) => part.moves);
  const faults = Object.fromEntries(Object.values(FAULTS).map((name) => [name, sum(parts, (part) => part[name])]));
  return {
    phase, moves, cpl: average(sum(parts, (part) => part.cpl), moves), ...faults,
    mistake_rate: percent(faults.mistakes, moves), blunder_rate: percent(faults.blunders, moves),
  };
}

/** Results by endgame class, and how often an advantage at its start was won. */
function endgameConversion(games) {
  return Object.keys(ENDGAMES).map((endgame) => {
    const reached = games.filter((game) => game.endgames && endgame in game.endgames);
    const winning = reached.filter((game) => game.endgames[endgame]);
    const converted = winning.filter((game) => game.result === "win").length;
    return { endgame, ...results(reached), winning: winning.length, converted, conversion: percent(converted, winning.length) };
  });
}

/** One or two sentences on what stands out. */
function focusPoints(phases, endgames) {
  const points = [];
  const rate = (phase) => phase.mistake_rate + phase.blunder_rate;
  const judged = phases.filter((phase) => phase.moves >= MIN_PHASE_MOVES);
  if (judged.length > 1) {
    const worst = judged.reduce((a, b) => (rate(b) > rate(a) ? b : a));
    if (worst.mistakes + worst.blunders) {
      points.push(`Your weakest phase is the ${worst.phase}: a mistake or blunder on ${whole(rate(worst))}% of moves.`);
    }
  }
  const entered = endgames.filter((endgame) => endgame.winning >= MIN_GAMES);
  if (entered.length) {
    const worst = entered.reduce((a, b) => (b.conversion < a.conversion ? b : a));
    if (worst.conversion < 80) {
      points.push(`You won ${worst.converted} of the ${worst.winning} ${ENDGAMES[worst.endgame]} you entered with an advantage.`);
    }
  }
  return points;
}

// --- Puzzles ---------------------------------------------------------------

/**
 * Positions in which the player went wrong, largest and most recent first.
 *
 * Status "due" is what to work on now: reviews whose time has come, then new
 * puzzles, then ones that went wrong too recently to be due. The answers are left
 * out, so that the page can't give them away.
 */
export async function puzzleSelection(archive, profile, params, status = "all", theme = "", { set = "", level = "" } = {}) {
  if (!LISTS.includes(status)) throw new Error(`The list should be one of ${LISTS.join(", ")}`);
  const [chosen, summaries, attempts, { sets, labels, slips }] = await Promise.all(
    [archive.find(profile, params), archive.summaries(profile), history.loadAttempts(archive, profile), trainingData(archive, profile)]);
  const states = history.puzzleStates(attempts);
  const mistakes = chosen.flatMap((game) => (summaries.get(game.id)?.puzzles ?? []).filter((puzzle) => !slips.has(puzzle.position)).map((puzzle) => ({ ...puzzle, game })));
  const newest = mistakes.reduce((latest, { game }) => Math.max(latest, game.sort_time), 0);
  for (const item of mistakes) {
    const swing = Math.max(item.win_drop, item.missed === "missed_mate" ? MISSED_MATE_WEIGHT : 0);
    item.rank = swing * 0.5 ** ((newest - item.game.sort_time) / RECENCY_HALF_LIFE);
  }
  const unique = new Map(); // the same opening slip in several games is one puzzle
  for (const item of mistakes.sort(orderBy((item) => [-item.rank, -item.game.id, item.ply]))) {
    if (!unique.has(item.position)) unique.set(item.position, { ...item, state: states.get(item.position) ?? history.UNTRIED });
  }
  const personal = personalLevels(attempts), selected = sets.find((s) => s.id === set);
  const members = set ? new Set(selected?.positions) : null;
  const inSet = [...unique.values()].filter((entry) => !members || members.has(entry.position));
  const themes = new Map(), levels = { New: 0, Easy: 0, Medium: 0, Hard: 0 };
  for (const entry of inSet) {
    const custom = labels.get(entry.position);
    if (custom?.themes.length) entry.themes = custom.themes;
    entry.level = custom?.difficulty || personal.get(entry.position) || "New";
    for (const name of entry.themes) themes.set(name, (themes.get(name) ?? 0) + 1);
  }
  const themed = inSet.filter((item) => !theme || item.themes.includes(theme));
  for (const entry of themed) levels[entry.level]++;
  const all = themed.filter((item) => !level || item.level === level);
  const urgency = ({ due, last_result }) => (due ? 0 : last_result === null ? 1 : 2);
  const groups = {
    all,
    solved: all.filter(({ state }) => state.last_result === "solved"),
    failed: all.filter(({ state }) => state.last_result && state.last_result !== "solved"),
    due: all.filter(({ state }) => state.due || state.last_result !== "solved")
      .sort(orderBy(({ state }) => [urgency(state), state.due_at ?? 0])),
  };

  let next_review = null;
  for (const { state } of groups.solved) {
    if (!state.due && (next_review === null || state.due_at < next_review)) next_review = state.due_at;
  }
  return {
    occurrences: mistakes.length, distinct: unique.size, themes: Object.fromEntries(themes), next_review,
    sets: sets.map(({ id, name, positions }) => ({ id, name, size: positions.length })),
    inSet: inSet.length, themed: themed.length, levels,
    counts: Object.fromEntries(Object.entries(groups).map(([name, group]) => [name, group.length])),
    progress: history.progress(attempts),
    // Freeze the order without replaying every game or sending any solutions.
    order: groups[status].map(({ game, ply, position, state, level }) => ({ game_id: game.id, ply, position, state, level })),
  };
}

/** Resolve only the requested slice. An import can change a game between pages. */
export async function puzzlePage(archive, profile, entries) {
  if (!entries.length) return [];
  const games = new Map((await archive.games(profile)).map((game) => [game.id, game]));
  const ids = [...new Set(entries.map((item) => item.game_id))];
  const changed = "This puzzle list has changed. Refresh the list to continue.";
  if (ids.some((id) => !games.has(id))) throw new Error(changed);
  const pgns = await archive.pgns(ids);
  const replays = new Map([...pgns].map(([id, pgn]) => [id, replay(pgn)]));
  return entries.map(({ game_id, ply, position, state }) => {
    const game = games.get(game_id);
    const { fens, moves, chess960 } = replays.get(game_id);
    if (!moves[ply - 1] || positionKey(fens[ply - 1]) !== position) throw new Error(changed);
    return {
      game_id, ply, color: game.color, white: game.white, black: game.black, end_time: game.end_time,
      time_class: game.time_class, url: game.url ?? null, number: moves[ply - 1].number, played: moves[ply - 1].san, chess960, ...state,
      // The move before, so that the board can show what the opponent just did.
      fens: fens.slice(Math.max(0, ply - 2), ply), moves: moves.slice(Math.max(0, ply - 2), ply - 1),
    };
  });
}

/** Same single-list response as the Python app. */
export async function puzzles(archive, profile, params, status = "all", limit = 30) {
  const { order, counts, progress } = await puzzleSelection(archive, profile, params, status);
  return { total: order.length, counts, progress, puzzles: await puzzlePage(archive, profile, order.slice(0, limit)) };
}

/**
 * Judge a move in a puzzle; guess null gives up and shows the answer. The best move
 * is only returned once it no longer spoils anything.
 *
 * Given the time the answer took, it is recorded in the puzzle's history. The page
 * does that for the first answer only: trying again right away is practice.
 */
export async function checkGuess(archive, profile, { gameId, ply, guess, timeTaken = null, expectedPosition, daily }, createEngine, seconds) {
  if (timeTaken !== null && !(Number.isInteger(timeTaken) && timeTaken >= 0)) throw new Error("The time taken should be in milliseconds");
  const { pgn } = await archive.gameRecord(profile, gameId);
  const run = await archive.deepestRun(gameId);
  const before = run?.rows[ply - 1], played = run?.rows[ply];
  if (!played || !before.best_move_uci || (expectedPosition && before.position !== expectedPosition)) {
    throw new Error("There is no such puzzle any more. Refresh the list.");
  }
  const { position, ...result } = await judge(readBoards(pgn), ply, guess, before, played, run.depth, createEngine, seconds);
  if (daily) result.best = before.best_line.split(" ")[0];
  if (expectedPosition && (daily || result.correct || guess === null)) result.themes = motifs(before.position, before.best_move_uci);
  if (timeTaken !== null) {
    const outcome = result.correct ? "solved" : guess === null ? "revealed" : "failed";
    const label = expectedPosition && await archive.get("training", [profile, "label", position]);
    const attempts = await history.recordAttempt(archive, profile, position, outcome, timeTaken, daily);
    if (expectedPosition) result.level = label?.difficulty || personalLevels(attempts).get(position);
    result.state = history.puzzleStates(attempts).get(position);
    result.progress = history.progress(attempts);
  }
  return result;
}

async function judge({ boards, ucis, chess960 }, ply, guess, row, played, depth, createEngine, seconds) {
  const pos = boards[ply - 1], position = positionKey(positionFen(pos));
  const before = { cp: row.eval_cp, mate: row.mate_in, best: row.best_move_uci, line: row.best_line };
  const answer = { best: before.line.split(" ")[0], best_line: before.line, best_text: scoreText(before), missed: played.missed };
  if (guess === null) return { position, verdict: "shown", correct: false, cpl: null, ...answer };
  const parsed = parseUci(guess);
  const move = parsed && normalizeMove(pos, parsed);
  if (!move || !pos.isLegal(move)) throw new Error("That move isn't legal here");
  const uci = writeUci(pos, move, chess960);
  if (uci === before.best) return { position, verdict: "best", correct: true, cpl: 0, ...answer };
  if (uci === played.move_uci) return { position, verdict: "played", correct: false, cpl: played.cpl };

  const after = pos.clone();
  after.play(move);
  if (after.isCheckmate()) return { position, verdict: "best", correct: true, cpl: 0, ...answer };
  // An engine of its own, next to the queue. The stored score is one move earlier,
  // so one less depth looks equally far.
  const engine = await Engine.open(createEngine);
  let score;
  try {
    await engine.newGame(chess960);
    const line = { boards: [...boards.slice(0, ply), after], ucis: [...ucis.slice(0, ply - 1), uci], chess960 };
    ({ score } = await scorePosition(engine, line, ply, Math.max(1, depth - 1), seconds));
  } finally {
    engine.close();
  }
  const grade = gradeMove(before, score, pos.turn === "white");
  const correct = acceptable(grade);
  return {
    position, verdict: correct ? "good" : "wrong", correct, cpl: grade.cpl, text: scoreText(score),
    misses_mate: grade.missed === "missed_mate", ...(correct ? answer : {}),
  };
}

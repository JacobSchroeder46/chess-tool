// The numbers behind the graph under the board. No drawing here: see graph.js.

export const EVAL_LIMIT = 8; // pawns at the top and bottom edge

/** One evaluation as {value, mate, text}: pawns for White, kept within the edges. */
export function evalPoint({ eval_cp: cp, mate_in: mate, text }) {
  const isMate = mate !== null && mate !== undefined;
  // Mate on the board is mate 0, with the winner's side in cp.
  const value = isMate ? ((mate || cp) > 0 ? EVAL_LIMIT : -EVAL_LIMIT)
    : Math.max(-EVAL_LIMIT, Math.min(EVAL_LIMIT, (cp ?? 0) / 100));
  return { value, mate: isMate, text };
}

/** Seconds on both clocks at the start, or null if the time control doesn't say. */
export function startingTime(timeControl) {
  const match = /^(\d+)(?:\+\d+)?$/.exec(timeControl ?? "");
  return match ? Number(match[1]) : null;
}

/**
 * {plies, evals, clocks}. evals has a point per position, or is null without an
 * analysis. clocks has {ply, seconds} per side, or is null: also in daily games, where
 * the recorded times are those spent on a move and not what was left.
 */
export function graphData(game) {
  const evals = game.analysis?.evals.length ? game.analysis.evals.map(evalPoint) : null;
  let clocks = null;
  if (game.time_class !== "daily" && game.moves.some((move) => typeof move.clock === "number")) {
    const first = startingTime(game.time_control);
    clocks = { white: [], black: [] };
    for (const side of Object.values(clocks)) if (first !== null) side.push({ ply: 0, seconds: first });
    game.moves.forEach((move, index) => {
      if (typeof move.clock === "number") clocks[move.color].push({ ply: index + 1, seconds: Math.max(0, move.clock) });
    });
  }
  return { plies: game.moves.length, evals, clocks };
}

/** What to draw: the choice "eval", "clocks" or "both", as far as the game has it. */
export function shownSeries(choice, { evals, clocks }) {
  if (!evals || !clocks) return { evals: Boolean(evals), clocks: Boolean(clocks) };
  return { evals: choice !== "clocks", clocks: choice !== "eval" };
}

/** Time left on a side's clock in the position at this ply. */
export const clockAt = (points, ply) => points.findLast((point) => point.ply <= ply)?.seconds ?? null;

/** The first position of each stretch in which the same side has a forced mate. */
export const mateStarts = (evals) => evals.flatMap((point, ply) =>
  (point.mate && !(evals[ply - 1]?.mate && evals[ply - 1].value === point.value) ? [ply] : []));

/** The ply nearest to a horizontal place in a plot that starts at `left`. */
export function plyAt(x, left, width, plies) {
  if (!(width > 0)) return 0;
  return Math.max(0, Math.min(plies, Math.round(((x - left) / width) * plies)));
}

/** Round values for the clock axis: at most four, from 0 up to the longest time. */
export function clockTicks(longest) {
  const step = [5, 10, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400].find((size) => longest / size <= 3) ?? Math.ceil(longest / 3);
  return Array.from({ length: Math.floor(longest / step) + 1 }, (_, i) => i * step);
}

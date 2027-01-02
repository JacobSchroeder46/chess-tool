// What mattered in one analyzed game, in words a player would use.
import { positionKey } from "./position.js";
import { nextTo } from "./slips.js";
import { turningPoint } from "./turning.js";

const BANDS = [[90, "winning"], [65, "better"], [35, "even"], [10, "worse"], [-1, "losing"]];
/** A word for winning chances in percent. */
export const standing = (chance) => BANDS.find(([from]) => chance > from)[1];
const COSTLY = ["mistake", "blunder", "missed_mate", "missed_win"];

/**
 * game: as sent for the board, with its analysis. Returns null without one, or
 * {moves, fine, turn, moments}: the player's graded moves, how many were fine, the
 * ply before the move that decided a loss, and every costly move in order, those
 * the player called a slip apart. game.slips: [position, slip] for the marked ones.
 */
export function gameMoments(game) {
  const evals = game.analysis?.evals;
  if (!evals || !game.color || evals.length < game.fens.length) return null;
  const white = game.color === "white", chances = evals.map((row) => (white ? row.white_pct : 100 - row.white_pct));
  const own = (ply) => game.moves[ply - 1]?.color === game.color;
  let moves = 0, fine = 0;
  const all = [], marks = new Map(game.slips);
  for (let ply = 1; ply < game.fens.length; ply++) {
    if (!own(ply) || typeof evals[ply].cpl !== "number") continue;
    moves++;
    const { tags, cpl } = evals[ply];
    if (!tags.length) fine++;
    if (!tags.some((tag) => COSTLY.includes(tag))) continue;
    const { san, number, uci } = game.moves[ply - 1], key = positionKey(game.fens[ply - 1]), best = evals[ply - 1].best_move_uci, before = standing(chances[ply - 1]), after = standing(chances[ply]);
    all.push({ ply: ply - 1, san, number, loss: cpl, drop: chances[ply - 1] - chances[ply], from: before, to: after,
      missedMate: tags.includes("missed_mate"), key, best: evals[ply - 1].best,
      slip: marks.get(key) ?? null, near: tags.includes("blunder") && nextTo(game.fens[ply - 1], uci, best),
      // The opponent had just gone wrong, and the chance went by.
      chance: Boolean(ply > 1 && evals[ply - 1].tags.some((tag) => COSTLY.includes(tag))),
      playable: Boolean(evals[ply - 1].best_move_uci && evals[ply - 1].best) });
  }
  return { moves, fine, moments: all.filter((moment) => !moment.slip), slips: all.filter((moment) => moment.slip), turn: game.result === "loss" ? turningPoint(chances, own)?.ply ?? null : null };
}

export function describeMoment({ from, to, chance, missedMate }) {
  const change = from === to ? `lost ground while ${from}` : `from ${from} to ${to}`;
  return `${missedMate ? "Missed a mate, " : chance ? "Missed a chance, " : ""}${change}`.replace(/^./, (letter) => letter.toUpperCase());
}

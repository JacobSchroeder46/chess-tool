// Where a game turned: the last time it was still a game for the side that lost
// it, and the move that ended that. And where the player's losses start.
import { opponentOf } from "./filters.js";
import { whiteChance } from "./quality.js";

export const IN_IT = 40, LOST = 25; // winning chances in percent
const ONE_MOVE = 15; // lost by one move: as much as a blunder
const EXAMPLES = 12;
export const PHASES = ["opening", "middlegame", "endgame"];

/**
 * chances: the player's winning chances in every position, in percent. own(ply):
 * whether the player made the move that led there. Returns null if the player
 * never fell behind for good, or {ply, single}: the board before the player's
 * most costly move on the way down, and whether that move did it alone.
 */
export function turningPoint(chances, own) {
  const last = chances.findLastIndex((chance) => chance >= IN_IT);
  if (last === chances.length - 1) return null;
  let end = chances.findIndex((chance, ply) => ply > last && chance <= LOST);
  if (end < 0) end = chances.length - 1;
  let worst = null;
  for (let ply = last + 1; ply <= end; ply++) {
    const drop = chances[ply - 1] - chances[ply];
    if (own(ply) && drop > 0 && (worst === null || drop > worst.drop)) worst = { ply: ply - 1, drop };
  }
  return worst && { ply: worst.ply, single: worst.drop >= ONE_MOVE };
}

/** For a lost game with a complete analysis: where it was lost, on the board or not. */
export function summarizeTurn(game, run, positions) {
  const rows = run?.rows, count = positions?.fens?.length;
  if (game.result !== "loss" || !rows || !count || rows.length < count) return null;
  const white = game.color === "white";
  const chances = rows.map((row) => { const chance = whiteChance({ cp: row.eval_cp, mate: row.mate_in }); return white ? chance : 100 - chance; });
  const turn = turningPoint(chances, (ply) => rows[ply].mover === game.color);
  if (!turn) return { where: game.result_detail === "timeout" ? "clock" : "other" };
  const before = rows[turn.ply], after = rows[turn.ply + 1];
  return { where: after.phase, ...turn, number: Number(positions.fens[turn.ply].split(" ")[5]), key: before.position,
    loss: after.cpl, from: Math.round(chances[turn.ply]), to: Math.round(chances[turn.ply + 1]), playable: Boolean(before.best_move_uci && before.best_line) };
}

/** For a game the player resigned: their winning chances in the last position. */
export function summarizeResigned(game, run, positions) {
  const fens = positions?.fens, row = run?.rows[fens?.length - 1];
  if (game.result !== "loss" || game.result_detail !== "resigned" || !row) return null;
  const chance = whiteChance({ cp: row.eval_cp, mate: row.mate_in });
  return { ply: fens.length - 1, number: Number(fens.at(-1).split(" ")[5]), chance: Math.round(game.color === "white" ? chance : 100 - chance) };
}

/** games with `resigned` from summarizeResigned. Early means before the position counts as lost. */
export function resignReport(games) {
  const known = games.filter((game) => game.resigned), early = known.filter((game) => game.resigned.chance > LOST)
    .sort((a, b) => b.resigned.chance - a.resigned.chance || newest(a, b));
  return { resigned: known.length, early: early.length, even: early.filter((game) => game.resigned.chance >= IN_IT).length,
    examples: early.slice(0, EXAMPLES).map((game) => ({ gameId: game.id, date: game.end_time, opponent: opponentOf(game), ...game.resigned,
      clock: game.time_class !== "daily" && game.has_clk ? game.own_clocks?.at(-1) ?? null : null })) };
}

const newest = (a, b) => (b.sort_time ?? 0) - (a.sort_time ?? 0) || b.id - a.id;

/** games with a `turn` from summarizeTurn. Every analyzed loss is in exactly one group. */
export function lossReport(games, marks = new Map()) {
  const place = ({ turn }) => (marks.get(turn.key) ? "slip" : turn.where);
  const lost = games.filter((game) => game.result === "loss"), known = lost.filter((game) => game.turn).sort(newest);
  const groups = [...PHASES, "slip", "clock", "other"].map((where) => {
    const group = known.filter((game) => place(game) === where);
    return { where, games: group.length, single: group.filter((game) => game.turn.single).length,
      examples: group.filter((game) => game.turn.ply !== undefined).slice(0, EXAMPLES).map((game) => ({
        gameId: game.id, revision: game.pgn_sha256, date: game.end_time, opponent: opponentOf(game), result: game.result, color: game.color,
        ply: game.turn.ply, number: game.turn.number, key: game.turn.key, loss: game.turn.loss, from: game.turn.from, to: game.turn.to, single: game.turn.single, playable: game.turn.playable })) };
  }).filter((group) => group.games);
  return { lost: lost.length, analyzed: known.length, groups };
}

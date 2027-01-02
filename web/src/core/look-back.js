// What a review of one game can't know: whether its mistakes are a habit.
import { opponentOf } from "./filters.js";
import { canAnalyze } from "./jobs.js";
import { slipMarks } from "./slips.js";

const RECENT = 20, ENOUGH = 5, OFTEN = 3; // losses to look at, needed to say anything, and alike

const newest = (a, b) => (b.sort_time ?? 0) - (a.sort_time ?? 0) || b.id - a.id;

/**
 * repeats: the decisions of this game that also went wrong in other analyzed games,
 * {ply, key, games}. place: {where, games, of}, if it was lost in the same part of
 * the game as several of the latest other analyzed losses.
 */
export async function lookBack(archive, profile, id) {
  const [games, summaries, course, marks] = await Promise.all([archive.games(profile), archive.summaries(profile), archive.course(profile), slipMarks(archive, profile)]);
  const costly = (key) => summaries.get(key)?.puzzles.filter(({ position }) => !marks.get(position)) ?? [], others = new Map();
  for (const game of games) {
    if (game.id === id) continue;
    for (const position of new Set(costly(game.id).map((puzzle) => puzzle.position))) others.set(position, (others.get(position) ?? 0) + 1);
  }
  const repeats = costly(id).filter(({ position }) => others.has(position)).map(({ ply, position }) => ({ ply, key: position, games: others.get(position) }));
  const where = (game) => { const turn = course.get(game.id)?.turn; return turn && !marks.get(turn.key) ? turn.where : null; };
  const own = games.find((game) => game.id === id), lost = own && where(own);
  const recent = games.filter((game) => game.id !== id && where(game)).sort(newest).slice(0, RECENT), same = recent.filter((game) => where(game) === lost).length;
  return { repeats, place: lost && lost !== "other" && recent.length >= ENOUGH && same >= OFTEN ? { where: lost, games: same, of: recent.length } : null };
}

/** The newest game and what is known about it, or null. */
export async function latestGame(archive, profile) {
  const [game] = (await archive.games(profile)).toSorted(newest);
  if (!game) return null;
  const depth = (await archive.analyzedDepths(profile)).get(game.id) ?? null;
  return { id: game.id, date: game.end_time, opponent: opponentOf(game), result: game.result, playable: canAnalyze(game), analyzed: depth, ...(depth ? await lookBack(archive, profile, game.id) : { repeats: [], place: null }) };
}

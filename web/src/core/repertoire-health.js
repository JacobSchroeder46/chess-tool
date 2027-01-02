// How well the saved repertoire holds up, in four separate answers: replies
// covered, moves remembered, how deep it goes, and what happens once it ends.
// They have different samples and units, so there is no combined score.
//
// Games are compared with today's plan, because the question is what to work on
// now. Only "followed" uses the plan that was in effect when the game began.
import { isCostly, loadLines, START } from "./openings.js";
import { median, preparation } from "./opening-depth.js";
import { opponentOf } from "./filters.js";
import { orderBy } from "./coaching.js";
import { legalMoves } from "./legal.js";
import { parsePosition } from "./position.js";
import { PLAY_DECISIONS, planMatcher, repertoireList } from "./repertoire.js";
import { INITIAL_FEN } from "chessops/fen";

export const THROUGH = 10; // own moves looked at, as in Depth and execution
export const FOCUS = 8; // positions in one focused session
const PLAY_ON = 3; // of them played on against Stockfish
const GROUPS = 40; // positions sent per list

const numberAt = (ply) => 1 + Math.floor(ply / 2);

/** Saved position by need: an answer missed last time, one due again, one never tried, or one still fresh. */
function recallState(row, now) {
  if (!row.attempts.length) return "new";
  if (!row.attempts.at(-1).hit) return "missed";
  return row.due <= now ? "due" : "kept";
}

/** The boards that replies to a move lead to, and whether any of them has a saved answer. */
function branches(saved) {
  const known = new Map();
  return (hash, fen) => {
    if (!known.has(hash)) known.set(hash, legalMoves(fen()).some((move) => saved.has(parsePosition(move.fen))));
    return known.get(hash);
  };
}

/** Examples on the same board together, the most frequent first, each with its newest game. */
function byBoard(places) {
  const groups = new Map();
  for (const place of places) {
    const hash = place.line.zobrist[place.ply];
    if (!groups.has(hash)) groups.set(hash, []);
    groups.get(hash).push(place);
  }
  const time = ({ line: { game } }) => game.sort_time ?? 0;
  return [...groups.values()].map((group) => ({ group, newest: group.reduce((a, b) => (time(b) > time(a) ? b : a)) }))
    .sort(orderBy(({ group, newest }) => [-group.length, -time(newest)]))
    .slice(0, GROUPS).map(({ group, newest: { line, ply, ...rest } }) => ({
      count: group.length, ply, move: numberAt(ply), ...rest,
      game: { id: line.game.id, date: line.game.end_time, opponent: opponentOf(line.game), result: line.game.result },
    }));
}

/** The first costly move among the next own moves from `from`. Needs every grade up to it. */
function beyond(line, from) {
  if (!line.cpl) return { waiting: true };
  for (let ply = from; ply < from + 2 * PLAY_DECISIONS && ply + 1 < line.zobrist.length; ply += 2) {
    if (typeof line.cpl[ply + 1] !== "number") return { waiting: true };
    if (isCostly(line, ply)) return { ply, loss: line.cpl[ply + 1] };
  }
  return {};
}

export async function repertoireHealth(archive, profile, params, color, now = Date.now()) {
  const rows = await repertoireList(archive, profile, color);
  if (!rows.length) return { plans: 0 };
  const lines = await loadLines(archive, profile, params, color);
  const saved = new Map(rows.map((row) => [parsePosition(row.key), row]));
  const match = planMatcher(rows), branch = branches(saved), first = color === "white" ? 0 : 1;
  const met = new Map(rows.map((row) => [row.key, 0])), graded = new Map();
  const gaps = [], ends = [], slips = [], endings = [];
  let replies = 0, answered = 0, used = 0, clean = 0, waiting = 0, reached = 0, outside = 0;

  for (const line of lines) {
    if (line.zobrist[0] !== START || !["chess", "standard"].includes(line.game.rules)) continue;
    const plies = [];
    for (let ply = first; ply + 1 < line.zobrist.length && plies.length < THROUGH; ply += 2) plies.push(ply);
    if (!plies.length) continue;

    const dated = [...match(line.game, line)];
    if (dated.length) reached++;
    if (dated.some((d) => !d.prepared)) outside++;

    const prep = preparation(line, plies, match, true), decisions = prep.decisions ?? [];
    if (decisions.length) used++;
    const missing = new Set();
    const reply = (ply) => {
      replies++;
      if (saved.has(line.zobrist[ply])) answered++;
      else { missing.add(ply); gaps.push({ line, ply }); }
    };
    // Black's first decision already answers a move by the opponent.
    if (color === "black" && branch(START, () => INITIAL_FEN)) reply(1);
    for (const { key, ply, uci, prepared } of decisions) {
      met.set(key, met.get(key) + 1);
      if (!prepared) continue;
      if (line.cpl && typeof line.cpl[ply + 1] === "number") {
        const id = `${key} ${uci}`, seen = graded.get(id) ?? { key, uci, places: [], games: 0 };
        seen.games++;
        if (isCostly(line, ply)) seen.places.push({ line, ply, key, loss: line.cpl[ply + 1] });
        graded.set(id, seen);
      }
      if (ply + 2 <= plies.at(-1) && branch(line.zobrist[ply + 1], () => legalMoves(key).find((m) => m.uci === uci).fen)) reply(ply + 2);
    }

    if (!prep.ended) continue;
    const from = prep.ended.ply;
    endings.push(numberAt(from));
    if (!missing.has(from)) ends.push({ line, ply: from });
    const after = beyond(line, from);
    if (after.waiting) waiting++;
    else if (after.ply === undefined) clean++;
    // The saved board just before, where practice can start and play on.
    else slips.push({ line, ply: after.ply, loss: after.loss, from, key: saved.get(line.zobrist[from - 2])?.key ?? null });
  }

  const states = rows.map((row) => ({ key: row.key, root: row.root, path: row.path, due: row.due,
    state: recallState(row, now), met: met.get(row.key) }));
  const order = { missed: 0, due: 0, new: 1, kept: 2 };
  // Answers that slipped away come first, then the positions that come up most.
  const ready = states.filter(({ state, due }) => state !== "kept" && due <= now)
    .sort(orderBy(({ state, met }) => [order[state], -met, state === "missed" ? 0 : 1]));
  const execution = byBoard(slips);
  const playOn = [...new Map(execution.filter(({ key }) => key).map((slip) => [slip.key, slip])).values()].slice(0, PLAY_ON);
  const recall = ready.slice(0, FOCUS - playOn.filter(({ key }) => !ready.slice(0, FOCUS).some((r) => r.key === key)).length);
  const count = (state) => states.filter((row) => row.state === state).length;
  const practiced = rows.length - count("new");

  return {
    plans: rows.length, games: lines.length, used,
    coverage: { replies, answered, missing: replies - answered, examples: byBoard(gaps) },
    recall: { practiced, recalled: practiced - count("missed"), missed: count("missed"), due: ready.filter((r) => r.state !== "new").length,
      fresh: count("new"), next: states.reduce((a, { due }) => (due > now ? Math.min(a, due) : a), Infinity), examples: ready.slice(0, GROUPS) },
    depth: { games: used, ended: endings.length, median: median(endings), atGap: endings.length - ends.length, examples: byBoard(ends) },
    execution: { games: clean + slips.length, clean, waiting, reached, outside, examples: execution },
    // A saved move that usually lost a lot is worth checking before training it further.
    doubtful: [...graded.values()].filter(({ places, games }) => 2 * places.length > games)
      .map(({ places, games }) => ({ ...byBoard(places)[0], graded: games })),
    focus: { recall: recall.map(({ key }) => key), playOn: playOn.map(({ key, from, game }) => ({ key, from, id: game.id })) },
  };
}

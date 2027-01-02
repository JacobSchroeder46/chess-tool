// Where preparation runs out, where a known plan is left, the first long think
// and the first costly move. Four separate questions, each with its own sample.
//
// A game only enters a sample if we could have seen the event in it. A missing
// clock or grade before the event leaves us unable to say which one came first,
// so that game is set aside with a reason. Games without the event stay in.
import { CONTROL_CONFIG, controlGroup } from "./clock.js";
import { orderBy } from "./coaching.js";
import { opponentOf } from "./filters.js";
import { isCostly, loadLines, START } from "./openings.js";
import { replay } from "./pgn.js";
import { positionKey } from "./position.js";
import { planMatcher, repertoireList } from "./repertoire.js";

export const DEPTHS = [10, 15, 20];
const EVENTS = ["ended", "departed", "slow", "costly"];
const RANGE = 5; // moves per group in the summary
const GROUPS = 60; // positions sent per event and range
const GAMES = 5; // games listed per position
const ROUTES = 25; // games replayed per request

const numberAt = (ply) => 1 + Math.floor(ply / 2);

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), mid = Math.floor(sorted.length / 2);
  return (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2;
}

/**
 * Follow the saved plan. Preparation ends at the first own decision without a
 * saved answer after at least one prepared move. Leaving the plan is a
 * different event: there was an answer, and another move was played.
 */
export function preparation(line, plies, match, retrospective) {
  if (!retrospective && !line.game.start_time) return { skip: "start" };
  const last = plies.at(-1);
  const decisions = [...match(line.game, line, retrospective)].filter((d) => d.ply <= last);
  if (!decisions.length) return { skip: "plan" };
  const departed = decisions.find((d) => !d.prepared);
  // The matcher reports each board once. Coming back to one is not a gap.
  const known = new Set(decisions.map((d) => line.zobrist[d.ply]));
  const gap = plies.find((ply) => ply > decisions[0].ply && !known.has(line.zobrist[ply]));
  const ended = gap !== undefined && !(departed && departed.ply < gap) ? { ply: gap } : null;
  return { decisions, ended, departed: departed ? { ply: departed.ply, san: departed.san, planned: departed.planned } : null };
}

/** The first think that is long for the time class. Needs every clock up to it. */
function slowdown(game, data, plies) {
  if (game.time_class === "daily") return { skip: "daily" };
  if (!data?.usable) return { skip: "clock" };
  const { long } = CONTROL_CONFIG[controlGroup(game.time_class)];
  for (const [i, ply] of plies.entries()) {
    const decision = data.decisions[i];
    if (decision?.ply !== ply) return { skip: "gap" };
    if (decision.spent >= long) return { event: { ply, spent: decision.spent, before: decision.before } };
  }
  return { event: null };
}

/** The first move that lost as much as Opening weaknesses asks for. */
function costly(line, plies) {
  if (!line.cpl) return { skip: "analysis" };
  for (const ply of plies) {
    if (typeof line.cpl[ply + 1] !== "number") return { skip: "partial" };
    if (isCostly(line, ply)) return { event: { ply, loss: line.cpl[ply + 1], drop: line.win_drop[ply + 1] ?? null } };
  }
  return { event: null };
}

/** Games with the event, grouped by board across move orders, for one range of moves. */
function byPosition(entries, key) {
  const groups = new Map();
  for (const entry of entries) {
    const hash = entry.line.zobrist[entry.found[key].ply];
    if (!groups.has(hash)) groups.set(hash, []);
    groups.get(hash).push(entry);
  }
  return [...groups.values()].sort(orderBy((g) => [-g.length, -(g[0].line.game.sort_time ?? 0)]));
}

function summarize(entries, key, through) {
  const skipped = {};
  const seen = [], without = { reached: 0, short: 0, left: 0 };
  let games = 0;
  for (const entry of entries) {
    const reason = entry.skips[key];
    if (reason) { skipped[reason] = (skipped[reason] ?? 0) + 1; continue; }
    games++;
    if (entry.found[key]) seen.push(entry);
    else if (key === "ended" && entry.found.departed) without.left++;
    else without[entry.moves >= through ? "reached" : "short"]++;
  }
  const ranges = [];
  for (let from = 1; from <= through; from += RANGE) {
    const to = from + RANGE - 1;
    const inside = seen.filter(({ found }) => numberAt(found[key].ply) >= from && numberAt(found[key].ply) <= to);
    const groups = byPosition(inside, key);
    ranges.push({
      from, to, games: inside.length, positions: groups.length,
      groups: groups.slice(0, GROUPS).map((group) => ({
        count: group.length, move: numberAt(group[0].found[key].ply),
        games: group.slice(0, GAMES).map(({ line: { game }, found }) => ({
          id: game.id, date: game.end_time, opponent: opponentOf(game), result: game.result, events: found,
        })),
      })),
    });
  }
  return { key, games, events: seen.length, median: median(seen.map(({ found }) => numberAt(found[key].ply))), ...without, skipped, ranges };
}

/** Where an event fell compared with the end of preparation, in games that have both. */
function relation(entries, key) {
  const gaps = [];
  for (const { found } of entries) {
    const prep = found.ended ?? found.departed;
    if (prep && found[key]) gaps.push((found[key].ply - prep.ply) / 2);
  }
  const later = gaps.filter((n) => n > 0);
  return { games: gaps.length, earlier: gaps.filter((n) => n < 0).length, same: gaps.filter((n) => n === 0).length,
    later: later.length, gap: median(later) };
}

/**
 * All four events through one of your moves. `retrospective` compares every
 * game with today's plan instead of the one in effect when it began.
 */
export async function openingDepth(archive, profile, params, color, { through = 10, retrospective = false } = {}) {
  if (!DEPTHS.includes(through)) throw new Error(`Choose move ${DEPTHS.join(", ")}.`);
  const [lines, clocks, rows] = await Promise.all([
    loadLines(archive, profile, params, color), archive.clocks(profile), repertoireList(archive, profile, color),
  ]);
  const match = planMatcher(rows), first = color === "white" ? 0 : 1;
  const entries = [];
  let custom = 0, unplayed = 0;
  for (const line of lines) {
    if (line.zobrist[0] !== START) { custom++; continue; }
    const plies = [];
    for (let ply = first; ply + 1 < line.zobrist.length && plies.length < through; ply += 2) plies.push(ply);
    if (!plies.length) { unplayed++; continue; }
    const prep = preparation(line, plies, match, retrospective);
    const slow = slowdown(line.game, clocks.get(line.game.id), plies), loss = costly(line, plies);
    entries.push({
      line, moves: plies.length,
      skips: { ended: prep.skip, departed: prep.skip, slow: slow.skip, costly: loss.skip },
      found: { ended: prep.ended ?? null, departed: prep.departed ?? null, slow: slow.event ?? null, costly: loss.event ?? null },
    });
  }
  return {
    through, retrospective, games: entries.length, custom, unplayed, plans: rows.length,
    events: EVENTS.map((key) => summarize(entries, key, through)),
    after: { slow: relation(entries, "slow"), costly: relation(entries, "costly") },
  };
}

/**
 * The boards for games from the report: how each one got to `ply`, the move
 * played there, and the position key at every ply in `plies`.
 */
export async function depthRoutes(archive, profile, items) {
  if (!Array.isArray(items) || items.length > ROUTES) throw new Error("Open fewer examples at once.");
  const own = new Set((await archive.games(profile)).map(({ id }) => id));
  const wanted = items.filter(({ id }) => own.has(id));
  const pgns = await archive.pgns([...new Set(wanted.map(({ id }) => id))]);
  return items.map(({ id, ply, plies }) => {
    if (!own.has(id)) return null; // deleted or changed since the report
    const { fens, moves } = replay(pgns.get(id));
    if (!moves[ply]) return null;
    const step = ({ san, from, to, uci, number, color }, i) => ({ san, from, to, uci, number, color, fen: fens[i + 1] });
    return {
      root: fens[0], path: moves.slice(0, ply).map(step), played: step(moves[ply], ply),
      positions: Object.fromEntries(plies.filter((p) => fens[p]).map((p) => [p, positionKey(fens[p])])),
    };
  });
}

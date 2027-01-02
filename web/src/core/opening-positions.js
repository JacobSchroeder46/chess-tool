// The position after both sides have made 5, 10 and 15 moves: how good it is for
// the player, by opening line and over time, and where it slipped on the way.
//
// Each checkpoint has its own sample. Games that ended sooner can't be in it, and
// they are often quick losses, so the report counts them next to the sample.
import { median } from "./opening-depth.js";
import { isCostly, loadLines, START } from "./openings.js";
import { opponentOf } from "./filters.js";
import { orderBy } from "./coaching.js";
import { tenth } from "./quality.js";

export const CHECKPOINTS = [5, 10, 15];
export const PLAYABLE = -100; // centipawns for the player: at most a pawn worse
const NAME_PLIES = 2 * CHECKPOINTS.at(-1);
const PERIODS = 12;
const EXAMPLES = 60;

const familyOf = (name) => name.split(":")[0];
const variationOf = (name) => name.split(",")[0];

/** The deepest named position of the game, whatever the move order or the site's name for it. */
function nameLine({ zobrist }, names) {
  for (let ply = Math.min(NAME_PLIES, zobrist.length - 1); ply > 0; ply--) {
    const name = names.get(zobrist[ply]);
    if (name) return name;
  }
  return "Unnamed opening";
}

/** Scores after each checkpoint from the player's side, or why there is none. */
function read(line) {
  const sign = line.game.color === "white" ? 1 : -1;
  return CHECKPOINTS.map((move) => {
    const ply = 2 * move;
    if (!line.evals) return { skip: "analysis" };
    if (ply >= line.zobrist.length) return { skip: "ended" };
    return typeof line.evals[ply] === "number" ? { value: sign * line.evals[ply] || 0 } : { skip: "partial" };
  });
}

function measure(entries, i) {
  const values = entries.map(({ points }) => points[i].value).filter((value) => value !== undefined);
  const playable = values.filter((value) => value >= PLAYABLE).length;
  return { games: values.length, playable, share: values.length ? tenth((100 * playable) / values.length) : null, typical: median(values) };
}

const ended = (entries, i) => entries.filter(({ points }) => points[i].skip === "ended");

/** Calendar months, quarters or years, the finest that fits. Periods without games stay, so that time is to scale. */
function timeline(entries, i) {
  const dated = [];
  let undated = 0;
  for (const entry of entries) {
    if (entry.points[i].value === undefined) continue;
    const time = entry.line.game.sort_time || entry.line.game.end_time;
    if (time) dated.push({ entry, date: new Date(time * 1000) }); else undated++;
  }
  if (!dated.length) return { unit: "month", periods: [], undated, older: 0 };
  const months = dated.map(({ date }) => 12 * date.getFullYear() + date.getMonth());
  const first = months.reduce((a, b) => Math.min(a, b)), last = months.reduce((a, b) => Math.max(a, b));
  const [unit, size] = [["month", 1], ["quarter", 3], ["year", 12]]
    .find(([, size]) => Math.floor(last / size) - Math.floor(first / size) < PERIODS) ?? ["year", 12];
  const end = Math.floor(last / size), start = Math.max(Math.floor(first / size), end - PERIODS + 1);
  const groups = new Map();
  dated.forEach(({ entry }, n) => {
    const key = Math.floor(months[n] / size);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  });
  const periods = [];
  for (let key = start; key <= end; key++) {
    periods.push({ key: `${unit}-${key}`, year: Math.floor((key * size) / 12), month: (key * size) % 12, ...measure(groups.get(key) ?? [], i), entries: groups.get(key) ?? [] });
  }
  const older = [...groups].filter(([key]) => key < start).reduce((n, [, group]) => n + group.length, 0);
  return { unit, periods, undated, older };
}

/**
 * Games that were still playable at the checkpoint before this one and no longer
 * are. The ply is the player's own move that lost most in between, which can be
 * an ordinary inaccuracy when several small losses add up.
 */
function slips(entries, i) {
  const from = CHECKPOINTS[i - 1] ?? 0, found = [];
  let already = 0, recovered = 0;
  for (const { line, points } of entries) {
    const now = points[i].value, before = i ? points[i - 1].value : 0;
    if (now === undefined || before === undefined) continue;
    if (now >= PLAYABLE) { if (before < PLAYABLE) recovered++; continue; }
    if (before < PLAYABLE) { already++; continue; }
    const own = [];
    for (let ply = 2 * from + (line.game.color === "white" ? 0 : 1); ply < 2 * CHECKPOINTS[i]; ply += 2) {
      own.push({ ply, loss: line.cpl[ply + 1] ?? 0, costly: isCostly(line, ply) });
    }
    const worst = own.reduce((a, b) => (b.loss > a.loss ? b : a));
    const { game } = line;
    found.push({
      id: game.id, date: game.end_time, opponent: opponentOf(game), result: game.result, sort: game.sort_time ?? 0,
      before: i ? before : null, now, ply: worst.ply, loss: worst.loss, total: own.reduce((n, { loss }) => n + loss, 0),
      losses: own.filter(({ loss }) => loss > 0).length, quiet: !own.some(({ costly }) => costly),
    });
  }
  return { found: found.sort(orderBy((slip) => [-slip.sort, -slip.id])), already, recovered };
}

function byLine(entries, selected) {
  const groups = new Map();
  for (const entry of entries) {
    if (entry.points[0].skip === "analysis") continue;
    const key = selected ? variationOf(entry.name) : familyOf(entry.name);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  return [...groups].map(([name, group]) => ({
    name, games: group.length, points: CHECKPOINTS.map((_, i) => measure(group, i)),
    // A family's own name as a variation: the game had no more specific one.
    open: name !== selected && name !== "Unnamed opening",
  })).sort(orderBy((line) => [-line.games, line.name]));
}

/**
 * options: move (5, 10 or 15), line (a family, or a variation as listed), period
 * (a key from the timeline) and quiet (only slips without a costly move).
 * names: Zobrist hash -> opening name, from the book.
 */
export async function openingPositions(archive, profile, params, color, names, { move = 10, line = null, period = null, quiet = false } = {}) {
  const i = CHECKPOINTS.indexOf(move);
  if (i < 0) throw new Error(`Choose move ${CHECKPOINTS.join(", ")}.`);
  const all = await loadLines(archive, profile, params, color);
  const standard = all.filter(({ zobrist }) => zobrist[0] === START);
  const entries = standard.map((item) => ({ line: item, name: nameLine(item, names), points: read(item) }))
    .filter(({ name }) => !line || familyOf(name) === line || variationOf(name) === line);
  const { periods, ...time } = timeline(entries, i);
  const chosen = periods.find(({ key }) => key === period);
  const { found, already, recovered } = slips(chosen?.entries ?? entries, i);
  const shown = quiet ? found.filter((slip) => slip.quiet) : found;
  return {
    move, line, period: chosen?.key ?? null, quiet, color,
    games: entries.length, custom: all.length - standard.length,
    waiting: entries.filter(({ points }) => points[0].skip === "analysis").length,
    checkpoints: CHECKPOINTS.map((number, n) => {
      const early = ended(entries, n);
      return { move: number, ...measure(entries, n), ended: early.length, ended_lost: early.filter((entry) => entry.line.game.result === "loss").length,
        partial: entries.filter(({ points }) => points[n].skip === "partial").length };
    }),
    time: { ...time, periods: periods.map(({ entries: _, ...rest }) => rest) },
    lines: line && line !== familyOf(line) ? [] : byLine(entries, line),
    slips: { total: found.length, quiet: found.filter((slip) => slip.quiet).length, already, recovered,
      examples: shown.slice(0, EXAMPLES).map(({ sort, ...slip }) => slip), matching: shown.length },
  };
}

import { opportunities, puzzleData } from "./daily.js";
import { opponentOf } from "./filters.js";
import { repertoireList } from "./repertoire.js";
import { reviewInbox, expandLine } from "./studies.js";
import { positionKey } from "./position.js";

// Midnight boundaries are local calendar dates, even on a 23- or 25-hour day.
export function periods(days, offset, now) {
  if (![7, 30].includes(days) || !Number.isInteger(offset) || offset < 0 || offset > 520) {
    throw new Error("Invalid coaching period.");
  }
  const date = new Date(now);
  const boundary = (delta) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + delta).getTime();
  return Array.from({ length: 2 * days + 1 }, (_, i) => boundary(1 - (offset + 2) * days + i));
}

const score = (items) => ({ n: items.length, hits: items.filter((i) => i.good).length });
const rate = ({ hits, n }) => hits / n;
const minimum = 5;

export function assess(current, previous) {
  if (!current.n) return { advice: "No new examples", priority: 6 };
  if (current.n < minimum) return { advice: "Small sample", priority: 4 };
  const change = previous.n < minimum ? null : Math.round(100 * (rate(current) - rate(previous)));
  if (change !== null && change <= -15) return { advice: "Revisit", priority: 0, change };
  if (rate(current) < 0.7) return {
    advice: previous.n >= minimum && rate(previous) < 0.7 ? "Repeated difficulty" : "Practice", priority: 1, change,
  };
  if (change !== null && change >= 15) return { advice: "Improving", priority: 3, change };
  if (rate(current) >= 0.85) return { advice: "Maintain", priority: 5, change };
  return { advice: "Keep practicing", priority: 2, change };
}

const tips = {
  "Back-rank mate": "Count escape squares and look for a rook or queen entry along the back rank.",
  Mate: "List forcing checks. For each one, test every escape, capture and block.",
  "Double check": "Look for a move that uncovers one check while delivering another.",
  Promotion: "Calculate the pawn race, then check whether an underpromotion works better.",
  Fork: "Look for two targets a single piece can attack. Check whether the attacker can be taken.",
  Pin: "Trace the line to the king and see which defender cannot move.",
  "Discovered attack": "Look behind each movable piece for a line you could open.",
  "Check evasion": "Compare capturing the checker, blocking the line and moving the king.",
  Check: "Calculate the strongest reply to each check before committing.",
};
const order = ["games", "practice", "tests", "recall"];

function summary(days, games, events) {
  const counts = days.map((start) => ({ start, boards: new Set() }));
  for (const e of events) {
    if (e.source !== "games") counts.findLast((d) => d.start <= e.at).boards.add(e.key);
  }
  const activity = counts.map(({ start, boards }) => ({ start, count: boards.size }));
  return {
    start: days[0], end: days.at(-1), activity, active: activity.filter((d) => d.count).length,
    games: games.length, analyzed: games.filter((g) => g.analyzed).length,
    reviews: events.filter((e) => e.source === "reviews").length,
  };
}

// A first answer per board within each category and period. Repeated tries
// can count toward a different day's activity but cannot inflate a trend.
export function comparePeriods(boundaries, games, events) {
  const days = (boundaries.length - 1) / 2;
  const groups = new Map();
  const windows = [days, 0].map((index) => {
    const inside = ({ at }) => at >= boundaries[index] && at < boundaries[index + days];
    const items = events.filter(inside).sort((a, b) => a.at - b.at);
    const data = summary(boundaries.slice(index, index + days), games.filter(inside), items);
    const seen = new Set();
    const unique = items.filter((e) => {
      const key = e.source + "|" + e.key;
      if (e.source === "reviews" || seen.has(key)) return false;
      seen.add(key);
      groups.set(e.source + "|" + e.theme, { source: e.source, theme: e.theme });
      return true;
    });
    data.scores = Object.fromEntries(order.map((s) => [s, score(unique.filter((e) => e.source === s))]));
    data.later = score(unique.filter((e) => e.later));
    return { data, unique };
  });
  const skills = [...groups.values()].map(({ source, theme }) => {
    const [recent, older] = windows.map((w) => w.unique.filter((e) => e.source === source && e.theme === theme));
    const current = score(recent), previous = score(older);
    const tip = source === "recall" ? "Recall the move and explain your plan before checking the saved choices."
      : tips[theme] ?? "Calculate your candidate move and the opponent’s strongest reply.";
    return { source, theme, current, previous, ...assess(current, previous), tip, recent, older };
  }).sort((a, b) => a.priority - b.priority || (b.current.n - b.current.hits) - (a.current.n - a.current.hits)
    || order.indexOf(a.source) - order.indexOf(b.source) || a.theme.localeCompare(b.theme));

  // Give different skills a turn before filling remaining slots. Pick the
  // largest game swing or most recent failed exercise within each group.
  const misses = skills.map((s) => s.recent.filter((e) => !e.good && (e.gameId || e.source === "recall"))
    .sort((a, b) => (b.loss ?? 0) - (a.loss ?? 0) || b.at - a.at));
  const tasks = [], used = new Set();
  while (tasks.length < 3 && misses.some((list) => list.length)) {
    for (const list of misses) {
      const e = list.shift();
      if (!e || used.has(e.key)) continue;
      used.add(e.key);
      tasks.push(e);
      if (tasks.length === 3) break;
    }
  }
  return { current: windows[0].data, previous: windows[1].data, skills, tasks };
}

export async function weeklyReport(archive, profile, days = 7, offset = 0, now = Date.now()) {
  const dates = periods(days, offset, now);
  const inside = (at) => at >= dates[0] && at < dates.at(-1) && at <= now;
  const [{ puzzles, attempts, trained }, studies, repertoire, games, analyzed] = await Promise.all([
    puzzleData(archive, profile), reviewInbox(archive, profile, {}), repertoireList(archive, profile),
    archive.games(profile), archive.compute("weekly", profile,
      (g, hasRun) => hasRun && g.rules === "chess" && inside(g.start_time * 1000),
      (game, run) => opportunities(game, run.rows)),
  ]);
  const records = [], events = [], first = new Map();
  const byId = new Map(games.map((g) => [g.id, g]));
  const source = (game, ply) => ({ gameId: game.id, opponent: opponentOf(game), ply,
    gameDate: game.start_time * 1000, url: game.url, revision: game.pgn_sha256 });
  for (const a of attempts) {
    const at = a.attempted_at * 1000, key = a.position;
    if (!first.has(key)) first.set(key, at);
    if (!inside(at)) continue;
    const p = puzzles.get(key), game = byId.get(p?.game_id);
    events.push({ source: a.test ? "tests" : "practice", at, key, theme: a.test || p?.theme || "Other puzzles",
      good: a.result === "solved", ...(game && source(game, p.ply - 1)) });
  }
  for (const s of studies) {
    if (s.stale) continue;
    const reviews = s.reviews.filter((r) => inside(r.at));
    if (!reviews.length) continue;
    const key = positionKey(expandLine(s.root, s.path, s.chess960).at(-1)?.fen ?? s.root);
    for (const r of reviews) events.push({ source: "reviews", at: r.at, key });
  }
  for (const r of repertoire) {
    for (const a of r.attempts) {
      if (inside(a.at)) events.push({ source: "recall", at: a.at, key: r.key, good: a.hit,
        theme: r.color === "white" ? "White openings" : "Black openings", updated: r.updated });
    }
  }
  for (const game of games) {
    const at = game.start_time * 1000;
    if (!game.start_time || game.rules !== "chess" || !game.color || !inside(at)) continue;
    const decisions = analyzed.get(game.id)?.decisions;
    records.push({ at, analyzed: Boolean(decisions) });
    for (const item of decisions ?? []) {
      if (first.get(item.position) < at) continue;
      events.push({ source: "games", at, key: item.position, loss: item.loss, theme: item.theme,
        good: item.good, later: trained.get(item.theme)?.first < at, ...source(game, item.ply) });
    }
  }
  return comparePeriods(dates, records, events);
}

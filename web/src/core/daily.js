import { loadAttempts, puzzleStates } from "./puzzle-history.js";
import { reviewInbox, expandLine } from "./studies.js";
import { positionKey } from "./position.js";
import { repertoireList } from "./repertoire.js";
import { trainingData } from "./training.js";
import { motifs } from "./motifs.js";
import { acceptable } from "./lesson.js";
import { opponentOf } from "./filters.js";
import { legalMoves } from "./legal.js";
import { openingNeeds } from "./openings.js";
import { median } from "./opening-depth.js";
import { done, startingWith, transact } from "./db.js";

// Pick one observable motif per position. A generic capture or quiet move is
// still a useful puzzle, but too broad to call a test of the same tactic.
const themes = ["Back-rank mate", "Mate", "Double check", "Promotion", "Fork", "Pin", "Discovered attack", "Check evasion", "Check"];
const primary = (names) => themes.find((name) => names.includes(name));
const day = 86400000;
const byDue = (a, b) => (a.due || Infinity) - (b.due || Infinity);

export async function puzzleData(archive, profile) {
  const [summaries, attempts, { labels, seen, slips }] = await Promise.all([
    archive.summaries(profile), loadAttempts(archive, profile), trainingData(archive, profile),
  ]);
  const puzzles = new Map(), trained = new Map(), last = new Map();
  for (const [game_id, summary] of summaries) {
    for (const p of summary.puzzles) {
      if (slips.has(p.position)) continue; // the player knew better
      const prior = puzzles.get(p.position);
      if (prior && prior.win_drop >= p.win_drop) continue;
      const custom = labels.get(p.position)?.themes;
      const theme = primary(custom?.length ? custom : p.themes);
      puzzles.set(p.position, { ...p, game_id, theme });
    }
  }
  for (const a of attempts) {
    last.set(a.position, a);
    const theme = a.test || puzzles.get(a.position)?.theme;
    if (!theme) continue;
    if (!trained.has(theme)) trained.set(theme, { theme, first: a.attempted_at * 1000, practice: 0, solved: 0, tests: 0, passed: 0 });
    const stats = trained.get(theme);
    stats[a.test ? "tests" : "practice"]++;
    if (a.result === "solved") stats[a.test ? "passed" : "solved"]++;
  }
  return { puzzles, attempts, trained, last, seen };
}

/** Seconds one position takes: the usual recent answer, and some time to read the explanation. */
export function pace(attempts) {
  const times = attempts.slice(-40).map((a) => a.time_taken_ms).filter((ms) => ms > 0).map((ms) => Math.min(ms, 180_000) / 1000);
  return (times.length >= 5 ? median(times) : 25) + 15;
}

const AWAY = 7; // days without training that count as a break
const BACKLOG = 15; // waiting reviews, from where on new positions can wait

/**
 * What to train next. goal: 5, 10 or 20 positions, or {minutes: 5, 15 or 30, used: ms trained today}.
 * With more reviews waiting than fit, it takes those that matter most and adds nothing new.
 */
export async function dailyPlan(archive, profile, goal = 10) {
  const timed = typeof goal === "object" && goal !== null;
  if (timed ? ![5, 15, 30].includes(goal.minutes) || !(goal.used >= 0) : ![5, 10, 20].includes(goal)) {
    throw new Error("Choose a daily goal of 5, 10 or 20 positions, or 5, 15 or 30 minutes.");
  }
  const [{ puzzles, attempts, trained, last, seen }, studies, repertoire] = await Promise.all([
    puzzleData(archive, profile), reviewInbox(archive, profile, {}), repertoireList(archive, profile),
  ]);
  const { met, weak } = await openingNeeds(archive, profile, repertoire.map((r) => r.key));
  const repairs = new Map(weak.map((item) => [item.key, item]));
  const now = Date.now(), midnight = new Date(now).setHours(0, 0, 0, 0);
  const states = puzzleStates(attempts), done = new Set(), known = new Set(seen);
  const buckets = { test: [], review: [], retry: [], opening: [], repair: [], puzzle: [] };
  const completed = { test: 0, review: 0, retry: 0, opening: 0, repair: 0, puzzle: 0 };
  let trainedAt = 0;
  function credit(type, key, at) {
    if (at <= now) trainedAt = Math.max(trainedAt, at);
    if (at >= midnight && at <= now && !done.has(key)) {
      completed[type]++;
      done.add(key);
    }
  }
  const prior = new Set();
  for (const a of attempts) {
    credit(a.test ? "test" : repairs.has(a.position) ? "repair" : prior.has(a.position) ? "retry" : "puzzle", a.position, a.attempted_at * 1000);
    prior.add(a.position);
  }
  for (const s of studies) {
    if (s.stale) continue;
    const fen = expandLine(s.root, s.path, s.chess960).at(-1)?.fen ?? s.root;
    const key = positionKey(fen);
    known.add(key);
    for (const review of s.reviews) credit("review", key, review.at);
    if (s.due <= now && legalMoves(fen, "chess", s.chess960).length) {
      buckets.review.push({ type: "review", key, due: s.due, study: s });
    }
  }
  for (const r of repertoire) {
    known.add(r.key);
    for (const a of r.attempts) credit("opening", r.key, a.at);
    if (r.due <= now) buckets.opening.push({ type: "opening", key: r.key, due: r.due,
      root: r.root, path: r.path, color: r.color, updated: r.updated, met: met.get(r.key) ?? 0 });
  }
  // A first costly move that keeps coming back. Answers are kept as puzzle
  // attempts, so it returns on the same schedule and is in every backup.
  for (const item of weak) {
    const state = states.get(item.key);
    if (state && !state.due) continue;
    buckets.repair.push({ type: "repair", ...item, due: state?.due_at * 1000 || 0, previous: last.get(item.key)?.attempted_at ?? null, test: null });
  }
  // Leave one different example for tomorrow, even in a long session.
  // The ordinary Puzzles tab remains available for unrestricted practice.
  const reserved = new Set();
  let unlock = null;
  for (const p of puzzles.values()) {
    const key = p.position, state = states.get(key);
    if (repairs.has(key)) continue;
    if (state && !state.due) continue;
    const first = trained.get(p.theme)?.first;
    const candidate = !state && !known.has(key) && first;
    if (candidate && now < first + day && !reserved.has(p.theme)) {
      reserved.add(p.theme);
      unlock = Math.min(unlock ?? Infinity, first + day);
      continue;
    }
    const fresh = candidate && now - first >= day;
    const type = state ? "retry" : fresh ? "test" : "puzzle";
    buckets[type].push({ type, key, gameId: p.game_id, ply: p.ply, due: state?.due_at * 1000 || 0,
      previous: last.get(key)?.attempted_at ?? null, test: fresh ? p.theme : null, drop: p.win_drop });
  }
  const scheduled = (item) => item.due > 0 || item.type === "review";
  const waiting = Object.values(buckets).flat().filter(scheduled).length;
  const left = timed ? goal.minutes * 60 - goal.used / 1000 : 0;
  const size = timed ? done.size + (left > 0 ? Math.ceil(left / pace(attempts)) : 0) : goal;
  const catchUp = waiting >= BACKLOG && waiting > size - done.size;
  buckets.retry.sort(catchUp ? (a, b) => b.drop - a.drop : byDue);
  buckets.review.sort(byDue);
  // Reviews before new answers, and those your games reach most before the others.
  buckets.opening.sort((a, b) => Number(!a.due) - Number(!b.due) || b.met - a.met || a.due - b.due);
  buckets.repair.sort((a, b) => Number(!a.due) - Number(!b.due) || b.games - a.games || a.ply - b.ply);
  buckets.puzzle.sort((a, b) => b.drop - a.drop);
  buckets.test.sort((a, b) => trained.get(a.test).tests - trained.get(b.test).tests || b.drop - a.drop);
  // Recompute after each answer. Prefer fewer completed items within the
  // same priority, so even a short session mixes kinds of work.
  const plan = [], used = new Set(done), counts = { ...completed };
  const queues = Object.keys(buckets);
  while (plan.length + done.size < size) {
    const choices = [];
    for (const type of queues) {
      const queue = buckets[type];
      while (queue.length && used.has(queue[0].key)) queue.shift();
      if (!queue.length) continue;
      const late = catchUp && !scheduled(queue[0]) ? 1000 : 0;
      const priority = late + (type === "test" && counts.test === 0 ? -1 : counts[type] + (queue[0].due ? 0 : 1));
      choices.push({ priority, type });
    }
    if (!choices.length) break;
    const { type } = choices.sort((a, b) => a.priority - b.priority)[0];
    const item = buckets[type].shift();
    counts[type]++;
    used.add(item.key);
    plan.push(item);
  }
  const remaining = {};
  for (const { type } of plan) remaining[type] = (remaining[type] ?? 0) + 1;
  const away = trainedAt ? Math.floor((now - trainedAt) / day) : 0;
  return { goal: timed ? null : goal, done: done.size, remaining, next: plan[0] ?? null, unlock,
    waiting, catchUp, away: away >= AWAY ? away : 0 };
}

/** How many reviews are due now. Quick for a profile that has never trained. */
export async function reviewsDue(archive, profile) {
  const stores = ["puzzle_history", "studies", "repertoire"];
  const counts = await transact(archive.db, stores, "readonly", (tx) => Promise.all(stores.map((name) => done(tx.objectStore(name).count(startingWith(profile))))));
  return counts.some(Boolean) ? (await dailyPlan(archive, profile)).waiting : 0;
}

// Analyze all eligible decisions, including successes. Restricting the
// denominator to generated mistake puzzles would guarantee a biased result.
export function opportunities(game, rows) {
  const decisions = [];
  for (let ply = 1; ply < rows.length; ply++) {
    const row = rows[ply], before = rows[ply - 1];
    if (row.mover !== game.color || !before.best_move_uci) continue;
    const theme = primary(motifs(before.position, before.best_move_uci).map((m) => m.name));
    if (theme) decisions.push({ ply: ply - 1, theme, position: before.position, good: acceptable(row), loss: row.cpl });
  }
  return { decisions };
}

export async function skillReport(archive, profile) {
  const { trained, attempts } = await puzzleData(archive, profile);
  if (!trained.size) return [];
  const first = new Map();
  for (const a of attempts) if (!first.has(a.position)) first.set(a.position, a.attempted_at * 1000);
  const since = Math.min(...[...trained.values()].map((t) => t.first));
  const games = await archive.games(profile);
  const summaries = await archive.compute("tactics", profile,
    (g, analyzed) => analyzed && g.rules === "chess" && g.start_time * 1000 > since,
    (game, run) => opportunities(game, run.rows));
  for (const t of trained.values()) Object.assign(t, { games: [], repeats: 0, good: 0 });
  for (const game of games) {
    const seen = new Set(), started = game.start_time * 1000;
    for (const item of summaries.get(game.id)?.decisions ?? []) {
      const t = trained.get(item.theme);
      if (!t || started <= t.first || seen.has(item.position)) continue;
      seen.add(item.position);
      if (first.get(item.position) < started) { t.repeats++; continue; }
      t.games.push({ gameId: game.id, date: game.start_time, opponent: opponentOf(game), ply: item.ply,
        loss: item.loss, position: item.position, good: item.good });
      if (item.good) t.good++;
    }
  }
  return [...trained.values()].sort((a, b) => b.practice - a.practice);
}

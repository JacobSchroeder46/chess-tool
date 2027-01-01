// Extended Trends analytics: joint 7x6 day-by-hour heatmap, game-by-game
// session fatigue curve with analysis coverage, and losing-streak break-rule
// comparison (M6 · #23, #24, #30).
//
// Keeps trends.js untouched for Python parity tests while using the same
// session grouping, rating-change and result-filter rules.

import { groupBy, judgesByScore, orderBy, results } from "./coaching.js";
import { cleanFilters, opponentOf } from "./filters.js";
import { tenth } from "./quality.js";
import { DEFAULT_GAP, groupSessions } from "./trends.js";

export const SHORT_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const FULL_DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
export const HOUR_BLOCKS = ["00–04", "04–08", "08–12", "12–16", "16–20", "20–24"];
const HOURS_PER_BLOCK = 4;
const NEW_RATING_GAMES = 10;
const FATIGUE_LABELS = ["Game 1", "Game 2", "Game 3", "Game 4", "Game 5", "Game 6", "Game 7+"];
const STREAK_LABELS = ["0 losses", "1 loss", "2 losses", "3 losses", "4+ losses"];
const BREAK_THRESHOLDS = [1, 2, 3];
const MIN_MARGIN_GAMES = 5;
const MIN_QUALITY_NOTE = 5;

function withRatingChanges(games) {
  const finished = games.filter((game) => game.color && game.result)
    .sort(orderBy((game) => [game.source, game.time_class, game.rules, game.sort_time, game.id]));
  const own = (game) => game[`${game.color}_rating`] ?? null;
  return groupBy(finished, (game) => `${game.source} ${game.time_class} ${game.rules}`).flatMap((rated) => rated.map((game, i) => {
    let change = game.rating_change ?? null;
    if (game.source === "chesscom") change = i && own(game) !== null && own(rated[i - 1]) !== null ? own(game) - own(rated[i - 1]) : null;
    return { ...game, rating_change: i < NEW_RATING_GAMES ? null : change };
  }));
}

function readQuality(summary) {
  const phases = Object.values(summary?.phases ?? {});
  let moves = 0, cplSum = 0, faults = 0;
  for (const p of phases) {
    moves += p.moves;
    cplSum += p.cpl;
    faults += p.mistakes + p.blunders;
  }
  return { analyzed: moves > 0, moves, cplSum, faults, avgCpl: moves ? tenth(cplSum / moves) : null };
}

function summarizeBucket(items) {
  let analyzed = 0, moves = 0, cplSum = 0, faults = 0, ratedGames = 0, ratingNet = 0;
  for (const item of items) {
    if (item.quality.analyzed) {
      analyzed++;
      moves += item.quality.moves;
      cplSum += item.quality.cplSum;
      faults += item.quality.faults;
    }
    if (item.rating_change !== null) {
      ratedGames++;
      ratingNet += item.rating_change;
    }
  }
  const base = results(items);
  return {
    ...base,
    margin: base.games >= MIN_MARGIN_GAMES ? Math.round(100 / Math.sqrt(base.games)) : null,
    analyzed,
    moves,
    cpl: moves ? tenth(cplSum / moves) : null,
    errorRate: moves ? tenth((100 * faults) / moves) : null,
    ratedGames,
    ratingNet: ratedGames ? ratingNet : null,
  };
}

function buildHeatmap(games) {
  const grid = Array.from({ length: 7 }, (_, day) =>
    Array.from({ length: 6 }, (_, block) => ({ day, block, items: [] })));
  for (const game of games) {
    const when = new Date(game.start * 1000);
    const day = (when.getDay() + 6) % 7;
    const block = Math.floor(when.getHours() / HOURS_PER_BLOCK);
    grid[day][block].items.push(game);
  }
  const cells = grid.map((row) => row.map(({ day, block, items }) => {
    const sorted = [...items].sort((a, b) => b.end - a.end || b.id - a.id);
    return {
      day,
      block,
      dayLabel: FULL_DAYS[day],
      shortDay: SHORT_DAYS[day],
      hourLabel: HOUR_BLOCKS[block],
      ...summarizeBucket(items),
      examples: sorted.slice(0, 5).map((g) => ({
        gameId: g.id,
        date: g.end,
        opponent: g.opponent,
        color: g.color,
        result: g.result,
        timeClass: g.time_class,
        cpl: g.quality.avgCpl,
      })),
    };
  }));
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "Local time";
  return { days: SHORT_DAYS, blocks: HOUR_BLOCKS, timezone, cells };
}

function buildFatigueCurve(sessions, timeClass) {
  const buckets = FATIGUE_LABELS.map(() => []);
  for (const session of sessions) {
    session.forEach((game, idx) => {
      if (!game.counted) return;
      if (timeClass && game.time_class !== timeClass) return;
      buckets[Math.min(idx, FATIGUE_LABELS.length - 1)].push(game);
    });
  }
  const rows = buckets.map((items, i) => ({ label: FATIGUE_LABELS[i], index: i + 1, ...summarizeBucket(items) }));
  const early = summarizeBucket([...buckets[0], ...buckets[1]]);
  const late = summarizeBucket([...buckets[4], ...buckets[5], ...buckets[6]]);
  let note = null;
  if (early.analyzed >= MIN_QUALITY_NOTE && late.analyzed >= MIN_QUALITY_NOTE && early.cpl !== null && late.cpl !== null) {
    const delta = Math.round(late.cpl - early.cpl);
    if (Math.abs(delta) >= 8) {
      note = delta > 0
        ? `Analyzed games from Game 5 onward averaged ${Math.round(late.cpl)} CPL (${late.analyzed} games) vs ${Math.round(early.cpl)} CPL in Games 1–2 (${early.analyzed} games).`
        : `Analyzed games from Game 5 onward averaged ${Math.round(late.cpl)} CPL (${late.analyzed} games) vs ${Math.round(early.cpl)} CPL in Games 1–2 (${early.analyzed} games).`;
    }
  }
  return { rows, note };
}

function buildStreaksAndRules(sessions) {
  const streakBuckets = STREAK_LABELS.map(() => []);
  const tagged = [];
  for (const session of sessions) {
    let losses = 0;
    for (const game of session) {
      if (game.counted) {
        streakBuckets[Math.min(losses, STREAK_LABELS.length - 1)].push(game);
        tagged.push({ game, losses });
      }
      losses = game.result === "loss" ? losses + 1 : 0;
    }
  }
  const streaks = streakBuckets.map((items, i) => ({ label: STREAK_LABELS[i], losses: i, ...summarizeBucket(items) }));
  const breakRules = BREAK_THRESHOLDS.map((threshold) => ({
    threshold,
    after: summarizeBucket(tagged.filter((t) => t.losses >= threshold).map((t) => t.game)),
    otherwise: summarizeBucket(tagged.filter((t) => t.losses < threshold).map((t) => t.game)),
  }));
  return { streaks, breakRules };
}

/**
 * Extended Trends report: 7x6 local schedule heatmap, game-by-game session
 * fatigue quality curve (per time class or all live), and break-rule simulator.
 */
export async function habitsReport(archive, profile, params = {}, gapMinutes = DEFAULT_GAP) {
  gapMinutes = Number(gapMinutes);
  if (!(gapMinutes >= 1 && gapMinutes <= 1440)) throw new Error("The break between sessions should be from 1 to 1440 minutes");

  const [everything, chosen, summaries] = await Promise.all([
    archive.games(profile),
    archive.find(profile, params),
    archive.summaries(profile),
  ]);
  const counted = new Set(chosen.map((game) => game.id));
  const rated = withRatingChanges(everything);
  const live = [];
  let dailyCounted = 0;

  for (const game of rated) {
    const isCounted = counted.has(game.id);
    if (game.time_class === "daily") {
      if (isCounted) dailyCounted++;
      continue;
    }
    live.push({
      id: game.id,
      color: game.color,
      result: game.result,
      time_class: game.time_class,
      opponent: opponentOf(game),
      rating_change: game.rating_change,
      start: game.start_time ?? game.end_time ?? game.sort_time,
      end: game.end_time ?? game.sort_time,
      counted: isCounted,
      quality: readQuality(summaries.get(game.id)),
    });
  }

  const countedLive = live.filter((game) => game.counted);
  const sessions = groupSessions(live, gapMinutes).filter((s) => s.some((g) => g.counted));
  const judgedByScore = judgesByScore(cleanFilters(params));

  // Count distinct live time controls in the filtered set for consistent-control fatigue curves.
  const controlCounts = new Map();
  for (const g of countedLive) controlCounts.set(g.time_class, (controlCounts.get(g.time_class) ?? 0) + 1);
  const timeClasses = [...controlCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, games]) => ({ name, games }));

  const fatigueByControl = { all: buildFatigueCurve(sessions, "") };
  for (const { name } of timeClasses) {
    // Re-group sessions within the single time control so "Game 3 of a blitz session" is exact.
    const sameControlSessions = groupSessions(live.filter((g) => g.time_class === name), gapMinutes)
      .filter((s) => s.some((g) => g.counted));
    fatigueByControl[name] = buildFatigueCurve(sameControlSessions, name);
  }

  const { streaks, breakRules } = buildStreaksAndRules(sessions);
  const analyzedGames = countedLive.filter((g) => g.quality.analyzed).length;

  return {
    judgedByScore,
    coverage: {
      liveGames: countedLive.length,
      analyzedGames,
      dailyExcluded: dailyCounted,
      gapMinutes,
    },
    heatmap: buildHeatmap(countedLive),
    timeClasses,
    fatigueByControl,
    streaks,
    breakRules,
  };
}

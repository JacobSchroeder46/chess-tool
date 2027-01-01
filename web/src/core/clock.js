// Time-management analysis and personalized clock-pressure drills.
//
// Uses live game clock tags (remaining time after each move) together with
// parsed time controls (base + increment) and saved Stockfish move grades.
// Daily games are excluded from live time-pressure metrics because their clock
// tags record time spent on a move rather than remaining clock.

import { INITIAL_FEN } from "chessops/fen";
import { checkGuess, orderBy } from "./coaching.js";
import { opponentOf } from "./filters.js";
import { moveDurations, parseTimeControl, replay } from "./pgn.js";
import { positionKey } from "./position.js";
import { scoreText, tenth } from "./quality.js";
import { markSeen } from "./training.js";

export const CONTROL_ORDER = ["bullet", "blitz", "rapid", "other"];
export const CONTROL_CONFIG = {
  bullet: { label: "Bullet", low: 15, plenty: 45, quick: 2, long: 8, drillSeconds: 10 },
  blitz: { label: "Blitz", low: 30, plenty: 90, quick: 3, long: 15, drillSeconds: 15 },
  rapid: { label: "Rapid", low: 60, plenty: 300, quick: 5, long: 30, drillSeconds: 25 },
  other: { label: "Other live", low: 180, plenty: 600, quick: 10, long: 60, drillSeconds: 30 },
};

const MIN_SAMPLE = 5;
const MAX_EXAMPLES = 6;
const MAX_DRILL_POOL = 8;
const MISSED_MATE_WEIGHT = 30;

const percent = (part, total) => (total ? tenth((100 * part) / total) : null);
const average = (total, count) => (count ? tenth(total / count) : null);

export function controlGroup(timeClass) {
  if (timeClass === "daily") return "daily";
  return ["bullet", "blitz", "rapid"].includes(timeClass) ? timeClass : "other";
}

export function formatCutoff(seconds) {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60), secs = seconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function isMajorError(decision) {
  return Boolean(decision.graded && (
    decision.severity === "mistake"
    || decision.severity === "blunder"
    || decision.missed === "missed_win"
    || decision.missed === "missed_mate"
  ));
}

export function drillBudget(cfg, beforeClock) {
  if (beforeClock !== null && beforeClock !== undefined && beforeClock <= cfg.low) {
    return Math.max(5, Math.min(cfg.drillSeconds, Math.ceil(beforeClock)));
  }
  return cfg.drillSeconds;
}

/**
 * Compute before-move remaining clock and elapsed think time for every move in
 * a live game. Returns null entries wherever a clock tag was missing, the
 * preceding same-side tag was missing, time was added, or the time control
 * could not be parsed.
 */
export function moveClockPairs(moves, timeControl, timeClass) {
  if (timeClass === "daily") return moves.map(() => ({ before: null, after: null, spent: null }));
  const parsed = parseTimeControl(timeControl);
  if (!parsed) return moves.map(() => ({ before: null, after: null, spent: null }));
  const durations = moveDurations(moves, timeControl, timeClass);
  const left = { white: parsed.base, black: parsed.base };
  return moves.map(({ color, clock }, i) => {
    const before = left[color];
    left[color] = clock;
    const spent = durations[i];
    if (before === null || clock === null || spent === null) {
      return { before: null, after: clock, spent: null };
    }
    return { before: tenth(before), after: tenth(clock), spent: tenth(spent) };
  });
}

/**
 * Extract usable own-side clock decisions and align each with its Stockfish
 * grade. For move index i, the pre-move position is ply i and the played move's
 * grade is in row i + 1.
 */
export function summarizeGameClocks(game, run, pgn) {
  if (!game.color || game.time_class === "daily" || !game.has_clk || !pgn) {
    return { usable: false, parsed: false, decisions: [], skippedMoves: 0 };
  }
  const parsed = parseTimeControl(game.time_control);
  if (!parsed) return { usable: false, parsed: false, decisions: [], skippedMoves: 0 };
  const shown = replay(pgn);
  const pairs = moveClockPairs(shown.moves, game.time_control, game.time_class);
  const decisions = [];
  let skippedMoves = 0;

  for (let i = 0; i < shown.moves.length; i++) {
    const move = shown.moves[i];
    if (move.color !== game.color) continue;
    const { before, after, spent } = pairs[i];
    if (before === null || after === null || spent === null) {
      skippedMoves++;
      continue;
    }
    const rowBefore = run?.rows[i];
    const rowAfter = run?.rows[i + 1];
    const graded = Boolean(
      rowBefore && rowAfter
      && rowAfter.mover === game.color
      && rowAfter.move_uci === move.uci
      && Number.isFinite(rowAfter.cpl)
      && Number.isFinite(rowAfter.win_drop),
    );
    const position = shown.fens[i] ? positionKey(shown.fens[i]) : null;
    const playable = Boolean(
      graded && shown.variant === "chess" && position && rowBefore.best_move_uci && rowBefore.position === position,
    );
    decisions.push({
      ply: i,
      number: move.number,
      color: move.color,
      before,
      after,
      spent,
      // The opponent's clock is already stopped. Never look ahead to their
      // next move or carry an older reading across a missing tag or jump.
      opponentClock: i === 0 ? parsed.base : pairs[i - 1].spent === null ? null : pairs[i - 1].after,
      graded,
      playable,
      position,
      phase: graded ? rowAfter.phase : null,
      chess960: shown.chess960,
      cpl: graded ? rowAfter.cpl : null,
      win_drop: graded ? rowAfter.win_drop : null,
      severity: graded ? rowAfter.severity : null,
      missed: graded ? rowAfter.missed : null,
    });
  }
  const standardStart = shown.variant === "chess" && !shown.chess960 && shown.fens[0] === INITIAL_FEN;
  return { usable: decisions.length > 0, parsed: true, decisions, skippedMoves, standardStart, ...parsed };
}

function summarizeBucket(id, label, criteria, items) {
  let spentSum = 0, beforeSum = 0, cplSum = 0, graded = 0, errors = 0, mistakes = 0, blunders = 0;
  for (const item of items) {
    spentSum += item.spent;
    beforeSum += item.before;
    if (!item.graded) continue;
    graded++;
    cplSum += item.cpl;
    if (item.severity === "mistake") mistakes++;
    if (item.severity === "blunder") blunders++;
    if (isMajorError(item)) errors++;
  }
  return {
    id, label, criteria,
    decisions: items.length,
    graded,
    avgSpent: average(spentSum, items.length),
    avgBefore: average(beforeSum, items.length),
    avgCpl: average(cplSum, graded),
    errors,
    mistakes,
    blunders,
    errorRate: percent(errors, graded),
  };
}

function selectExamples(items, pattern, cfg) {
  const ranked = [...items].sort(orderBy((item) => [
    -Math.max(item.win_drop ?? 0, item.missed === "missed_mate" ? MISSED_MATE_WEIGHT : 0),
    -(item.cpl ?? 0),
    -(item.game.sort_time ?? 0),
    -item.game.id,
    item.ply,
  ]));
  const seen = new Set(), examples = [];
  for (const item of ranked) {
    const key = item.position ?? `${item.game.id}:${item.ply}`;
    if (seen.has(key)) continue;
    seen.add(key);
    examples.push({
      gameId: item.game.id,
      ply: item.ply,
      position: item.position,
      date: item.game.end_time,
      opponent: opponentOf(item.game),
      color: item.color,
      number: item.number,
      timeControl: item.game.time_control,
      before: item.before,
      spent: item.spent,
      cpl: item.cpl,
      win_drop: item.win_drop,
      severity: item.severity,
      missed: item.missed,
      playable: item.playable,
      pattern,
      budget: drillBudget(cfg, item.before),
    });
    if (examples.length >= MAX_EXAMPLES) break;
  }
  return examples;
}

function buildDrillPool(patterns) {
  const queues = [
    patterns.lowClockErrors.examples.filter((e) => e.playable),
    patterns.quickWithTime.examples.filter((e) => e.playable),
    patterns.costlyLongThink.examples.filter((e) => e.playable),
  ];
  const pool = [], seen = new Set();
  while (pool.length < MAX_DRILL_POOL && queues.some((q) => q.length)) {
    for (const q of queues) {
      const next = q.shift();
      if (!next || seen.has(next.position)) continue;
      seen.add(next.position);
      pool.push(next);
      if (pool.length >= MAX_DRILL_POOL) break;
    }
  }
  return pool;
}

function buildTakeaways(byRemaining, patterns) {
  const notes = [];
  const low = byRemaining.find((b) => b.id === "low");
  const plenty = byRemaining.find((b) => b.id === "plenty");
  if (low.graded >= MIN_SAMPLE && plenty.graded >= MIN_SAMPLE) {
    const diff = low.errorRate - plenty.errorRate;
    if (diff >= 6) {
      notes.push(`Major mistakes appeared more often under low clock (${low.criteria}): ${low.errors}/${low.graded} (${Math.round(low.errorRate)}%) vs ${plenty.errors}/${plenty.graded} (${Math.round(plenty.errorRate)}%) with plenty of time (${plenty.criteria}).`);
    } else if (diff <= -6) {
      notes.push(`In this sample, major mistakes appeared more often with plenty of time (${plenty.criteria}): ${plenty.errors}/${plenty.graded} (${Math.round(plenty.errorRate)}%) vs ${low.errors}/${low.graded} (${Math.round(low.errorRate)}%) under low clock (${low.criteria}).`);
    }
  }
  const { quickWithTime, costlyLongThink } = patterns;
  if (notes.length < 2 && quickWithTime.total >= MIN_SAMPLE && quickWithTime.count >= 2 && quickWithTime.rate >= 10) {
    notes.push(`${quickWithTime.count} of ${quickWithTime.total} quick moves with plenty of time (${quickWithTime.criteria}) ended in a major mistake (${Math.round(quickWithTime.rate)}%).`);
  }
  if (notes.length < 2 && costlyLongThink.total >= MIN_SAMPLE && costlyLongThink.count >= 2 && costlyLongThink.rate >= 20) {
    notes.push(`${costlyLongThink.count} of ${costlyLongThink.total} long thinks (${costlyLongThink.criteria}) still ended in a major mistake (${Math.round(costlyLongThink.rate)}%).`);
  }
  return notes;
}

function buildControlReport(control, groupGames, clockMap, analyzedIds) {
  const cfg = CONTROL_CONFIG[control];
  let gamesWithClocks = 0, gamesAnalyzed = 0, gamesUsable = 0, skippedMoves = 0;
  const all = [];

  for (const game of groupGames) {
    const isAnalyzed = analyzedIds.has(game.id);
    if (isAnalyzed) gamesAnalyzed++;
    const data = clockMap.get(game.id);
    if (!data?.usable) continue;
    gamesWithClocks++;
    skippedMoves += data.skippedMoves;
    let hasGraded = false;
    for (const d of data.decisions) {
      if (d.graded) hasGraded = true;
      all.push({ ...d, game });
    }
    if (hasGraded) gamesUsable++;
  }

  const gradedAll = all.filter((d) => d.graded);
  const overall = summarizeBucket("all", "All usable moves", "", all);

  const byRemaining = [
    summarizeBucket("low", "Low clock", `≤ ${formatCutoff(cfg.low)} left`, all.filter((d) => d.before <= cfg.low)),
    summarizeBucket("moderate", "Moderate clock", `${formatCutoff(cfg.low)}–${formatCutoff(cfg.plenty)} left`,
      all.filter((d) => d.before > cfg.low && d.before <= cfg.plenty)),
    summarizeBucket("plenty", "Plenty of time", `> ${formatCutoff(cfg.plenty)} left`, all.filter((d) => d.before > cfg.plenty)),
  ];

  const byThinkTime = [
    summarizeBucket("quick", "Quick", `< ${formatCutoff(cfg.quick)}`, all.filter((d) => d.spent < cfg.quick)),
    summarizeBucket("normal", "Normal", `${formatCutoff(cfg.quick)}–${formatCutoff(cfg.long)}`,
      all.filter((d) => d.spent >= cfg.quick && d.spent < cfg.long)),
    summarizeBucket("long", "Long think", `≥ ${formatCutoff(cfg.long)}`, all.filter((d) => d.spent >= cfg.long)),
  ];

  const quickBase = gradedAll.filter((d) => d.before > cfg.plenty && d.spent < cfg.quick);
  const quickErrors = quickBase.filter(isMajorError);
  const longBase = gradedAll.filter((d) => d.spent >= cfg.long);
  const longErrors = longBase.filter(isMajorError);
  const lowBase = gradedAll.filter((d) => d.before <= cfg.low);
  const lowErrors = lowBase.filter(isMajorError);

  const patterns = {
    quickWithTime: {
      count: quickErrors.length,
      total: quickBase.length,
      rate: percent(quickErrors.length, quickBase.length),
      criteria: `< ${formatCutoff(cfg.quick)} spent with > ${formatCutoff(cfg.plenty)} left`,
      examples: selectExamples(quickErrors, "quickWithTime", cfg),
    },
    costlyLongThink: {
      count: longErrors.length,
      total: longBase.length,
      rate: percent(longErrors.length, longBase.length),
      criteria: `≥ ${formatCutoff(cfg.long)} spent`,
      examples: selectExamples(longErrors, "costlyLongThink", cfg),
    },
    lowClockErrors: {
      count: lowErrors.length,
      total: lowBase.length,
      rate: percent(lowErrors.length, lowBase.length),
      criteria: `≤ ${formatCutoff(cfg.low)} left before move`,
      examples: selectExamples(lowErrors, "lowClockErrors", cfg),
    },
  };

  return {
    control,
    label: cfg.label,
    thresholds: cfg,
    games: groupGames.length,
    gamesWithClocks,
    gamesAnalyzed,
    gamesUsable,
    clockDecisions: all.length,
    gradedDecisions: gradedAll.length,
    skippedMoves,
    avgSpent: overall.avgSpent,
    avgCpl: overall.avgCpl,
    errorRate: overall.errorRate,
    byRemaining,
    byThinkTime,
    patterns,
    drillPool: buildDrillPool(patterns),
    takeaways: buildTakeaways(byRemaining, patterns),
  };
}

/**
 * Time-management report for the profile's currently filtered games.
 */
export async function timeManagement(archive, profile, params = {}) {
  const [found, analyzedDepths, clockMap] = await Promise.all([
    archive.find(profile, params),
    archive.analyzedDepths(profile),
    archive.clocks(profile),
  ]);
  const games = found.filter((game) => game.color);
  const dailyGames = games.filter((game) => game.time_class === "daily").length;
  const live = games.filter((game) => game.time_class !== "daily");
  const groups = Object.fromEntries(CONTROL_ORDER.map((c) => [c, []]));
  for (const game of live) groups[controlGroup(game.time_class)].push(game);

  const controls = CONTROL_ORDER
    .filter((c) => groups[c].length > 0)
    .map((c) => buildControlReport(c, groups[c], clockMap, analyzedDepths));

  const coverage = {
    matchingGames: games.length,
    liveGames: live.length,
    dailyGames,
    gamesWithClocks: controls.reduce((sum, c) => sum + c.gamesWithClocks, 0),
    gamesAnalyzed: controls.reduce((sum, c) => sum + c.gamesAnalyzed, 0),
    gamesUsable: controls.reduce((sum, c) => sum + c.gamesUsable, 0),
    missingClockGames: live.length - controls.reduce((sum, c) => sum + c.gamesWithClocks, 0),
    clockDecisions: controls.reduce((sum, c) => sum + c.clockDecisions, 0),
    gradedDecisions: controls.reduce((sum, c) => sum + c.gradedDecisions, 0),
    skippedMoves: controls.reduce((sum, c) => sum + c.skippedMoves, 0),
  };

  return { coverage, controls };
}

/**
 * Load a single pre-move position for a timed retry without revealing the
 * played move or engine suggestions.
 */
export async function beginClockDrill(archive, profile, { gameId, ply, position }) {
  const [record, run] = await Promise.all([archive.gameRecord(profile, gameId), archive.deepestRun(gameId)]);
  const shown = replay(record.pgn);
  const move = shown.moves[ply];
  const rowBefore = run?.rows[ply], rowAfter = run?.rows[ply + 1];
  if (!move || shown.variant !== "chess" || !rowBefore?.best_move_uci || !rowAfter
      || rowAfter.mover !== record.color || positionKey(shown.fens[ply]) !== position) {
    throw new Error("This position is no longer available. Refresh Insights and try again.");
  }
  const pairs = moveClockPairs(shown.moves, record.time_control, record.time_class);
  const { before } = pairs[ply];
  await markSeen(archive, profile, position);
  const cfg = CONTROL_CONFIG[controlGroup(record.time_class)] ?? CONTROL_CONFIG.other;
  return {
    gameId,
    ply,
    position,
    fen: shown.fens[ply],
    chess960: shown.chess960,
    color: record.color,
    number: move.number,
    lastMove: ply > 0 ? { from: shown.moves[ply - 1].from, to: shown.moves[ply - 1].to, san: shown.moves[ply - 1].san } : null,
    opponent: opponentOf(record),
    date: record.end_time,
    timeClass: record.time_class,
    timeControl: record.time_control,
    beforeClock: before,
    recommendedBudget: drillBudget(cfg, before),
  };
}

/**
 * Grade a timed retry or reveal/timeout without writing to puzzle_history or
 * repertoire recall scores. Always returns the game move and Stockfish's
 * alternative and continuation afterward.
 */
export async function answerClockDrill(archive, profile, { gameId, ply, position, guess = null, timedOut = false }, createEngine, seconds) {
  const [record, run] = await Promise.all([archive.gameRecord(profile, gameId), archive.deepestRun(gameId)]);
  const shown = replay(record.pgn);
  const move = shown.moves[ply];
  const rowBefore = run?.rows[ply], rowAfter = run?.rows[ply + 1];
  if (!move || shown.variant !== "chess" || !rowBefore?.best_move_uci || !rowAfter
      || rowAfter.mover !== record.color || positionKey(shown.fens[ply]) !== position) {
    throw new Error("This position is no longer available. Refresh Insights and try again.");
  }
  const result = await checkGuess(archive, profile, {
    gameId,
    ply: ply + 1,
    guess: timedOut ? null : guess,
    timeTaken: null, // never record in puzzle_history
    expectedPosition: position,
  }, createEngine, seconds);
  const pairs = moveClockPairs(shown.moves, record.time_control, record.time_class);
  const { before, spent } = pairs[ply];
  const bestSan = rowBefore.best_line?.split(" ")[0] ?? null;
  return {
    verdict: timedOut ? "timeout" : result.verdict,
    correct: timedOut ? false : result.correct,
    timedOut: Boolean(timedOut),
    cpl: timedOut ? null : result.cpl,
    text: result.text ?? null,
    misses_mate: Boolean(result.misses_mate),
    played: {
      san: move.san,
      uci: move.uci,
      from: move.from,
      to: move.to,
      fen: shown.fens[ply + 1],
      cpl: rowAfter.cpl,
      win_drop: rowAfter.win_drop,
      severity: rowAfter.severity,
      missed: rowAfter.missed,
      beforeClock: before,
      spent,
    },
    best: {
      san: bestSan,
      uci: rowBefore.best_move_uci,
      line: rowBefore.best_line,
      text: scoreText({ cp: rowBefore.eval_cp, mate: rowBefore.mate_in, best: rowBefore.best_move_uci }),
    },
    themes: result.themes ?? [],
    lesson: { gameId, ply: ply + 1, position, guess: timedOut ? null : guess },
  };
}

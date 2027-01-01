// Deeper clock reports are requested individually. Reuse the worker's cached
// replay and grades, and only send the UI positions it can actually display.
import { Chess } from "chessops/chess";
import { parseFen } from "chessops/fen";
import { squareRank } from "chessops/util";
import { CONTROL_CONFIG, controlGroup, drillBudget, isMajorError } from "./clock.js";
import { judgesByScore, orderBy, results } from "./coaching.js";
import { cleanFilters, opponentOf } from "./filters.js";
import { tenth } from "./quality.js";

const recent = (game) => -(game.sort_time ?? 0);
const longest = orderBy((d) => [-d.spent, d.ply]);

function example(game, decision, cfg) {
  return {
    ...decision, gameId: game.id, date: game.end_time, opponent: opponentOf(game),
    timeControl: game.time_control, budget: drillBudget(cfg, decision.before),
  };
}

// Each game counts once per state for results, once per move for grades.
// Pick one example per game per state, favoring costly mistakes.
function bothClocks(entries, cfg, showResults) {
  const rows = ["Neither low", "Only opponent low", "Only you low", "Both low"].map((label) => ({
    label, moves: 0, graded: 0, errors: 0, loss: 0, games: [], examples: [],
  }));
  let skipped = 0;
  const priority = orderBy((d) => [-Number(isMajorError(d)), -(d.win_drop ?? 0), -(d.cpl ?? 0), d.ply]);
  for (const { game, data } of entries) {
    const picks = new Map();
    for (const d of data.decisions) {
      if (d.opponentClock === null) { skipped++; continue; }
      const row = rows[(d.before <= cfg.low ? 2 : 0) + (d.opponentClock <= cfg.low ? 1 : 0)];
      row.moves++;
      if (d.graded) {
        row.graded++;
        row.loss += d.cpl;
        if (isMajorError(d)) row.errors++;
      }
      if (!picks.has(row) || priority(d, picks.get(row)) < 0) picks.set(row, d);
    }
    for (const [row, pick] of picks) {
      row.games.push(game);
      row.examples.push(example(game, pick, cfg));
    }
  }
  return {
    skipped, showResults,
    rows: rows.map(({ label, moves, graded, errors, loss, games, examples }) => ({
      label, moves, graded, errors, games: games.length,
      avgCpl: graded ? tenth(loss / graded) : null,
      outcomes: showResults ? results(games.filter((g) => g.result)) : null,
      examples: examples.sort(priority).slice(0, 6),
    })),
  };
}

// Skipped clock pairs leave holes in the sequence. Never sum across a hole,
// even if we have valid individual decisions again later in the game.
function timeTrouble(entries, cfg) {
  const traces = [];
  let gaps = 0, startedLow = 0, custom = 0;
  for (const { game, data } of entries) {
    if (!data.standardStart) { custom++; continue; }
    if (data.base <= cfg.low) { startedLow++; continue; }
    const index = data.decisions.findIndex((d) => d.after <= cfg.low);
    if (index < 0 || data.decisions[index].number !== index + 1) {
      if (data.skippedMoves) gaps++;
      continue;
    }
    const crossing = data.decisions[index];
    const earlier = data.decisions.slice(0, index).sort(longest);
    const error = data.decisions.slice(index + 1).find((d) => d.before <= cfg.low && isMajorError(d));
    const net = tenth(data.base - crossing.after);
    const credit = (index + 1) * data.increment;
    traces.push({
      crossing: example(game, crossing, cfg), net, credit: tenth(credit), elapsed: tenth(net + credit),
      earlier: earlier.slice(0, 3).map((d) => example(game, d, cfg)),
      longThinks: earlier.filter((d) => d.spent >= cfg.long).length,
      error: error ? example(game, error, cfg) : null,
    });
  }
  return { traces, gaps, startedLow, custom };
}

function openingCosts(entries, cfg, through) {
  if (!Number.isInteger(through) || through < 1 || through > 30) throw new Error("Choose a move from 1 to 30.");
  let short = 0, gaps = 0, custom = 0, eligible = 0, flagged = 0;
  const groups = new Map();
  for (const { game, data } of entries) {
    if (!data.standardStart || !data.base) { custom++; continue; }
    if (data.decisions.length + data.skippedMoves < through) { short++; continue; }
    const last = data.decisions[through - 1];
    if (last?.number !== through) { gaps++; continue; }
    const opening = [game.eco, game.opening].filter(Boolean).join(" ") || "Unnamed opening";
    const key = JSON.stringify([opening, game.color, data.base, data.increment]);
    if (!groups.has(key)) groups.set(key, {
      opening, color: game.color, control: game.time_control, base: data.base, total: 0, flagged: 0, picks: [],
    });
    const row = groups.get(key);
    const net = tenth(data.base - last.after);
    row.total += net;
    eligible++;
    if (net > 0.3 * data.base) { flagged++; row.flagged++; }
    const peak = data.decisions.slice(0, through).reduce((a, b) => b.spent > a.spent ? b : a);
    row.picks.push({ game, peak, net });
  }
  const rows = Array.from(groups.values(), ({ opening, color, control, base, total, flagged, picks }) => ({
    opening, color, control, games: picks.length, flagged,
    avgNet: tenth(total / picks.length), share: tenth(100 * total / (base * picks.length)),
    examples: picks.sort(orderBy(({ game, peak }) => [-peak.spent, recent(game)])).slice(0, 3)
      .map(({ game, peak, net }) => ({ ...example(game, peak, cfg), net })),
  }));
  rows.sort(orderBy((r) => [-r.share, -r.games, r.opening]));
  return { through, eligible, flagged, short, gaps, custom, rows };
}

// Count choices without constructing every resulting board and SAN. The
// position key keeps castling and en passant rights. Each promotion has four
// choices, although chessops lists only one destination for it.
export function legalChoiceCount(position) {
  const setup = parseFen(position);
  if (!setup.isOk) return null;
  const result = Chess.fromSetup(setup.value);
  if (!result.isOk) return null;
  const pos = result.value;
  let count = 0;
  for (const [from, targets] of pos.allDests()) {
    count += targets.size();
    if (pos.board.pawn.has(from) && squareRank(from) === (pos.turn === "white" ? 6 : 1)) count += 3 * targets.size();
  }
  return count;
}

function moveChart(entries, cfg) {
  const points = [];
  for (const { game, data } of entries) {
    for (const d of data.decisions) {
      if (!d.graded) continue;
      // The replay cache is versioned by PGN and analysis depth. Only pay
      // for legal choices when a player opens this chart for the first time.
      if (d.choices === undefined) d.choices = d.position ? legalChoiceCount(d.position) : null;
      points.push({ ...example(game, d, cfg), major: isMajorError(d) });
    }
  }
  return points.sort((a, b) => a.spent - b.spent || a.cpl - b.cpl);
}

export async function clockReview(archive, profile, params, control, report, through = 10) {
  const [games, map] = await Promise.all([archive.find(profile, params), archive.clocks(profile)]);
  const entries = games.filter((g) => controlGroup(g.time_class) === control && map.get(g.id)?.usable)
    .map((game) => ({ game, data: map.get(game.id) }));
  const cfg = CONTROL_CONFIG[control];
  switch (report) {
    case "chart": return moveChart(entries, cfg);
    case "both": return bothClocks(entries, cfg, judgesByScore(cleanFilters(params)));
    case "trouble": return timeTrouble(entries, cfg);
    case "opening": return openingCosts(entries, cfg, through);
    default: throw new Error("Unknown clock report.");
  }
}

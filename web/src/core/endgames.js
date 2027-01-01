// Endgame conversion inspection, short drill packs, sparring setup and
// post-attempt explanations.
//
// Keeps class counts and "entered ahead" rules aligned with coaching.js
// (first occurrence per class, >= +200 cp with analysis or >= +2 pawns material
// without analysis). Never writes to puzzle_history or opening recall.

import { normalizeMove } from "chessops/chess";
import { parseFen } from "chessops/fen";
import { makeSanAndPlay, parseSan } from "chessops/san";
import { parseUci } from "chessops/util";
import { setupPosition } from "chessops/variant";
import { orderBy } from "./coaching.js";
import { opponentOf } from "./filters.js";
import { motifs } from "./motifs.js";
import { readBoards, replay } from "./pgn.js";
import { materialBalance, positionFen, positionKey, writeUci } from "./position.js";
import { outcome, replayFrom } from "./practice.js";
import { capped, scoreText } from "./quality.js";
import { markSeen } from "./training.js";

export const ENDGAME_ORDER = ["K+P", "R+P", "opposite_colored_bishops", "tablebase_le_7"];
export const ENDGAME_LABELS = {
  "K+P": "Pawn endgames",
  "R+P": "Rook endgames",
  opposite_colored_bishops: "Opposite-colored bishops",
  tablebase_le_7: "Other, 7 pieces or fewer",
};

export const WINNING_CP = 200;
export const WINNING_MATERIAL = 2;
const PACK_SIZE = 3;

const fenTurn = (fen) => (fen.split(" ")[1] === "b" ? "black" : "white");
const fenMoveNumber = (fen) => Number(fen.split(" ")[5]) || 1;
const tail = (line) => line?.trim().split(/\s+/).filter(Boolean) ?? [];

/** Check whether a FEN has legal moves and is not already over. */
export function isPlayableFen(fen) {
  if (!fen) return false;
  const setup = parseFen(fen);
  if (!setup.isOk) return false;
  const built = setupPosition("chess", setup.value);
  if (!built.isOk) return false;
  const pos = built.value;
  return !pos.isCheckmate() && !pos.isStalemate() && !pos.isInsufficientMaterial() && pos.halfmoves < 100;
}

/**
 * Find the first player move at or after entryPly that crossed from >= +200 cp
 * to < +200 cp (from the player's side) using adjacent Stockfish scores. Also
 * detects whether the player's score later recovered to >= +200 cp.
 */
export function findAdvantageSlip(rows, entryPly, color, fens) {
  if (!rows?.length || entryPly >= rows.length - 1) return null;
  const sign = color === "white" ? 1 : -1;
  for (let ply = entryPly; ply < rows.length - 1; ply++) {
    const before = rows[ply], after = rows[ply + 1];
    if (!before || !after || after.mover !== color) continue;
    const beforeCp = sign * capped({ cp: before.eval_cp, mate: before.mate_in });
    const afterCp = sign * capped({ cp: after.eval_cp, mate: after.mate_in });
    if (beforeCp >= WINNING_CP && afterCp < WINNING_CP) {
      let recoveredPly = null;
      for (let k = ply + 2; k < rows.length; k++) {
        if (sign * capped({ cp: rows[k].eval_cp, mate: rows[k].mate_in }) >= WINNING_CP) {
          recoveredPly = k;
          break;
        }
      }
      const fen = fens?.[ply];
      return {
        ply,
        number: fen ? fenMoveNumber(fen) : Math.floor(ply / 2) + 1,
        turn: fen ? fenTurn(fen) : color,
        position: fen ? positionKey(fen) : before.position,
        playable: isPlayableFen(fen),
        beforeCp,
        afterCp,
        beforeText: scoreText({ cp: before.eval_cp, mate: before.mate_in, best: before.best_move_uci }),
        afterText: scoreText({ cp: after.eval_cp, mate: after.mate_in, best: after.best_move_uci }),
        cpl: after.cpl,
        win_drop: after.win_drop,
        severity: after.severity,
        missed: after.missed,
        hasBest: Boolean(before.best_move_uci),
        recovered: recoveredPly !== null,
        recoveredPly,
        recoveredNumber: recoveredPly !== null && fens?.[recoveredPly] ? fenMoveNumber(fens[recoveredPly]) : null,
      };
    }
  }
  return null;
}

/**
 * Per-game endgame summary for archive.compute("endgames", ...).
 * Matches coaching.js's exact first-entry and +200cp / +2 material rules while
 * retaining entry ply, pre-transition ply, slip info and playability.
 */
export function summarizeGameEndgames(game, run, positions) {
  const entries = {};
  if (!game.color || !positions?.endgame?.length) return { entries };
  const sign = game.color === "white" ? 1 : -1;
  const rows = run?.rows ?? null;
  const supported = game.rules === "chess";

  positions.endgame.forEach((name, ply) => {
    if (name === "none" || name in entries) return;
    const fen = positions.fens[ply];
    const row = rows?.[ply] ?? null;
    const evalCp = row ? sign * capped({ cp: row.eval_cp, mate: row.mate_in }) : null;
    const material = sign * positions.material[ply];
    const ahead = row ? evalCp >= WINNING_CP : material >= WINNING_MATERIAL;
    const entryPlayable = supported && isPlayableFen(fen);
    const transitionPly = ply > 0 ? ply - 1 : null;
    const transitionFen = transitionPly !== null ? positions.fens[transitionPly] : null;
    const transitionPlayable = Boolean(supported && transitionFen && isPlayableFen(transitionFen));
    const slip = row && ahead ? findAdvantageSlip(rows, ply, game.color, positions.fens) : null;

    const skipReason = !supported ? "variant" : !entryPlayable ? "finished" : null;
    entries[name] = {
      endgame: name,
      entryPly: ply,
      entryNumber: fenMoveNumber(fen),
      entryTurn: fenTurn(fen),
      position: positionKey(fen),
      playable: entryPlayable,
      skipReason,
      transitionPly,
      transitionPlayable,
      transitionPosition: transitionFen ? positionKey(transitionFen) : null,
      evidence: row ? "engine" : "material",
      analyzed: Boolean(row),
      depth: run?.depth ?? null,
      evalCp,
      evalText: row ? scoreText({ cp: row.eval_cp, mate: row.mate_in, best: row.best_move_uci }) : null,
      material,
      ahead,
      slip,
    };
  });
  return { entries };
}

function defaultPointFor(entry) {
  if (entry.slip?.playable) return "slip";
  if (entry.playable) return "entry";
  if (entry.transitionPlayable) return "transition";
  return null;
}

function pointPosition(entry, point) {
  if (point === "slip") return entry.slip?.position ?? null;
  if (point === "transition") return entry.transitionPosition;
  return entry.position;
}

function availablePointsFor(entry) {
  const points = [];
  if (entry.slip?.playable) points.push("slip");
  if (entry.playable) points.push("entry");
  if (entry.transitionPlayable) points.push("transition");
  return points;
}

/**
 * Select up to 3 distinct games for a class pack:
 * - prioritize missed conversions (ahead & result !== "win")
 * - include a successful conversion (ahead & result === "win") when available
 * - skip finished/unplayable positions and duplicate starting boards
 * - fall back to reached playable games only when zero ahead games are playable
 */
function buildClassPack(items) {
  const aheadItems = items.filter((item) => item.ahead);
  const candidates = aheadItems.length ? aheadItems : items;
  const missed = candidates.filter((item) => item.ahead && item.result !== "win");
  const won = candidates.filter((item) => item.ahead && item.result === "win");
  const rest = candidates.filter((item) => !item.ahead);

  const byNewest = orderBy((item) => [-(item.slip ? 1 : 0), -(item.sort_time ?? 0), -item.gameId]);
  const missedSorted = [...missed].sort(byNewest);
  const wonSorted = [...won].sort(byNewest);
  const restSorted = [...rest].sort(byNewest);

  const exclusions = { finished: 0, variant: 0, duplicateBoard: 0 };
  const seenPositions = new Set();
  const eligibleMissed = [], eligibleWon = [], eligibleRest = [];

  const filterGroup = (list, target) => {
    for (const item of list) {
      if (!item.defaultPoint) {
        if (item.skipReason === "variant") exclusions.variant++;
        else exclusions.finished++;
        continue;
      }
      const key = pointPosition(item, item.defaultPoint);
      if (seenPositions.has(key)) {
        exclusions.duplicateBoard++;
        continue;
      }
      seenPositions.add(key);
      target.push(item);
    }
  };

  filterGroup(missedSorted, eligibleMissed);
  filterGroup(wonSorted, eligibleWon);
  filterGroup(restSorted, eligibleRest);

  // Pick up to 3: prioritize missed conversions, keeping room for 1 successful
  // conversion when both exist so the player can contrast good and missed play.
  const pack = [];
  if (eligibleMissed.length && eligibleWon.length) {
    pack.push(...eligibleMissed.slice(0, PACK_SIZE - 1));
    pack.push(eligibleWon[0]);
    if (pack.length < PACK_SIZE) pack.push(...eligibleMissed.slice(PACK_SIZE - 1, PACK_SIZE));
    if (pack.length < PACK_SIZE) pack.push(...eligibleWon.slice(1, PACK_SIZE - pack.length + 1));
  } else {
    pack.push(...eligibleMissed.slice(0, PACK_SIZE));
    if (pack.length < PACK_SIZE) pack.push(...eligibleWon.slice(0, PACK_SIZE - pack.length));
  }
  if (!pack.length) pack.push(...eligibleRest.slice(0, PACK_SIZE));

  const eligibleTotal = eligibleMissed.length + eligibleWon.length + (aheadItems.length ? 0 : eligibleRest.length);
  return {
    pack: pack.slice(0, PACK_SIZE),
    eligibleTotal,
    fromAhead: aheadItems.length > 0 && (eligibleMissed.length + eligibleWon.length) > 0,
    exclusions,
  };
}

/**
 * Detailed endgame conversion report & drill packs for the active filters.
 */
export async function endgameReport(archive, profile, params = {}) {
  const [found, summaries] = await Promise.all([
    archive.find(profile, params),
    archive.endgames(profile),
  ]);
  const finished = found.filter((game) => game.color && game.result);

  const classes = ENDGAME_ORDER.map((name) => {
    const raw = [];
    for (const game of finished) {
      const entry = summaries.get(game.id)?.entries?.[name];
      if (!entry) continue;
      const defaultPoint = defaultPointFor(entry);
      const points = availablePointsFor(entry);
      raw.push({
        ...entry,
        gameId: game.id,
        sort_time: game.sort_time,
        date: game.end_time,
        opponent: opponentOf(game),
        color: game.color,
        result: game.result,
        resultDetail: game.result_detail,
        timeClass: game.time_class,
        defaultPoint,
        points,
        drillable: points.length > 0,
      });
    }

    const winning = raw.filter((item) => item.ahead);
    const converted = winning.filter((item) => item.result === "win");
    const missed = winning.filter((item) => item.result !== "win");
    const analyzed = raw.filter((item) => item.analyzed).length;

    const { pack, eligibleTotal, fromAhead, exclusions } = buildClassPack(raw);
    const games = [...raw].sort(orderBy((item) => [
      item.ahead && item.result !== "win" ? 0 : item.ahead ? 1 : 2,
      -(item.sort_time ?? 0),
      -item.gameId,
    ]));

    return {
      endgame: name,
      label: ENDGAME_LABELS[name],
      games: raw.length,
      winning: winning.length,
      converted: converted.length,
      missed: missed.length,
      analyzed,
      unanalyzed: raw.length - analyzed,
      eligibleTotal,
      fromAhead,
      exclusions,
      pack,
      items: games,
    };
  });

  return {
    totalGames: finished.length,
    classes,
  };
}

// --- Sparring setup & post-attempt explanation -----------------------------

function resolvePoint(entry, requested) {
  const available = availablePointsFor(entry);
  if (!available.length) throw new Error("No playable position is available for this endgame.");
  if (requested && available.includes(requested)) return requested;
  return available[0];
}

function plyForPoint(entry, point) {
  if (point === "slip") return entry.slip.ply;
  if (point === "transition") return entry.transitionPly;
  return entry.entryPly;
}

/**
 * Start a spoiler-free endgame sparring drill from a specific game and moment
 * ("entry", "transition", or "slip"), playing either side against Stockfish.
 * Preserves full move history from ply 0 for repetition and 50-move accuracy.
 */
export async function beginEndgameDrill(archive, profile, { gameId, endgameClass, point = null, side = "own", level = "1600" }, practice) {
  const [record, run, positions] = await Promise.all([
    archive.gameRecord(profile, gameId),
    archive.deepestRun(gameId),
    archive.get("positions", gameId),
  ]);
  const summary = summarizeGameEndgames(record, run, positions);
  const entry = summary.entries[endgameClass];
  if (!entry) throw new Error("This game no longer matches the selected endgame class.");

  const chosenPoint = resolvePoint(entry, point);
  const ply = plyForPoint(entry, chosenPoint);
  const shown = replay(record.pgn);
  const { boards, ucis, chess960 } = readBoards(record.pgn);
  if (!boards[ply]) throw new Error("This position could not be loaded.");

  const rootFen = positionFen(boards[0]);
  const prefixUcis = ucis.slice(0, ply);
  const startFen = positionFen(boards[ply]);
  const position = positionKey(startFen);

  const started = practice.start({ fen: rootFen, ucis: prefixUcis, chess960 });
  if (started.over) {
    practice.stop();
    throw new Error(`This position is already over: ${started.over.text}.`);
  }

  await markSeen(archive, profile, position);

  const ownColor = record.color;
  const opponentColor = ownColor === "white" ? "black" : "white";
  const playerSide = side === "white" || side === "black" ? side : side === "opponent" ? opponentColor : ownColor;

  return {
    gameId,
    revision: record.pgn_sha256,
    endgameClass,
    endgameLabel: ENDGAME_LABELS[endgameClass] ?? endgameClass,
    point: chosenPoint,
    availablePoints: availablePointsFor(entry),
    ply,
    position,
    rootFen,
    prefixUcis,
    startFen,
    chess960,
    turn: boards[ply].turn,
    ownColor,
    playerSide,
    level,
    aheadSide: entry.ahead ? ownColor : null,
    number: boards[ply].fullmoves,
    lastMove: ply > 0 ? { from: shown.moves[ply - 1].from, to: shown.moves[ply - 1].to, san: shown.moves[ply - 1].san } : null,
    opponent: opponentOf(record),
    date: record.end_time,
    timeClass: record.time_class,
    analyzed: entry.analyzed,
    evidence: entry.evidence,
    paused: started.paused,
  };
}

function buildSteps(start, chess960, tokens, isUci = false, limit = 12) {
  const pos = start.clone(), startMaterial = materialBalance(pos.board);
  const sign = pos.turn === "white" ? 1 : -1;
  const steps = [];
  for (const token of tokens.slice(0, limit)) {
    const raw = (isUci || !steps.length) ? (parseUci(token) ?? parseSan(pos, token)) : (parseSan(pos, token) ?? parseUci(token));
    const move = raw && normalizeMove(pos, raw);
    if (!move || !pos.isLegal(move)) break;
    const code = writeUci(pos, move, chess960);
    const tags = motifs(positionFen(pos), code);
    const color = pos.turn, number = pos.fullmoves;
    const san = makeSanAndPlay(pos, move);
    steps.push({
      san, uci: code, color, number,
      from: code.slice(0, 2), to: code.slice(2, 4),
      fen: positionFen(pos), tags,
      material: sign * (materialBalance(pos.board) - startMaterial),
    });
  }
  return steps;
}

/**
 * Reveal what happened in the game and compare it with the player's practice
 * moves and a legal Stockfish continuation. Clearly distinguishes completed
 * wins/draws from practice cutoff evaluations and unfinished stops.
 */
export async function reviewEndgameDrill(
  archive,
  profile,
  { gameId, endgameClass, point, ply, position, playerSide, drillUcis = [], over = null, stopped = false, fresh = false },
  coach = null,
  cancelled = () => false,
) {
  const [record, run, positions] = await Promise.all([
    archive.gameRecord(profile, gameId),
    archive.deepestRun(gameId),
    archive.get("positions", gameId),
  ]);
  const summary = summarizeGameEndgames(record, run, positions);
  const entry = summary.entries[endgameClass];
  const { boards, ucis, chess960 } = readBoards(record.pgn);
  const start = boards[ply];
  if (!start || positionKey(positionFen(start)) !== position) {
    throw new Error("This position changed. Refresh Insights and try again.");
  }

  const rootFen = positionFen(boards[0]);
  const prefixUcis = ucis.slice(0, ply);
  const startFen = positionFen(start);

  // Verify the practice line is legal and compute its true outcome on full history.
  const drillBoards = replayFrom({ fen: rootFen, ucis: [...prefixUcis, ...drillUcis] });
  const verifiedOver = drillUcis.length ? (outcome(drillBoards) ?? over) : over;

  // Evaluate cutoff position if practice stopped after >=1 move without finishing.
  let cutoffEval = null;
  if (!verifiedOver && !stopped && drillUcis.length && coach) {
    const evals = await coach.evaluate({ fen: rootFen, ucis: [...prefixUcis, ...drillUcis], chess960, depth: 14 });
    if (cancelled()) return null;
    if (evals?.[0]) {
      const top = evals[0];
      cutoffEval = {
        text: top.text,
        cp: top.cp,
        mate: top.mate,
        depth: top.depth,
      };
    }
  }

  // Optional fresh Stockfish continuation from the starting board (especially
  // useful for unanalyzed games). Never mutates saved analysis.
  let freshBest = null;
  if (fresh && coach) {
    const evals = await coach.evaluate({ fen: rootFen, ucis: prefixUcis, chess960, depth: 16 });
    if (cancelled()) return null;
    if (evals?.[0]?.best) freshBest = evals[0];
  }

  const rowBefore = run?.rows[ply] ?? null;
  const rowAfter = run?.rows[ply + 1] ?? null;
  const branches = [];

  if (freshBest) {
    branches.push({
      id: "fresh",
      name: "Stockfish check",
      text: freshBest.text,
      depth: freshBest.depth,
      note: "Live check only · saved analysis unchanged",
      steps: buildSteps(start, chess960, [freshBest.best, ...tail(freshBest.line).slice(1)], false, 12),
    });
  } else if (rowBefore?.best_move_uci) {
    const score = { cp: rowBefore.eval_cp, mate: rowBefore.mate_in, best: rowBefore.best_move_uci };
    branches.push({
      id: "best",
      name: "Stockfish best",
      text: scoreText(score),
      depth: run.depth,
      note: `Saved analysis (depth ${run.depth})`,
      steps: buildSteps(start, chess960, [rowBefore.best_move_uci, ...tail(rowBefore.best_line).slice(1)], false, 12),
    });
  }

  const gameContinuation = ucis.slice(ply, ply + 10);
  if (gameContinuation.length) {
    const afterScore = rowAfter ? { cp: rowAfter.eval_cp, mate: rowAfter.mate_in, best: rowAfter.best_move_uci } : null;
    const lossParts = [];
    if (rowAfter?.missed) lossParts.push(rowAfter.missed.replaceAll("_", " "));
    if (rowAfter?.severity) lossParts.push(rowAfter.severity);
    if (rowAfter?.cpl !== null && rowAfter?.cpl !== undefined) lossParts.push(`${rowAfter.cpl} cp loss`);
    branches.push({
      id: "game",
      name: "In the game",
      text: afterScore ? scoreText(afterScore) : null,
      depth: rowAfter ? run.depth : null,
      note: lossParts.length ? lossParts.join(" · ") : (rowAfter ? "Played move" : "No saved engine grade"),
      steps: buildSteps(start, chess960, gameContinuation, true, 10),
    });
  }

  if (drillUcis.length) {
    branches.push({
      id: "practice",
      name: "Your practice",
      text: cutoffEval?.text ?? null,
      depth: cutoffEval?.depth ?? null,
      note: verifiedOver ? `Finished · ${verifiedOver.text}` : cutoffEval ? `Cutoff estimate (depth ${cutoffEval.depth})` : "Stopped before a result",
      steps: buildSteps(start, chess960, drillUcis, true, 16),
    });
  }

  const attemptStatus = verifiedOver ? "completed" : stopped || !drillUcis.length ? "unfinished" : "cutoff";

  return {
    root: startFen,
    chess960,
    ply,
    point,
    endgameClass,
    endgameLabel: ENDGAME_LABELS[endgameClass] ?? endgameClass,
    playerSide,
    ownColor: record.color,
    gameResult: record.result,
    resultDetail: record.result_detail,
    analyzed: Boolean(run),
    depth: run?.depth ?? null,
    evidence: entry?.evidence ?? (run ? "engine" : "material"),
    material: entry?.material ?? (record.color === "white" ? 1 : -1) * materialBalance(start.board),
    ahead: entry?.ahead ?? null,
    slip: entry?.slip ?? null,
    attempt: {
      status: attemptStatus,
      moves: drillUcis.length,
      over: verifiedOver,
      cutoffEval,
    },
    tablebaseCaveat: endgameClass === "tablebase_le_7"
      ? "Seven-piece classification uses piece count only and does not prove an exact tablebase result."
      : null,
    branches,
    fresh: Boolean(freshBest),
  };
}

// The Openings tab: the tree of moves played, recurring traps and opening weaknesses.
//
// Everything goes by the Zobrist hash of positions, never by move order, so games
// that reach a position by different moves count together. The index has no moves,
// but it doesn't need to: the hash that follows a position says which one was played.

import { INITIAL_FEN } from "chessops/fen";
import { groupBy, judgesByScore, orderBy, results } from "./coaching.js";
import { againstRatings } from "./adjusted.js";
import { cleanFilters, opponentOf, ratings } from "./filters.js";
import { legalMoves } from "./legal.js";
import { replay } from "./pgn.js";
import { parsePosition, positionKey } from "./position.js";
import { tenth, whiteChance } from "./quality.js";

const TRAP_PLIES = 20; // the first 10 moves of both sides
const TRAP_CPL = 250; // a drop of 2.5 pawns...
const TRAP_WIN_DROP = whiteChance({ cp: TRAP_CPL, mate: null }) - 50; // ...or as much in winning chances as that from an equal position
const RECURRING = 2; // games
const WEAK = 15; // recurring mistakes per color offered in Daily
const MET_PLIES = 60; // how far into a game a saved board is looked for
export const START = parsePosition(INITIAL_FEN);
const SHOWN = 15;

const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const rounded = (value, round) => (value === null ? null : round(value));

/** The matching games of one color with their positions, newest first. */
export async function loadLines(archive, profile, params, color) {
  if (!["white", "black"].includes(color)) throw new Error("The perspective should be white or black");
  const [games, lines] = await Promise.all([archive.find(profile, { ...params, color }), archive.lines(profile)]);
  return games.filter((game) => lines.get(game.id)?.zobrist.length).map((game) => ({ game, ...lines.get(game.id) }));
}

/** Whether the move played at this ply lost enough to count as a costly one. Needs its grade. */
export const isCostly = ({ cpl, win_drop }, ply) => cpl[ply + 1] >= 100 || (win_drop[ply + 1] ?? 0) >= 10;

const isOwnTurn = ({ game, black_first }, ply) => ((ply % 2 === 0) !== black_first ? "white" : "black") === game.color;

/**
 * Results and averages over places in games, [{line, ply}], one per game. Evaluations
 * are White's, in centipawns; CPL is that of the move leading to the place.
 */
function describe(places) {
  const analyzed = places.filter(({ line, ply }) => line.evals?.[ply] !== undefined);
  const graded = analyzed.filter(({ line, ply }) => line.cpl[ply] !== null);
  return {
    // Unfinished games have no result, but they are in the game list, so count them.
    ...results(places.map(({ line }) => line.game).filter((game) => game.result)), games: places.length,
    opponent_rating: rounded(mean(places.map(({ line }) => ratings(line.game).theirs).filter(Boolean)), Math.round),
    analyzed: analyzed.length, eval_cp: rounded(mean(analyzed.map(({ line, ply }) => line.evals[ply])), Math.round),
    cpl: rounded(mean(graded.map(({ line, ply }) => line.cpl[ply])), tenth),
  };
}

/** The moves that lead to these places from the position in the FEN, most played first. */
function movesTo(places, fen, compare = null) {
  const legal = new Map(legalMoves(fen).map((move) => [parsePosition(move.fen), move]));
  const [, turn, , , , number] = fen.split(" ");
  return groupBy(places, ({ line, ply }) => line.zobrist[ply]).map((group) => {
    const { san, from, to, fen: after } = legal.get(group[0].line.zobrist[group[0].ply]);
    return {
      san, from, to, fen: after, number: Number(number) || 1, color: turn === "w" ? "white" : "black",
      share: tenth((100 * group.length) / places.length), ...describe(group),
      ...(compare ? { rated: compare(group.map(({ line }) => line.game)) } : {}),
    };
  }).sort(orderBy((move) => [-move.games, move.san]));
}

// --- Tree ------------------------------------------------------------------

/** What was played in a position (FEN; without one, the starting position). */
export async function openingTree(archive, profile, params, color, fen = INITIAL_FEN) {
  const hash = parsePosition(fen);
  const reached = [], next = [], lines = await loadLines(archive, profile, params, color), judged = judgesByScore(cleanFilters(params));
  for (const line of lines) {
    const seen = new Set(); // a game that repeats the position counts once for each different move
    for (let ply = line.zobrist.indexOf(hash); ply >= 0; ply = line.zobrist.indexOf(hash, ply + 1)) {
      if (!seen.size) reached.push({ line, ply });
      const after = line.zobrist[ply + 1];
      if (after && !seen.has(after)) next.push({ line, ply: ply + 1 });
      seen.add(after);
    }
  }
  return {
    fen, own_turn: (fen.split(" ")[1] === "w" ? "white" : "black") === color, ...describe(reached),
    // Next to the player's usual results with this color, so the moves can be told apart.
    moves: next.length ? movesTo(next, fen, judged ? againstRatings(lines.map(({ game }) => game)) : null) : [], judged_by_score: judged,
  };
}

// --- Traps and weaknesses -------------------------------------------------
export async function openingReport(archive, profile, params, color) {
  const lines = await loadLines(archive, profile, params, color);
  const judge = judgesByScore(cleanFilters(params));
  const standard = lines.filter((line) => line.zobrist[0] === START);
  const traps = findTraps(lines), { mistakes, depth } = firstMistakes(standard);
  const scores = judge ? lowScores(standard) : [];
  const shownTraps = traps.slice(0, SHOWN), shown = [...mistakes, ...scores].slice(0, SHOWN);
  const pgns = await archive.pgns([...new Set([...shownTraps, ...shown].map(({ example }) => example.line.game.id))]);
  const replays = new Map([...pgns].map(([id, pgn]) => [id, replay(pgn)]));

  /** How the example game got there, to show and to open in the tree. */
  const pathTo = ({ line, ply }) => {
    const { fens, moves } = replays.get(line.game.id);
    return { root: fens[0], path: moves.slice(0, ply).map(({ san, from, to, number, color }, i) => ({ san, from, to, number, color, fen: fens[i + 1] })) };
  };
  return {
    games: lines.length, analyzed: lines.filter((line) => line.evals).length, judged_by_score: judge, depth,
    total: { traps: traps.length, weaknesses: mistakes.length + scores.length },
    traps: await Promise.all(shownTraps.map(async ({ places, example, ...trap }) => {
      const { line: { game }, ply } = example;
      const run = await archive.deepestRun(game.id);
      return {
        ...trap, ...describe(places), ...pathTo(example), best: run.rows[ply - 1].best_line?.split(" ")[0] ?? null,
        game_id: game.id, ply, opponent: opponentOf(game), end_time: game.end_time,
      };
    })),
    weaknesses: shown.map(({ places, example, ...signal }) => {
      const path = pathTo(example);
      return {
        ...path, ...describe(places), ...signal, game_id: example.line.game.id, ply: example.ply,
        responses: movesTo(places.map(({ line, ply }) => ({ line, ply: ply + 1 })), path.path.at(-1)?.fen ?? path.root),
      };
    }),
  };
}

/**
 * For Daily: the boards where a first costly move keeps coming back, for both
 * colors, and how many games reached each of the given saved boards.
 */
export async function openingNeeds(archive, profile, savedKeys) {
  const saved = new Map(savedKeys.map((key) => [parsePosition(key), key])), met = new Map(), found = [];
  for (const color of ["white", "black"]) {
    const lines = await loadLines(archive, profile, {}, color);
    for (const line of lines) {
      for (const hash of saved.size ? new Set(line.zobrist.slice(0, MET_PLIES)) : []) {
        if (saved.has(hash)) met.set(saved.get(hash), (met.get(saved.get(hash)) ?? 0) + 1);
      }
    }
    const standard = lines.filter((line) => line.zobrist[0] === START && line.game.rules === "chess");
    // A board with a saved answer belongs to opening recall instead.
    found.push(...firstMistakes(standard).mistakes.filter(({ example: { line, ply } }) => !saved.has(line.zobrist[ply])).slice(0, WEAK));
  }
  const pgns = await archive.pgns([...new Set(found.map(({ example }) => example.line.game.id))]);
  const weak = found.map(({ places, example: { line, ply }, reached }) => {
    const { fens, moves } = replay(pgns.get(line.game.id));
    return { key: positionKey(fens[ply]), gameId: line.game.id, ply: ply + 1, games: places.length, reached,
      root: fens[0], path: moves.slice(0, ply).map(({ uci }) => uci).join(" ") };
  });
  return { met, weak: weak.sort(orderBy(({ games, ply }) => [-games, ply])) };
}

/** One place per game for every key, in groups. `key(line, ply)` is null for plies that don't matter. */
function collect(lines, plies, key) {
  const places = [];
  for (const line of lines) {
    const seen = new Set();
    for (let ply = 1; ply < line.zobrist.length && ply <= plies; ply++) {
      const name = key(line, ply);
      if (name === null || seen.has(name)) continue;
      seen.add(name);
      places.push({ line, ply, name });
    }
  }
  return groupBy(places, ({ name }) => name);
}

function findTraps(lines) {
  const found = [];
  for (const places of collect(lines, TRAP_PLIES, (line, ply) => `${line.zobrist[ply - 1]} ${line.zobrist[ply]}`)) {
    if (places.length < RECURRING) continue;
    const graded = places.filter(({ line, ply }) => typeof line.cpl?.[ply] === "number");
    if (!graded.length) continue;
    const cpl = mean(graded.map(({ line, ply }) => line.cpl[ply])), drop = mean(graded.map(({ line, ply }) => line.win_drop[ply]));
    if (cpl < TRAP_CPL && drop < TRAP_WIN_DROP) continue;
    const [example] = graded; // the newest with an analysis, so that the board can show it
    found.push({ places, example, own: isOwnTurn(example.line, example.ply - 1), win_drop: tenth(drop), loss: cpl });
  }
  return found.sort(orderBy((trap) => [-trap.places.length, -trap.loss])).map(({ loss, ...trap }) => trap);
}

// Use only graded decisions. Each game contributes at most one first mistake,
// even when the position repeats. The path ends BEFORE the move to review.
function firstMistakes(lines) {
  const positions = new Map(), moves = [];
  let checked = 0;
  for (const line of lines) {
    if (!line.cpl) continue;
    const seen = new Set();
    let missed = false;
    for (let ply = line.game.color === "white" ? 0 : 1; ply < TRAP_PLIES && ply + 1 < line.zobrist.length; ply += 2) {
      const loss = line.cpl[ply + 1];
      if (typeof loss !== "number") break;
      const key = line.zobrist[ply];
      if (!positions.has(key)) positions.set(key, { games: 0, places: [] });
      const position = positions.get(key);
      if (!seen.has(key)) position.games++;
      seen.add(key);
      if (missed || !isCostly(line, ply)) continue;
      missed = true;
      moves.push(1 + Math.floor(ply / 2));
      position.places.push({ line, ply, loss });
    }
    if (seen.size) checked++;
  }
  moves.sort((a, b) => a - b);
  const mid = Math.floor(moves.length / 2);
  const median = moves.length ? (moves[mid] + moves[Math.floor((moves.length - 1) / 2)]) / 2 : null;
  const mistakes = [...positions.values()].filter(({ places }) => places.length >= RECURRING)
    .map(({ games, places }) => ({
      kind: "mistake", places, example: places[0], reached: games,
      loss: Math.round(mean(places.map((p) => p.loss))),
    })).sort(orderBy((m) => [-m.places.length, m.example.ply, -m.loss]));
  return { mistakes, depth: { standard: lines.length, checked, affected: moves.length, median } };
}

// One checkpoint per game prevents a poor result from flagging every ancestor.
// Compare with the other games in the cohort, excluding the position itself.
function lowScores(lines) {
  const found = [];
  const points = (items) => items.reduce((n, { game }) => n + (game.result === "win" ? 1 : game.result === "draw" ? 0.5 : 0), 0);
  for (const cohort of groupBy(lines.filter(({ game }) => game.result && game.time_class), ({ game }) => game.time_class)) {
    const ply = cohort[0].game.color === "white" ? 8 : 9;
    const eligible = cohort.filter((line) => line.zobrist[ply + 1]);
    const total = points(eligible);
    for (const group of groupBy(eligible, (line) => line.zobrist[ply])) {
      const others = eligible.length - group.length;
      if (group.length < 10 || others < 20) continue;
      const earned = points(group), baseline = (total - earned) / others;
      if (100 * ((total - earned) * group.length - earned * others) < 15 * group.length * others) continue;
      const places = group.map((line) => ({ line, ply }));
      found.push({ kind: "score", places, example: places[0], baseline: tenth(100 * baseline), others, speed: group[0].game.time_class });
    }
  }
  return found.sort(orderBy((s) => [-s.places.length]));
}

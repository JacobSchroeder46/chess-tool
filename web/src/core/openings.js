// The Openings tab: the tree of moves played, recurring traps and repertoire gaps.
//
// Everything goes by the Zobrist hash of positions, never by move order, so games
// that reach a position by different moves count together. The index has no moves,
// but it doesn't need to: the hash that follows a position says which one was played.

import { INITIAL_FEN } from "chessops/fen";
import { groupBy, judgesByScore, orderBy, results } from "./coaching.js";
import { cleanFilters, opponentOf, ratings } from "./filters.js";
import { legalMoves } from "./legal.js";
import { replay } from "./pgn.js";
import { parsePosition } from "./position.js";
import { tenth, whiteChance } from "./quality.js";

const TRAP_PLIES = 20; // the first 10 moves of both sides
const TRAP_CPL = 250; // a drop of 2.5 pawns...
const TRAP_WIN_DROP = whiteChance({ cp: TRAP_CPL, mate: null }) - 50; // ...or as much in winning chances as that from an equal position
const RECURRING = 2; // games
const GAP_PLIES = 10; // the player's first 5 moves
const GAP_RESPONSES = 3; // this many different ones...
const GAP_GAMES = 5; // ...in at least this many games...
const MAIN_LINE = 70; // ...without one that is played this often, in %
const SHOWN = 15; // traps, and gaps

const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const rounded = (value, round) => (value === null ? null : round(value));

/** The matching games of one color with their positions, newest first. */
async function load(archive, profile, params, color) {
  if (!["white", "black"].includes(color)) throw new Error("The perspective should be white or black");
  const [games, lines] = await Promise.all([archive.find(profile, { ...params, color }), archive.lines(profile)]);
  return games.filter((game) => lines.get(game.id)?.zobrist.length).map((game) => ({ game, ...lines.get(game.id) }));
}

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
function movesTo(places, fen) {
  const legal = new Map(legalMoves(fen).map((move) => [parsePosition(move.fen), move]));
  const [, turn, , , , number] = fen.split(" ");
  return groupBy(places, ({ line, ply }) => line.zobrist[ply]).map((group) => {
    const { san, from, to, fen: after } = legal.get(group[0].line.zobrist[group[0].ply]);
    return {
      san, from, to, fen: after, number: Number(number) || 1, color: turn === "w" ? "white" : "black",
      share: tenth((100 * group.length) / places.length), ...describe(group),
    };
  }).sort(orderBy((move) => [-move.games, move.san]));
}

// --- Tree ------------------------------------------------------------------

/** What was played in a position (FEN; without one, the starting position). */
export async function openingTree(archive, profile, params, color, fen = INITIAL_FEN) {
  const hash = parsePosition(fen);
  const reached = [], next = [];
  for (const line of await load(archive, profile, params, color)) {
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
    moves: next.length ? movesTo(next, fen) : [], judged_by_score: judgesByScore(cleanFilters(params)),
  };
}

// --- Traps and gaps --------------------------------------------------------

/**
 * Where the first moves tend to go wrong, and where the player has no fixed answer.
 *
 * Traps: moves that lose much, by either side, played in several games. The engine has
 * to have seen the move in one of them; the others count as well, since it is the same
 * move in the same position. Gaps: positions after an opponent's move in which the
 * player has tried several answers and settled on none.
 */
export async function openingReport(archive, profile, params, color) {
  const lines = await load(archive, profile, params, color);
  const traps = findTraps(lines), gaps = findGaps(lines);
  const shownTraps = traps.slice(0, SHOWN), shownGaps = gaps.slice(0, SHOWN);
  const pgns = await archive.pgns([...new Set([...shownTraps, ...shownGaps].map(({ example }) => example.line.game.id))]);
  const replays = new Map([...pgns].map(([id, pgn]) => [id, replay(pgn)]));

  /** How the example game got there, to show and to open in the tree. */
  const pathTo = ({ line, ply }) => {
    const { fens, moves } = replays.get(line.game.id);
    return { root: fens[0], path: moves.slice(0, ply).map(({ san, from, to, number, color }, i) => ({ san, from, to, number, color, fen: fens[i + 1] })) };
  };
  return {
    games: lines.length, analyzed: lines.filter((line) => line.evals).length, judged_by_score: judgesByScore(cleanFilters(params)),
    total: { traps: traps.length, gaps: gaps.length },
    traps: await Promise.all(shownTraps.map(async ({ places, example, ...trap }) => {
      const { line: { game }, ply } = example;
      const run = await archive.deepestRun(game.id);
      return {
        ...trap, ...describe(places), ...pathTo(example), best: run.rows[ply - 1].best_line?.split(" ")[0] ?? null,
        game_id: game.id, ply, opponent: opponentOf(game), end_time: game.end_time,
      };
    })),
    gaps: shownGaps.map(({ places, example }) => {
      const path = pathTo(example);
      return {
        ...path, ...describe(places),
        responses: movesTo(places.map(({ line, ply }) => ({ line, ply: ply + 1 })), path.path.at(-1).fen),
      };
    }),
  };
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

function findGaps(lines) {
  const found = [];
  const answered = (line, ply) => (isOwnTurn(line, ply) && line.zobrist[ply + 1] ? line.zobrist[ply] : null);
  for (const places of collect(lines, GAP_PLIES - 1, answered)) {
    const responses = groupBy(places, ({ line, ply }) => line.zobrist[ply + 1]);
    const most = Math.max(...responses.map((group) => group.length));
    if (places.length < GAP_GAMES || responses.length < GAP_RESPONSES || (100 * most) / places.length >= MAIN_LINE) continue;
    found.push({ places, example: places[0] });
  }
  return found.sort(orderBy(({ places, example }) => [-places.length, example.ply]));
}

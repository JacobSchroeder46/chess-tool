// Reading PGN: headers, clocks and moves. Follows chess_archive.py.

import { castlingSide } from "chessops/chess";
import { parsePgn, startingPosition } from "chessops/pgn";
import { makeSanAndPlay, parseSan } from "chessops/san";
import { kingCastlesTo, makeSquare, makeUci, squareFile } from "chessops/util";
import { endgameClass, materialBalance, pawnHash, positionFen, zobristHash } from "./position.js";

const HEADER = /\s*\[(\w+)\s+"((?:[^"\\]|\\.)*)"\]/y;
const TOKEN = /\{([^}]*)\}|;[^\n]*|\$\d+|1-0|0-1|1\/2-1\/2|\*|\d+\.+|([^\s{}();]+)|[()]/g;
const CLOCK = /\[%clk\s+(\d+):(\d+):(\d+(?:\.\d+)?)\]/;
const TIME_CONTROL = /^(\d+)(?:\+(\d+(?:\.\d+)?))?$/;
const CLOCK_ROUNDING = 0.15; // clocks are given in tenths of a second
const LOW_CLOCK_SECONDS = 60;
const CHESS960_NAMES = ["chess960", "chess 960", "fischerandom", "fischerrandom", "fischer random"];

export const ECO = /^[A-E]\d{0,2}$/i;

const clockSeconds = (match) => Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);

export function splitPgn(pgn) {
  const headers = {};
  let position = 0;
  for (;;) {
    HEADER.lastIndex = position;
    const match = HEADER.exec(pgn);
    if (!match) return { headers, movetext: pgn.slice(position) };
    headers[match[1]] = match[2];
    position = HEADER.lastIndex;
  }
}

/** {base, increment} in seconds, or null for daily games and unknown controls. */
export function parseTimeControl(text) {
  const match = TIME_CONTROL.exec(text ?? "");
  return match && { base: Number(match[1]), increment: Number(match[2] ?? 0) };
}

/**
 * Count one side's moves and read the clock value of each that has one.
 *
 * A light tokenizer rather than chessops: importing thousands of games needs
 * only the clocks, not legal positions.
 */
export function ownClocks(headers, movetext, color) {
  const whiteToMove = (headers.FEN ?? "").split(" ")[1] !== "b";
  const clocks = [];
  let ply = 0, moves = 0, depth = 0, isOwn = false;
  for (const [token, comment, move] of movetext.matchAll(TOKEN)) {
    if (token === "(") depth++;
    else if (token === ")") depth--;
    else if (depth) continue;
    else if (comment !== undefined) {
      const clock = isOwn && CLOCK.exec(comment);
      if (clock) clocks.push(clockSeconds(clock));
    } else if (move) {
      isOwn = ((ply % 2 === 0) === whiteToMove ? "white" : "black") === color;
      if (isOwn) moves++;
      ply++;
    }
  }
  return { moves, clocks };
}

/** What a game stores about its moves and clocks. */
export function moveColumns(headers, movetext, color, timeClass) {
  const own = ownClocks(headers, movetext, color);
  // Daily clock tags are the time spent on a move, so they can't show time trouble.
  const clocks = timeClass === "daily" ? [] : own.clocks;
  return {
    own_moves: own.moves, own_clocks: clocks,
    low_clock_moves: clocks.filter((seconds) => seconds <= LOW_CLOCK_SECONDS).length,
    move_count: Math.max(...["white", "black"].map((side) => ownClocks(headers, movetext, side).moves)),
  };
}

/** Seconds since 1970 for a date and time in UTC headers, or null. */
export function headerTime(date, time) {
  const match = /^(\d{4})\.(\d\d)\.(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(`${date} ${time}`);
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  const value = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return value.getUTCMonth() === month - 1 && value.getUTCDate() === day ? value.getTime() / 1000 : null;
}

export const startTime = (headers) => headerTime(headers.UTCDate, headers.UTCTime);

export function gameResult(headers, color) {
  const winner = { "1-0": "white", "0-1": "black", "1/2-1/2": "draw" }[headers.Result];
  if (!color || !winner) return null;
  return winner === "draw" ? "draw" : winner === color ? "win" : "loss";
}

// --- Replaying -------------------------------------------------------------

/** Castling from other squares than e1 and a1/h1 makes a game Chess960. */
function hasChess960Castling(pos) {
  return ["white", "black"].some((color) => ["a", "h"].some((side) => {
    const rook = pos.castles.rook[color][side];
    return rook !== undefined
      && (squareFile(rook) !== (side === "a" ? 0 : 7) || squareFile(pos.board.kingOf(color)) !== 4);
  }));
}

/**
 * Play through the main line, calling visit(position, move) for every position;
 * move describes how it was reached and is null for the first one. The position
 * object is reused: clone it to keep it. Never throws on odd games.
 */
function walk(pgn, visit) {
  const [game] = parsePgn(pgn);
  const variant = game?.headers.get("Variant");
  const start = game && startingPosition(game.headers);
  if (!start?.isOk) return { variant: null, chess960: false, error: variant ? `variant ${variant}` : "the setup can't be read" };

  const pos = start.value;
  const chess960 = CHESS960_NAMES.includes((variant ?? "").toLowerCase()) || hasChess960Castling(pos);
  const result = { variant: pos.rules, chess960, error: null };
  visit(pos, null);
  let count = 0;
  for (const { san, comments } of game.moves.mainline()) {
    const move = parseSan(pos, san);
    if (!move) {
      result.error = `The moves could only be read up to move ${count}: ${san} isn't possible there`;
      break;
    }
    const { turn: color, fullmoves: number } = pos;
    // chessops lets the king take the rook. Show where the king lands instead, and
    // use that form in UCI as well, except in Chess960, where it is ambiguous.
    const side = castlingSide(pos, move);
    const to = makeSquare(side ? kingCastlesTo(color, side) : move.to);
    const from = "from" in move ? makeSquare(move.from) : null;
    const uci = side && !chess960 ? from + to : makeUci(move);
    const clock = CLOCK.exec((comments ?? []).join(" "));
    visit(pos, { san: makeSanAndPlay(pos, move), number, color, from, to, uci, clock: clock ? clockSeconds(clock) : null });
    count++;
  }
  return result;
}

/** Positions, moves and clocks for the board. */
export function replay(pgn) {
  const fens = [], moves = [];
  const { variant, chess960, error } = walk(pgn, (pos, move) => {
    fens.push(positionFen(pos));
    if (move) moves.push(move);
  });
  const warning = error && !variant ? `This game can't be shown on the board: ${error}.` : error;
  return { fens, moves, variant, chess960, warning };
}

/**
 * The position objects of a standard or Chess960 game, and its moves in UCI.
 * Empty for variants with other rules, which Stockfish can't play.
 */
export function readBoards(pgn) {
  const boards = [], ucis = [];
  const { variant, chess960 } = walk(pgn, (pos, move) => {
    boards.push(pos.clone());
    if (move) ucis.push(move.uci);
  });
  return variant === "chess" ? { boards, ucis, chess960 } : { boards: [], ucis: [], chess960 };
}

/**
 * Everything the position index stores about a game, one entry per position.
 * `skipped` says why there are none; `incomplete` that a move couldn't be read.
 */
export function readPositions(pgn) {
  const rows = { fens: [], zobrist: [], pawn_hash: [], material: [], piece_count: [], endgame: [] };
  let skipped = null;
  const { variant, error } = walk(pgn, (pos) => {
    // Pockets and check counters aren't part of the hash, so in other variants
    // different positions would look the same.
    if (pos.rules !== "chess") { skipped = `variant ${pos.rules}`; return; }
    rows.fens.push(positionFen(pos));
    rows.zobrist.push(zobristHash(pos));
    rows.pawn_hash.push(pawnHash(pos.board));
    rows.material.push(materialBalance(pos.board));
    rows.piece_count.push(pos.board.occupied.size());
    rows.endgame.push(endgameClass(pos));
  });
  if (!variant) skipped = error;
  return { ...rows, skipped, incomplete: !skipped && Boolean(error) };
}

/** Seconds spent on each move of replay(), or null where that can't be known. */
export function moveDurations(moves, timeControl, timeClass) {
  if (timeClass === "daily") return moves.map((move) => move.clock); // the tag already is the time spent
  const { base = null, increment = 0 } = parseTimeControl(timeControl) ?? {};
  const left = { white: base, black: base };
  return moves.map(({ color, clock }) => {
    const before = left[color];
    // After a missing clock the next difference would cover two moves, so that
    // one stays unknown as well.
    left[color] = clock;
    if (before === null || clock === null) return null;
    const spent = before - clock + increment;
    // A clock that went up means time was added, e.g. by the opponent.
    return spent < -CLOCK_ROUNDING ? null : Math.max(0, Math.round(spent * 100) / 100);
  });
}

// --- Files -----------------------------------------------------------------

/** Cut a PGN file into its games: each starts with headers that follow moves. */
export function* splitGames(text) {
  let lines = [], inMoves = false;
  const finished = () => lines.join("\n").trim();
  for (const line of text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)) {
    const header = /^\[\w+\s+"/.test(line);
    if (header && inMoves) {
      yield finished();
      lines = [];
      inMoves = false;
    } else if (line.trim() && !header) {
      inMoves = true;
    }
    lines.push(line);
  }
  if (finished()) yield finished();
}

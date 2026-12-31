// Describing positions: X-FEN, Polyglot hashes, material and endgame class.
// The values are the same as those of position_index.py.

import { pawnAttacks } from "chessops/attacks";
import { makeFen, parseFen } from "chessops/fen";
import { COLORS, ROLES } from "chessops/types";
import { kingCastlesTo, makeSquare, makeUci, opposite, squareFile } from "chessops/util";
import { Castles, castlingSide } from "chessops/chess";
import { SquareSet } from "chessops/squareSet";
import { POLYGLOT_KEYS } from "./polyglot-keys.js";

const PIECE_VALUES = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9 };
const POLYGLOT_ROLES = ["pawn", "knight", "bishop", "rook", "queen", "king"];
const CASTLING = 768, EN_PASSANT = 772, WHITE_TO_MOVE = 780;

// 64-bit keys as two 32-bit halves: much faster than BigInt.
const HIGH = new Uint32Array(781), LOW = new Uint32Array(781);
for (let i = 0; i < 781; i++) {
  HIGH[i] = parseInt(POLYGLOT_KEYS.slice(i * 16, i * 16 + 8), 16);
  LOW[i] = parseInt(POLYGLOT_KEYS.slice(i * 16 + 8, i * 16 + 16), 16);
}
const toHex = (high, low) =>
  (high >>> 0).toString(16).padStart(8, "0") + (low >>> 0).toString(16).padStart(8, "0");

/** The en passant square, but only if a pawn stands ready to capture there. */
function capturableEp(pos) {
  if (pos.epSquare === undefined) return undefined;
  const pawns = pos.board.pieces(pos.turn, "pawn");
  return pawnAttacks(opposite(pos.turn), pos.epSquare).intersects(pawns) ? pos.epSquare : undefined;
}

/** FEN naming the en passant square exactly when Polyglot hashes it. */
export function positionFen(pos) {
  return makeFen({ ...pos.toSetup(), epSquare: capturableEp(pos), halfmoves: pos.halfmoves });
}

/** A legal move as UCI. Castling is written e1g1, but in Chess960 as king takes rook. */
export function writeUci(pos, move, chess960) {
  const side = castlingSide(pos, move);
  return side && !chess960 ? makeSquare(move.from) + makeSquare(kingCastlesTo(pos.turn, side)) : makeUci(move);
}

/** The position without its move counters, so that it is the same in every game. */
export const positionKey = (fen) => fen.split(" ").slice(0, 4).join(" ");

/** Polyglot hash as 16 hex digits. Needs only board, turn, castles and epSquare. */
export function zobristHash(pos) {
  let high = 0, low = 0;
  const add = (index) => { high ^= HIGH[index]; low ^= LOW[index]; };
  POLYGLOT_ROLES.forEach((role, r) => {
    for (const color of COLORS) {
      const first = 64 * (2 * r + (color === "white" ? 1 : 0));
      for (const square of pos.board.pieces(color, role)) add(first + square);
    }
  });
  const { white, black } = pos.castles.rook;
  [white.h, white.a, black.h, black.a].forEach((rook, i) => { if (rook !== undefined) add(CASTLING + i); });
  const ep = capturableEp(pos);
  if (ep !== undefined) add(EN_PASSANT + squareFile(ep));
  if (pos.turn === "white") add(WHITE_TO_MOVE);
  return toHex(high, low);
}

/** Polyglot keys of the pawns only: not the side to move or other pieces. */
export function pawnHash(board) {
  let high = 0, low = 0;
  for (const color of COLORS) {
    const first = color === "white" ? 64 : 0;
    for (const square of board.pieces(color, "pawn")) { high ^= HIGH[first + square]; low ^= LOW[first + square]; }
  }
  return toHex(high, low);
}

/** White's material minus Black's, in pawns (1, 3, 3, 5, 9). */
export function materialBalance(board) {
  let balance = 0;
  for (const role of ROLES) {
    const value = PIECE_VALUES[role];
    if (value) balance += value * (board.pieces("white", role).size() - board.pieces("black", role).size());
  }
  return balance;
}

/**
 * The most specific class that fits. A small pawn ending is "K+P", not
 * "tablebase_le_7"; the named classes all need a pawn.
 */
export function endgameClass(pos) {
  const { board } = pos;
  if (board.pawn.nonEmpty()) {
    const pieces = board.occupied.diff(board.king).diff(board.pawn);
    const white = pieces.intersect(board.white), black = pieces.intersect(board.black);
    if (pieces.isEmpty()) return "K+P";
    if (pieces.equals(board.rook) && white.nonEmpty() && black.nonEmpty()) return "R+P";
    if (pieces.equals(board.bishop) && white.size() === 1 && black.size() === 1
      && pieces.intersect(SquareSet.lightSquares()).size() === 1) return "opposite_colored_bishops";
  }
  // Tablebases hold no positions in which castling is still possible.
  return board.occupied.size() <= 7 && pos.castles.castlingRights.isEmpty() ? "tablebase_le_7" : "none";
}

/**
 * Turn a FEN or a Zobrist hash (16 hex digits, 0x..., or decimal) into the stored
 * hash. Move counters in the FEN may be left out.
 */
export function parsePosition(text) {
  text = text.trim();
  if (/^(0x[0-9a-f]{1,16}|[0-9a-f]{16})$/i.test(text)) return text.replace(/^0x/i, "").toLowerCase().padStart(16, "0");
  if (/^\d{1,20}$/.test(text) && BigInt(text) < 1n << 64n) return BigInt(text).toString(16).padStart(16, "0");
  const setup = parseFen(text.split(/\s+/).join(" "));
  if (setup.isErr) throw new Error(`Not a FEN or a Zobrist hash: ${text.slice(0, 100)}`);
  return zobristHash({ ...setup.value, castles: Castles.fromSetup(setup.value) });
}

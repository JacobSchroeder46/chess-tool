// Legal moves, for trying out moves on the board.

import { castlingSide } from "chessops/chess";
import { parseFen } from "chessops/fen";
import { makeSan } from "chessops/san";
import { kingCastlesTo, makeSquare, makeUci, squareRank } from "chessops/util";
import { setupPosition } from "chessops/variant";
import { positionFen } from "./position.js";

const PROMOTIONS = ["queen", "rook", "bishop", "knight"];
const LETTERS = { queen: "q", rook: "r", bishop: "b", knight: "n", king: "k" };

export function typedMove(input, choices) {
  const norm = (s) => s.trim().replaceAll("0", "O").replace(/[+#=]/g, "");
  const value = norm(input);
  const exact = choices.find((m) => norm(m.san) === value || m.uci === value.toLowerCase());
  if (exact) return exact;
  const found = choices.filter((m) => norm(m.san).toLowerCase() === value.toLowerCase());
  if (found.length !== 1) throw new Error("Enter a legal move such as Nf3 or g1f3.");
  return found[0];
}

/** Every legal move with the position it leads to. Drops are left out: they have no starting square. */
export function legalMoves(fen, variant = "chess", chess960 = false) {
  const pos = setupPosition(variant, parseFen(fen).unwrap()).unwrap();
  const moves = [];
  for (const [from, targets] of pos.allDests()) {
    const isPawn = pos.board.pawn.has(from);
    for (const to of targets) {
      const last = isPawn && [0, 7].includes(squareRank(to));
      const pieces = variant === "antichess" ? [...PROMOTIONS, "king"] : PROMOTIONS;
      for (const promotion of last ? pieces : [undefined]) {
        const move = { from, to, promotion };
        const side = castlingSide(pos, move);
        // In Chess960 castling is made by moving the king onto the rook.
        const target = makeSquare(side && !chess960 ? kingCastlesTo(pos.turn, side) : to);
        const after = pos.clone();
        after.play(move);
        moves.push({
          from: makeSquare(from), to: target, promotion: LETTERS[promotion] ?? null,
          uci: side && !chess960 ? makeSquare(from) + target : makeUci(move), san: makeSan(pos, move), fen: positionFen(after),
        });
      }
    }
  }
  return moves;
}

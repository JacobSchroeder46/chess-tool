// Describe observable features of the engine move. A fork describes a double
// attack, not a promise that the opponent must lose material.
import { attacks, between } from "chessops/attacks";
import { normalizeMove } from "chessops/chess";
import { parseFen } from "chessops/fen";
import { makeSquare, parseUci, squareRank } from "chessops/util";
import { setupPosition } from "chessops/variant";

export function motifs(fen, uci) {
  const setup = parseFen(fen);
  if (!setup.isOk || !uci) return [];
  const original = setupPosition("chess", setup.value);
  if (!original.isOk) return [];
  const pos = original.value, parsed = parseUci(uci);
  const m = parsed && normalizeMove(pos, parsed);
  if (!m || !pos.isLegal(m) || !("from" in m)) return [];
  const side = pos.turn, from = pos.board.get(m.from), target = pos.board.get(m.to);
  const castle = from.role === "king" && target?.color === side;
  const capture = !castle && (target || (from.role === "pawn" && m.to === pos.epSquare));
  const before = pos.board.clone(), inCheck = pos.isCheck();
  pos.play(m);
  const { board, turn: other } = pos, ctx = pos.ctx(), king = ctx.king;
  const tags = [];
  const add = (name, why) => tags.push({ name, why });
  if (pos.isCheckmate(ctx)) {
    add("Mate", "The king has no legal escape.");
    if (squareRank(king) === (other === "white" ? 0 : 7)
        && [...ctx.checkers].some((sq) => squareRank(sq) === squareRank(king) && board.rooksAndQueens().has(sq))) {
      add("Back-rank mate", "A rook or queen mates along the back rank.");
    }
  } else if (ctx.checkers.moreThanOne()) add("Double check", "Two pieces give check together.");
  else if (ctx.checkers.nonEmpty()) add("Check", "The reply must address the check.");
  if (inCheck) add("Check evasion", "This move gets your king out of check.");
  if (castle) { add("Castling", "The king and rook move together."); return tags; }
  if (m.promotion) add("Promotion", "The pawn promotes to a " + m.promotion + ".");
  if (capture) add("Capture", target ? "Takes the " + target.role + " on " + makeSquare(m.to) + "." : "Takes a pawn en passant.");
  const piece = board.get(m.to);
  const threats = attacks(piece, m.to, board.occupied).intersect(board[other]).diff(board.pawn);
  if (threats.moreThanOne()) add("Fork", "The " + piece.role + " attacks " + [...threats].map(makeSquare).join(" and ") + ".");
  for (const sq of ctx.blockers.intersect(board[other])) {
    if (["bishop", "rook", "queen"].includes(piece.role) && between(m.to, king).has(sq)
        && attacks(piece, m.to, board.occupied.without(sq)).has(king)) {
      add("Pin", "The " + board.get(sq).role + " on " + makeSquare(sq) + " shields its king.");
      break;
    }
  }
  for (const sq of board[side].intersect(board.rooksAndQueens().union(board.bishop)).without(m.to)) {
    const slider = board.get(sq);
    const opened = attacks(slider, sq, board.occupied).diff(attacks(slider, sq, before.occupied))
      .intersect(board[other]).diff(board.pawn);
    if (opened.nonEmpty()) {
      add("Discovered attack", "Moving off " + makeSquare(m.from) + " opens the " + slider.role + " on " + makeSquare(sq) + " toward " + makeSquare(opened.first()) + ".");
      break;
    }
  }
  if (!capture && ctx.checkers.isEmpty() && !m.promotion) add("Quiet move", "The move is neither a capture nor a check.");
  return tags;
}

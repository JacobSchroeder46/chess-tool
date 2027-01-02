// What a move does, in words: development, center, attacks, castling. Every
// phrase is read off the board before and after the move. None is a judgment,
// and none says what will happen next.
import { attacks } from "chessops/attacks";
import { castlingSide, normalizeMove } from "chessops/chess";
import { parseFen } from "chessops/fen";
import { SquareSet } from "chessops/squareSet";
import { makeSquare, parseSquare, parseUci, squareFile, squareRank } from "chessops/util";
import { setupPosition } from "chessops/variant";
import { motifs } from "./motifs.js";

const CENTER = ["d4", "e4", "d5", "e5"].map(parseSquare);
const WORTH = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9, king: 100 };
const TACTICS = ["Mate", "Fork", "Pin", "Discovered attack", "Double check", "Check"];
const list = (items) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : items[0]);

/** Everything of `side` that attacks a square. */
function attackers(board, square, side) {
  let found = SquareSet.empty();
  for (const from of board[side]) if (attacks(board.get(from), from, board.occupied).has(square)) found = found.with(from);
  return found;
}

/** Empty squares between king and rook, with the right to castle. */
function canClear(pos, side) {
  const open = [];
  for (const [wing, files] of [["h", "kingside"], ["a", "queenside"]]) {
    if (pos.castles.rook[side][wing] === undefined) continue;
    if (pos.castles.path[side][wing].intersect(pos.board.occupied).isEmpty()) open.push(files);
  }
  return open;
}

/** Up to `limit` short sentences about a move, the most telling first. */
export function moveIdeas(fen, uci, limit = 3) {
  const setup = parseFen(fen), parsed = uci && parseUci(uci);
  if (!setup.isOk || !parsed) return [];
  const made = setupPosition("chess", setup.value);
  if (!made.isOk) return [];
  const pos = made.value, move = normalizeMove(pos, parsed);
  if (!move || !("from" in move) || !pos.isLegal(move)) return [];
  const side = pos.turn, other = side === "white" ? "black" : "white", home = side === "white" ? 0 : 7;
  const piece = pos.board.get(move.from), wing = castlingSide(pos, move), before = pos.clone();
  pos.play(move);
  const ideas = [], tags = motifs(fen, uci);
  if (wing) return [`Castles ${wing === "h" ? "kingside" : "queenside"}, tucking the king away and bringing the rook toward the center.`];
  const { board } = pos, to = makeSquare(move.to), at = board.get(move.to);
  for (const tag of tags) if (TACTICS.includes(tag.name) && !(tag.name === "Check" && ideas.length)) ideas.push(tag.why === "The reply must address the check." ? "Gives check." : tag.why);
  if (pos.isCheckmate()) return ideas.slice(0, 1);
  const capture = tags.find(({ name }) => name === "Capture");
  if (capture) ideas.push(capture.why);

  const reach = attacks(at, move.to, board.occupied), had = attacks(piece, move.from, before.board.occupied);
  const minor = ["knight", "bishop"].includes(piece.role);
  if (minor && squareRank(move.from) === home) ideas.push(`Develops the ${piece.role}.`);
  if (!tags.some(({ name }) => name === "Fork")) {
    const aims = [...reach.intersect(board[other]).diff(had)].filter((sq) => board.get(sq).role !== "king");
    const loose = aims.filter((sq) => WORTH[board.get(sq).role] > WORTH[at.role] || attackers(board, sq, other).isEmpty());
    const name = (sq) => `the ${board.get(sq).role} on ${makeSquare(sq)}`;
    if (loose.length) ideas.push(`Attacks ${list(loose.slice(0, 2).map(name))}.`);
    else if (aims.length) ideas.push(`Puts pressure on ${list(aims.slice(0, 2).map(name))}.`);
  }
  // Own units under attack that this move newly covers.
  const helped = [...reach.intersect(board[side]).diff(had)].filter((sq) => board.get(sq).role !== "king"
    && attackers(board, sq, other).nonEmpty() && attackers(before.board, sq, side).isEmpty());
  if (helped.length) ideas.push(`Defends the ${board.get(helped[0]).role} on ${makeSquare(helped[0])}.`);
  const central = CENTER.filter((sq) => reach.has(sq)).map(makeSquare);
  if (piece.role === "pawn" && CENTER.includes(move.to)) ideas.push("Claims space in the center.");
  else if (central.length && (piece.role === "pawn" || minor)) ideas.push(`Covers ${list(central)}.`);

  if (piece.role === "pawn") {
    const freed = [...board[side].intersect(board.bishop)].find((sq) => squareRank(sq) === home
      && attacks(board.get(sq), sq, before.board.occupied).diff(before.board[side]).isEmpty()
      && attacks(board.get(sq), sq, board.occupied).diff(board[side]).nonEmpty());
    if (freed !== undefined) ideas.push(`Opens a way out for the bishop on ${makeSquare(freed)}.`);
    const hit = [...attackers(before.board, move.from, other)];
    if (hit.length && !capture && squareFile(move.from) === squareFile(move.to) && attackers(board, move.to, other).isEmpty()) ideas.push("Moves the pawn out of attack.");
  } else if (attackers(before.board, move.from, other).nonEmpty() && attackers(board, move.to, other).isEmpty() && !capture) {
    ideas.push(`Moves the ${piece.role} out of attack.`);
  }
  if (piece.role === "rook" && !capture && board.pawn.intersect(board[side]).intersect(SquareSet.fromFile(squareFile(move.to))).isEmpty()
      && before.board.pawn.intersect(before.board[side]).intersect(SquareSet.fromFile(squareFile(move.from))).nonEmpty()) {
    ideas.push(`Puts the rook on the ${to[0]}-file, which has none of its own pawns.`);
  }
  const cleared = canClear(pos, side).filter((name) => !canClear(before, side).includes(name));
  if (piece.role !== "king" && cleared.length) ideas.push(`Clears the way to castle ${cleared[0]}.`);
  return ideas.slice(0, limit);
}

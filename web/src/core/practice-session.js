// "Play From Here": what the page and the core worker both need to know about a
// practice game. It never touches the archived game: it only holds its own moves.

/** Strengths to choose from: Elo ratings, which Stockfish 19 accepts from 1320 to 3190, or "max". */
export const LEVELS = ["1350", "1600", "1900", "2200", "max"];

/** The UCI options for a level, as [name, value]. */
export function strengthOptions(level) {
  if (!LEVELS.includes(level)) throw new Error(`The strength should be one of ${LEVELS.join(", ")}`);
  return level === "max" ? [["UCI_LimitStrength", false]] : [["UCI_LimitStrength", true], ["UCI_Elo", Number(level)]];
}

export class PracticeSession {
  /** fen: where practice starts. side: "white" or "black", the player's. */
  constructor({ fen, side, level, chess960 = false }) {
    this.start = fen;
    this.side = side;
    this.level = level;
    this.chess960 = chess960;
    this.moves = []; // as from legalMoves: {san, uci, from, to, fen}
    this.over = null; // {winner, text} once the game has ended
  }

  get fen() {
    return this.moves.at(-1)?.fen ?? this.start;
  }

  get ownTurn() {
    return !this.over && (this.fen.split(" ")[1] === "w") === (this.side === "white");
  }

  /** What the core worker needs to find a move. */
  get request() {
    return { fen: this.start, ucis: this.moves.map(({ uci }) => uci), chess960: this.chess960, level: this.level };
  }

  play(move) {
    if (this.over) throw new Error("This practice game is over");
    this.moves.push(move);
  }

  // The first move is the player's if it was their turn at the start.
  isOwn(index) {
    return (this.start.split(" ")[1] === "w") === (this.side === "white") ? index % 2 === 0 : index % 2 === 1;
  }

  get canUndo() {
    return this.moves.some((_, index) => this.isOwn(index));
  }

  /** Take back the player's last move, with the answer to it if there was one. */
  undo() {
    if (!this.canUndo) return false;
    this.moves.length = this.moves.findLastIndex((_, index) => this.isOwn(index));
    this.over = null;
    return true;
  }
}

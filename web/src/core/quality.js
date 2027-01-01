// Grades moves from engine scores, like move_quality.py.
//
// A score is {cp, mate, best, line} from White's point of view: centipawns, or a
// number of moves to mate (positive: White mates). Checkmate on the board is
// mate 0 with cp = +/-10000 for the side that won. `best` (UCI) and `line` (SAN)
// are null if the game is over.

import { positionFen, positionKey } from "./position.js";

const CP_CAP = 1000; // beyond this a position is simply won
export const CHECKMATE_CP = 10_000;
const SEVERITIES = [[15, "blunder"], [10, "mistake"], [5, "inaccuracy"]]; // winning chances lost, in %
const WINNING_CP = 300; // missed_win: from at least this...
const NOT_WINNING_CP = 100; // ...to at most this
const ENDGAME_PIECES = 6; // queens, rooks, bishops and knights of both sides together
const MIDDLEGAME_PIECES = 10;
const OPENING_MOVES = 12;

export function capped({ cp, mate }) {
  if (mate) return mate > 0 ? CP_CAP : -CP_CAP;
  return Math.max(-CP_CAP, Math.min(CP_CAP, cp ?? 0));
}

const whiteMates = ({ cp, mate }) => (mate || cp || 0) > 0;
const matesFor = (score, white) => score.mate !== null && whiteMates(score) === white;

/** White's winning chances in percent, on the curve Lichess uses. */
export function whiteChance(score) {
  if (score.mate !== null) return whiteMates(score) ? 100 : 0;
  return 100 / (1 + Math.exp(-0.00368208 * (score.cp ?? 0)));
}

export function scoreText(score) {
  if (score.mate === 0) return score.cp > 0 ? "1-0" : "0-1";
  if (score.mate !== null) return `#${score.mate}`;
  const pawns = (score.cp ?? 0) / 100;
  return score.best || score.cp ? `${pawns < 0 ? "-" : "+"}${Math.abs(pawns).toFixed(2)}` : "½-½";
}

/**
 * Round to one decimal exactly as Python does, so that both versions show the same
 * numbers: a tie goes to the even digit, 6.25 to 6.2 and 6.75 to 6.8.
 */
export function tenth(value) {
  const tie = Math.abs(value * 4) % 4 === 1; // only quarters can be exact ties, and .75 goes up anyway
  return Number((tie ? value - Math.sign(value) * 0.01 : value).toFixed(1));
}

/** The same for whole numbers, as text: 62.5 is "62" and 63.5 is "64". */
export const whole = (value) => String(value % 2 === 0.5 ? value - 0.5 : Math.round(value));

/** Compare the position a player had with the one they left. */
export function gradeMove(before, after, white, wasBest = false) {
  // The engine's own move is never a mistake, even if the next search comes out lower.
  if (wasBest) return { cpl: 0, win_drop: 0, severity: null, missed: null };
  const sign = white ? 1 : -1;
  const had = sign * capped(before), left = sign * capped(after);
  const drop = Math.max(0, sign * (whiteChance(before) - whiteChance(after)));
  let missed = null;
  if (matesFor(before, white) && !matesFor(after, white)) missed = "missed_mate";
  else if (had >= WINNING_CP && left <= NOT_WINNING_CP) missed = "missed_win";
  return {
    cpl: Math.max(0, had - left), win_drop: tenth(drop),
    severity: SEVERITIES.find(([limit]) => drop >= limit)?.[1] ?? null, missed,
  };
}

/** The phase of each position. A game never returns to an earlier phase. */
export function phases(boards) {
  let reached = 0;
  return boards.map(({ board, fullmoves }) => {
    const pieces = board.occupied.diff(board.pawn).diff(board.king).size();
    // Few pieces left on a back rank means that side has developed.
    const developed = ["white", "black"].some((color) => backrankCount(board, color) < 4);
    const phase = pieces <= ENDGAME_PIECES ? 2
      : pieces <= MIDDLEGAME_PIECES || developed || fullmoves > OPENING_MOVES ? 1 : 0;
    reached = Math.max(reached, phase);
    return ["opening", "middlegame", "endgame"][reached];
  });
}

const backrankCount = (board, color) =>
  [...board[color]].filter((square) => square >> 3 === (color === "white" ? 0 : 7)).length;

/** One row per position; from ply 1 on it also grades the move that led there. */
export function gradeGame(boards, ucis, scores) {
  const names = phases(boards);
  return scores.map((score, ply) => {
    const row = {
      ply, position: positionKey(positionFen(boards[ply])), eval_cp: score.cp, mate_in: score.mate,
      best_move_uci: score.best, best_line: score.line, phase: names[Math.max(0, ply - 1)],
      mover: null, move_uci: null, cpl: null, win_drop: null, severity: null, missed: null,
    };
    if (ply) {
      const mover = boards[ply - 1].turn, played = ucis[ply - 1], before = scores[ply - 1];
      Object.assign(row, { mover, move_uci: played }, gradeMove(before, score, mover === "white", played === before.best));
    }
    return row;
  });
}

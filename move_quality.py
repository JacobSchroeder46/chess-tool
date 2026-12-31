"""Grade moves from engine scores. Pure functions: no engine and no database.

Scores are from White's point of view: eval_cp in centipawns, or mate_in as a
number of moves (positive: White mates). Checkmate on the board is mate_in = 0
with eval_cp = +/-10000 for the side that won.

Severity follows the drop in winning chances, as on Lichess, rather than plain
centipawns: going from +9 to +6 changes nothing, going from +1 to -2 a lot.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import chess

CP_CAP = 1000        # beyond this a position is simply won
CHECKMATE_CP = 10_000
SEVERITIES = ((15.0, "blunder"), (10.0, "mistake"), (5.0, "inaccuracy"))  # winning chances lost, in %
WINNING_CP = 300     # missed_win: from at least this...
NOT_WINNING_CP = 100  # ...to at most this

ENDGAME_PIECES = 6      # queens, rooks, bishops and knights of both sides together
MIDDLEGAME_PIECES = 10
OPENING_MOVES = 12


@dataclass(frozen=True)
class Score:
    cp: int | None
    mate: int | None = None
    best_uci: str | None = None  # None if the game is over
    line: str | None = None      # the engine's line in SAN, starting with its best move

    def capped(self) -> int:
        """Centipawns within +/-CP_CAP; a mate counts as the cap."""
        if self.mate:
            return CP_CAP if self.mate > 0 else -CP_CAP
        return max(-CP_CAP, min(CP_CAP, self.cp or 0))

    def white_chance(self) -> float:
        """White's winning chances in percent, on the curve Lichess uses."""
        if self.mate is not None:
            return 100.0 if (self.mate or self.cp or 0) > 0 else 0.0
        return 100 / (1 + math.exp(-0.00368208 * (self.cp or 0)))

    def mates_for(self, white: bool) -> bool:
        return self.mate is not None and ((self.mate or self.cp or 0) > 0) == white

    def text(self) -> str:
        if self.mate == 0:
            return "1-0" if (self.cp or 0) > 0 else "0-1"
        if self.mate is not None:
            return f"#{self.mate}"
        return f"{(self.cp or 0) / 100:+.2f}" if self.best_uci else "½-½"


@dataclass(frozen=True)
class Grade:
    cpl: int = 0
    win_drop: float = 0.0        # winning chances lost, in percentage points
    severity: str | None = None  # inaccuracy, mistake or blunder
    missed: str | None = None    # missed_mate or missed_win

    def tags(self) -> list[str]:
        return [tag for tag in (self.severity, self.missed) if tag]


def grade_move(before: Score, after: Score, white: bool, was_best: bool = False) -> Grade:
    """Compare the position a player had with the one they left.

    The engine's own move is never a mistake, even if the next search happens
    to come out lower.
    """
    if was_best:
        return Grade()
    sign = 1 if white else -1
    had, left = sign * before.capped(), sign * after.capped()
    drop = max(0.0, sign * (before.white_chance() - after.white_chance()))
    severity = next((name for limit, name in SEVERITIES if drop >= limit), None)
    missed = None
    if before.mates_for(white) and not after.mates_for(white):
        missed = "missed_mate"
    elif had >= WINNING_CP and left <= NOT_WINNING_CP:
        missed = "missed_win"
    return Grade(max(0, had - left), round(drop, 1), severity, missed)


def phases(boards: list[chess.Board]) -> list[str]:
    """The phase of each position. A game never returns to an earlier phase."""
    order = ("opening", "middlegame", "endgame")
    reached, result = 0, []
    for board in boards:
        pieces = chess.popcount(board.occupied & ~board.pawns & ~board.kings)
        # Few pieces left on a back rank means that side has developed.
        developed = (chess.popcount(board.occupied_co[chess.WHITE] & chess.BB_RANK_1) < 4
                     or chess.popcount(board.occupied_co[chess.BLACK] & chess.BB_RANK_8) < 4)
        if pieces <= ENDGAME_PIECES:
            phase = 2
        elif pieces <= MIDDLEGAME_PIECES or developed or board.fullmove_number > OPENING_MOVES:
            phase = 1
        else:
            phase = 0
        reached = max(reached, phase)
        result.append(order[reached])
    return result


def position_key(board: chess.Board) -> str:
    """The position without its move counters, so that it is the same in every game."""
    return " ".join(board.fen(en_passant="xfen").split()[:4])


def grade_game(boards: list[chess.Board], moves: list[chess.Move], scores: list[Score]) -> list[dict]:
    """One row per position; from ply 1 on it also grades the move that led there."""
    names = phases(boards)
    rows = []
    for ply, score in enumerate(scores):
        row = {"ply": ply, "position": position_key(boards[ply]), "eval_cp": score.cp, "mate_in": score.mate, "best_move_uci": score.best_uci,
               "best_line": score.line, "mover": None, "move_uci": None, "phase": names[max(0, ply - 1)],
               "cpl": None, "win_drop": None, "severity": None, "missed": None}
        if ply:
            white, played = boards[ply - 1].turn == chess.WHITE, moves[ply - 1].uci()
            grade = grade_move(scores[ply - 1], score, white, played == scores[ply - 1].best_uci)
            row |= {"mover": "white" if white else "black", "move_uci": played, "cpl": grade.cpl,
                    "win_drop": grade.win_drop, "severity": grade.severity, "missed": grade.missed}
        rows.append(row)
    return rows

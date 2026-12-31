#!/usr/bin/env python3
"""Index every position of the archived games, to search by position.

    python position_index.py --username NAME                      index new and changed games
    python position_index.py --username NAME --time-class blitz --limit-games 200
    python position_index.py --username NAME --find "FEN or Zobrist hash"

The web app does the same after every sync. The tables (positions and
position_games) are in the profile's archive.db; the schema is in chess_archive.py.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import logging
import re
import sqlite3
import sys
from collections.abc import Callable
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import chess
import chess.pgn
import chess.polyglot

import chess_archive as archive

INDEXER_VERSION = 1  # raise this when the stored values change, to re-index every game
BATCH = 100  # games per transaction: short enough not to block the web app

PIECE_VALUES = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5, chess.QUEEN: 9}
HEX_HASH_RE = re.compile(r"0x[0-9a-f]{1,16}|[0-9a-f]{16}", re.IGNORECASE)


# --- Describing a position -------------------------------------------------

def to_signed(value: int) -> int:
    """Hashes are unsigned 64-bit numbers, but SQLite integers are signed."""
    return value - (1 << 64) if value >= 1 << 63 else value


def to_hex(value: int) -> str:
    return f"{value & 0xFFFF_FFFF_FFFF_FFFF:016x}"


def position_fen(board: chess.Board) -> str:
    """FEN naming the en passant square exactly when Polyglot hashes it.

    python-chess's default leaves it out if the capturing pawn is pinned, so
    that FEN would lead to a different hash than the position it came from.
    """
    return board.fen(en_passant="xfen")


def pawn_structure_hash(board: chess.Board) -> int:
    """Polyglot keys of the pawns only: not the side to move or other pieces."""
    value = 0
    for color in chess.COLORS:
        for square in board.pieces(chess.PAWN, color):
            value ^= chess.polyglot.POLYGLOT_RANDOM_ARRAY[64 * int(color) + square]
    return value


def material_balance(board: chess.Board) -> int:
    """White's material minus Black's, in pawns (1, 3, 3, 5, 9)."""
    return sum(value * (len(board.pieces(piece, chess.WHITE)) - len(board.pieces(piece, chess.BLACK)))
               for piece, value in PIECE_VALUES.items())


def endgame_class(board: chess.Board) -> str:
    """The most specific class that fits.

    A small pawn ending is "K+P", not "tablebase_le_7"; use piece_count to find
    every position with few pieces. The named classes all need a pawn.
    """
    white, black = board.occupied_co
    if board.pawns:
        pieces = board.occupied & ~board.kings & ~board.pawns
        if not pieces:
            return "K+P"
        if pieces == board.rooks and pieces & white and pieces & black:
            return "R+P"
        if (pieces == board.bishops and chess.popcount(pieces & white) == 1
                and chess.popcount(pieces & black) == 1
                and chess.popcount(pieces & chess.BB_LIGHT_SQUARES) == 1):
            return "opposite_colored_bishops"
    # Tablebases hold no positions in which castling is still possible.
    if chess.popcount(board.occupied) <= 7 and not board.clean_castling_rights():
        return "tablebase_le_7"
    return "none"


class PositionVisitor(chess.pgn.BaseVisitor):
    """Collects (ply, fen, zobrist, pawn_hash, material, piece_count, endgame) rows."""

    def __init__(self) -> None:
        self.rows: list[tuple] = []
        self.skipped: str | None = None
        self.incomplete = False

    # begin_headers is left alone on purpose: overriding it would make this class
    # responsible for the FEN and Variant headers that set up the first position.

    def begin_variation(self):
        return chess.pgn.SKIP

    def visit_board(self, board: chess.Board) -> None:
        # Other variants are left out: crazyhouse pockets or three-check counters
        # aren't part of the hash, so different positions would look the same.
        if board.uci_variant != "chess":
            self.skipped = f"variant {board.uci_variant}"
        # The parser repeats the last position after a move it couldn't read.
        if self.skipped or self.incomplete:
            return
        self.rows.append((
            len(self.rows), position_fen(board), to_signed(chess.polyglot.zobrist_hash(board)),
            to_signed(pawn_structure_hash(board)), material_balance(board),
            chess.popcount(board.occupied), endgame_class(board)))

    def handle_error(self, error: Exception) -> None:
        # Before the first position: the variant or FEN is unknown. Later: an
        # unreadable move, and the positions up to it are still good.
        if self.rows:
            self.incomplete = True
        elif not self.skipped:
            self.skipped = str(error)

    def result(self) -> PositionVisitor:
        return self


def read_positions(pgn: str) -> PositionVisitor:
    """Replay a game. Use .rows, .skipped (why there are none) and .incomplete."""
    return chess.pgn.read_game(io.StringIO(pgn), Visitor=PositionVisitor) or PositionVisitor()


# --- Indexing --------------------------------------------------------------

@dataclass
class PositionResult:
    indexed: int = 0
    unchanged: int = 0
    unsupported: int = 0  # variants, among the games handled in this run
    incomplete: int = 0   # indexed up to a move that couldn't be read
    remaining: int = 0    # left for later because of the limit


def index_positions(
    conn: sqlite3.Connection, time_class: str | None = None, limit: int | None = None,
    on_progress: Callable[[int], None] = lambda done: None,
) -> PositionResult:
    """Index games that are new or whose PGN changed, oldest first.

    Oldest first means that a limited run covers a complete stretch of history,
    so its novelties stay right when later games are added.
    """
    result = PositionResult()
    where, params = ("WHERE g.time_class = ?", [time_class]) if time_class else ("", [])
    games = conn.execute(
        "SELECT g.id, p.pgn_sha256, p.indexer_version FROM games g "
        f"LEFT JOIN position_games p ON p.game_id = g.id {where} ORDER BY g.sort_time, g.id",
        params).fetchall()
    batch = []

    def flush() -> None:
        with conn:
            for game_id, digest, rows, skipped in batch:
                conn.execute("DELETE FROM positions WHERE game_id = ?", (game_id,))
                conn.executemany(f"INSERT INTO positions VALUES ({game_id}, ?, ?, ?, ?, ?, ?, ?)", rows)
                conn.execute("INSERT OR REPLACE INTO position_games VALUES (?, ?, ?, ?, NULL, 0)",
                             (game_id, digest, INDEXER_VERSION, skipped))
        batch.clear()

    for game_id, known_digest, version in games:
        pgn = conn.execute("SELECT pgn FROM games WHERE id = ?", (game_id,)).fetchone()[0]
        digest = hashlib.sha256(pgn.encode()).hexdigest()
        if digest == known_digest and version == INDEXER_VERSION:
            result.unchanged += 1
            continue
        if limit is not None and result.indexed + result.unsupported >= limit:
            result.remaining += 1
            continue
        game = read_positions(pgn)
        batch.append((game_id, digest, game.rows, game.skipped))
        if game.skipped:
            result.unsupported += 1
        else:
            result.indexed += 1
            result.incomplete += game.incomplete
        if len(batch) == BATCH:
            flush()
            on_progress(result.indexed + result.unsupported)
    flush()
    update_novelties(conn)
    return result


def update_novelties(conn: sqlite3.Connection) -> None:
    """Set each game's novelty ply: its first position in none of the earlier games.

    Recomputed for all games, because an older game that is indexed later can
    take a novelty away from a newer one. Transpositions count as known.
    """
    if not conn.execute("SELECT 1 FROM position_games WHERE novelty_checked = 0 LIMIT 1").fetchone():
        return
    seen: set[int] = set()
    novelties: dict[int, int] = {}
    for game_id, ply, zobrist in conn.execute(
            "SELECT p.game_id, p.ply, p.zobrist FROM games g CROSS JOIN positions p ON p.game_id = g.id "
            "ORDER BY g.sort_time, g.id, p.ply"):
        # Ply 0 is where the game was set up, not something a player chose.
        if zobrist not in seen and ply > 0:
            novelties.setdefault(game_id, ply)
        seen.add(zobrist)
    with conn:
        conn.execute("UPDATE position_games SET novelty_ply = NULL, novelty_checked = 1")
        conn.executemany("UPDATE position_games SET novelty_ply = ? WHERE game_id = ?",
                         [(ply, game_id) for game_id, ply in novelties.items()])


# --- Searching -------------------------------------------------------------

def parse_position(text: str) -> int:
    """Turn a FEN or a Zobrist hash (16 hex digits, 0x..., or decimal) into the stored hash.

    Raises ValueError for anything else. Move counters in the FEN may be left out.
    """
    text = text.strip()
    if HEX_HASH_RE.fullmatch(text):
        return to_signed(int(text, 16))
    if text.isascii() and text.isdecimal() and int(text) < 1 << 64:
        return to_signed(int(text))
    try:
        # chess960=True keeps the castling rights of Chess960 positions and
        # makes no difference for standard ones.
        board = chess.Board(text, chess960=True)
    except ValueError as exc:
        raise ValueError(f"Not a FEN or a Zobrist hash: {text[:100]}") from exc
    return to_signed(chess.polyglot.zobrist_hash(board))


def find_games(conn: sqlite3.Connection, position: str, limit: int = 50, offset: int = 0) -> dict:
    """Games that reach a FEN or hash, newest first: {"total", "games"}.

    Each game has a "match_ply", the first ply at which it is on the board.
    """
    return archive.search(conn, archive.Filters(position=parse_position(position)), limit, offset)


def game_index(conn: sqlite3.Connection, game_id: int) -> dict | None:
    """What the index knows about one game, or None if it isn't indexed yet."""
    game = conn.execute("SELECT skipped, novelty_ply FROM position_games WHERE game_id = ?",
                        (game_id,)).fetchone()
    if game is None:
        return None
    rows = conn.execute("SELECT ply, zobrist, pawn_hash, material, piece_count, endgame "
                        "FROM positions WHERE game_id = ? ORDER BY ply", (game_id,))
    positions = [{**dict(row), "zobrist": to_hex(row["zobrist"]), "pawn_hash": to_hex(row["pawn_hash"])}
                 for row in rows]
    return {**dict(game), "positions": positions}


# --- Command line ----------------------------------------------------------

def find_database(profiles_dir: Path, username: str) -> Path | None:
    """Match the name against existing folders; it is never used to build a path."""
    return next((db for db in profiles_dir.glob("*/archive.db")
                 if db.parent.name.lower() == username.lower()), None)


def positive(value: str) -> int:
    if not value.isdecimal() or int(value) < 1:
        raise argparse.ArgumentTypeError("must be a whole number above 0")
    return int(value)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Index or search the positions of archived games.")
    parser.add_argument("--username", required=True, help="a profile made in the web app")
    parser.add_argument("--profiles-dir", type=Path, default=Path(__file__).resolve().parent / "profiles")
    parser.add_argument("--time-class", help="only index games of this class, e.g. blitz")
    parser.add_argument("--limit-games", type=positive, metavar="N",
                        help="index at most N games in this run, oldest first; run again to continue")
    parser.add_argument("--find", metavar="FEN_OR_HASH", help="list games that reach a position; indexes nothing")
    args = parser.parse_args(argv)
    # python-chess logs a traceback for each unreadable game; they are counted instead.
    logging.getLogger("chess.pgn").setLevel(logging.CRITICAL)

    db_path = find_database(args.profiles_dir, args.username)
    if db_path is None:
        print(f"No profile '{args.username}' in {args.profiles_dir}", file=sys.stderr)
        return 1
    with closing(archive.connect(db_path)) as conn:
        if args.find:
            try:
                found = find_games(conn, args.find)
            except ValueError as exc:
                print(exc, file=sys.stderr)
                return 1
            for game in found["games"]:
                date = (datetime.fromtimestamp(game["end_time"], timezone.utc).date()
                        if game["end_time"] else "unknown")
                print(f"{date}  {game['result'] or '?':<4}  ply {game['match_ply']:>3}  {game['url']}")
            print(f"{found['total']} game(s) reach this position")
            return 0

        result = index_positions(conn, args.time_class, args.limit_games,
                                 lambda done: print(f"  {done} games...", file=sys.stderr))
        print(f"Indexed: {result.indexed}   Unchanged: {result.unchanged}   "
              f"Unsupported variants: {result.unsupported}   "
              f"Partly readable: {result.incomplete}   Remaining: {result.remaining}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

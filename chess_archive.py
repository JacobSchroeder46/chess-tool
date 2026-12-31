"""SQLite index over the monthly JSON files written by chesscom_export.py.

The export folder is only ever read. Everything personal (tags, notes, saved
filters, engine evaluations, puzzle history) lives in the database, keyed to
games that are updated in place, so it survives every re-index. Games from
Lichess are added by lichess_import.py.
"""

from __future__ import annotations

import hashlib
import io
import json
import re
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import chess.pgn

import chesscom_export as ce
import move_quality as quality

LOW_CLOCK_SECONDS = 60
SCRAMBLE_MOVES = 20  # "Scramble wins": this many own moves with <= 60s left, and a win

# 2 added the position index; 3 the filter columns, saved filters and engine_runs;
# 4 game sources, starting times and puzzle history.
# Every statement below is safe to repeat; upgrade() does the rest.
SCHEMA_VERSION = 4
SCHEMA = """
CREATE TABLE IF NOT EXISTS months (
    month TEXT PRIMARY KEY, sha256 TEXT NOT NULL, indexed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS games (
    id INTEGER PRIMARY KEY,
    uuid TEXT, url TEXT, month TEXT NOT NULL, record_hash TEXT NOT NULL,
    end_time REAL, sort_time REAL NOT NULL,
    time_class TEXT NOT NULL, time_control TEXT, rules TEXT NOT NULL,
    white TEXT, white_rating INTEGER, black TEXT, black_rating INTEGER,
    color TEXT, result TEXT, result_detail TEXT,
    eco TEXT, opening TEXT,
    has_clk INTEGER NOT NULL, own_moves INTEGER NOT NULL, low_clock_moves INTEGER NOT NULL,
    pgn TEXT NOT NULL,
    own_clocks TEXT NOT NULL DEFAULT '[]',  -- JSON: seconds left after each own move; empty for daily games
    move_count INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'chesscom',  -- or lichess
    start_time REAL,
    rating_change INTEGER  -- only if the site states it (Lichess); see trends.RATING_CHANGE
);
CREATE INDEX IF NOT EXISTS games_uuid ON games(uuid);
CREATE INDEX IF NOT EXISTS games_url ON games(url);
CREATE INDEX IF NOT EXISTS games_sort ON games(sort_time);
CREATE TABLE IF NOT EXISTS notes (
    game_id INTEGER PRIMARY KEY REFERENCES games(id), note TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tags (
    game_id INTEGER NOT NULL REFERENCES games(id), tag TEXT NOT NULL COLLATE NOCASE,
    PRIMARY KEY (game_id, tag)
);
CREATE TABLE IF NOT EXISTS saved_filters (
    name TEXT PRIMARY KEY COLLATE NOCASE, params TEXT NOT NULL, saved_at TEXT NOT NULL
);
-- One Stockfish run over a game. Deeper runs are kept next to shallower ones.
CREATE TABLE IF NOT EXISTS engine_runs (
    id INTEGER PRIMARY KEY,
    game_id INTEGER NOT NULL REFERENCES games(id), depth INTEGER NOT NULL, pgn_sha256 TEXT NOT NULL,
    engine TEXT NOT NULL, created_at TEXT NOT NULL,
    capped INTEGER NOT NULL,  -- positions that hit the time limit before the full depth
    UNIQUE (game_id, depth, pgn_sha256)
);
-- One row per position, as described in move_quality.py. The move columns
-- (mover to missed) are about the move that led to the position.
CREATE TABLE IF NOT EXISTS evaluations (
    run_id INTEGER NOT NULL REFERENCES engine_runs(id) ON DELETE CASCADE, ply INTEGER NOT NULL,
    eval_cp INTEGER, mate_in INTEGER, best_move_uci TEXT, best_line TEXT,
    mover TEXT, move_uci TEXT, phase TEXT NOT NULL,
    cpl INTEGER, win_drop REAL, severity TEXT, missed TEXT,
    position TEXT,  -- see move_quality.position_key
    PRIMARY KEY (run_id, ply)
) WITHOUT ROWID;
-- Puzzle history belongs to a position, not to a game or an analysis: the same
-- slip in two games is one puzzle, and a deeper analysis doesn't reset it.
CREATE TABLE IF NOT EXISTS puzzles (
    position TEXT PRIMARY KEY,
    box INTEGER NOT NULL DEFAULT 0, due_at REAL NOT NULL DEFAULT 0, last_result TEXT  -- see puzzle_history.py
);
CREATE TABLE IF NOT EXISTS puzzle_attempts (
    id INTEGER PRIMARY KEY,
    position TEXT NOT NULL REFERENCES puzzles(position),
    result TEXT NOT NULL CHECK (result IN ('solved', 'failed', 'revealed')),
    attempted_at REAL NOT NULL, time_taken_ms INTEGER,
    UNIQUE (position, attempted_at)
);
CREATE TABLE IF NOT EXISTS lichess_syncs (
    username TEXT PRIMARY KEY COLLATE NOCASE, newest_ms INTEGER NOT NULL  -- start of the newest game received
);
-- Filled by position_index.py. Hashes are stored as signed 64-bit integers.
CREATE TABLE IF NOT EXISTS positions (
    game_id INTEGER NOT NULL REFERENCES games(id), ply INTEGER NOT NULL,
    fen TEXT NOT NULL, zobrist INTEGER NOT NULL, pawn_hash INTEGER NOT NULL,
    material INTEGER NOT NULL, piece_count INTEGER NOT NULL, endgame TEXT NOT NULL,
    PRIMARY KEY (game_id, ply)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS positions_zobrist ON positions(zobrist);
CREATE INDEX IF NOT EXISTS positions_endgame ON positions(endgame) WHERE endgame <> 'none';
CREATE INDEX IF NOT EXISTS positions_pieces ON positions(piece_count);
CREATE TABLE IF NOT EXISTS position_games (
    game_id INTEGER PRIMARY KEY REFERENCES games(id),
    pgn_sha256 TEXT NOT NULL, indexer_version INTEGER NOT NULL,
    skipped TEXT,  -- why the game has no positions, e.g. an unsupported variant
    novelty_ply INTEGER, novelty_checked INTEGER NOT NULL
);
"""

HEADER_RE = re.compile(r'\s*\[(\w+)\s+"((?:[^"\\]|\\.)*)"\]')
TOKEN_RE = re.compile(r"\{([^}]*)\}|;[^\n]*|\$\d+|1-0|0-1|1/2-1/2|\*|\d+\.+|([^\s{}();]+)|[()]")
CLOCK_VALUE_RE = re.compile(r"\[%clk\s+(\d+):(\d+):(\d+(?:\.\d+)?)\]")
TIME_CONTROL_RE = re.compile(r"(\d+)(?:\+(\d+(?:\.\d+)?))?")
CLOCK_ROUNDING = 0.15  # clocks are given in tenths of a second
OPENING_MOVES_RE = re.compile(r"[-.]+\d+\..*$")
ECO_PREFIX_RE = re.compile(r"[A-Ea-e]\d{0,2}")
DRAW_CODES = {"agreed", "repetition", "stalemate", "insufficient", "50move", "timevsinsufficient"}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def connect(path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(path, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        if conn.execute("PRAGMA user_version").fetchone()[0] < SCHEMA_VERSION:
            conn.execute("PRAGMA journal_mode = WAL")  # searching keeps working during a sync
            upgrade(conn)
    except BaseException:
        conn.close()
        raise
    return conn


def upgrade(conn: sqlite3.Connection) -> None:
    """Create or upgrade the tables, in one transaction: all of it or nothing."""
    conn.execute("BEGIN IMMEDIATE")
    with conn:
        # Another connection may have done it while this one waited for the lock.
        version = conn.execute("PRAGMA user_version").fetchone()[0]
        if version >= SCHEMA_VERSION:
            return
        for statement in SCHEMA.split(";\n"):
            conn.execute(statement)
        if add_column(conn, "games", "own_clocks", "TEXT NOT NULL DEFAULT '[]'"):
            add_column(conn, "games", "move_count", "INTEGER NOT NULL DEFAULT 0")
            fill_filter_columns(conn)
        add_column(conn, "games", "source", "TEXT NOT NULL DEFAULT 'chesscom'")
        add_column(conn, "games", "rating_change", "INTEGER")
        if add_column(conn, "games", "start_time", "REAL"):
            fill_start_times(conn)
        if add_column(conn, "evaluations", "position", "TEXT"):
            fill_evaluated_positions(conn)
        if version < 3:
            if conn.execute("SELECT 1 FROM sqlite_master WHERE name = 'analyses'").fetchone():
                convert_analyses(conn)
            # What used to be a button. It's an ordinary saved filter now, so it can be deleted.
            scramble = {"clock_moves": SCRAMBLE_MOVES, "clock_seconds": LOW_CLOCK_SECONDS, "result": "win"}
            # No date, so that the player's own version in a backup always counts as newer.
            conn.execute("INSERT OR IGNORE INTO saved_filters VALUES ('Scramble wins', ?, '')",
                         (json.dumps(scramble),))
        conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")


def add_column(conn: sqlite3.Connection, table: str, name: str, declaration: str) -> bool:
    """Add a column unless the table was just created with it. True if it was added."""
    if name in {row["name"] for row in conn.execute(f"PRAGMA table_info({table})")}:
        return False
    conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {declaration}")
    return True


def fill_start_times(conn: sqlite3.Connection) -> None:
    rows = conn.execute("SELECT id, pgn FROM games").fetchall()
    conn.executemany("UPDATE games SET start_time = ? WHERE id = ?",
                     [(start_time(split_pgn(row["pgn"])[0]), row["id"]) for row in rows])


def fill_evaluated_positions(conn: sqlite3.Connection) -> None:
    for run in conn.execute("SELECT r.id, g.pgn FROM engine_runs r JOIN games g ON g.id = r.game_id").fetchall():
        conn.executemany("UPDATE evaluations SET position = ? WHERE run_id = ? AND ply = ?",
                         [(quality.position_key(board), run["id"], ply)
                          for ply, board in enumerate(read_boards(run["pgn"])[0])])


def fill_filter_columns(conn: sqlite3.Connection) -> None:
    rows = conn.execute("SELECT id, pgn, color, time_class FROM games").fetchall()
    conn.executemany("UPDATE games SET own_clocks = ?, move_count = ? WHERE id = ?",
                     [(*filter_columns(*split_pgn(r["pgn"]), r["color"], r["time_class"]), r["id"]) for r in rows])


def convert_analyses(conn: sqlite3.Connection) -> None:
    """Move analyses saved before version 3 to engine_runs, grading their moves."""
    for old in conn.execute("SELECT a.*, g.pgn FROM analyses a JOIN games g ON g.id = a.game_id").fetchall():
        boards, moves = read_boards(old["pgn"])
        try:
            scores = [old_score(board, item) for board, item in zip(boards, json.loads(old["evals"]), strict=True)]
        except (ValueError, KeyError, TypeError):
            continue  # doesn't match the game: it can simply be analysed again
        store_run(conn, old["game_id"], old["pgn"], old["engine"], old["depth"], old["created_at"], 0,
                  quality.grade_game(boards, moves, scores))
    conn.execute("DROP TABLE analyses")


def old_score(board: chess.Board, item: dict) -> quality.Score:
    text, best = item["text"], item["best"]
    if text in ("1-0", "0-1"):
        return quality.Score(quality.CHECKMATE_CP * (1 if text == "1-0" else -1), 0)
    if text == "½-½":
        return quality.Score(0)
    uci = board.parse_san(best).uci() if best else None
    if text.startswith("#"):
        return quality.Score(None, int(text[1:]), uci, best)
    return quality.Score(round(float(text) * 100), None, uci, best)


# --- Reading one game ------------------------------------------------------

def split_pgn(pgn: str) -> tuple[dict[str, str], str]:
    """Return (headers, movetext)."""
    headers, pos = {}, 0
    while match := HEADER_RE.match(pgn, pos):
        headers[match[1]] = match[2]
        pos = match.end()
    return headers, pgn[pos:]


def own_clocks(headers: dict, movetext: str, color: str | None) -> tuple[int, list[float]]:
    """Return (number of own moves, clock value in seconds of each that has one).

    A light tokenizer rather than python-chess: indexing tens of thousands of
    games needs only clocks, not legal positions.
    """
    fen = headers.get("FEN", "").split()
    white_to_move = not (len(fen) > 1 and fen[1] == "b")
    ply, own, clocks, depth = 0, 0, [], 0
    is_own = False
    for match in TOKEN_RE.finditer(movetext):
        token = match[0]
        if token in "()":
            depth += 1 if token == "(" else -1
        elif depth:
            continue
        elif match[1] is not None:
            clock = CLOCK_VALUE_RE.search(match[1])
            if clock and is_own:
                clocks.append(int(clock[1]) * 3600 + int(clock[2]) * 60 + float(clock[3]))
        elif match[2]:
            mover = "white" if (ply % 2 == 0) == white_to_move else "black"
            is_own = mover == color
            own += is_own
            ply += 1
    return own, clocks


def start_time(headers: dict) -> float | None:
    """When the game began. Both sites give it in UTC."""
    try:
        text = f"{headers['UTCDate']} {headers['UTCTime']}"
        return datetime.strptime(text, "%Y.%m.%d %H:%M:%S").replace(tzinfo=timezone.utc).timestamp()
    except (KeyError, ValueError):
        return None


def move_columns(headers: dict, movetext: str, color: str | None, time_class: str) -> dict:
    """What the games table stores about moves and clocks."""
    own_moves, clocks = own_clocks(headers, movetext, color)
    clocks_json, move_count = filter_columns(headers, movetext, color, time_class)
    # In daily games Chess.com's [%clk] is the time spent on the move, not the
    # time left, so quick replies there must not look like time trouble.
    low_clocks = 0 if time_class == "daily" else sum(c <= LOW_CLOCK_SECONDS for c in clocks)
    return {"own_moves": own_moves, "low_clock_moves": low_clocks, "own_clocks": clocks_json, "move_count": move_count}


def filter_columns(headers: dict, movetext: str, color: str | None, time_class: str) -> tuple[str, int]:
    """Return (own_clocks as JSON, number of full moves in the game)."""
    # Daily clock tags are the time spent on a move, so they can't show time trouble.
    clocks = [] if time_class == "daily" else own_clocks(headers, movetext, color)[1]
    return json.dumps(clocks), max(own_clocks(headers, movetext, side)[0] for side in ("white", "black"))


def opening_name(headers: dict, record: dict) -> str | None:
    """'.../openings/Indian-Game-2.Nc3-g6' -> 'Indian Game'."""
    url = headers.get("ECOUrl") or record.get("eco")
    if not isinstance(url, str) or "/openings/" not in url:
        return None
    slug = url.rsplit("/", 1)[-1]
    return OPENING_MOVES_RE.sub("", slug).replace("-", " ").strip() or None


def game_result(headers: dict, player: dict, color: str | None) -> str | None:
    if color is None:
        return None
    winner = {"1-0": "white", "0-1": "black", "1/2-1/2": "draw"}.get(headers.get("Result", ""))
    if winner:
        return "draw" if winner == "draw" else "win" if winner == color else "loss"
    code = player.get("result")
    if not isinstance(code, str):
        return None
    return "win" if code == "win" else "draw" if code in DRAW_CODES else "loss"


def game_columns(record: dict, game: ce.Game, username: str) -> dict:
    """Everything the games table stores, apart from identity and bookkeeping."""
    headers, movetext = split_pgn(game.pgn)
    players = {c: record[c] if isinstance(record.get(c), dict) else {} for c in ("white", "black")}
    names = {c: str(players[c].get("username") or headers.get(c.title(), "?")) for c in players}
    # None if the account was renamed since: the game is still listed.
    color = next((c for c in names if names[c].lower() == username.lower()), None)

    def rating(c: str) -> int | None:
        value = players[c].get("rating")
        return value if isinstance(value, int) else None

    # The loser's code says how the game ended ("resigned", "timeout", ...).
    codes = [players[c].get("result") for c in ("white", "black")]
    detail = next((c for c in codes if isinstance(c, str) and c != "win"), None)
    return {
        "start_time": start_time(headers), "end_time": game.end_time, "sort_time": game.sort_time,
        "time_class": game.time_class, "rules": game.rules,
        "time_control": str(record.get("time_control") or headers.get("TimeControl") or ""),
        "white": names["white"], "white_rating": rating("white"),
        "black": names["black"], "black_rating": rating("black"),
        "color": color, "result": game_result(headers, players[color] if color else {}, color),
        "result_detail": detail,
        "eco": headers.get("ECO"), "opening": opening_name(headers, record),
        "has_clk": int(game.has_clocks), **move_columns(headers, movetext, color, game.time_class),
        # SQLite can't store lone surrogates; the exporter replaces them the same way.
        "pgn": game.pgn.encode("utf-8", "replace").decode(),
    }


# --- Indexing --------------------------------------------------------------

@dataclass
class IndexResult:
    new: int = 0
    changed: int = 0
    skipped: int = 0  # records without usable PGN
    months_unchanged: int = 0
    unreadable: list[str] = field(default_factory=list)


def find_game(conn: sqlite3.Connection, uuid: str | None, url: str | None, pgn: str):
    columns = "SELECT id, month, record_hash, has_clk, pgn FROM games WHERE "
    if uuid or url:  # either one identifies the game, as in the exporter
        return conn.execute(columns + "uuid = ? OR url = ? LIMIT 1", (uuid, url)).fetchone()
    return conn.execute(columns + "pgn = ? LIMIT 1", (pgn,)).fetchone()


def insert_game(conn, values: dict) -> int:
    return conn.execute(f"INSERT INTO games ({', '.join(values)}) VALUES ({', '.join('?' * len(values))})",
                        list(values.values())).lastrowid


def update_game(conn, row, values: dict) -> None:
    """Update in place: the id, and so the tags and notes, must not change."""
    conn.execute(f"UPDATE games SET {', '.join(f'{k} = ?' for k in values)} WHERE id = ?",
                 [*values.values(), row["id"]])
    if row["pgn"] != values["pgn"]:
        for table in ("engine_runs", "positions", "position_games"):  # all describe the old moves
            conn.execute(f"DELETE FROM {table} WHERE game_id = ?", (row["id"],))


def index_month(conn, month: str, records: list, username: str, result: IndexResult) -> None:
    seen: set[int] = set()
    for record in records:
        game, _ = ce.read_game(record, month)
        if game is None:
            result.skipped += 1
            continue
        uuid, url = (v if isinstance(v := record.get(k), str) and v else None for k in ("uuid", "url"))
        record_hash = hashlib.sha256(json.dumps(record, sort_keys=True).encode()).hexdigest()
        row = find_game(conn, uuid, url, game.pgn.encode("utf-8", "replace").decode())
        if row:
            # A second copy of a game: the first one wins, as in the exporter.
            if row["id"] in seen or row["month"] < month:
                continue
            seen.add(row["id"])
            if row["record_hash"] == record_hash and row["month"] == month:
                continue

        values = game_columns(record, game, username)
        values |= {"month": month, "record_hash": record_hash}
        values |= {k: v for k, v in (("uuid", uuid), ("url", url)) if v}
        if row is None:
            seen.add(insert_game(conn, values))
            result.new += 1
        else:
            update_game(conn, row, values)
            result.changed += 1


def index_export(
    conn: sqlite3.Connection, export_dir: Path, username: str,
    on_month: Callable[[str], None] = lambda month: None,
) -> IndexResult:
    """Index months whose file changed, and within them only new or changed games.

    Games that disappear from the API stay in the database with their notes.
    """
    result = IndexResult()
    state = ce.load_state(export_dir, username)
    known = dict(conn.execute("SELECT month, sha256 FROM months").fetchall())
    for month in sorted(state["months"]):
        try:
            raw = (export_dir / f"{month}.json").read_bytes()
            digest = hashlib.sha256(raw).hexdigest()
            if known.get(month) == digest:
                result.months_unchanged += 1
                continue
            records = ce.parse_month(raw)
        except (OSError, ValueError):
            result.unreadable.append(month)
            continue
        on_month(month)
        with conn:  # one transaction per month
            index_month(conn, month, records, username, result)
            conn.execute("INSERT OR REPLACE INTO months VALUES (?, ?, ?)", (month, digest, now_iso()))
    return result


# --- Searching -------------------------------------------------------------

TERMINATIONS = {
    "checkmate": ["checkmated"], "timeout": ["timeout"], "resignation": ["resigned"],
    "abandoned": ["abandoned"], "draw": sorted(DRAW_CODES),
}
OWN_RATING = "(CASE color WHEN 'white' THEN white_rating WHEN 'black' THEN black_rating END)"
OPPONENT = "(CASE color WHEN 'white' THEN black WHEN 'black' THEN white END)"
OPPONENT_RATING = "(CASE color WHEN 'white' THEN black_rating WHEN 'black' THEN white_rating END)"


def local_midnight(day: date) -> float:
    return datetime(day.year, day.month, day.day).timestamp()


def period_start(period: str, now: datetime | None = None) -> datetime:
    """'30d', '6m' or '1y' before now. Months are calendar months."""
    now = now or datetime.now()
    amount, unit = int(period[:-1]), period[-1]
    if unit == "d":
        return now - timedelta(days=min(amount, 36500))
    months = max(12, now.year * 12 + now.month - 1 - amount * (12 if unit == "y" else 1))
    year, month = months // 12, months % 12 + 1
    last_day = (date(year + month // 12, month % 12 + 1, 1) - timedelta(days=1)).day
    return now.replace(year=year, month=month, day=min(now.day, last_day))  # 31 March - 1m = 28 February


@dataclass
class Filters:
    time_class: str | None = None
    color: str | None = None
    result: str | None = None
    opening: str | None = None  # ECO code or prefix ("B2"), or part of a name
    has_clk_tags: bool | None = None
    tag: str | None = None
    scramble: bool = False
    position: int | None = None  # Zobrist hash as stored, see position_index.parse_position
    last_games: int | None = None    # the newest N of the games that match everything else
    last_period: str | None = None   # "30d", "6m" or "1y", counted back from now
    start_date: date | None = None   # both dates are included, in local time
    end_date: date | None = None
    clock_moves: int | None = None   # at least this many own moves...
    clock_seconds: float | None = None  # ...with at most this many seconds left
    opp_rating_min: int | None = None
    opp_rating_max: int | None = None
    rating_diff_min: int | None = None  # opponent's rating minus the player's
    rating_diff_max: int | None = None
    moves_min: int | None = None
    moves_max: int | None = None
    termination: str | None = None   # a key of TERMINATIONS
    endgame: str | None = None       # reached at any point, see position_index.endgame_class
    pieces_max: int | None = None    # got down to this many pieces, kings and pawns included
    source: str | None = None        # chesscom or lichess
    opponent: str | None = None      # their full username

    def where(self) -> tuple[str, list]:
        clauses, params = ["1"], []
        for column in ("time_class", "color", "result", "source"):
            if value := getattr(self, column):
                clauses.append(f"{column} = ?")
                params.append(value)
        if opening := (self.opening or "").strip():
            if ECO_PREFIX_RE.fullmatch(opening):
                clauses.append("eco LIKE ?")
                params.append(opening + "%")
            else:
                clauses.append("instr(lower(opening), lower(?)) > 0")
                params.append(opening)
        if opponent := (self.opponent or "").strip():
            clauses.append(f"lower({OPPONENT}) = lower(?)")
            params.append(opponent)
        if self.has_clk_tags is not None:
            clauses.append("has_clk = ?")
            params.append(int(self.has_clk_tags))
        if tag := (self.tag or "").strip():
            clauses.append("id IN (SELECT game_id FROM tags WHERE tag = ?)")
            params.append(tag)
        if self.scramble:
            clauses.append(f"low_clock_moves >= {SCRAMBLE_MOVES} AND result = 'win'")
        if self.position is not None:
            clauses.append("id IN (SELECT game_id FROM positions WHERE zobrist = ?)")
            params.append(self.position)

        def at_least(expression: str, value) -> None:
            if value is not None:
                clauses.append(f"{expression} >= ?")
                params.append(value)

        def at_most(expression: str, value) -> None:
            if value is not None:
                clauses.append(f"{expression} <= ?")
                params.append(value)

        if self.last_period:
            at_least("sort_time", period_start(self.last_period).timestamp())
        if self.start_date:
            at_least("sort_time", local_midnight(self.start_date))
        if self.end_date:
            clauses.append("sort_time < ?")
            params.append(local_midnight(self.end_date + timedelta(days=1)))
        if self.clock_moves is not None or self.clock_seconds is not None:
            clauses.append("time_class <> 'daily' AND "
                           "(SELECT count(*) FROM json_each(games.own_clocks) WHERE value <= ?) >= ?")
            params += [LOW_CLOCK_SECONDS if self.clock_seconds is None else self.clock_seconds, self.clock_moves or 1]
        at_least(OPPONENT_RATING, self.opp_rating_min)
        at_most(OPPONENT_RATING, self.opp_rating_max)
        at_least(f"{OPPONENT_RATING} - {OWN_RATING}", self.rating_diff_min)
        at_most(f"{OPPONENT_RATING} - {OWN_RATING}", self.rating_diff_max)
        at_least("move_count", self.moves_min)
        at_most("move_count", self.moves_max)
        if self.termination:
            codes = TERMINATIONS[self.termination]
            clauses.append(f"result_detail IN ({', '.join('?' * len(codes))})")
            params += codes
        if self.endgame:
            # The first condition looks redundant, but lets SQLite use the partial index.
            clauses.append("id IN (SELECT game_id FROM positions WHERE endgame <> 'none' AND endgame = ?)")
            params.append(self.endgame)
        if self.pieces_max is not None:
            clauses.append("id IN (SELECT game_id FROM positions WHERE piece_count <= ?)")
            params.append(self.pieces_max)

        where = " AND ".join(clauses)
        if self.last_games is not None:  # last, so that it counts matching games only
            where = f"id IN (SELECT id FROM games WHERE {where} ORDER BY sort_time DESC, id DESC LIMIT ?)"
            params.append(self.last_games)
        return where, params


LIST_COLUMNS = """id, url, source, end_time, time_class, time_control, rules, white, white_rating, black,
    black_rating, color, result, result_detail, eco, opening, has_clk, own_moves, low_clock_moves"""


def search(conn, filters: Filters, limit: int, offset: int) -> dict:
    where, params = filters.where()
    total = conn.execute(f"SELECT count(*) FROM games WHERE {where}", params).fetchone()[0]
    rows = conn.execute(
        f"SELECT {LIST_COLUMNS} FROM games WHERE {where} ORDER BY sort_time DESC, id DESC LIMIT ? OFFSET ?",
        [*params, limit, offset]).fetchall()
    games = [dict(row) for row in rows]
    for game in games:
        game["tags"] = get_tags(conn, game["id"])
        if filters.position is not None:  # where in the game to look
            game["match_ply"] = conn.execute(
                "SELECT min(ply) FROM positions WHERE zobrist = ? AND game_id = ?",
                (filters.position, game["id"])).fetchone()[0]
    return {"total": total, "games": games}


def export_pgn(conn, filters: Filters) -> bytes:
    """Matching games, oldest first, with their PGN text unmodified."""
    where, params = filters.where()
    rows = conn.execute(f"SELECT pgn FROM games WHERE {where} ORDER BY sort_time, url", params)
    return "".join(f"{row['pgn']}\n\n" for row in rows).encode()


def list_saved_filters(conn) -> list[dict]:
    rows = conn.execute("SELECT name, params FROM saved_filters ORDER BY name COLLATE NOCASE")
    return [{"name": row["name"], "params": json.loads(row["params"])} for row in rows]


def save_filter(conn, name: str, params: dict) -> None:
    """Save under a name, replacing a filter of the same name."""
    with conn:
        conn.execute("DELETE FROM saved_filters WHERE name = ?", (name,))  # so new capitals are kept
        conn.execute("INSERT INTO saved_filters VALUES (?, ?, ?)", (name, json.dumps(params), now_iso()))


def delete_filter(conn, name: str) -> bool:
    with conn:
        return conn.execute("DELETE FROM saved_filters WHERE name = ?", (name,)).rowcount > 0


def facets(conn) -> dict:
    """Values to offer in the filter controls."""
    def column(sql: str) -> list:
        return [row[0] for row in conn.execute(sql)]
    return {
        "games": conn.execute("SELECT count(*) FROM games").fetchone()[0],
        "positions_indexed": conn.execute("SELECT count(*) FROM position_games").fetchone()[0],
        "time_classes": column("SELECT time_class FROM games GROUP BY 1 ORDER BY count(*) DESC"),
        "openings": column("SELECT opening FROM games WHERE opening IS NOT NULL "
                           "GROUP BY 1 ORDER BY count(*) DESC LIMIT 300"),
        "tags": column("SELECT DISTINCT tag FROM tags ORDER BY tag"),
    }


# --- One game: moves, notes, analysis --------------------------------------

def get_tags(conn, game_id: int) -> list[str]:
    return [r[0] for r in conn.execute("SELECT tag FROM tags WHERE game_id = ? ORDER BY tag", (game_id,))]


def replay(pgn: str) -> dict:
    """Positions, moves and clocks for the board. Never raises on odd games."""
    game = chess.pgn.read_game(io.StringIO(pgn))
    try:
        board = game.board()
    except ValueError as exc:  # a variant python-chess has no rules for, e.g. bughouse
        return {"fens": [], "moves": [], "variant": None, "chess960": False,
                "warning": f"This game can't be shown on the board: {exc}."}
    # The same FEN style as position_index.position_fen, so the board can search by it.
    fens, moves = [board.fen(en_passant="xfen")], []
    for node in game.mainline():
        # For castling, show where the king lands, not Chess960's king-takes-rook form.
        target = node.move.to_square
        if board.is_castling(node.move):
            file = 6 if board.is_kingside_castling(node.move) else 2
            target = chess.square(file, chess.square_rank(node.move.from_square))
        moves.append({
            "san": board.san(node.move),
            "number": board.fullmove_number,
            "color": "white" if board.turn else "black",
            "from": None if node.move.drop else chess.square_name(node.move.from_square),
            "to": chess.square_name(target),
            "clock": node.clock(),
            "uci": node.move.uci(),
        })
        board.push(node.move)
        fens.append(board.fen(en_passant="xfen"))
    warning = None
    if game.errors:
        warning = f"The moves could only be read up to move {len(moves)}: {game.errors[0]}"
    return {"fens": fens, "moves": moves, "variant": board.uci_variant,
            "chess960": board.chess960, "warning": warning}


def read_boards(pgn: str) -> tuple[list[chess.Board], list[chess.Move]]:
    """A board for each position, with its move history, and the moves between them.

    Empty for variants with other rules, which Stockfish can't play.
    """
    game = replay(pgn)
    if game["variant"] != "chess":
        return [], []
    boards = [chess.Board(game["fens"][0], chess960=game["chess960"])]
    moves = [chess.Move.from_uci(move["uci"]) for move in game["moves"]]
    for move in moves:
        boards.append(boards[-1].copy())
        boards[-1].push(move)
    return boards, moves


def move_durations(moves: list[dict], time_control: str | None, time_class: str) -> list[float | None]:
    """Seconds spent on each move of replay(), or None where that can't be known."""
    if time_class == "daily":  # here the clock tag already is the time spent
        return [move["clock"] for move in moves]
    match = TIME_CONTROL_RE.fullmatch(time_control or "")
    start = float(match[1]) if match else None
    increment = float(match[2] or 0) if match else 0.0
    left = {"white": start, "black": start}
    durations = []
    for move in moves:
        before, after = left[move["color"]], move["clock"]
        # After a missing clock the next difference would cover two moves, so
        # that one stays unknown as well.
        left[move["color"]] = after
        spent = None if before is None or after is None else before - after + increment
        # A clock that went up means time was added, e.g. by the opponent.
        durations.append(None if spent is None or spent < -CLOCK_ROUNDING else max(0.0, round(spent, 2)))
    return durations


def get_analysis(conn, game_id: int) -> dict | None:
    """The deepest analysis of a game, with every depth that is stored."""
    runs = conn.execute("SELECT id, engine, depth, created_at, capped FROM engine_runs "
                        "WHERE game_id = ? ORDER BY depth DESC", (game_id,)).fetchall()
    if not runs:
        return None
    best = dict(runs[0])
    evals = []
    for row in conn.execute("SELECT * FROM evaluations WHERE run_id = ? ORDER BY ply", (best.pop("id"),)):
        score = quality.Score(row["eval_cp"], row["mate_in"], row["best_move_uci"], row["best_line"])
        evals.append({
            "text": score.text(), "white_pct": round(score.white_chance(), 1),
            "best": row["best_line"].split()[0] if row["best_line"] else None,
            **{key: row[key] for key in ("eval_cp", "mate_in", "best_move_uci", "cpl", "phase")},
            "tags": [tag for tag in (row["severity"], row["missed"]) if tag],
        })
    return {**best, "depths": sorted(run["depth"] for run in runs), "evals": evals}


def get_game(conn, game_id: int) -> dict | None:
    row = conn.execute(f"SELECT {LIST_COLUMNS}, pgn FROM games WHERE id = ?", (game_id,)).fetchone()
    if row is None:
        return None
    note = conn.execute("SELECT note FROM notes WHERE game_id = ?", (game_id,)).fetchone()
    game = dict(row)
    game |= replay(game.pop("pgn"))
    for move, spent in zip(game["moves"], move_durations(game["moves"], game["time_control"], game["time_class"])):
        move["spent"] = spent
    return {**game, "note": note["note"] if note else "",
            "tags": get_tags(conn, game_id), "analysis": get_analysis(conn, game_id)}


def save_annotations(conn, game_id: int, note: str, tags: list[str]) -> list[str]:
    """Replace a game's note and tags. Returns the tags as stored."""
    with conn:
        conn.execute("DELETE FROM notes WHERE game_id = ?", (game_id,))
        if note.strip():
            conn.execute("INSERT INTO notes VALUES (?, ?, ?)", (game_id, note, now_iso()))
        conn.execute("DELETE FROM tags WHERE game_id = ?", (game_id,))
        conn.executemany("INSERT OR IGNORE INTO tags VALUES (?, ?)",
                         [(game_id, t) for tag in tags if (t := " ".join(tag.split()))])
    return get_tags(conn, game_id)


def pgn_digest(pgn: str) -> str:
    return hashlib.sha256(pgn.encode()).hexdigest()


def store_run(conn, game_id: int, pgn: str, engine: str, depth: int, created_at: str,
              capped: int, rows: list[dict]) -> None:
    """Insert a run, replacing one with the same game, depth and PGN. Doesn't commit."""
    key = (game_id, depth, pgn_digest(pgn))
    conn.execute("DELETE FROM engine_runs WHERE game_id = ? AND depth = ? AND pgn_sha256 = ?", key)
    run_id = conn.execute(
        "INSERT INTO engine_runs (game_id, depth, pgn_sha256, engine, created_at, capped) VALUES (?, ?, ?, ?, ?, ?)",
        (*key, engine, created_at, capped)).lastrowid
    for row in rows:
        conn.execute(f"INSERT INTO evaluations (run_id, {', '.join(row)}) VALUES (?, {', '.join('?' * len(row))})",
                     [run_id, *row.values()])


def save_analysis(conn, game_id: int, pgn: str, engine: str, depth: int, capped: int, rows: list[dict]) -> bool:
    """Store an analysis, unless a sync changed the game while it was running."""
    conn.execute("BEGIN IMMEDIATE")  # nothing may change between the check and the insert
    with conn:
        if not conn.execute("SELECT 1 FROM games WHERE id = ? AND pgn = ?", (game_id, pgn)).fetchone():
            return False
        store_run(conn, game_id, pgn, engine, depth, now_iso(), capped, rows)
        return True

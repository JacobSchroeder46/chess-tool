"""Adds Lichess games to the archive, from the Lichess API or from a PGN file.

Both ways lead through the PGN, which Lichess fills with everything needed, and
which is stored as it came. A game is recognised by its Lichess id, so importing
it again, or by the other way, never makes a second copy.
"""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import time
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass
from datetime import datetime, timezone

import requests

import chess_archive as archive

API = "https://lichess.org/api/games/user"
# Lichess answers 404 to clients that don't say what they are.
USER_AGENT = "chess-archive/1.0 (personal game archive)"
RATE_LIMIT_PAUSE = 60  # seconds; Lichess asks for a full minute after a 429
RATE_LIMIT_TRIES = 3
BATCH = 100
# Correspondence games end long after they began, so the newest stretch is
# asked for again each time. Games already here are simply passed over.
OVERLAP_MS = 60 * 86400 * 1000

GAME_ID_RE = re.compile(r"lichess\.org/(?:game/)?(\w{8})")
HEADER_LINE_RE = re.compile(r'\[\w+\s+"')
# Estimated length in seconds (base + 40 increments), as Lichess classifies games.
SPEEDS = ((180, "bullet"), (480, "blitz"), (1500, "rapid"))
RULES = {"standard": "chess", "fromposition": "chess"}  # other variants keep their name


class ImportProblem(Exception):
    """A message for the user."""


@dataclass
class ImportResult:
    new: int = 0
    changed: int = 0
    already_here: int = 0
    skipped: int = 0


# --- Reading one game ------------------------------------------------------

def number(text: str | None) -> int | None:
    return int(text) if re.fullmatch(r"[+-]?\d+", text or "") else None


def time_class(headers: dict, speed: str | None) -> str:
    if speed is None:
        control = archive.TIME_CONTROL_RE.fullmatch(headers.get("TimeControl", ""))
        if not control:
            return "daily"  # "-": correspondence or no clock at all
        estimate = int(control[1]) + 40 * float(control[2] or 0)
        return next((name for limit, name in SPEEDS if estimate < limit), "classical")
    return {"ultraBullet": "bullet", "correspondence": "daily"}.get(speed, speed)


def time_used(headers: dict, movetext: str) -> float:
    """Seconds both players took together, read from their last clock times."""
    control = archive.TIME_CONTROL_RE.fullmatch(headers.get("TimeControl", ""))
    used = 0.0
    for color in ("white", "black") if control else ():
        moves, clocks = archive.own_clocks(headers, movetext, color)
        if clocks:
            used += max(0.0, int(control[1]) + float(control[2] or 0) * moves - clocks[-1])
    return used


def ending(headers: dict, movetext: str, pgn: str, status: str | None) -> str:
    """How the game ended, in Chess.com's words, which the filters know."""
    draw, termination = headers["Result"] == "1/2-1/2", headers.get("Termination", "").lower()
    if termination == "time forfeit":
        return "timevsinsufficient" if draw else "timeout"
    if termination in ("abandoned", "rules infraction"):
        return termination.replace(" ", "")
    if status == "variantEnd":
        return "variantend"
    if not draw:
        return "checkmated" if "#" in movetext else "resigned"
    boards, _ = archive.read_boards(pgn)
    board = boards[-1] if boards else None
    if board is None:
        return "agreed"
    return ("stalemate" if board.is_stalemate() else "insufficient" if board.is_insufficient_material()
            else "repetition" if board.is_repetition(3) else "50move" if board.halfmove_clock >= 100 else "agreed")


def read_game(pgn: str, username: str, record: dict | None = None) -> tuple[dict | None, str]:
    """Return (columns of the games table, why not if there are none).

    The API's record adds the exact end of the game; a PGN file only allows an
    estimate from the clocks.
    """
    record = record or {}
    headers, movetext = archive.split_pgn(pgn)
    match = GAME_ID_RE.search(headers.get("Site", ""))
    game_id = record.get("id") or headers.get("GameId") or (match and match[1])
    if not game_id or not match:
        return None, "not a Lichess game"
    color = next((c for c in ("white", "black") if headers.get(c.title(), "").lower() == username.lower()), None)
    if color is None:
        return None, f"{username} isn't one of the players"
    result = archive.game_result(headers, {}, color)
    if result is None:
        return None, "unfinished"
    speed = time_class(headers, record.get("speed"))
    columns = archive.move_columns(headers, movetext, color, speed)
    start = archive.start_time(headers)
    if not columns["move_count"] or start is None:
        return None, "no moves or no date"
    last_move = record.get("lastMoveAt")
    end = last_move / 1000 if isinstance(last_move, int) else start + time_used(headers, movetext)
    variant = re.sub(r"[^a-z0-9]", "", headers.get("Variant", "Standard").lower())
    # Written like Chess.com's names, so that the same opening is found on both sites.
    opening = re.sub(r"[:,'’.]", "", headers.get("Opening", "").replace("-", " "))
    return {
        "source": "lichess", "uuid": f"lichess:{game_id}", "url": f"https://lichess.org/{game_id}",
        "month": datetime.fromtimestamp(end, timezone.utc).strftime("%Y-%m"),
        "record_hash": hashlib.sha256(pgn.encode()).hexdigest(),
        "start_time": start, "end_time": end, "sort_time": end,
        "time_class": speed, "time_control": headers.get("TimeControl", ""), "rules": RULES.get(variant, variant),
        "white": headers["White"] if "White" in headers else "?", "white_rating": number(headers.get("WhiteElo")),
        "black": headers["Black"] if "Black" in headers else "?", "black_rating": number(headers.get("BlackElo")),
        "color": color, "result": result, "result_detail": ending(headers, movetext, pgn, record.get("status")),
        "eco": headers.get("ECO") if archive.ECO_PREFIX_RE.fullmatch(headers.get("ECO", "")) else None,
        "opening": opening if opening not in ("", "?") else None,
        "has_clk": int("[%clk" in movetext), **columns,
        "rating_change": number(headers.get(f"{color.title()}RatingDiff")), "pgn": pgn,
    }, ""


def store(conn: sqlite3.Connection, values: dict, result: ImportResult) -> None:
    """Add a game unless it's here already. Doesn't commit."""
    row = archive.find_game(conn, values["uuid"], values["url"], values["pgn"])
    if row is None:
        archive.insert_game(conn, values)
        result.new += 1
    elif values["has_clk"] and not row["has_clk"]:  # first imported from a file without clocks
        archive.update_game(conn, row, values)
        result.changed += 1
    else:
        result.already_here += 1


# --- PGN files -------------------------------------------------------------

def split_games(text: str) -> Iterator[str]:
    """Cut a PGN file into its games: each starts with headers that follow moves."""
    lines, in_moves = [], False
    for line in text.splitlines():
        header = HEADER_LINE_RE.match(line)
        if header and in_moves:
            yield "\n".join(lines).strip()
            lines, in_moves = [], False
        elif line.strip() and not header:
            in_moves = True
        lines.append(line)
    if game := "\n".join(lines).strip():
        yield game


def import_pgn(conn: sqlite3.Connection, text: str, username: str, log: Callable[[str], None]) -> ImportResult:
    result, reasons = ImportResult(), {}
    with conn:  # all or nothing
        for pgn in split_games(text):
            values, reason = read_game(pgn, username)
            if values:
                store(conn, values, result)
            else:
                result.skipped += 1
                reasons[reason] = reasons.get(reason, 0) + 1
    for reason, count in reasons.items():
        log(f"Skipped {count}: {reason}")
    if not (result.new or result.changed or result.already_here):
        raise ImportProblem(f"The file has no Lichess games played by {username}")
    return result


# --- API -------------------------------------------------------------------

def download(username: str, since_ms: int, log: Callable[[str], None]) -> Iterator[dict]:
    """The player's finished games, oldest first."""
    params = {"clocks": "true", "evals": "false", "opening": "true", "pgnInJson": "true", "sort": "dateAsc"}
    if since_ms > 0:
        params["since"] = since_ms
    headers = {"Accept": "application/x-ndjson", "User-Agent": USER_AGENT}
    for attempt in range(1, RATE_LIMIT_TRIES + 1):
        with requests.get(f"{API}/{username}", params=params, headers=headers, stream=True, timeout=(10, 90)) as response:
            if response.status_code == 429 and attempt < RATE_LIMIT_TRIES:
                log(f"Lichess asks to slow down. Waiting {RATE_LIMIT_PAUSE} s")
                time.sleep(RATE_LIMIT_PAUSE)
                continue
            if response.status_code == 404:
                raise ImportProblem(f"Lichess found no player named {username}")
            if response.status_code != 200:
                raise ImportProblem(f"Lichess answered with error {response.status_code}. Try again later.")
            yield from parse_ndjson(response.iter_lines())
            return


def parse_ndjson(lines: Iterable[bytes]) -> Iterator[dict]:
    """One JSON object per line. Blank lines keep the connection open; broken ones become {}."""
    for line in lines:
        if line.strip():
            try:
                record = json.loads(line)
            except ValueError:
                record = None
            yield record if isinstance(record, dict) else {}


def sync(conn: sqlite3.Connection, username: str, log: Callable[[str], None]) -> tuple[ImportResult, bool]:
    """Fetch what is new. Returns (result, complete); an interrupted sync continues next time."""
    known = conn.execute("SELECT newest_ms FROM lichess_syncs WHERE username = ?", (username,)).fetchone()
    newest, result, batch, received = known["newest_ms"] if known else 0, ImportResult(), [], 0

    def flush() -> None:
        nonlocal newest
        with conn:  # the games and the place to continue from belong together
            for record in batch:
                pgn = record.get("pgn")
                values = read_game(pgn.strip(), username, record)[0] if isinstance(pgn, str) else None
                if values:
                    store(conn, values, result)
                else:
                    result.skipped += 1
                if isinstance(record.get("createdAt"), int):
                    newest = max(newest, record["createdAt"])
            conn.execute("INSERT OR REPLACE INTO lichess_syncs VALUES (?, ?)", (username, newest))
        batch.clear()

    log(f"Asking Lichess for the games of {username}")
    complete = True
    try:
        for record in download(username, newest - OVERLAP_MS, log):
            batch.append(record)
            received += 1
            if len(batch) == BATCH:
                flush()
                log(f"Received {received} games")
    except requests.RequestException as exc:
        if not received:
            raise ImportProblem(f"Lichess can't be reached ({type(exc).__name__})") from exc
        log(f"INCOMPLETE: the connection was lost after {received} games")
        complete = False
    flush()
    log(f"Received {received} games in total: {result.new} new, {result.already_here} already here, "
        f"{result.skipped} skipped")
    return result, complete

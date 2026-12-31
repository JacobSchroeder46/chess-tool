#!/usr/bin/env python3
"""Export a player's public Chess.com games to a single PGN file.

Usage:
    pip install requests
    python chesscom_export.py --username YOUR_NAME --contact you@example.com

Files written to --out-dir (default ./chesscom_export):
    YYYY-MM.json              raw monthly archives, exactly as the API sent them
    sync_state.json           ETag / Last-Modified / timestamps / counts per month
    {username}_all_games.pgn  every game, oldest first (read-only, rebuilt on sync)
    pgn_issues.log            games with missing or suspicious PGN, from the last run

Exit codes: 0 = complete, 1 = failed or incomplete, 2 = bad arguments.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import random
import re
import stat
import sys
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

import requests

API_BASE = "https://api.chess.com/pub/player"
CONTACT_PLACEHOLDER = "your-email@example.com"
STATE_FILE = "sync_state.json"
ISSUES_FILE = "pgn_issues.log"

RECHECK_LATEST = 2           # newest archive months re-checked on every run
MONTH_END_GRACE = timedelta(days=2)  # allows for time zones and API caching
REQUEST_TIMEOUT = (10, 60)   # connect, read (seconds)
MAX_RETRIES = 5
BACKOFF_BASE = 2.0
BACKOFF_CAP = 60.0
RETRY_AFTER_CAP = 300.0

USERNAME_RE = re.compile(r"[A-Za-z0-9_-]{1,64}")
ARCHIVE_URL_RE = re.compile(r"/games/(\d{4})/(0[1-9]|1[0-2])/?$")
PGN_TAG_RE = re.compile(r'\[\w+\s+"')
PGN_RESULT_RE = re.compile(r"(?:1-0|0-1|1/2-1/2|\*)$")
CLOCK_RE = re.compile(r"\[%clk\s")

log = logging.getLogger("chesscom_export")


class ExportError(Exception):
    """A problem that is reported to the user without a traceback."""


class ServiceUnavailable(ExportError):
    """Rate limited or offline after all retries: stop, don't try more months."""


@dataclass
class SyncResult:
    new_months: int = 0
    updated_months: int = 0
    not_modified: int = 0
    failed: list[str] = field(default_factory=list)


@dataclass
class Game:
    pgn: str
    end_time: float | None
    sort_time: float
    url: str
    rules: str
    time_class: str

    @property
    def has_clocks(self) -> bool:
        return bool(CLOCK_RE.search(self.pgn))


@dataclass
class Collection:
    games: list[Game] = field(default_factory=list)
    duplicates: int = 0
    skipped: int = 0
    issues: list[str] = field(default_factory=list)


# --- Files and state -------------------------------------------------------

def atomic_write(path: Path, data: bytes) -> None:
    """Write via a temp file so an interrupted run never leaves half a file."""
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)


def load_state(out_dir: Path, username: str) -> dict:
    path = out_dir / STATE_FILE
    empty = {"username": username, "months": {}}
    if not path.exists():
        return empty
    try:
        state = json.loads(path.read_bytes())
        owner, months = state["username"], state["months"]
        if not isinstance(owner, str) or not isinstance(months, dict):
            raise ValueError("unexpected structure")
    except (ValueError, KeyError, TypeError) as exc:
        log.warning("%s is unreadable (%s); re-downloading all months", STATE_FILE, exc)
        return empty
    # Monthly files carry no username, so sharing a folder would mix players.
    if owner.lower() != username.lower():
        raise ExportError(
            f"{out_dir} already holds games for '{owner}'. Use a different --out-dir."
        )
    return state


def save_state(out_dir: Path, state: dict) -> None:
    state["months"] = dict(sorted(state["months"].items()))
    atomic_write(out_dir / STATE_FILE, json.dumps(state, indent=2).encode())


def parse_month(raw: bytes) -> list:
    """Return the games list from a monthly archive, or raise ValueError."""
    data = json.loads(raw)
    if not isinstance(data, dict) or not isinstance(data.get("games"), list):
        raise ValueError("no 'games' list in response")
    return data["games"]


def cache_is_valid(out_dir: Path, month: str, entry: dict | None) -> bool:
    """True if the month's file is present, parses, and matches the state log."""
    if not isinstance(entry, dict):
        return False
    try:
        games = parse_month((out_dir / f"{month}.json").read_bytes())
    except (OSError, ValueError):
        return False
    return len(games) == entry.get("game_count")


# --- HTTP ------------------------------------------------------------------

def make_session(username: str, contact: str) -> requests.Session:
    session = requests.Session()
    session.headers.update({
        "User-Agent": f"chesscom-export/1.0 (username: {username}; contact: {contact})",
        "Accept-Encoding": "gzip",  # requests decompresses transparently
        "Accept": "application/json",
    })
    return session


def parse_retry_after(value: str | None) -> float:
    """Retry-After may be seconds or an HTTP date; return seconds (0 if unusable)."""
    if not value:
        return 0.0
    if value.strip().isdecimal():
        return float(value)
    try:
        when = parsedate_to_datetime(value)
    except ValueError:
        return 0.0
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    return max(0.0, (when - datetime.now(timezone.utc)).total_seconds())


def retry_delay(attempt: int, retry_after: str | None = None) -> float:
    """Exponential backoff with jitter, never shorter than the server asked for."""
    backoff = min(BACKOFF_CAP, BACKOFF_BASE * 2 ** attempt) * random.uniform(1.0, 1.25)
    return max(backoff, min(RETRY_AFTER_CAP, parse_retry_after(retry_after)))


def api_get(
    session: requests.Session, url: str, headers: dict | None = None
) -> requests.Response:
    """GET one URL, retrying 429, 5xx and network errors. Returns a 200 or 304."""
    for attempt in range(MAX_RETRIES + 1):
        retry_after = None
        try:
            resp = session.get(url, headers=headers, timeout=REQUEST_TIMEOUT)
        except (
            requests.ConnectionError,
            requests.Timeout,
            requests.exceptions.ChunkedEncodingError,
            requests.exceptions.ContentDecodingError,
        ) as exc:
            problem, error_type = f"network error ({type(exc).__name__})", ServiceUnavailable
        except requests.RequestException as exc:
            raise ExportError(f"request failed for {url}: {exc}") from exc
        else:
            if resp.status_code in (200, 304):
                return resp
            problem = f"HTTP {resp.status_code}"
            if resp.status_code == 429:
                error_type = ServiceUnavailable
            elif resp.status_code >= 500:
                error_type = ExportError  # may affect just this one month
            else:
                raise ExportError(f"{problem} for {url}")
            retry_after = resp.headers.get("Retry-After")

        if attempt < MAX_RETRIES:
            delay = retry_delay(attempt, retry_after)
            log.warning("%s; retry %d/%d in %.0fs", problem, attempt + 1, MAX_RETRIES, delay)
            time.sleep(delay)
    raise error_type(f"{problem} for {url} after {MAX_RETRIES} retries")


def fetch_archive_months(session: requests.Session, username: str) -> list[str]:
    """Return the player's archive months as sorted 'YYYY-MM' strings."""
    url = f"{API_BASE}/{username.lower()}/games/archives"
    try:
        resp = api_get(session, url)
    except ServiceUnavailable:
        raise
    except ExportError as exc:
        if "HTTP 404" in str(exc):
            raise ExportError(f"Chess.com has no player named '{username}'") from exc
        raise
    try:
        urls = resp.json()["archives"]
        matches = [ARCHIVE_URL_RE.search(u) for u in urls]
    except (ValueError, KeyError, TypeError) as exc:
        raise ExportError(f"unexpected archive list from {url}") from exc
    if None in matches:
        log.warning("ignored %d unrecognised archive URL(s)", matches.count(None))
    return sorted({f"{m[1]}-{m[2]}" for m in matches if m})


# --- Sync ------------------------------------------------------------------

def was_checked_after_month_end(month: str, entry: dict) -> bool:
    """False if the month was still in progress when we last looked at it.

    Without this, syncing on 10 Jan and next in June would leave January
    permanently truncated: it is cached, but no longer among the latest two.
    """
    year, mon = map(int, month.split("-"))
    month_end = datetime(year + mon // 12, mon % 12 + 1, 1, tzinfo=timezone.utc)
    try:
        checked = datetime.fromisoformat(entry["checked_at"])
        return checked >= month_end + MONTH_END_GRACE
    except (KeyError, TypeError, ValueError):
        return False


def sync_month(
    session: requests.Session, username: str, month: str, out_dir: Path,
    state: dict, cached: bool, result: SyncResult,
) -> None:
    """Fetch one month, conditionally if we hold a valid copy, and record it."""
    entry = state["months"].get(month)
    headers = {}
    # Only send validators when the cached file is usable; otherwise a 304
    # would leave us with no data for the month.
    if cached:
        if entry.get("etag"):
            headers["If-None-Match"] = entry["etag"]
        if entry.get("last_modified"):
            headers["If-Modified-Since"] = entry["last_modified"]

    url = f"{API_BASE}/{username.lower()}/games/{month.replace('-', '/')}"
    resp = api_get(session, url, headers)
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")

    if resp.status_code == 304:
        if not headers:
            raise ExportError(f"unexpected 304 for {url}")
        entry["checked_at"] = now  # fetched_at stays: the body was not re-sent
        result.not_modified += 1
        log.info("%s: not modified", month)
    else:
        try:
            count = len(parse_month(resp.content))
        except ValueError as exc:
            raise ExportError(f"invalid data for {month}: {exc}") from exc
        if cached and count < entry["game_count"]:
            log.warning("%s: API now lists %d games, previously %d",
                        month, count, entry["game_count"])
        # Data first, then state: a crash in between only causes a re-download.
        atomic_write(out_dir / f"{month}.json", resp.content)
        state["months"][month] = {
            "etag": resp.headers.get("ETag"),
            "last_modified": resp.headers.get("Last-Modified"),
            "fetched_at": now,
            "checked_at": now,
            "game_count": count,
        }
        if cached:
            result.updated_months += 1
        else:
            result.new_months += 1
        log.info("%s: downloaded %d games", month, count)
    save_state(out_dir, state)  # after every month, so Ctrl+C loses nothing


def sync_archives(
    session: requests.Session, username: str, out_dir: Path,
    state: dict, force_refresh: bool,
) -> SyncResult:
    """Bring the local cache up to date, strictly one request at a time."""
    result = SyncResult()
    months = fetch_archive_months(session, username)
    latest = set(months[-RECHECK_LATEST:])
    for index, month in enumerate(months):
        entry = state["months"].get(month)
        cached = cache_is_valid(out_dir, month, entry)
        if (cached and not force_refresh and month not in latest
                and was_checked_after_month_end(month, entry)):
            continue
        try:
            sync_month(session, username, month, out_dir, state, cached, result)
        except ServiceUnavailable as exc:
            log.error("%s; stopping. Run again later to resume.", exc)
            result.failed.extend(months[index:])
            break
        except ExportError as exc:
            log.error("%s", exc)
            result.failed.append(month)
    return result


# --- Games and PGN ---------------------------------------------------------

def month_start(month: str) -> float:
    return datetime.strptime(month, "%Y-%m").replace(tzinfo=timezone.utc).timestamp()


def read_game(record: object, month: str) -> tuple[Game | None, str | None]:
    """Turn an API record into (game, issue). game is None if it can't be exported."""
    if not isinstance(record, dict):
        return None, "skipped: record is not an object"
    pgn = record.get("pgn")
    # Some records (certain variants, aborted games) have no PGN at all.
    if not isinstance(pgn, str) or not pgn.strip():
        return None, "skipped: missing PGN"
    pgn = pgn.strip()
    if not PGN_TAG_RE.match(pgn):
        return None, "skipped: malformed PGN (no header tags)"

    issues = []
    if not PGN_RESULT_RE.search(pgn):
        issues.append("no result at end of moves")
    end_time = record.get("end_time")
    if isinstance(end_time, bool) or not isinstance(end_time, (int, float)) or end_time <= 0:
        end_time = None
        issues.append("no end_time, sorted at start of month")

    # Variants (Chess960, crazyhouse, ...) are kept as they are. Chess960 relies
    # on its FEN/SetUp/Variant headers, so PGN text must never be rewritten here.
    game = Game(
        pgn=pgn,
        end_time=end_time,
        sort_time=month_start(month) if end_time is None else end_time,
        url=str(record.get("url") or ""),
        rules=str(record.get("rules") or "chess"),
        time_class=str(record.get("time_class") or "unknown"),
    )
    return game, "kept: " + "; ".join(issues) if issues else None


def identity_keys(record: dict, pgn: str) -> set[tuple[str, str]]:
    """Both identifiers, so copies match even if only one of them has a uuid."""
    keys = {(name, record[name]) for name in ("uuid", "url")
            if isinstance(record.get(name), str) and record[name]}
    return keys or {("pgn", pgn)}


def collect_games(out_dir: Path, state: dict) -> Collection:
    """Load every cached month; deduplicate and sort games by end_time."""
    result = Collection()
    seen: set[tuple[str, str]] = set()
    for month in sorted(state["months"]):
        try:
            records = parse_month((out_dir / f"{month}.json").read_bytes())
        except (OSError, ValueError) as exc:
            log.warning("%s: cached file unusable (%s)", month, exc)
            result.issues.append(f"{month}\t-\tskipped: cached file unusable")
            continue
        for index, record in enumerate(records):
            game, issue = read_game(record, month)
            if game:
                keys = identity_keys(record, game.pgn)
                duplicate = not seen.isdisjoint(keys)
                seen |= keys
                if duplicate:
                    result.duplicates += 1
                    continue
                result.games.append(game)
            else:
                result.skipped += 1
            if issue:
                url = record.get("url") if isinstance(record, dict) else None
                result.issues.append(f"{month}\t{url or f'game #{index + 1}'}\t{issue}")
    result.games.sort(key=lambda g: (g.sort_time, g.url))  # url breaks ties stably
    return result


def write_pgn(path: Path, games: list[Game]) -> None:
    """Write the combined PGN, leaving each game's text exactly as received.

    The file is marked read-only to protect it from accidental edits. It is a
    derived file, so a sync that finds new games replaces it as a whole.
    """
    # Bytes, not text mode: Windows would otherwise convert the line endings.
    data = "".join(f"{g.pgn}\n\n" for g in games).encode("utf-8", errors="replace")
    if path.exists():
        if path.read_bytes() == data:
            return
        path.chmod(stat.S_IREAD | stat.S_IWRITE)  # Windows can't replace read-only files
    atomic_write(path, data)
    path.chmod(stat.S_IREAD | stat.S_IRGRP | stat.S_IROTH)


# --- Summary and CLI -------------------------------------------------------

def format_summary(sync: SyncResult, found: Collection, pgn_path: Path) -> str:
    games = found.games
    times = [g.end_time for g in games if g.end_time is not None]
    if times:
        first, last = (datetime.fromtimestamp(t, timezone.utc).date()
                       for t in (min(times), max(times)))
        date_range = f"{first} to {last} (UTC)"
    else:
        date_range = "n/a"
    # Daily games and older live games often have no [%clk] tags. That is
    # normal, so they are counted for later time analysis, not treated as errors.
    no_clock = [g for g in games if not g.has_clocks]
    daily = sum(g.time_class == "daily" for g in no_clock)
    variants = sum(g.rules != "chess" for g in games)

    lines = [
        "",
        f"New months fetched: {sync.new_months}",
        f"Months updated:     {sync.updated_months}",
        f"304 not modified:   {sync.not_modified}",
        f"Total games:        {len(games)} ({variants} variant)",
        f"Date range:         {date_range}",
        f"Missing clocks:     {len(no_clock)} ({daily} daily)",
    ]
    if found.duplicates:
        lines.append(f"Duplicates removed: {found.duplicates}")
    if found.issues:
        lines.append(f"PGN issues:         {len(found.issues)} "
                     f"({found.skipped} games skipped), see {ISSUES_FILE}")
    if sync.failed:
        lines.append(f"INCOMPLETE:         {len(sync.failed)} month(s) not synced: "
                     + ", ".join(sync.failed[:6]) + (", ..." if len(sync.failed) > 6 else ""))
    lines.append(f"PGN file:           {pgn_path if games else 'not written (no games)'}")
    return "\n".join(lines)


def username_arg(value: str) -> str:
    # Used in URLs and file names, so restrict it to what Chess.com allows.
    if not USERNAME_RE.fullmatch(value):
        raise argparse.ArgumentTypeError("use only letters, digits, '_' and '-'")
    return value


def contact_arg(value: str) -> str:
    if not value.strip() or not (value.isascii() and value.isprintable()):
        raise argparse.ArgumentTypeError("must be plain ASCII text")
    return value.strip()


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Export public Chess.com games to PGN.")
    parser.add_argument("--username", required=True, type=username_arg)
    parser.add_argument("--out-dir", type=Path, default=Path("chesscom_export"),
                        help="output folder (default: ./chesscom_export)")
    parser.add_argument("--contact", type=contact_arg, default=CONTACT_PLACEHOLDER,
                        help="contact sent to Chess.com in the User-Agent header")
    parser.add_argument("--force-refresh", action="store_true",
                        help="re-check every month, not just the latest two "
                             "(unchanged months still answer 304)")
    return parser.parse_args(argv)


def run(args: argparse.Namespace) -> int:
    out_dir: Path = args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    state = load_state(out_dir, args.username)
    if args.contact == CONTACT_PLACEHOLDER:
        log.warning("Tip: pass --contact so Chess.com can reach you if there is a problem")

    with make_session(args.username, args.contact) as session:
        sync = sync_archives(session, args.username, out_dir, state, args.force_refresh)

    found = collect_games(out_dir, state)
    atomic_write(out_dir / ISSUES_FILE,
                 "".join(f"{line}\n" for line in found.issues).encode("utf-8", "replace"))
    pgn_path = out_dir / f"{args.username}_all_games.pgn"
    if found.games:
        write_pgn(pgn_path, found.games)
    print(format_summary(sync, found, pgn_path))
    return 1 if sync.failed else 0


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s", stream=sys.stderr)
    try:
        return run(args)
    except (ExportError, OSError) as exc:
        log.error("Error: %s", exc)
        return 1
    except KeyboardInterrupt:
        log.error("Interrupted. Completed months are saved; run again to resume.")
        return 130


if __name__ == "__main__":
    sys.exit(main())

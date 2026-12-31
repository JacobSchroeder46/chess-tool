"""Puzzle attempts, and when each puzzle should come back (Leitner boxes).

The attempts are the only truth: a puzzle's box and due time are always worked
out from them again, so attempts restored from a backup fall into place.
"""

from __future__ import annotations

import sqlite3
import time

MINUTE, DAY = 60, 86400
# How long a puzzle in each box stays away. Solving it when it's due moves it up
# a box; failing or revealing it puts it back into the first.
INTERVALS = (10 * MINUTE, 3 * DAY, 7 * DAY, 16 * DAY, 35 * DAY, 90 * DAY)
RESULTS = ("solved", "failed", "revealed")


def schedule(attempts: list[tuple[str, float]]) -> tuple[int, float]:
    """(box, due time) after these (result, time) attempts, oldest first."""
    box, due = 0, 0.0
    for result, at in attempts:
        if result != "solved":
            box, due = 0, at + INTERVALS[0]
        elif at >= due:  # solving it early shows little, so that changes nothing
            box = min(box + 1, len(INTERVALS) - 1)
            due = at + INTERVALS[box]
    return box, due


def add_attempts(conn: sqlite3.Connection, attempts: list[tuple[str, str, float, int | None]]) -> int:
    """Add (position, result, time, milliseconds taken) rows not known yet. Doesn't commit."""
    positions = {position for position, *_ in attempts}
    conn.executemany("INSERT OR IGNORE INTO puzzles (position) VALUES (?)", [(p,) for p in positions])
    before = conn.total_changes
    conn.executemany("INSERT OR IGNORE INTO puzzle_attempts (position, result, attempted_at, time_taken_ms) "
                     "VALUES (?, ?, ?, ?)", attempts)
    added = conn.total_changes - before
    for position in positions:
        history = conn.execute("SELECT result, attempted_at FROM puzzle_attempts WHERE position = ? "
                               "ORDER BY attempted_at", (position,)).fetchall()
        box, due = schedule([tuple(row) for row in history])
        conn.execute("UPDATE puzzles SET box = ?, due_at = ?, last_result = ? WHERE position = ?",
                     (box, due, history[-1][0], position))
    return added


def record(conn: sqlite3.Connection, position: str, result: str, time_taken_ms: int | None) -> dict:
    """Store an attempt made now. Returns the puzzle's new state."""
    with conn:
        add_attempts(conn, [(position, result, time.time(), time_taken_ms)])
    row = conn.execute("SELECT last_result, due_at FROM puzzles WHERE position = ?", (position,)).fetchone()
    return state(row["last_result"], row["due_at"])


def state(last_result: str | None, due_at: float | None) -> dict:
    return {"last_result": last_result, "due_at": due_at if last_result else None,
            "due": bool(last_result) and due_at <= time.time()}


def progress(conn: sqlite3.Connection) -> dict:
    """Counters over every attempt, newest attempts deciding the current streak."""
    solved = [row[0] == "solved" for row in
              conn.execute("SELECT result FROM puzzle_attempts ORDER BY attempted_at, id")]
    best = run = 0
    for success in solved:
        run = run + 1 if success else 0
        best = max(best, run)
    return {"attempts": len(solved), "solved": sum(solved), "streak": run, "best_streak": best,
            "accuracy": round(100 * sum(solved) / len(solved), 1) if solved else None}

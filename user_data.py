"""Backup of what the player made: notes, tags, saved filters and puzzle history.

Games are named by their address, not by the ids of one database, so a backup
fits a fresh copy of the same archive. Restoring merges: tags and attempts are
added, and of two notes or filters the one edited last stays. Nothing is deleted.
"""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable

import chess_archive as archive
import puzzle_history

FORMAT, VERSION = "chess-archive-user-data", 1


def export_data(conn: sqlite3.Connection, username: str) -> dict:
    games = []
    for row in conn.execute(
            "SELECT g.id, g.url, g.uuid, n.note, n.updated_at FROM games g LEFT JOIN notes n ON n.game_id = g.id "
            "WHERE n.note IS NOT NULL OR g.id IN (SELECT game_id FROM tags) ORDER BY g.sort_time, g.id").fetchall():
        games.append({"url": row["url"], "uuid": row["uuid"], "note": row["note"],
                      "note_updated_at": row["updated_at"], "tags": archive.get_tags(conn, row["id"])})
    return {
        "format": FORMAT, "version": VERSION, "username": username, "exported_at": archive.now_iso(), "games": games,
        "saved_filters": [{"name": row["name"], "params": json.loads(row["params"]), "saved_at": row["saved_at"]}
                          for row in conn.execute("SELECT * FROM saved_filters ORDER BY name")],
        "puzzle_attempts": [dict(row) for row in conn.execute(
            "SELECT position, result, attempted_at, time_taken_ms FROM puzzle_attempts ORDER BY attempted_at, id")],
    }


def merge(conn, table: str, key: str, values: tuple, same: Callable[[str], bool], counts: dict) -> None:
    """Put (key, content, time of the last edit) into the table unless a later edit is there."""
    here = conn.execute(f"SELECT * FROM {table} WHERE {key} = ?", values[:1]).fetchone()
    if here and same(here[1]):
        return
    if here and here[2] >= values[2]:
        counts["kept_newer"] += 1
        return
    conn.execute(f"DELETE FROM {table} WHERE {key} = ?", values[:1])
    conn.execute(f"INSERT INTO {table} VALUES (?, ?, ?)", values)
    counts[table] += 1


def import_data(conn: sqlite3.Connection, data: dict) -> dict:
    """Merge an export (already validated) and count what it added."""
    counts = {"notes": 0, "tags": 0, "saved_filters": 0, "puzzle_attempts": 0, "kept_newer": 0, "unknown_games": 0}
    with conn:  # all or nothing
        for item in data["games"]:
            row = conn.execute("SELECT id FROM games WHERE uuid = ? OR url = ? LIMIT 1",
                               (item["uuid"], item["url"])).fetchone()
            if row is None:
                counts["unknown_games"] += 1
                continue
            for tag in item["tags"]:
                if tag := " ".join(tag.split()):
                    counts["tags"] += conn.execute("INSERT OR IGNORE INTO tags VALUES (?, ?)", (row["id"], tag)).rowcount
            if item["note"]:
                merge(conn, "notes", "game_id", (row["id"], item["note"], item["note_updated_at"] or ""),
                      lambda note: note == item["note"], counts)
        for item in data["saved_filters"]:
            merge(conn, "saved_filters", "name", (item["name"], json.dumps(item["params"]), item["saved_at"]),
                  lambda params: json.loads(params) == item["params"], counts)
        counts["puzzle_attempts"] = puzzle_history.add_attempts(
            conn, [(a["position"], a["result"], a["attempted_at"], a["time_taken_ms"]) for a in data["puzzle_attempts"]])
    return counts

"""Playing sessions, tilt, time of day and opponents.

Sessions and losing streaks are built from all live games, whatever the filter
says: a game as White right after a loss as Black still follows a loss. The
filter only decides which games are counted. Daily games run for days, so they
belong to no session and to no hour.
"""

from __future__ import annotations

import sqlite3
from collections import Counter, defaultdict
from datetime import datetime

import chess_archive as archive
from coaching import results

DEFAULT_GAP = 20  # minutes from the end of one game to the start of the next
DAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
HOURS_PER_BLOCK = 4
MIN_OPPONENT_GAMES = 3
MIN_COMPARED = 20  # games on each side before two groups are compared in words
LIST_LENGTH = 10

# Chess.com only gives the rating after each game, so compare it with the one
# before. Every combination of site, time class and rules has its own rating.
# A new rating jumps by hundreds of points, which says nothing about the opponent.
NEW_RATING_GAMES = 10
RATING_CHANGE = (f"CASE WHEN row_number() OVER one_rating <= {NEW_RATING_GAMES} THEN NULL "
                 f"WHEN source = 'chesscom' THEN {archive.OWN_RATING} - lag({archive.OWN_RATING}) OVER one_rating "
                 "ELSE rating_change END")
RATING_WINDOW = "WINDOW one_rating AS (PARTITION BY source, time_class, rules ORDER BY sort_time, id)"


def group_sessions(games: list[dict], gap_minutes: float) -> list[list[dict]]:
    """Split games with "start" and "end" times wherever the break was longer than the gap."""
    sessions, last_end = [], None
    for game in sorted(games, key=lambda g: (g["start"], g["end"])):
        if last_end is None or game["start"] - last_end > gap_minutes * 60:
            sessions.append([])
            last_end = game["end"]
        sessions[-1].append(game)
        last_end = max(last_end, game["end"])
    return sessions


def tilt(sessions: list[list[dict]]) -> list[Counter]:
    """Results after 0, 1, 2 and 3 or more losses in a row within the session."""
    buckets = [Counter() for _ in range(4)]
    for session in sessions:
        losses = 0
        for game in session:
            if game["counted"]:
                buckets[min(losses, 3)][game["result"]] += 1
            losses = losses + 1 if game["result"] == "loss" else 0
    return buckets


def fatigue(sessions: list[list[dict]]) -> list[Counter]:
    """Results in games 1-3, 4-6 and 7 and later of a session."""
    buckets = [Counter() for _ in range(3)]
    for session in sessions:
        for number, game in enumerate(session):
            if game["counted"]:
                buckets[min(number // 3, 2)][game["result"]] += 1
    return buckets


def compare(name: str, group: Counter, other_name: str, other: Counter) -> str | None:
    """A sentence on two groups' scores, careful not to read meaning into chance."""
    a, b = results(group), results(other)
    if min(a["games"], b["games"]) < MIN_COMPARED:
        return None
    text = f"You score {a['score']:.0f}% {name}, against {b['score']:.0f}% {other_name}."
    # Two standard errors of a difference between two win rates near 50%.
    noise = 100 * (1 / a["games"] + 1 / b["games"]) ** 0.5
    return text if abs(a["score"] - b["score"]) > noise else text + " That difference could be chance."


def trends(conn: sqlite3.Connection, filters: archive.Filters, gap_minutes: float = DEFAULT_GAP) -> dict:
    where, params = filters.where()
    rows = conn.execute(
        f"SELECT id, source, time_class, color, result, {archive.OPPONENT} AS opponent, "
        f"coalesce(start_time, end_time, sort_time) AS start, coalesce(end_time, sort_time) AS end, "
        f"{RATING_CHANGE} AS rating_change, id IN (SELECT id FROM games WHERE {where}) AS counted "
        f"FROM games WHERE color IS NOT NULL AND result IS NOT NULL {RATING_WINDOW}", params).fetchall()
    games = [dict(row) for row in rows]
    live = [game for game in games if game["time_class"] != "daily"]
    counted_live = [game for game in live if game["counted"]]

    sessions = [s for s in group_sessions(live, gap_minutes) if any(game["counted"] for game in s)]
    by_losses, by_number = tilt(sessions), fatigue(sessions)
    days, blocks = [Counter() for _ in DAYS], [Counter() for _ in range(24 // HOURS_PER_BLOCK)]
    for game in counted_live:
        when = datetime.fromtimestamp(game["start"])  # local time
        days[when.weekday()][game["result"]] += 1
        blocks[when.hour // HOURS_PER_BLOCK][game["result"]] += 1

    def table(labels, counters) -> list[dict]:
        return [{"label": label, **results(counter)} for label, counter in zip(labels, counters, strict=True)]

    notes = [compare("after a loss in the same session", sum(by_losses[1:], Counter()), "otherwise", by_losses[0]),
             compare("from the 4th game of a session on", sum(by_number[1:], Counter()), "in the first three",
                     by_number[0])]
    judged = not (filters.result or filters.scramble)
    return {
        "judged_by_score": judged, "notes": [note for note in notes if note and judged],
        "overall": results(Counter(game["result"] for game in counted_live)),
        "daily_games": sum(game["counted"] for game in games) - len(counted_live),
        "sessions": {"count": len(sessions), "gap_minutes": gap_minutes,
                     "average_games": round(sum(map(len, sessions)) / len(sessions), 1) if sessions else None,
                     "longest": max(map(len, sessions), default=0)},
        "tilt": table(("No losses", "1 loss", "2 losses", "3 or more"), by_losses),
        "fatigue": table(("Games 1–3", "Games 4–6", "Game 7 and later"), by_number),
        "days": table(DAYS, days),
        "hours": table([f"{h:02}:00–{h + HOURS_PER_BLOCK:02}:00" for h in range(0, 24, HOURS_PER_BLOCK)], blocks),
        "opponents": opponents([game for game in games if game["counted"]]),
        "min_opponent_games": MIN_OPPONENT_GAMES, "new_rating_games": NEW_RATING_GAMES,
    }


def opponents(games: list[dict]) -> dict:
    """The most played, the hardest, and who took or gave the most rating points."""
    groups = defaultdict(list)
    for game in games:
        if game["opponent"] not in (None, "?", "Anonymous"):
            groups[game["source"], game["opponent"].lower()].append(game)
    everyone = []
    for (source, _), group in groups.items():
        changes = [game["rating_change"] for game in group if game["rating_change"] is not None]
        everyone.append({"name": group[-1]["opponent"], "source": source,
                         **results(Counter(game["result"] for game in group)),
                         "rating_change": sum(changes) if changes else None,
                         "last_played": max(game["end"] for game in group)})

    def top(key, wanted=lambda o: True) -> list[dict]:
        return sorted(filter(wanted, everyone), key=lambda o: (*key(o), -o["last_played"]))[:LIST_LENGTH]

    return {
        "most_played": top(lambda o: (-o["games"],)),
        "nemeses": top(lambda o: (o["score"], -o["games"]),
                       lambda o: o["games"] >= MIN_OPPONENT_GAMES and o["score"] < 50),
        "took_rating": top(lambda o: (o["rating_change"],), lambda o: (o["rating_change"] or 0) < 0),
        "gave_rating": top(lambda o: (-o["rating_change"],), lambda o: (o["rating_change"] or 0) > 0),
    }

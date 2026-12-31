"""Insights and puzzles from the games that match a filter.

Everything is computed when asked, from the deepest analysis of each game. Games
without an analysis still count for results, but not for centipawn loss (CPL).
"""

from __future__ import annotations

import sqlite3
from collections import Counter, defaultdict

import chess

import chess_archive as archive
import engine_worker
import move_quality as quality
import puzzle_history

MIN_GAMES = 5             # below this an opening gets no verdict
MIN_ANALYZED = 3          # analyzed games needed before opening CPL counts
POOR_SCORE, GOOD_SCORE = 40, 55  # score in %, a draw being half a win
HIGH_CPL_FACTOR = 1.25    # against the player's own average opening CPL...
HIGH_CPL_FLOOR = 40       # ...but never flagged below this
WINNING_CP = 200          # an endgame entered with this much is one to win...
WINNING_MATERIAL = 2      # ...or with this many pawns of material, if not analyzed
MIN_PHASE_MOVES = 30

ACCEPT_CPL = 50           # a puzzle answer this close to the best move is right...
ACCEPT_WIN_DROP = 2.5     # ...as is one that hardly changes the winning chances
SHORT_MATE = 5            # a missed mate that cost nothing is only a puzzle if it was this short
MISSED_MATE_WEIGHT = 30   # so that missed mates in won positions aren't ranked last
RECENCY_HALF_LIFE = 180 * 86400  # a mistake half a year older counts half as much

PHASES = ("opening", "middlegame", "endgame")
ENDGAMES = ("K+P", "R+P", "opposite_colored_bishops", "tablebase_le_7")
# SQLite takes the other columns from the row with the highest depth.
BEST_RUNS = "(SELECT id, game_id, max(depth) AS depth FROM engine_runs GROUP BY game_id)"


def percent(part: float, whole: float) -> float | None:
    return round(100 * part / whole, 1) if whole else None


def results(counts: Counter) -> dict:
    """Win, draw and loss percentages, and the score with draws as half a win."""
    games = counts["win"] + counts["draw"] + counts["loss"]
    return {"games": games, "win": percent(counts["win"], games), "draw": percent(counts["draw"], games),
            "loss": percent(counts["loss"], games), "score": percent(counts["win"] + counts["draw"] / 2, games)}


# --- Insights --------------------------------------------------------------

def insights(conn: sqlite3.Connection, filters: archive.Filters) -> dict:
    where, params = filters.where()
    chosen = f"(SELECT id FROM games WHERE {where})"
    games = conn.execute(
        f"SELECT id, color, result, eco, opening FROM games WHERE id IN {chosen} "
        "AND color IS NOT NULL AND result IS NOT NULL", params).fetchall()
    moves = conn.execute(
        "SELECT r.game_id, e.phase, count(*) AS moves, sum(e.cpl) AS cpl,"
        " sum(e.severity IS 'inaccuracy') AS inaccuracies, sum(e.severity IS 'mistake') AS mistakes,"
        " sum(e.severity IS 'blunder') AS blunders, sum(e.missed IS 'missed_mate') AS missed_mates,"
        " sum(e.missed IS 'missed_win') AS missed_wins "
        f"FROM {BEST_RUNS} r JOIN games g ON g.id = r.game_id "
        "JOIN evaluations e ON e.run_id = r.id AND e.mover = g.color "
        f"WHERE g.id IN {chosen} GROUP BY 1, 2", params).fetchall()

    by_phase: dict[str, Counter] = {phase: Counter() for phase in PHASES}
    by_game: dict[int, Counter] = defaultdict(Counter)
    for row in moves:
        by_phase[row["phase"]].update({key: row[key] for key in row.keys() if key not in ("game_id", "phase")})
        by_game[row["game_id"]].update({"moves": row["moves"], "cpl": row["cpl"]})
        if row["phase"] == "opening":
            by_game[row["game_id"]].update({"opening_moves": row["moves"], "opening_cpl": row["cpl"]})

    everything = sum(by_phase.values(), Counter())
    phases = [phase_summary(phase, by_phase[phase]) for phase in PHASES]
    # Filtering on the result makes every win rate meaningless, so don't judge by it.
    judge_score = not (filters.result or filters.scramble)
    endgames = endgame_conversion(conn, chosen, params)
    return {
        "summary": {**results(Counter(g["result"] for g in games)), "analyzed": len(by_game),
                    "cpl": average(everything["cpl"], everything["moves"])},
        "openings": opening_summary(games, by_game, judge_score), "judged_by_score": judge_score,
        "phases": phases, "endgames": endgames, "focus": focus_points(phases, endgames),
        "min_games": MIN_GAMES,
    }


def average(total: float, count: int) -> float | None:
    return round(total / count, 1) if count else None


def opening_summary(games: list, by_game: dict[int, Counter], judge_score: bool) -> list[dict]:
    """One entry per ECO code and color, most played first."""
    groups = defaultdict(list)
    for game in games:
        if game["eco"]:
            groups[game["eco"], game["color"]].append(game)
    own_average = average(sum(c["opening_cpl"] for c in by_game.values()),
                          sum(c["opening_moves"] for c in by_game.values()))
    openings = []
    for (eco, color), group in groups.items():
        analyzed = [by_game[g["id"]] for g in group if g["id"] in by_game]
        names = Counter(g["opening"] for g in group if g["opening"])
        entry = {
            "eco": eco, "color": color, "name": names.most_common(1)[0][0] if names else eco,
            **results(Counter(g["result"] for g in group)), "analyzed": len(analyzed),
            "cpl": average(sum(c["cpl"] for c in analyzed), sum(c["moves"] for c in analyzed)),
            "opening_cpl": average(sum(c["opening_cpl"] for c in analyzed),
                                   sum(c["opening_moves"] for c in analyzed)),
        }
        openings.append({**entry, **opening_verdict(entry, own_average, judge_score)})
    return sorted(openings, key=lambda o: (-o["games"], o["eco"], o["color"]))


def opening_verdict(entry: dict, own_average: float | None, judge_score: bool) -> dict:
    """'avoid' for a poor score or a high opening CPL, 'play' for a good score without that."""
    if entry["games"] < MIN_GAMES:
        return {"verdict": None, "reasons": []}
    reasons = []
    if judge_score and entry["score"] <= POOR_SCORE:
        reasons.append(f"scores only {entry['score']:.0f}%")
    if (entry["analyzed"] >= MIN_ANALYZED and entry["opening_cpl"] is not None and own_average is not None
            and entry["opening_cpl"] >= max(HIGH_CPL_FLOOR, HIGH_CPL_FACTOR * own_average)):
        reasons.append(f"opening CPL {entry['opening_cpl']:.0f}, your average is {own_average:.0f}")
    if reasons:
        return {"verdict": "avoid", "reasons": reasons}
    if judge_score and entry["score"] >= GOOD_SCORE:
        return {"verdict": "play", "reasons": [f"scores {entry['score']:.0f}%"]}
    return {"verdict": None, "reasons": []}


def phase_summary(phase: str, counts: Counter) -> dict:
    moves = counts["moves"]
    keys = ("inaccuracies", "mistakes", "blunders", "missed_mates", "missed_wins")
    return {"phase": phase, "moves": moves, "cpl": average(counts["cpl"], moves),
            **{key: counts[key] for key in keys},
            "mistake_rate": percent(counts["mistakes"], moves), "blunder_rate": percent(counts["blunders"], moves)}


def endgame_conversion(conn, chosen: str, params: list) -> list[dict]:
    """Results by endgame class, and how often an advantage at its start was won."""
    rows = conn.execute(
        "WITH entry AS (SELECT game_id, endgame, min(ply) AS ply, material FROM positions "
        f" WHERE endgame <> 'none' AND game_id IN {chosen} GROUP BY 1, 2) "
        "SELECT entry.endgame, entry.material, g.color, g.result, e.run_id, e.eval_cp, e.mate_in "
        f"FROM entry JOIN games g ON g.id = entry.game_id LEFT JOIN {BEST_RUNS} r ON r.game_id = g.id "
        "LEFT JOIN evaluations e ON e.run_id = r.id AND e.ply = entry.ply "
        "WHERE g.color IS NOT NULL AND g.result IS NOT NULL", params).fetchall()
    counts: dict[str, Counter] = {name: Counter() for name in ENDGAMES}
    for row in rows:
        sign = 1 if row["color"] == "white" else -1
        if row["run_id"] is not None:
            winning = sign * quality.Score(row["eval_cp"], row["mate_in"]).capped() >= WINNING_CP
        else:
            winning = sign * row["material"] >= WINNING_MATERIAL
        counts[row["endgame"]].update({row["result"]: 1, "winning": winning,
                                       "converted": winning and row["result"] == "win"})
    return [{"endgame": name, **results(count), "winning": count["winning"], "converted": count["converted"],
             "conversion": percent(count["converted"], count["winning"])} for name, count in counts.items()]


def focus_points(phases: list[dict], endgames: list[dict]) -> list[str]:
    """One or two sentences on what stands out."""
    points = []
    judged = [p for p in phases if p["moves"] >= MIN_PHASE_MOVES]
    if len(judged) > 1:
        worst = max(judged, key=lambda p: p["mistake_rate"] + p["blunder_rate"])
        if worst["mistakes"] + worst["blunders"]:
            points.append(f"Your weakest phase is the {worst['phase']}: a mistake or blunder on "
                          f"{worst['mistake_rate'] + worst['blunder_rate']:.0f}% of moves.")
    judged = [e for e in endgames if e["winning"] >= MIN_GAMES]
    if judged:
        worst = min(judged, key=lambda e: e["conversion"])
        if worst["conversion"] < 80:
            name = {"K+P": "pawn endgames", "R+P": "rook endgames", "tablebase_le_7": "endings with few pieces",
                    "opposite_colored_bishops": "opposite-colored bishop endgames"}[worst["endgame"]]
            points.append(f"You won {worst['converted']} of the {worst['winning']} {name} you entered with an advantage.")
    return points


# --- Puzzles ---------------------------------------------------------------

def puzzles(conn: sqlite3.Connection, filters: archive.Filters, limit: int = 30, status: str = "all") -> dict:
    """Positions in which the player went wrong, largest and most recent first.

    Status "due" is what to work on now: reviews whose time has come, then new
    puzzles, then ones that went wrong too recently to be due. The answers are
    left out: they would only be a click away in the browser.
    """
    where, params = filters.where()
    rows = conn.execute(
        "SELECT g.id, g.end_time, g.sort_time, g.white, g.black, g.color, g.time_class, g.url,"
        " e.ply, e.win_drop, e.missed, b.position, p.last_result, p.due_at "
        f"FROM {BEST_RUNS} r JOIN games g ON g.id = r.game_id "
        "JOIN evaluations e ON e.run_id = r.id AND e.mover = g.color "
        "JOIN evaluations b ON b.run_id = r.id AND b.ply = e.ply - 1 "
        "LEFT JOIN puzzles p ON p.position = b.position "
        f"WHERE g.id IN (SELECT id FROM games WHERE {where}) AND b.best_move_uci IS NOT NULL "
        "AND (e.severity = 'blunder' OR e.missed = 'missed_win' "
        "     OR (e.missed = 'missed_mate' AND (e.severity IS NOT NULL OR abs(b.mate_in) <= ?)))",
        [*params, SHORT_MATE]).fetchall()
    newest = max((row["sort_time"] for row in rows), default=0)

    def rank(row) -> float:
        swing = max(row["win_drop"], MISSED_MATE_WEIGHT if row["missed"] == "missed_mate" else 0)
        return swing * 0.5 ** ((newest - row["sort_time"]) / RECENCY_HALF_LIFE)

    unique = {}  # the same opening slip in several games is one puzzle
    for row in sorted(rows, key=lambda row: (-rank(row), -row["id"], row["ply"])):
        unique.setdefault(row["position"], (row, puzzle_history.state(row["last_result"], row["due_at"])))
    groups = {"all": list(unique.values())}
    groups["solved"] = [item for item in groups["all"] if item[1]["last_result"] == "solved"]
    groups["failed"] = [item for item in groups["all"] if item[1]["last_result"] in ("failed", "revealed")]
    groups["due"] = sorted(
        (item for item in groups["all"] if item[1]["due"] or item[1]["last_result"] != "solved"),
        key=lambda item: (0 if item[1]["due"] else 1 if item[1]["last_result"] is None else 2, item[1]["due_at"] or 0))

    found, games = [], {}
    for row, state in groups[status][:limit]:
        game = games.get(row["id"])
        if game is None:
            pgn = conn.execute("SELECT pgn FROM games WHERE id = ?", (row["id"],)).fetchone()["pgn"]
            game = games[row["id"]] = archive.replay(pgn)
        played = game["moves"][row["ply"] - 1]
        found.append({
            "game_id": row["id"], "ply": row["ply"], "color": row["color"], "white": row["white"],
            "black": row["black"], "end_time": row["end_time"], "time_class": row["time_class"], "url": row["url"],
            "number": played["number"], "played": played["san"], "chess960": game["chess960"], **state,
            # The move before, so that the board can show what the opponent just did.
            "fens": game["fens"][max(0, row["ply"] - 2):row["ply"]],
            "moves": game["moves"][max(0, row["ply"] - 2):row["ply"] - 1],
        })
    return {"total": len(groups[status]), "counts": {name: len(group) for name, group in groups.items()},
            "progress": puzzle_history.progress(conn), "puzzles": found}


def check_guess(conn, game_id: int, ply: int, guess: str | None, command: list[str] | None,
                seconds: float) -> dict | None:
    """Judge a move in a puzzle; guess None gives up and shows the answer.

    The best move is only returned once it no longer spoils anything. Returns
    None if there is no such puzzle; raises ValueError for an illegal move.
    "position" is the puzzle's name in puzzle_history.
    """
    row = conn.execute(
        "SELECT g.pgn, r.depth, b.eval_cp, b.mate_in, b.best_move_uci, b.best_line, e.move_uci, e.cpl, e.missed "
        f"FROM {BEST_RUNS} r JOIN games g ON g.id = r.game_id JOIN evaluations e ON e.run_id = r.id AND e.ply = ? "
        "JOIN evaluations b ON b.run_id = r.id AND b.ply = e.ply - 1 WHERE g.id = ?", (ply, game_id)).fetchone()
    if row is None or row["best_move_uci"] is None:
        return None
    boards, _ = archive.read_boards(row["pgn"])
    board = boards[ply - 1]
    before = quality.Score(row["eval_cp"], row["mate_in"], row["best_move_uci"], row["best_line"])
    answer = {"best": before.line.split()[0], "best_line": before.line, "best_text": before.text(),
              "missed": row["missed"]}
    here = {"position": quality.position_key(board)}
    if guess is None:
        return {**here, "verdict": "shown", "correct": False, "cpl": None, **answer}
    try:
        move = board.parse_uci(guess)
    except ValueError as exc:
        raise ValueError("That move isn't legal here") from exc
    if move.uci() == row["best_move_uci"]:
        return {**here, "verdict": "best", "correct": True, "cpl": 0, **answer}
    if move.uci() == row["move_uci"]:
        return {**here, "verdict": "played", "correct": False, "cpl": row["cpl"]}

    after = board.copy()
    after.push(move)
    if after.is_checkmate():
        return {**here, "verdict": "best", "correct": True, "cpl": 0, **answer}
    if command is None:
        return {**here, "verdict": "unknown", "correct": False, "cpl": None}
    # The stored score is one move earlier, so one less depth looks equally far.
    score = engine_worker.evaluate_once(command, after, max(1, row["depth"] - 1), seconds)
    grade = quality.grade_move(before, score, board.turn == chess.WHITE)
    correct = grade.missed != "missed_mate" and (grade.cpl <= ACCEPT_CPL or grade.win_drop < ACCEPT_WIN_DROP)
    return {**here, "verdict": "good" if correct else "wrong", "correct": correct, "cpl": grade.cpl,
            "text": score.text(), "misses_mate": grade.missed == "missed_mate", **(answer if correct else {})}

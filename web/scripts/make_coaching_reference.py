"""Writes test/coaching.json: insights, puzzles and trends of the Python version.

    python web/scripts/make_coaching_reference.py

The archive is made up: random games with random engine scores and puzzle answers.
The web version has to agree with every number. Times are written as local wall
clock times, so that the tests give the same results in every time zone; they are
all in winter, away from daylight saving changes.
"""

import json
import random
import sys
import tempfile
from contextlib import closing
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

WEB = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(WEB.parent), str(WEB / "scripts")]
import chess_archive as archive  # noqa: E402
import coaching  # noqa: E402
import move_quality as quality  # noqa: E402
import position_index  # noqa: E402
import puzzle_history  # noqa: E402
import trends  # noqa: E402
import ui_app  # noqa: E402
from make_reference import PGNS  # noqa: E402

GAMES, ANALYZED = 240, 70
NOW = datetime(2026, 2, 1, 12)
OPENINGS = [("B01", "Scandinavian Defense"), ("B01", "Scandinavian Defense Mieses Kotrc"), ("C20", "Kings Pawn Opening"),
            ("D00", "Queens Pawn Opening"), ("A40", "Englund Gambit"), ("C50", "Italian Game"), (None, None)]
OPPONENTS = ["Rival", "rival", "Nemesis", "Friend", "Zed", "Ünal", "Once", "Twice", "Anonymous", "?"]
FILTERS = [{}, {"color": "white"}, {"color": "black", "time_class": "blitz"}, {"result": "loss"}, {"last_games": 60},
           {"source": "lichess"}, {"opponent": "RIVAL"}, {"start_date": "2025-12-01", "end_date": "2026-01-05"},
           {"scramble": True}, {"endgame": "R+P"}, {"opening": "B01"}, {"time_class": "daily"}, {"opening": "no such opening"}]


def wall(when: float | datetime | None) -> str | None:
    if when is None:
        return None
    return (when if isinstance(when, datetime) else datetime.fromtimestamp(when)).isoformat(" ")


def make_games(rng: random.Random) -> list[dict]:
    names = [name for name in PGNS if name.startswith("random")]
    ratings = {}
    when, games = datetime(2025, 11, 10, 9), []
    for number in range(1, GAMES + 1):
        # Mostly sessions of games shortly after one another, sometimes a long break.
        when += timedelta(minutes=rng.choice([1, 2, 5, 19, 20, 21, 45]) if rng.random() < 0.8 else rng.randint(300, 1100))
        time_class = rng.choices(["blitz", "rapid", "bullet", "daily"], [6, 3, 2, 1])[0]
        length = timedelta(seconds=rng.randint(40, 900) if time_class != "daily" else 300_000)
        source, color = rng.choice(["chesscom", "chesscom", "lichess"]), rng.choice(["white", "black"])
        result = rng.choices(["win", "loss", "draw", None], [45, 42, 12, 2])[0]
        change = rng.randint(4, 12) * {"win": 1, "loss": -1}.get(result, 0)
        rating = ratings[source, time_class] = ratings.get((source, time_class), 1500) + change
        opponent, (eco, opening) = rng.choice(OPPONENTS), rng.choice(OPENINGS)
        other = "black" if color == "white" else "white"
        start = when if rng.random() < 0.95 else None
        games.append({
            "pgn": rng.choice(names), "start_time": wall(start), "end_time": wall(when + length), "source": source,
            "url": f"https://www.chess.com/game/live/{number}", "uuid": f"game-{number}", "time_class": time_class,
            "time_control": "180", "rules": "chess960" if rng.random() < 0.05 else "chess",
            color: "Tester", other: opponent, f"{color}_rating": rating if rng.random() < 0.97 else None,
            f"{other}_rating": rng.randint(1300, 1700), "color": color if rng.random() < 0.99 else None, "result": result,
            "result_detail": "resigned", "eco": eco, "opening": opening, "low_clock_moves": rng.randint(0, 30),
            "rating_change": change if source == "lichess" else None,
        })
        if time_class != "daily":
            when += length
    return games


def make_scores(rng: random.Random, pgn: str) -> list[list]:
    """[centipawns, mate, best move, line] for each position, drifting with sudden jumps."""
    boards, moves = archive.read_boards(pgn)
    scores, cp = [], 20
    for ply, board in enumerate(boards):
        cp = max(-2500, min(2500, cp + round(rng.gauss(0, 35)) + (rng.choice([-450, 450]) if rng.random() < 0.06 else 0)))
        if board.is_game_over():
            scores.append([0, None, None, None])
            continue
        best = moves[ply] if ply < len(moves) and rng.random() < 0.4 else rng.choice(sorted(board.legal_moves, key=lambda m: m.uci()))
        mate = rng.choice([-7, -2, 1, 3, 6]) if rng.random() < 0.04 else None
        scores.append([None if mate else cp, mate, best if isinstance(best, str) else best.uci(), board.san(board.parse_uci(best if isinstance(best, str) else best.uci()))])
    return scores


def insert_game(conn, game: dict) -> int:
    start, end = (game[key] and datetime.fromisoformat(game[key]).timestamp() for key in ("start_time", "end_time"))
    row = {**game, "pgn": PGNS[game["pgn"]], "start_time": start, "end_time": end, "sort_time": end, "month": "2026-01",
           "record_hash": "x", "has_clk": 0, "own_moves": 0, "own_clocks": "[]"}
    return conn.execute(f"INSERT INTO games ({', '.join(row)}) VALUES ({', '.join('?' * len(row))})", list(row.values())).lastrowid


def make_answers(rng: random.Random, conn, found: list[dict]) -> list[dict]:
    """Puzzle answers as the web server judges them, with what the engine says about each guess."""
    answers = []
    for puzzle in found[:25]:
        board = archive.read_boards(conn.execute("SELECT pgn FROM games WHERE id = ?", (puzzle["game_id"],)).fetchone()["pgn"])[0][puzzle["ply"] - 1]
        moves = sorted(move.uci() for move in board.legal_moves)
        for guess in {None: 0, puzzle["best"]: 0, puzzle["was"]: 0, rng.choice(moves): 0, rng.choice(moves): 0}:
            reply = [None, rng.choice([-3, 2])] if rng.random() < 0.1 else [rng.randint(-600, 600), None]
            asked = []

            def evaluate(command, after, depth, seconds):
                asked.append(depth)
                sign = 1 if after.turn else -1  # an engine answers for the side to move
                return quality.Score(*(value and sign * value for value in reply), "a1a1", "a1") if not after.is_game_over() else quality.Score(0)

            with mock.patch.object(coaching.engine_worker, "evaluate_once", evaluate):
                result = coaching.check_guess(conn, puzzle["game_id"], puzzle["ply"], guess, ["engine"], 1)
            del result["position"]  # only for the server, which doesn't send it either
            answers.append({"game_id": puzzle["game_id"], "ply": puzzle["ply"], "guess": guess, "reply": reply, "depth": asked, "result": result})
    return answers


def main() -> None:
    rng = random.Random(42)
    games = make_games(rng)
    playable = [i for i, game in enumerate(games) if game["rules"] == "chess"]
    analyses = []
    for number in sorted(rng.sample(playable, ANALYZED)):
        depths = [10, 14] if len(analyses) % 7 == 0 else [12]  # the deepest one counts
        analyses += [{"game": number, "depth": depth, "scores": make_scores(rng, PGNS[games[number]["pgn"]])} for depth in depths]

    clock = SimpleNamespace(time=NOW.timestamp)
    with (tempfile.TemporaryDirectory() as folder, closing(archive.connect(Path(folder) / "archive.db")) as conn,
          mock.patch.object(puzzle_history, "time", clock)):
        with conn:
            ids = [insert_game(conn, game) for game in games]
        position_index.index_positions(conn)
        for item in analyses:
            pgn = PGNS[games[item["game"]]["pgn"]]
            boards, moves = archive.read_boards(pgn)
            rows = quality.grade_game(boards, moves, [quality.Score(*score) for score in item["scores"]])
            assert archive.save_analysis(conn, ids[item["game"]], pgn, "Made up", item["depth"], 0, rows)

        def find(params):
            return ui_app.FilterParams(**params).to_filters()

        everything = coaching.puzzles(conn, find({}), 1000)["puzzles"]
        attempts = []
        for puzzle in rng.sample(everything, 40):
            position = quality.position_key(archive.read_boards(PGNS[games[puzzle["game_id"] - 1]["pgn"]])[0][puzzle["ply"] - 1])
            ago = sorted((rng.randint(1, 60 * 86400) if rng.random() < 0.8 else rng.randint(1, 900) for _ in range(rng.randint(1, 5))), reverse=True)
            attempts += [[position, rng.choices(puzzle_history.RESULTS, [6, 3, 1])[0], seconds, rng.randint(900, 90_000)] for seconds in ago]
        with conn:
            puzzle_history.add_attempts(conn, [(p, r, NOW.timestamp() - ago, ms) for p, r, ago, ms in attempts])

        def tidy(value):
            """Times that don't depend on the time zone: wall clock, or seconds from now."""
            if isinstance(value, list):
                return [tidy(item) for item in value]
            if not isinstance(value, dict):
                return value
            return {key: wall(item) if key in ("end_time", "last_played") else item - NOW.timestamp() if key == "due_at" and item is not None
                    # A count of one game comes out of the Counter as False or True.
                    else int(item) if key in ("winning", "converted") else tidy(item) for key, item in value.items()}

        queries = []
        for number, params in enumerate(FILTERS):
            filters = find(params)
            lists = {status: 6 for status in ("due", "failed", "solved", "all")} if number < 3 else {"due": 2}
            queries.append({
                "filters": params, "insights": coaching.insights(conn, filters),
                "trends": {gap: trends.trends(conn, filters, gap) for gap in ((20, 5, 300) if number < 2 else (20,))},
                "puzzles": [{"status": status, "limit": limit, "found": coaching.puzzles(conn, filters, limit, status)} for status, limit in lists.items()],
            })
        for puzzle in everything:
            row = conn.execute("SELECT b.best_move_uci, e.move_uci FROM engine_runs r JOIN evaluations e ON e.run_id = r.id AND e.ply = ? "
                               "JOIN evaluations b ON b.run_id = r.id AND b.ply = e.ply - 1 WHERE r.game_id = ? ORDER BY r.depth DESC",
                               (puzzle["ply"], puzzle["game_id"])).fetchone()
            puzzle["best"], puzzle["was"] = row
        data = {"now": wall(NOW), "pgns": {name: pgn for name, pgn in PGNS.items() if name.startswith("random")}, "games": games,
                "analyses": analyses, "attempts": attempts, "queries": tidy(queries), "answers": make_answers(rng, conn, everything)}
    path = WEB / "test" / "coaching.json"
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8", newline="\n")
    print(f"{path}: {len(games)} games, {len(analyses)} analyses, {len(everything)} puzzles, {len(data['answers'])} answers, {path.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()

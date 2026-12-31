"""Offline tests for filters, saved filters, queued analysis, insights and puzzles.

    python -m unittest test_coaching
"""

import json
import sqlite3
import tempfile
import time
import unittest
from contextlib import closing
from datetime import date, datetime
from pathlib import Path

import chess

import chess_archive as archive
import coaching
import move_quality as quality
import position_index
import test_ui_app as web  # as a module, or its tests would run here again
import ui_app
from chess_archive import Filters
from move_quality import Score

# A UCI engine that looks one move ahead: it mates, or else grabs the most
# material. It takes its time while a file called "slow" lies next to it.
GREEDY_ENGINE = """
import os, sys, time
import chess
VALUES = {chess.PAWN: 100, chess.KNIGHT: 300, chess.BISHOP: 300, chess.ROOK: 500, chess.QUEEN: 900}
SLOW = os.path.join(os.path.dirname(os.path.abspath(sys.argv[0])), "slow")

def value(board, move):
    side = board.turn
    board.push(move)
    mate = board.is_checkmate()
    total = sum(v * (len(board.pieces(p, side)) - len(board.pieces(p, not side))) for p, v in VALUES.items())
    board.pop()
    return (mate, total)

board = chess.Board()
while True:
    words = input().split()
    if words[0] == "uci":
        print("id name GreedyFish\\noption name UCI_Chess960 type check default false\\nuciok", flush=True)
    elif words[0] == "isready":
        print("readyok", flush=True)
    elif words[0] == "position":
        moves = words.index("moves") if "moves" in words else len(words)
        board = chess.Board() if words[1] == "startpos" else chess.Board(" ".join(words[2:moves]))
        for move in words[moves + 1:]:
            board.push_uci(move)
    elif words[0] == "go":
        if os.path.exists(SLOW):
            time.sleep(0.1)
        depth = words[words.index("depth") + 1]
        best = max(board.legal_moves, key=lambda move: value(board, move))
        mate, total = value(board, best)
        score = "mate 1" if mate else f"cp {total}"
        print(f"info depth {depth} score {score} pv {best.uci()}\\nbestmove {best.uci()}", flush=True)
    elif words[0] == "quit":
        break
"""

MISSED_MATE = "1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Nc3 Nxh5"           # 4. Qxf7# was there
MISSED_QUEEN = "1. e4 e5 2. Nf3 a6 3. d4 Qg5 4. Nc3 Qxg2"           # 4. Nxg5 and 4. Bxg5 both won a queen


class QualityTest(unittest.TestCase):
    def test_severity_follows_winning_chances_for_either_side(self):
        for before, after, white, severity in (
            (0, -30, True, None), (0, -60, True, "inaccuracy"), (0, -120, True, "mistake"),
            (0, -200, True, "blunder"), (0, 200, False, "blunder"),
            (900, 700, True, None),  # still winning just as easily
            (0, 200, True, None), (0, -200, False, None),  # got better
        ):
            with self.subTest(before=before, after=after, white=white):
                self.assertEqual(quality.grade_move(Score(before), Score(after), white).severity, severity)

    def test_centipawn_loss(self):
        self.assertEqual(quality.grade_move(Score(50), Score(-40), True).cpl, 90)
        self.assertEqual(quality.grade_move(Score(50), Score(140), False).cpl, 90)
        self.assertEqual(quality.grade_move(Score(50), Score(90), True).cpl, 0)
        self.assertEqual(quality.grade_move(Score(5000), Score(900), True).cpl, 100)  # capped at +10
        self.assertEqual(quality.grade_move(Score(50), Score(-400), True, was_best=True), quality.Grade())

    def test_missed_mates_and_wins(self):
        grade = quality.grade_move(Score(None, 3), Score(800), True)
        self.assertEqual((grade.missed, grade.severity, grade.cpl), ("missed_mate", None, 200))
        self.assertEqual(quality.grade_move(Score(None, -2), Score(-10), False).tags(), ["blunder", "missed_mate"])
        self.assertEqual(quality.grade_move(Score(400), Score(50), True).missed, "missed_win")
        self.assertIsNone(quality.grade_move(Score(400), Score(250), True).missed)
        self.assertIsNone(quality.grade_move(Score(None, 3), Score(None, 5), True).missed)  # slower, but still mate
        self.assertIsNone(quality.grade_move(Score(None, -3), Score(None, -1), True).missed)  # was being mated
        checkmate = Score(quality.CHECKMATE_CP, 0)
        self.assertEqual(quality.grade_move(Score(None, 1), checkmate, True), quality.Grade())

    def test_phases_never_go_back(self):
        fens = [chess.STARTING_FEN,
                "r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 0 7",  # all pieces, developed
                "4k3/pppp4/8/8/8/8/PPPP4/R3K2R w - - 0 30", chess.STARTING_FEN]
        self.assertEqual(quality.phases([chess.Board(fen) for fen in fens]),
                         ["opening", "opening", "endgame", "endgame"])
        late = chess.Board(chess.STARTING_FEN.replace("0 1", "0 13"))
        self.assertEqual(quality.phases([late]), ["middlegame"])


class DatabaseTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "archive.db"
        self.conn = archive.connect(self.path)
        self.addCleanup(lambda: self.conn.close())
        self.count = 0

    def add(self, when=None, clocks=(), **values):
        """Insert a game and return its id: 1, 2, 3..."""
        self.count += 1
        when = when or datetime(2025, 1, 1, 12)
        row = {"uuid": str(self.count), "url": f"https://www.chess.com/game/live/{self.count}", "month": "2025-01",
               "record_hash": "x", "end_time": when.timestamp(), "sort_time": when.timestamp(),
               "time_class": "blitz", "time_control": "180", "rules": "chess", "white": "Tester", "white_rating": 1500,
               "black": "Rival", "black_rating": 1500, "color": "white", "result": "win", "result_detail": "resigned",
               "eco": "C20", "opening": "Kings Pawn", "has_clk": 1, "own_moves": len(clocks), "low_clock_moves": 0,
               "own_clocks": json.dumps(clocks), "pgn": f"1. e4 e5 2. Nf3 {self.count}", **values}
        with self.conn:
            return self.conn.execute(f"INSERT INTO games ({', '.join(row)}) VALUES ({', '.join('?' * len(row))})",
                                     list(row.values())).lastrowid

    def find(self, **filters):
        return sorted(g["id"] for g in archive.search(self.conn, Filters(**filters), 100, 0)["games"])

    def evaluate(self, game_id, *moves, depth=10):
        """Store an analysis made of (mover, phase, cpl, severity, missed) rows."""
        rows = [{"ply": 0, "phase": "opening", "eval_cp": 0}]
        rows += [{"ply": ply, "mover": mover, "phase": phase, "eval_cp": 0, "cpl": cpl, "win_drop": 0,
                  "severity": severity, "missed": missed}
                 for ply, (mover, phase, cpl, severity, missed) in enumerate(moves, 1)]
        pgn = self.conn.execute("SELECT pgn FROM games WHERE id = ?", (game_id,)).fetchone()["pgn"]
        self.assertTrue(archive.save_analysis(self.conn, game_id, pgn, "Fish", depth, 0, rows))


class FilterTest(DatabaseTest):
    def test_dates_include_both_days(self):
        self.add(datetime(2025, 3, 1, 0, 0))
        self.add(datetime(2025, 3, 31, 23, 59))
        self.add(datetime(2025, 4, 1, 0, 0))
        self.assertEqual(self.find(start_date=date(2025, 3, 1), end_date=date(2025, 3, 31)), [1, 2])
        self.assertEqual(self.find(start_date=date(2025, 3, 2)), [2, 3])
        self.assertEqual(self.find(end_date=date(2025, 3, 1)), [1])

    def test_periods_count_back_in_calendar_months(self):
        now = datetime(2024, 3, 31, 15, 30)
        for period, expected in {"10d": datetime(2024, 3, 21, 15, 30), "1m": datetime(2024, 2, 29, 15, 30),
                                 "3m": datetime(2023, 12, 31, 15, 30), "1y": datetime(2023, 3, 31, 15, 30),
                                 "9999y": datetime(1, 1, 31, 15, 30)}.items():
            with self.subTest(period):
                self.assertEqual(archive.period_start(period, now), expected)
        today = datetime.now()
        self.add(today)
        self.add(archive.period_start("40d", today))
        self.assertEqual(self.find(last_period="30d"), [1])
        self.assertEqual(self.find(last_period="2m"), [1, 2])

    def test_last_games_counts_only_games_that_match_everything_else(self):
        for day in range(1, 7):
            self.add(datetime(2025, 1, day), result="win" if day % 2 else "loss")
        self.assertEqual(self.find(last_games=2), [5, 6])
        self.assertEqual(self.find(last_games=2, result="win"), [3, 5])
        self.assertEqual(self.find(last_games=50, result="loss"), [2, 4, 6])

    def test_custom_clock(self):
        self.add(clocks=[100, 30, 20.5, 10])
        self.add(clocks=[100, 30, 30.1])
        self.add(clocks=[5, 5, 5, 5], time_class="daily")
        self.assertEqual(self.find(), [1, 2, 3])
        self.assertEqual(self.find(clock_moves=3, clock_seconds=30), [1])
        self.assertEqual(self.find(clock_moves=1, clock_seconds=30), [1, 2])
        self.assertEqual(self.find(clock_moves=2), [1, 2])      # 60 seconds unless told otherwise
        self.assertEqual(self.find(clock_seconds=10), [1])      # at least one move
        self.assertEqual(self.find(clock_seconds=0), [])

    def test_ratings_are_the_opponents_for_either_color(self):
        self.add(white_rating=1500, black_rating=1650)
        self.add(white_rating=1400, black_rating=1500, color="black")
        self.add(white_rating=None)
        self.add(white_rating=1500, black_rating=None)
        self.assertEqual(self.find(opp_rating_min=1600), [1])
        self.assertEqual(self.find(opp_rating_max=1400), [2])
        self.assertEqual(self.find(rating_diff_min=100), [1])
        self.assertEqual(self.find(rating_diff_max=-100), [2])
        self.assertEqual(self.find(rating_diff_min=-100, rating_diff_max=150), [1, 2])

    def test_length_termination_and_position_criteria(self):
        self.add(move_count=20, result_detail="checkmated")
        self.add(move_count=40, result_detail="timeout")
        self.add(move_count=60, result_detail="stalemate", result="draw")
        with self.conn:
            self.conn.executemany(
                "INSERT INTO positions VALUES (?, ?, '', 0, 0, 0, ?, ?)",
                [(1, 0, 32, "none"), (2, 0, 9, "R+P"), (2, 1, 8, "R+P"), (3, 0, 8, "none"), (3, 1, 5, "K+P")])
        self.assertEqual(self.find(moves_min=20, moves_max=40), [1, 2])
        self.assertEqual(self.find(termination="checkmate"), [1])
        self.assertEqual(self.find(termination="timeout"), [2])
        self.assertEqual(self.find(termination="draw"), [3])
        self.assertEqual(self.find(termination="resignation"), [])
        self.assertEqual(self.find(endgame="R+P"), [2])
        self.assertEqual(self.find(pieces_max=8), [2, 3])
        self.assertEqual(self.find(pieces_max=8, endgame="K+P", moves_min=50, last_games=1), [3])


class UpgradeTest(DatabaseTest):
    def downgrade(self, *evaluated):
        """Turn the database into one made by version 2, with these (game_id, evals)."""
        self.conn.executescript("""
            DROP TABLE evaluations; DROP TABLE engine_runs; DROP TABLE saved_filters;
            ALTER TABLE games DROP COLUMN own_clocks; ALTER TABLE games DROP COLUMN move_count;
            CREATE TABLE analyses (game_id INTEGER PRIMARY KEY, engine TEXT, depth INTEGER, created_at TEXT, evals TEXT);
            PRAGMA user_version = 2;""")
        with self.conn:
            for game_id, evals in evaluated:
                self.conn.execute("INSERT INTO analyses VALUES (?, 'OldFish', 14, '2025', ?)",
                                  (game_id, json.dumps(evals)))
        self.conn.close()
        self.conn = archive.connect(self.path)

    def test_a_version_2_database_keeps_its_analyses_and_gets_the_new_columns(self):
        clocks = "1. e4 {[%clk 0:00:50]} 1... e5 {[%clk 0:00:40]} 2. Ke2 {[%clk 0:00:30]}"
        first = self.add(pgn=f'[Event "x"]\n\n{clocks} *', color="black")
        daily = self.add(pgn=f'[Event "x"]\n\n{clocks} *', time_class="daily")
        broken = self.add(pgn='[Event "x"]\n\n1. e4 *')
        self.downgrade((first, [{"text": "+0.30", "white_pct": 53, "best": "e4"},
                                {"text": "+0.30", "white_pct": 53, "best": "e5"},
                                {"text": "+0.40", "white_pct": 54, "best": "Nf3"},
                                {"text": "#-4", "white_pct": 0, "best": "Nf6"}]),
                       (broken, [{"text": "+0.30", "white_pct": 53, "best": "e4"}]))  # one position short

        rows = {r["id"]: (r["own_clocks"], r["move_count"]) for r in self.conn.execute("SELECT * FROM games")}
        self.assertEqual(rows, {first: ("[40.0]", 2), daily: ("[]", 2), broken: ("[]", 1)})
        analysis = archive.get_analysis(self.conn, first)
        self.assertEqual((analysis["engine"], analysis["depth"], analysis["created_at"]), ("OldFish", 14, "2025"))
        self.assertEqual([e["text"] for e in analysis["evals"]], ["+0.30", "+0.30", "+0.40", "#-4"])
        self.assertEqual([e["best_move_uci"] for e in analysis["evals"]], ["e2e4", "e7e5", "g1f3", "g8f6"])
        self.assertEqual(analysis["evals"][3]["tags"], ["blunder"])
        self.assertIsNone(archive.get_analysis(self.conn, broken))
        self.assertEqual([f["name"] for f in archive.list_saved_filters(self.conn)], ["Scramble wins"])

    def test_a_deleted_scramble_filter_stays_deleted(self):
        self.assertTrue(archive.delete_filter(self.conn, "scramble wins"))
        self.conn.close()
        self.conn = archive.connect(self.path)
        self.assertEqual(archive.list_saved_filters(self.conn), [])

    def test_a_failed_upgrade_changes_nothing(self):
        game_id = self.add()
        self.downgrade()
        self.conn.executescript("DROP TABLE saved_filters; CREATE VIEW saved_filters AS SELECT 1; PRAGMA user_version = 2;")
        self.conn.close()
        with self.assertRaises(sqlite3.Error):
            archive.connect(self.path)
        with closing(sqlite3.connect(self.path)) as raw:
            self.assertEqual(raw.execute("PRAGMA user_version").fetchone()[0], 2)
            self.assertEqual(raw.execute("SELECT id FROM games").fetchall(), [(game_id,)])
        self.conn = sqlite3.connect(self.path)


class RunTest(DatabaseTest):
    def test_runs_are_kept_per_depth_and_dropped_with_an_outdated_pgn(self):
        game_id = self.add()
        self.evaluate(game_id, ("white", "opening", 10, None, None), depth=10)
        self.evaluate(game_id, ("white", "opening", 20, None, None), depth=18)
        self.evaluate(game_id, ("white", "opening", 30, None, None), depth=14)
        self.evaluate(game_id, ("white", "opening", 40, None, None), depth=14)  # replaces the one before
        analysis = archive.get_analysis(self.conn, game_id)
        self.assertEqual((analysis["depth"], analysis["depths"], analysis["evals"][1]["cpl"]), (18, [10, 14, 18], 20))
        self.assertEqual(self.conn.execute("SELECT count(*) FROM evaluations").fetchone()[0], 6)
        # A result for a PGN that a sync has replaced meanwhile isn't stored.
        self.assertFalse(archive.save_analysis(self.conn, game_id, "old pgn", "Fish", 20, 0, []))


class InsightsTest(DatabaseTest):
    def opening(self, eco, color, results, **values):
        return [self.add(eco=eco, opening=eco, color=color, result={"w": "win", "d": "draw", "l": "loss"}[r], **values)
                for r in results]

    def verdicts(self, **filters):
        data = coaching.insights(self.conn, Filters(**filters))
        return {(o["eco"], o["color"]): o["verdict"] for o in data["openings"]}

    def test_openings_by_eco_and_color(self):
        self.opening("B01", "white", "wwwdl")
        self.opening("B01", "black", "wllll")
        self.opening("C20", "white", "llll")   # too few games to judge
        self.opening("D00", "white", "wwwll", time_class="rapid")
        data = coaching.insights(self.conn, Filters())
        first = data["openings"][0]
        self.assertEqual((first["eco"], first["games"], first["win"], first["draw"], first["loss"], first["score"]),
                         ("B01", 5, 20.0, 0.0, 80.0, 20.0))  # black sorts first
        self.assertEqual(self.verdicts(), {("B01", "white"): "play", ("B01", "black"): "avoid",
                                           ("C20", "white"): None, ("D00", "white"): "play"})
        self.assertEqual(self.verdicts(time_class="rapid"), {("D00", "white"): "play"})
        # Win rates mean nothing among losses only.
        self.assertEqual(set(self.verdicts(result="loss").values()), {None})

    def test_high_opening_cpl_outweighs_a_good_score(self):
        for game_id in self.opening("B01", "white", "wwwww")[:3]:
            self.evaluate(game_id, ("white", "opening", 90, None, None), ("black", "opening", 500, "blunder", None),
                          ("white", "middlegame", 0, None, None))
        for game_id in self.opening("C20", "white", "wwwww")[:3]:
            self.evaluate(game_id, ("white", "opening", 10, None, None))
        data = coaching.insights(self.conn, Filters())
        by_eco = {o["eco"]: o for o in data["openings"]}
        self.assertEqual((by_eco["B01"]["opening_cpl"], by_eco["B01"]["cpl"], by_eco["B01"]["verdict"]),
                         (90.0, 45.0, "avoid"))
        self.assertIn("opening CPL 90", by_eco["B01"]["reasons"][0])
        self.assertEqual(by_eco["C20"]["verdict"], "play")
        self.assertEqual((data["summary"]["games"], data["summary"]["analyzed"]), (10, 6))

    def test_mistakes_by_phase_count_only_own_moves_of_the_deepest_run(self):
        game_id = self.add(color="black")
        self.evaluate(game_id, ("black", "opening", 999, "blunder", None), depth=8)
        self.evaluate(game_id, *[("black", "opening", 10, None, None)] * 40,
                      *[("black", "middlegame", 100, "mistake", None)] * 10,
                      *[("black", "middlegame", 300, "blunder", "missed_win")] * 10,
                      *[("black", "middlegame", 0, None, None)] * 20,
                      *[("white", "endgame", 500, "blunder", "missed_mate")] * 5, depth=12)
        data = coaching.insights(self.conn, Filters())
        opening, middle, end = data["phases"]
        self.assertEqual((opening["moves"], opening["cpl"], opening["blunders"]), (40, 10.0, 0))
        self.assertEqual((middle["moves"], middle["mistake_rate"], middle["blunder_rate"], middle["missed_wins"]),
                         (40, 25.0, 25.0, 10))
        self.assertEqual((end["moves"], end["cpl"], end["missed_mates"]), (0, None, 0))
        self.assertIn("weakest phase is the middlegame", data["focus"][0])

    def test_endgame_conversion_uses_the_engine_or_else_material(self):
        def endgame(material, **values):
            game_id = self.add(**values)
            with self.conn:
                self.conn.executemany("INSERT INTO positions VALUES (?, ?, '', 0, 0, ?, 8, ?)",
                                      [(game_id, 0, 0, "none"), (game_id, 1, material, "R+P"), (game_id, 2, 9, "R+P")])
            return game_id

        endgame(3, result="win")
        endgame(3, result="draw")
        endgame(-3, result="win", color="black")
        endgame(0, result="win")                   # level, so nothing to convert
        analyzed = endgame(3, result="loss")       # ahead in material, but level for the engine
        self.evaluate(analyzed, ("white", "endgame", 0, None, None))
        rook = next(e for e in coaching.insights(self.conn, Filters())["endgames"] if e["endgame"] == "R+P")
        self.assertEqual((rook["games"], rook["winning"], rook["converted"], rook["conversion"]), (5, 3, 2, 66.7))

    def test_nothing_to_report(self):
        data = coaching.insights(self.conn, Filters())
        self.assertEqual((data["summary"]["games"], data["summary"]["score"], data["openings"], data["focus"]),
                         (0, None, [], []))


class CoachingWebTest(web.WebTest):
    # Only the server and helpers are wanted from WebTest, not its tests.
    for _name in [name for name in dir(web.WebTest) if name.startswith("test_")]:
        locals()[_name] = None

    def setUp(self):
        super().setUp()
        (self.dir / "greedy.py").write_text(GREEDY_ENGINE)
        self.slow = self.dir / "slow"
        ui_app.config.stockfish = [web.sys.executable, str(self.dir / "greedy.py")]
        ui_app.config.depth = 8

    P = "/api/profiles/Tester"

    def load(self, *records):
        self.api.months = {"2024/01": list(records)}
        self.create()
        self.assertEqual(self.sync()["state"], "done")

    def batch(self, status=202, **body):
        return self.call("POST", f"{self.P}/analysis-batch", status, json=body).json()

    def finished_batch(self):
        return self.wait(f"{self.P}/analysis-batch", lambda s: s["batch"]["state"] != "running")["batch"]

    def analysis(self, n):
        return self.call("GET", f"{self.P}/games/{self.game_id(n)}/analysis").json()["analysis"]

    def test_filters_in_the_query_string(self):
        day = 86400
        self.load(web.record(1, 1704100000, web.shuffle_moves(25)),
                  web.record(2, 1704100000 + day, web.shuffle_moves(10)),
                  web.record(3, 1704100000 + 2 * day, web.shuffle_moves(25), time_class="daily"),
                  web.record(4, 1704100000 + 3 * day, "1. e4 e5", "0-1"))
        self.assertEqual(self.ids("clock_moves=10&clock_seconds=30.5"), [1, 2])
        self.assertEqual(self.ids("clock_moves=11&clock_seconds=30.5"), [1])
        self.assertEqual(self.ids("clock_moves=11&clock_seconds=30"), [])
        self.assertEqual(self.ids("last_games=2"), [3, 4])
        self.assertEqual(self.ids("last_games=2&result=win"), [2, 3])
        self.assertEqual(self.ids("moves_min=50"), [1, 2, 3])
        self.assertEqual(self.ids("termination=timeout"), [4])
        start = datetime.fromtimestamp(1704100000 + day).date()
        self.assertEqual(self.ids(f"start_date={start}&end_date={start}"), [2])
        self.assertEqual(self.ids("last_period=1d"), [])
        pgn = self.call("GET", f"{self.P}/games.pgn?last_games=1").text
        self.assertIn("Game 4", pgn)
        self.assertNotIn("Game 3", pgn)
        for bad in ("last_games=0", "last_period=5w", "start_date=tomorrow", "clock_moves=x", "clock_seconds=nan",
                    "termination=boredom", "endgame=Q", "pieces_max=99"):
            with self.subTest(bad):
                self.assertIn(bad.split("=")[0], self.call("GET", f"{self.P}/games?{bad}", 422).json()["detail"])

    def test_saved_filters(self):
        self.create()
        self.create("Other")
        url = f"{self.P}/saved-filters"
        scramble = {"name": "Scramble wins", "params": {"clock_moves": 20, "clock_seconds": 60, "result": "win"}}
        self.assertEqual(self.call("GET", url).json(), [scramble])
        params = {"last_games": "50", "start_date": "2025-01-01", "termination": "checkmate"}  # as the page sends them
        saved = self.call("PUT", url, json={"name": "  Mates ", "params": params}).json()
        mates = {"name": "Mates", "params": {**params, "last_games": 50}}
        self.assertEqual(saved, [mates, scramble])
        renamed = self.call("PUT", url, json={"name": "MATES", "params": {"color": "white"}}).json()
        self.assertEqual(renamed[0], {"name": "MATES", "params": {"color": "white"}})
        self.assertEqual(len(renamed), 2)
        self.assertEqual(self.call("GET", "/api/profiles/Other/saved-filters").json(), [scramble])

        self.call("PUT", url, 422, json={"name": " ", "params": {}})
        self.call("PUT", url, 422, json={"name": "x", "params": {"last_period": "soon"}})
        self.call("PUT", url, 400, json={"name": "x", "params": {"position": "nonsense"}})
        self.assertEqual(self.call("DELETE", url, params={"name": "Scramble wins"}).json(), renamed[:1])
        self.call("DELETE", url, 404, params={"name": "Scramble wins"})

    def test_a_deeper_analysis_replaces_a_shallower_one_but_not_the_other_way_round(self):
        self.load(web.record(1, 1704100000, MISSED_MATE))
        url = f"{self.P}/games/{self.game_id(1)}/analysis"

        def analyze(query=""):
            answer = self.call("POST", url + query, 202).json()
            if answer["job"]:
                self.wait(url, lambda s: s["job"]["state"] == "done")
            return answer["job"] is not None

        self.assertTrue(analyze())
        self.assertFalse(analyze())
        self.assertFalse(analyze("?depth=8"))
        self.assertTrue(analyze("?depth=12"))
        self.assertEqual((self.analysis(1)["depth"], self.analysis(1)["depths"]), (12, [8, 12]))
        self.assertFalse(analyze("?depth=10"))
        for depth in (5, 31):
            self.call("POST", f"{url}?depth={depth}", 422)

    def test_every_ply_is_scored_and_graded(self):
        self.load(web.record(1, 1704100000, MISSED_MATE))
        self.batch(max_games=1, depth=8)
        self.assertEqual(self.finished_batch()["done"], 1)
        evals = self.analysis(1)["evals"]
        self.assertEqual(len(evals), 9)
        mate, missed = evals[6], evals[7]
        self.assertEqual((mate["mate_in"], mate["eval_cp"], mate["best"], mate["best_move_uci"], mate["text"]),
                         (1, None, "Qxf7#", "h5f7", "#1"))
        self.assertEqual(missed["tags"], ["blunder", "missed_mate"])
        self.assertEqual((missed["eval_cp"], missed["cpl"], missed["phase"]), (-900, 1900, "opening"))
        self.assertEqual((evals[8]["cpl"], evals[8]["tags"]), (0, []))  # 4...Nxh5 was the engine's move

    def test_batch_takes_the_newest_matching_games_not_analyzed_yet(self):
        self.load(*[web.record(n, 1704100000 + n, MISSED_MATE, "0-1" if n < 5 else "1-0") for n in range(1, 6)],
                  web.record(6, 1704100006, rules="bughouse", tags='[Variant "Bughouse"]'))
        self.batch(filters={"result": "loss"}, max_games=2, depth=8)
        batch = self.finished_batch()
        self.assertEqual((batch["state"], batch["total"], batch["done"], batch["already_analyzed"]), ("done", 2, 2, 0))
        self.assertEqual([bool(self.analysis(n)) for n in range(1, 6)], [False, False, True, True, False])

        self.batch(filters={"result": "loss"}, max_games=10, depth=8)
        batch = self.finished_batch()
        self.assertEqual((batch["done"], batch["already_analyzed"]), (2, 2))
        self.batch(filters={"result": "loss"}, max_games=1, depth=10)  # deeper: starts over with the newest
        self.assertEqual(self.finished_batch()["already_analyzed"], 0)
        self.assertEqual([self.analysis(n)["depth"] for n in range(1, 5)], [8, 8, 8, 10])
        self.batch(filters={"last_games": 1}, max_games=5, depth=8)    # only the bughouse game: nothing to do
        self.assertEqual((self.finished_batch()["state"], self.finished_batch()["total"]), ("done", 0))
        for body in ({"max_games": 0, "depth": 8}, {"max_games": 501, "depth": 8}, {"depth": 40}, {"depth": 3}, {},
                     {"depth": 8, "filters": {"last_period": "x"}}):
            with self.subTest(body):
                self.assertIsInstance(self.batch(422, **body)["detail"], str)

    def test_batch_can_be_cancelled_and_a_selected_game_goes_first(self):
        self.load(*[web.record(n, 1704100000 + n, MISSED_MATE) for n in range(1, 6)])
        self.slow.touch()
        self.batch(max_games=4, depth=8)
        progress = self.wait(f"{self.P}/analysis-batch", lambda s: s["batch"]["current"])["batch"]
        self.assertEqual((progress["total"], progress["current"]["game"]), (4, "Tester – Rival"))
        self.batch(409, max_games=4, depth=8)
        picked = f"{self.P}/games/{self.game_id(1)}/analysis"
        self.call("POST", picked, 202)
        self.wait(picked, lambda s: s["analysis"])
        self.assertIsNone(self.analysis(2))  # queued before it, but only as part of the batch

        cancelled = self.call("DELETE", f"{self.P}/analysis-batch").json()["batch"]
        self.assertEqual(cancelled["state"], "cancelled")
        self.wait(f"{self.P}/analysis-batch", lambda s: ui_app.analyses.current is None)
        time.sleep(0.3)
        done = sum(self.analysis(n) is not None for n in range(1, 6))
        self.assertLess(done, 5)
        self.slow.unlink()
        self.batch(max_games=10, depth=8)  # and the queue still works
        self.assertEqual(self.finished_batch()["done"], 5 - done)

    def test_batch_stops_when_the_engine_does_not_start(self):
        self.load(*[web.record(n, 1704100000 + n, MISSED_MATE) for n in range(1, 4)])
        works, ui_app.config.stockfish = ui_app.config.stockfish, [str(self.dir / "missing.exe")]
        self.batch(max_games=3, depth=8)
        batch = self.finished_batch()
        self.assertEqual((batch["state"], batch["failed"]), ("failed", 1))
        self.assertTrue(batch["error"])
        ui_app.config.stockfish = works
        self.batch(max_games=3, depth=8)
        self.assertEqual(self.finished_batch()["done"], 3)

    def puzzles(self, query=""):
        return self.call("GET", f"{self.P}/puzzles?{query}").json()["puzzles"]

    def guess(self, puzzle, move, status=200):
        body = {"game_id": puzzle["game_id"], "ply": puzzle["ply"], "move": move}
        return self.call("POST", f"{self.P}/puzzles/check", status, json=body).json()

    def test_puzzles_are_own_mistakes_ranked_without_repeats_or_answers(self):
        year = 365 * 86400
        self.load(web.record(1, 1704100000 - year, MISSED_QUEEN), web.record(2, 1704100000, MISSED_MATE),
                  web.record(3, 1704100000 - year, MISSED_MATE),                   # the same position again
                  web.record(4, 1704100000, "1. f3 e5 2. g4 Nc6 3. a3 Qh4#", "0-1"),
                  web.record(5, 1704100000, MISSED_MATE, white="Rival", black="Tester"))
        self.assertEqual(self.puzzles(), [])
        self.batch(max_games=10, depth=8)
        self.assertEqual(self.finished_batch()["done"], 5)
        found = [(p["url"][-1], p["ply"], p["played"]) for p in self.puzzles()]
        self.assertEqual(found.index(("2", 7, "Nc3")), 0)
        self.assertGreater(found.index(("1", 7, "Nc3")), found.index(("5", 6, "Nf6")))  # as bad, but a year older
        self.assertNotIn("3", [n for n, _, _ in found])
        self.assertIn(("5", 6, "Nf6"), found)            # as Black: allowed the mate
        self.assertNotIn(("5", 7, "Nc3"), found)         # the opponent's miss
        self.assertEqual([p["url"][-1] for p in self.puzzles("color=black")], ["5"])
        self.assertEqual(len(self.puzzles("limit=1")), 1)

        puzzle = self.puzzles()[0]
        self.assertEqual(puzzle["fens"][-1].split()[1], "w")
        self.assertEqual([m["san"] for m in puzzle["moves"]], ["Nf6"])
        for secret in ("h5f7", "Qxf7", "missed"):
            self.assertNotIn(secret, json.dumps(puzzle))

    def test_guessing(self):
        self.load(web.record(1, 1704100000, MISSED_MATE), web.record(2, 1704100001, MISSED_QUEEN))
        self.batch(max_games=2, depth=8)
        self.finished_batch()
        fourth_moves = {p["url"][-1]: p for p in self.puzzles() if p["ply"] == 7}
        mate, queen = fourth_moves["1"], fourth_moves["2"]

        self.assertEqual(self.guess(mate, "h5f7")["verdict"], "best")
        played = self.guess(mate, "b1c3")
        self.assertEqual((played["verdict"], played["correct"], played["cpl"]), ("played", False, 1900))
        self.assertNotIn("best", played)
        wrong = self.guess(mate, "h5e5")
        self.assertEqual((wrong["verdict"], wrong["misses_mate"]), ("wrong", True))
        self.assertNotIn("best", wrong)
        shown = self.guess(mate, None)
        self.assertEqual((shown["verdict"], shown["correct"], shown["best"]), ("shown", False, "Qxf7#"))

        # Two ways to win the queen: one is the engine's, the other is good enough.
        answers = {self.guess(queen, move)["verdict"]: move for move in ("f3g5", "c1g5")}
        self.assertEqual(set(answers), {"best", "good"})
        self.assertTrue(self.guess(queen, answers["good"])["correct"])
        self.assertEqual(self.guess(queen, "d4e5")["verdict"], "wrong")
        self.assertIn("legal", self.guess(queen, "a1a8", 400)["detail"])
        self.assertIn("legal", self.guess(queen, "zz", 400)["detail"])
        self.guess({**queen, "ply": 99}, "e2e4", 404)
        with web.mock.patch.object(ui_app, "find_stockfish", lambda: None):
            self.assertEqual(self.guess(queen, "d4e5")["verdict"], "unknown")
            self.assertEqual(self.guess(queen, answers["best"])["verdict"], "best")

    def test_insights_follow_the_filters(self):
        self.load(web.record(1, 1704100000, MISSED_MATE), web.record(2, 1704100001, MISSED_QUEEN, "0-1"))
        self.batch(max_games=2, depth=8)
        self.finished_batch()
        everything = self.call("GET", f"{self.P}/insights").json()
        self.assertEqual((everything["summary"]["games"], everything["summary"]["analyzed"]), (2, 2))
        self.assertEqual(everything["phases"][0]["missed_mates"], 1)
        newest = self.call("GET", f"{self.P}/insights?last_games=1").json()
        self.assertEqual((newest["summary"]["games"], newest["phases"][0]["missed_mates"]), (1, 0))
        self.assertFalse(self.call("GET", f"{self.P}/insights?result=loss").json()["judged_by_score"])


if __name__ == "__main__":
    unittest.main()

"""Offline tests for puzzle history, trends, Lichess imports and backups.

    python -m unittest test_trends_import
"""

import json
import threading
import types
import unittest
from collections import Counter
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock
from urllib.parse import parse_qs, urlsplit

import chess_archive as archive
import lichess_import as lichess
import puzzle_history as history
import test_coaching as coach  # as modules, or their tests would run here again
import test_ui_app as web
import trends
from chess_archive import Filters

DAY = 86400


# --- Lichess games as the API sends them -----------------------------------

def lichess_game(game_id, white="Tester", black="Rival", moves="1. e4 { [%clk 0:03:00] } 1... e5 { [%clk 0:03:00] } "
                 "2. Nf3 { [%clk 0:02:50] } 2... Nc6 { [%clk 0:02:40] }", result="1-0", termination="Normal",
                 start=datetime(2024, 1, 2, 12, tzinfo=timezone.utc), seconds=60, speed="blitz", status="resign",
                 headers="", control="180+0", variant="Standard"):
    pgn = (f'[Event "rated {speed} game"]\n[Site "https://lichess.org/game/{game_id}"]\n[White "{white}"]\n'
           f'[Black "{black}"]\n[Result "{result}"]\n[GameId "{game_id}"]\n[UTCDate "{start:%Y.%m.%d}"]\n'
           f'[UTCTime "{start:%H:%M:%S}"]\n[WhiteElo "1500"]\n[BlackElo "1600"]\n[WhiteRatingDiff "+7"]\n'
           f'[BlackRatingDiff "-6"]\n[Variant "{variant}"]\n[TimeControl "{control}"]\n[ECO "C44"]\n'
           f'[Opening "King\'s Knight Opening: Normal Variation"]\n[Termination "{termination}"]\n{headers}\n'
           f'{moves} {result}\n\n\n')
    created = int(start.timestamp() * 1000)
    return {"id": game_id, "rated": True, "variant": "standard", "speed": speed, "status": status,
            "createdAt": created, "lastMoveAt": created + seconds * 1000, "pgn": pgn}


class FakeLichess:
    """Answers like the games export: NDJSON, oldest first, honoring "since"."""

    def __init__(self, test):
        self.games, self.requests, self.statuses, self.cut = [], [], [], False
        api = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                url = urlsplit(self.path)
                query = {k: v[0] for k, v in parse_qs(url.query).items()}
                api.requests.append((url.path, query, dict(self.headers)))
                status = api.statuses.pop(0) if api.statuses else 200
                lines = [json.dumps(g) if isinstance(g, dict) else g for g in api.games
                         if not isinstance(g, dict) or g["createdAt"] >= int(query.get("since", 0))]
                body = "\n".join(lines).encode() + b"\n" if status == 200 else b"{}"
                self.send_response(status)
                self.send_header("Content-Length", str(len(body) + 1000 * api.cut))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True).start()
        test.addCleanup(server.server_close)
        test.addCleanup(server.shutdown)
        for name, value in (("API", f"http://127.0.0.1:{server.server_port}/api/games/user"), ("RATE_LIMIT_PAUSE", 0)):
            patcher = mock.patch.object(lichess, name, value)
            patcher.start()
            test.addCleanup(patcher.stop)


# --- Trends ----------------------------------------------------------------

class SessionTest(unittest.TestCase):
    @staticmethod
    def games(*times):
        """(start, end) in minutes."""
        return [{"start": start * 60, "end": end * 60, "result": "win", "counted": True} for start, end in times]

    def sizes(self, times, gap=20):
        return [len(s) for s in trends.group_sessions(self.games(*times), gap)]

    def test_the_gap_runs_from_the_end_of_a_game_to_the_start_of_the_next(self):
        self.assertEqual(self.sizes([(0, 30), (50, 60), (80.1, 90)]), [2, 1])  # 20 minutes still belongs
        self.assertEqual(self.sizes([(0, 30), (50, 60), (80.1, 90)], gap=21), [3])
        self.assertEqual(self.sizes([(0, 30), (50, 60), (80.1, 90)], gap=5), [1, 1, 1])
        self.assertEqual(self.sizes([]), [])

    def test_order_and_overlapping_games(self):
        self.assertEqual(self.sizes([(100, 110), (0, 5), (10, 15)]), [2, 1])
        # The long game is still going when the short one ends.
        self.assertEqual(self.sizes([(0, 60), (5, 10), (75, 80)]), [3])

    @staticmethod
    def session(results):
        words = {"w": "win", "l": "loss", "d": "draw"}
        return [{"result": words[r.lower()], "counted": r.islower()} for r in results]

    def test_tilt_counts_losses_in_a_row_within_a_session(self):
        none, one, two, more = trends.tilt([self.session("wllldlw"), self.session("lw")])
        self.assertEqual(none, Counter(win=1, loss=3))   # first games, after a win and after the draw
        self.assertEqual(one, Counter(loss=1, win=2))
        self.assertEqual(two, Counter(loss=1))
        self.assertEqual(more, Counter(draw=1))
        self.assertEqual(trends.tilt([self.session("lllllw")])[3], Counter(loss=2, win=1))

    def test_games_left_out_by_the_filter_still_make_a_streak(self):
        none, one, two, _ = trends.tilt([self.session("LLw")])
        self.assertEqual((none, one, two), (Counter(), Counter(), Counter(win=1)))

    def test_fatigue_by_game_number(self):
        self.assertEqual(trends.fatigue([self.session("wwwlllddd"), self.session("lW")]),
                         [Counter(win=3, loss=1), Counter(loss=3), Counter(draw=3)])

    def test_comparisons_admit_chance(self):
        self.assertIsNone(trends.compare("a", Counter(win=19), "b", Counter(loss=500)))
        close = trends.compare("a", Counter(win=11, loss=9), "b", Counter(win=9, loss=11))
        self.assertEqual(close, "You score 55% a, against 45% b. That difference could be chance.")
        self.assertNotIn("chance", trends.compare("a", Counter(win=60, loss=140), "b", Counter(win=110, loss=90)))


class TrendsTest(coach.DatabaseTest):
    def play(self, start, minutes=5, **values):
        return self.add(start + timedelta(minutes=minutes), start_time=start.timestamp(), **values)

    def test_sessions_follow_every_game_but_count_the_filtered_ones(self):
        noon = datetime(2025, 6, 2, 12)  # a Monday
        self.play(noon, result="loss", color="black")
        self.play(noon + timedelta(minutes=10), result="loss", time_class="rapid")
        self.play(noon + timedelta(minutes=30), result="win")
        self.play(noon + timedelta(hours=5), result="loss")
        self.play(noon, result="loss", time_class="daily", minutes=5000)  # in no session

        data = trends.trends(self.conn, Filters())
        self.assertEqual((data["sessions"]["count"], data["sessions"]["longest"], data["daily_games"]), (2, 3, 1))
        self.assertEqual([row["games"] for row in data["tilt"]], [2, 1, 1, 0])
        self.assertEqual((data["overall"]["games"], data["overall"]["score"]), (4, 25.0))
        white = trends.trends(self.conn, Filters(color="white", time_class="blitz"))
        self.assertEqual([row["games"] for row in white["tilt"]], [1, 0, 1, 0])  # the win came after two losses
        self.assertEqual(white["tilt"][2]["win"], 100.0)
        self.assertEqual(trends.trends(self.conn, Filters(), gap_minutes=300)["sessions"]["count"], 1)
        self.assertEqual(trends.trends(self.conn, Filters(), gap_minutes=4)["sessions"]["count"], 4)
        self.assertFalse(trends.trends(self.conn, Filters(result="loss"))["judged_by_score"])

    def test_hours_and_days_are_local_and_go_by_the_start(self):
        self.play(datetime(2025, 6, 1, 23, 58), minutes=10)  # Sunday night into Monday
        self.play(datetime(2025, 6, 4, 8, 0), result="loss")
        data = trends.trends(self.conn, Filters())
        self.assertEqual([r["label"] for r in data["days"] if r["games"]], ["Wednesday", "Sunday"])
        self.assertEqual({r["label"]: r["score"] for r in data["hours"] if r["games"]},
                         {"08:00–12:00": 0.0, "20:00–24:00": 100.0})

    def test_nothing_played(self):
        data = trends.trends(self.conn, Filters())
        self.assertEqual((data["sessions"]["count"], data["sessions"]["average_games"], data["notes"]), (0, None, []))
        self.assertEqual(data["opponents"]["most_played"], [])

    def test_opponents(self):
        day = datetime(2025, 1, 1, 12)
        for number in range(trends.NEW_RATING_GAMES):  # a new rating, still jumping
            self.add(day + timedelta(hours=number), black=f"New{number}", white_rating=1000 + 40 * number)
        rating = 1360
        for number, (name, result, change) in enumerate((
                ("Nemesis", "loss", -8), ("nemesis", "loss", -9), ("Friend", "win", 8), ("Nemesis", "draw", 0),
                ("Friend", "win", 7), ("Friend", "win", 6), ("Friend", "loss", -5), ("Twice", "loss", -30),
                ("Twice", "loss", -30))):
            rating += change
            as_black = number % 2
            self.add(day + timedelta(days=1 + number), result=result, color="black" if as_black else "white",
                     white=name if as_black else "Tester", black="Tester" if as_black else name,
                     white_rating=2000 if as_black else rating, black_rating=rating if as_black else 2000)
        self.add(day + timedelta(days=30), black="Nemesis", white_rating=700, time_class="bullet")  # its own rating
        found = trends.trends(self.conn, Filters(time_class="blitz"))["opponents"]
        by_name = {o["name"]: o for o in found["most_played"]}
        self.assertEqual([o["name"] for o in found["most_played"]][:3], ["Friend", "Nemesis", "Twice"])
        self.assertEqual((by_name["Friend"]["games"], by_name["Friend"]["rating_change"]), (4, 16))
        self.assertEqual([(o["name"], o["games"], o["score"]) for o in found["nemeses"]], [("Nemesis", 3, 16.7)])
        self.assertEqual([(o["name"], o["rating_change"]) for o in found["took_rating"]], [("Twice", -60), ("Nemesis", -17)])
        self.assertEqual([o["name"] for o in found["gave_rating"]], ["Friend"])
        # The change is measured against the game before, also if the filter hides that one.
        newest = trends.trends(self.conn, Filters(time_class="blitz", last_games=1))["opponents"]
        self.assertEqual(newest["took_rating"][0]["rating_change"], -30)
        self.assertEqual(len(self.find(opponent="NEMESIS")), 4)


# --- Puzzle history --------------------------------------------------------

class ScheduleTest(unittest.TestCase):
    def test_solved_puzzles_space_out_and_misses_start_over(self):
        attempts, at, waits = [], 1000.0, []
        for _ in range(7):
            attempts.append(("solved", at))
            box, due = history.schedule(attempts)
            waits.append((due - at) / DAY)
            at = due
        self.assertEqual(waits, [3, 7, 16, 35, 90, 90, 90])
        for miss in ("failed", "revealed"):
            box, due = history.schedule([*attempts, (miss, at)])
            self.assertEqual((box, due - at), (0, 600))
            self.assertEqual(history.schedule([*attempts, (miss, at), ("solved", due)]), (1, due + 3 * DAY))

    def test_solving_early_changes_nothing(self):
        first = history.schedule([("solved", 1000.0)])
        self.assertEqual(history.schedule([("solved", 1000.0), ("solved", 2000.0)]), first)
        self.assertEqual(history.schedule([("failed", 1000.0), ("solved", 1100.0)]), (0, 1600.0))


class PuzzleHistoryTest(coach.DatabaseTest):
    def test_progress_and_duplicates(self):
        self.assertEqual(history.progress(self.conn)["accuracy"], None)
        rows = [("a", r, float(t), None) for t, r in enumerate(["solved", "solved", "failed", "solved", "revealed",
                                                                "solved", "solved", "solved"], 1)]
        with self.conn:
            self.assertEqual(history.add_attempts(self.conn, rows), 8)
            self.assertEqual(history.add_attempts(self.conn, rows), 0)
        self.assertEqual(history.progress(self.conn),
                         {"attempts": 8, "solved": 6, "streak": 3, "best_streak": 3, "accuracy": 75.0})


class UpgradeTest(coach.DatabaseTest):
    def test_version_3_keeps_everything_and_gets_positions_and_start_times(self):
        header = '[UTCDate "2025.01.02"]\n[UTCTime "03:04:05"]\n\n'
        game_id = self.add(pgn=header + "1. e4 e5 2. Nf3 *")
        self.add(pgn="1. d4 *")  # no date
        boards, moves = archive.read_boards(header + "1. e4 e5 2. Nf3 *")
        scores = [archive.quality.Score(20 * n, None, "a2a3", "a3") for n in range(4)]
        archive.save_analysis(self.conn, game_id, header + "1. e4 e5 2. Nf3 *", "Fish", 14, 0,
                              archive.quality.grade_game(boards, moves, scores))
        archive.save_annotations(self.conn, game_id, "my note", ["mine"])
        archive.save_filter(self.conn, "Rapid", {"time_class": "rapid"})
        rows = "SELECT run_id, ply, eval_cp, best_move_uci, cpl FROM evaluations"
        before = (archive.get_analysis(self.conn, game_id), self.conn.execute(rows).fetchall())
        self.conn.executescript("""
            DROP TABLE puzzle_attempts; DROP TABLE puzzles; DROP TABLE lichess_syncs;
            ALTER TABLE games DROP COLUMN source; ALTER TABLE games DROP COLUMN start_time;
            ALTER TABLE games DROP COLUMN rating_change; ALTER TABLE evaluations DROP COLUMN position;
            PRAGMA user_version = 3;""")
        archive.delete_filter(self.conn, "Scramble wins")
        self.conn.close()
        self.conn = archive.connect(self.path)

        self.assertEqual((archive.get_analysis(self.conn, game_id), self.conn.execute(rows).fetchall()), before)
        game = archive.get_game(self.conn, game_id)
        self.assertEqual((game["note"], game["tags"], game["source"]), ("my note", ["mine"], "chesscom"))
        self.assertEqual([f["name"] for f in archive.list_saved_filters(self.conn)], ["Rapid"])  # deleted stays deleted
        starts = [r[0] for r in self.conn.execute("SELECT start_time FROM games ORDER BY id")]
        self.assertEqual(starts, [datetime(2025, 1, 2, 3, 4, 5, tzinfo=timezone.utc).timestamp(), None])
        positions = [r[0] for r in self.conn.execute("SELECT position FROM evaluations ORDER BY ply")]
        self.assertEqual(positions[0], "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -")
        self.assertEqual(positions, [archive.quality.position_key(board) for board in boards])


# --- Reading Lichess games -------------------------------------------------

class LichessReadTest(unittest.TestCase):
    def read(self, username="tester", from_file=False, **kwargs):
        record = lichess_game("abcd1234", **kwargs)
        return lichess.read_game(record["pgn"].strip(), username, None if from_file else record)

    def test_a_game_gets_the_same_columns_as_from_chess_com(self):
        game, _ = self.read()
        start = datetime(2024, 1, 2, 12, tzinfo=timezone.utc).timestamp()
        expected = {
            "source": "lichess", "uuid": "lichess:abcd1234", "url": "https://lichess.org/abcd1234", "month": "2024-01",
            "start_time": start, "end_time": start + 60, "sort_time": start + 60, "time_class": "blitz",
            "time_control": "180+0", "rules": "chess", "white": "Tester", "white_rating": 1500, "black": "Rival",
            "black_rating": 1600, "color": "white", "result": "win", "result_detail": "resigned", "eco": "C44",
            "opening": "Kings Knight Opening Normal Variation", "has_clk": 1, "own_moves": 2, "move_count": 2,
            "own_clocks": "[180.0, 170.0]", "low_clock_moves": 0, "rating_change": 7}
        self.assertEqual({k: game[k] for k in expected}, expected)
        black, _ = self.read(white="Rival", black="TESTER")
        self.assertEqual((black["color"], black["result"], black["rating_change"]), ("black", "loss", -6))

    def test_a_file_gives_the_same_but_estimates_the_end(self):
        game, exact = self.read(from_file=True)[0], self.read()[0]
        self.assertEqual({k for k in game if game[k] != exact[k]}, {"end_time", "sort_time"})
        self.assertEqual(game["end_time"] - game["start_time"], 30)  # 10 and 20 seconds used
        for control, expected in {"60+0": "bullet", "180+2": "blitz", "600+0": "rapid", "1800+20": "classical",
                                  "-": "daily"}.items():
            self.assertEqual(self.read(from_file=True, control=control)[0]["time_class"], expected)

    def test_speeds_and_endings(self):
        self.assertEqual(self.read(speed="ultraBullet")[0]["time_class"], "bullet")
        self.assertEqual(self.read(speed="correspondence", control="-")[0]["time_class"], "daily")
        stalemate = "1. e3 a5 2. Qh5 Ra6 3. Qxa5 h5 4. h4 Rah6 5. Qxc7 f6 6. Qxd7+ Kf7 7. Qxb7 Qd3 8. Qxb8 Qh7 9. Qxc8 Kg6 10. Qe6"
        repetition = "1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8"
        for expected, kwargs in {
            "timeout": {"termination": "Time forfeit"},
            "timevsinsufficient": {"termination": "Time forfeit", "result": "1/2-1/2"},
            "checkmated": {"moves": "1. f3 e5 2. g4 Qh4#", "result": "0-1"},
            "stalemate": {"moves": stalemate, "result": "1/2-1/2"},
            "repetition": {"moves": repetition, "result": "1/2-1/2"},
            "agreed": {"result": "1/2-1/2"}, "variantend": {"status": "variantEnd", "variant": "Atomic"},
        }.items():
            with self.subTest(expected):
                self.assertEqual(self.read(**kwargs)[0]["result_detail"], expected)
        self.assertEqual(self.read(variant="Chess960")[0]["rules"], "chess960")
        self.assertEqual(self.read(variant="From Position")[0]["rules"], "chess")

    def test_games_that_cannot_be_used(self):
        for reason, kwargs in {"one of the players": {"username": "Somebody"}, "unfinished": {"result": "*"},
                               "no moves": {"moves": ""}}.items():
            game, why = self.read(**kwargs)
            self.assertIsNone(game)
            self.assertIn(reason, why)
        self.assertEqual(lichess.read_game(web.record(1, 100)["pgn"], "Tester"), (None, "not a Lichess game"))

    def test_ndjson(self):
        lines = [b'{"id": "a"}', b"", b"  ", b'{"id": "b', b"[1]", b'{"id": "c"}']
        self.assertEqual(list(lichess.parse_ndjson(lines)), [{"id": "a"}, {}, {}, {"id": "c"}])

    def test_splitting_a_file(self):
        games = [lichess_game(f"abcd000{n}")["pgn"] for n in range(3)]
        games[1] = games[1].replace("2. Nf3", "{ a comment\n[over lines] }\n2. Nf3")
        text = "\n".join(games).replace("\n", "\r\n")
        self.assertEqual(list(lichess.split_games(text)), [g.strip() for g in games])
        self.assertEqual(list(lichess.split_games("\n\n")), [])


class ImportWebTest(web.WebTest):
    for _name in [name for name in dir(web.WebTest) if name.startswith("test_")]:
        locals()[_name] = None  # only the server and helpers are wanted

    P = "/api/profiles/Tester"

    def setUp(self):
        super().setUp()
        self.lichess = FakeLichess(self)
        self.create()

    def finish(self):
        return self.wait(f"{self.P}/sync", lambda j: j["state"] not in ("running", "indexing"))

    def sync_lichess(self, username="Tester"):
        self.call("POST", f"{self.P}/lichess/sync", 202, json={"username": username})
        return self.finish()

    def upload(self, text, player="Tester"):
        self.call("POST", f"{self.P}/lichess/pgn?player={player}", 202, data=text.encode())
        return self.finish()

    def urls(self, query=""):
        return sorted(g["url"].rsplit("/", 1)[1] for g in self.games(query)["games"])

    def test_sync_next_to_chess_com(self):
        self.api.months = {"2024/01": [web.record(1, 1704100000)]}
        self.sync()
        day = timedelta(days=100)
        first = datetime(2024, 1, 1, tzinfo=timezone.utc)
        self.lichess.games = [lichess_game("aaaa0001", start=first), "", "{broken", lichess_game("aaaa0002", moves=""),
                              lichess_game("aaaa0003", start=first + day)]
        job = self.sync_lichess()
        self.assertEqual((job["state"], job["source"], job["index"]),
                         ("done", "Lichess", {"new": 2, "changed": 0, "already_here": 0, "skipped": 2}))
        self.assertEqual(self.urls("source=lichess"), ["aaaa0001", "aaaa0003"])
        self.assertEqual(self.urls("source=chesscom"), ["1"])
        self.assertEqual(self.games()["total"], 3)
        self.assertEqual(self.call("GET", f"{self.P}/facets").json()["positions_indexed"], 3)

        path, query, headers = self.lichess.requests[0]
        self.assertEqual(path, "/api/games/user/Tester")
        self.assertEqual({k: query.get(k) for k in ("clocks", "evals", "opening", "since")},
                         {"clocks": "true", "evals": "false", "opening": "true", "since": None})
        self.assertEqual(headers["Accept"], "application/x-ndjson")
        self.assertIn("chess-archive", headers["User-Agent"])

        # Again: only the newest stretch is asked for, and nothing is doubled.
        self.lichess.games.append(lichess_game("aaaa0004", start=first + 2 * day))
        job = self.sync_lichess("tester")
        self.assertEqual((job["index"]["new"], job["index"]["already_here"]), (1, 1))
        since = int(self.lichess.requests[1][1]["since"]) / 1000
        self.assertEqual(datetime.fromtimestamp(since, timezone.utc), first + day - timedelta(days=60))
        self.assertEqual(self.sync()["index"]["new"], 0)  # Chess.com sync leaves them alone
        self.assertEqual(self.games()["total"], 4)
        self.assertEqual(self.call("GET", "/api/profiles").json()[0]["lichess_username"], "tester")

    def test_problems_are_reported_and_an_interrupted_sync_continues(self):
        self.lichess.statuses = [404]
        job = self.sync_lichess("Nobody")
        self.assertEqual((job["state"], job["error"]), ("failed", "Lichess found no player named Nobody"))
        self.assertEqual(self.call("GET", "/api/profiles").json()[0]["lichess_username"], "")
        self.lichess.statuses = [500]
        self.assertIn("error 500", self.sync_lichess()["error"])
        self.call("POST", f"{self.P}/lichess/sync", 400, json={"username": "../x"})

        start = datetime(2024, 1, 1, tzinfo=timezone.utc)
        names = [f"aaaa000{n}" for n in range(6)]
        self.lichess.games = [lichess_game(name, start=start + timedelta(hours=n)) for n, name in enumerate(names)]
        self.lichess.cut = True  # the connection ends before the answer does
        self.lichess.statuses = [429, 429, 200]  # waits, then tries again
        job = self.sync_lichess()
        self.assertEqual(job["state"], "incomplete")
        self.assertGreater(job["index"]["new"], 0)
        self.assertEqual(self.urls(), names[:job["index"]["new"]])  # oldest first, and what came is kept
        self.lichess.cut = False
        self.assertEqual((self.sync_lichess()["state"], self.urls()), ("done", names))

    def test_pgn_files_and_the_api_share_one_copy(self):
        record = lichess_game("aaaa0001")
        plain = lichess_game("aaaa0001", moves="1. e4 e5 2. Nf3 Nc6")["pgn"]
        foreign = web.record(1, 100)["pgn"] + "\n\n" + lichess_game("aaaa0009", white="Someone")["pgn"]
        job = self.upload("\ufeff" + plain + foreign)
        self.assertEqual((job["state"], job["index"]["new"], job["index"]["skipped"]), ("done", 1, 2))
        self.assertIn("Skipped 1: not a Lichess game", job["lines"])
        game_id = self.games()["games"][0]["id"]
        self.call("PUT", f"{self.P}/games/{game_id}/annotations", json={"note": "keep", "tags": ["t"]})

        self.lichess.games = [record]
        self.assertEqual(self.sync_lichess()["index"]["changed"], 1)  # now with clocks
        game = self.call("GET", f"{self.P}/games/{game_id}").json()
        self.assertEqual((game["has_clk"], game["note"], game["tags"], self.games()["total"]), (1, "keep", ["t"], 1))
        self.assertEqual(self.upload(plain)["index"], {"new": 0, "changed": 0, "already_here": 1, "skipped": 0})
        self.assertIn("no Lichess games", self.upload("not a pgn")["error"])
        self.assertIn("no Lichess games", self.upload(plain, "Other")["error"])

    def test_trends_endpoint(self):
        self.lichess.games = [lichess_game("aaaa0001"), lichess_game("aaaa0002", speed="rapid", result="0-1")]
        self.sync_lichess()
        data = self.call("GET", f"{self.P}/trends?time_class=rapid&session_gap=45").json()
        self.assertEqual((data["overall"]["games"], data["overall"]["loss"], data["sessions"]["gap_minutes"]), (1, 100.0, 45))
        for bad in ("0", "1441", "x", "nan"):
            self.call("GET", f"{self.P}/trends?session_gap={bad}", 422)

    def test_backup_and_restore(self):
        games = [web.record(1, 1704100000), web.record(2, 1704200000)]
        self.api.months = {"2024/01": games}
        self.sync()
        raw = {p: p.read_bytes() for p in (self.dir / "profiles/Tester/export").rglob("*") if p.is_file()}
        self.call("PUT", f"{self.P}/games/{self.game_id(1)}/annotations", json={"note": "Näh ♞", "tags": ["a", "b"]})
        self.call("PUT", f"{self.P}/saved-filters", json={"name": "Mine", "params": {"last_games": 5}})
        self.call("PUT", f"{self.P}/saved-filters", json={"name": "Scramble wins", "params": {"clock_moves": 9}})
        with ui_db(self) as conn, conn:
            history.add_attempts(conn, [("pos w - -", "failed", 1000.25, 1234), ("pos w - -", "solved", 9000.5, None)])
        response = self.call("GET", f"{self.P}/user-data")
        self.assertIn("attachment", response.headers["Content-Disposition"])
        backup = response.json()
        self.assertNotIn("pgn", response.text.lower())

        self.create("Fresh")
        url = "/api/profiles/Fresh/user-data"
        first = self.call("POST", url, json=backup).json()
        self.assertEqual((first["unknown_games"], first["notes"], first["saved_filters"], first["puzzle_attempts"]),
                         (1, 0, 2, 2))  # the player's "Scramble wins" replaces the one that comes with the app
        with ui_db(self, "Fresh") as conn, conn:  # the fake Chess.com only knows Tester
            archive.index_month(conn, "2024-01", games, "Tester", archive.IndexResult())
        second = self.call("POST", url, json=backup).json()
        self.assertEqual(second, {"notes": 1, "tags": 2, "saved_filters": 0, "puzzle_attempts": 0, "kept_newer": 0,
                                  "unknown_games": 0})
        again = self.call("GET", url).json()
        for part in ("games", "saved_filters", "puzzle_attempts"):
            self.assertEqual(again[part], backup[part])

        # The later edit stays, whichever side it is on.
        old = json.loads(json.dumps(backup))
        old["games"][0] |= {"note": "older", "note_updated_at": "2001-01-01T00:00:00+00:00", "tags": ["c"]}
        result = self.call("POST", url, json=old).json()
        self.assertEqual((result["kept_newer"], result["notes"], result["tags"]), (1, 0, 1))
        old["games"][0] |= {"note": "newer", "note_updated_at": "2999-01-01T00:00:00+00:00"}
        self.assertEqual(self.call("POST", url, json=old).json()["notes"], 1)
        self.assertEqual(self.call("GET", url).json()["games"][0]["note"], "newer")

        for change in ({"format": "x"}, {"version": 2}, {"games": None},
                       {"puzzle_attempts": [{"position": "p", "result": "won", "attempted_at": 1}]},
                       {"saved_filters": [{"name": "x", "params": {"last_period": "x"}, "saved_at": ""}]}):
            with self.subTest(change):
                self.call("POST", url, 422, json={**backup, **change})
        self.assertEqual(raw, {p: p.read_bytes() for p in raw})


def ui_db(test, username="Tester"):
    return web.closing(archive.connect(test.dir / "profiles" / username / "archive.db"))


class PuzzleWebTest(coach.CoachingWebTest):
    for _name in [name for name in dir(coach.CoachingWebTest) if name.startswith("test_")]:
        locals()[_name] = None

    def setUp(self):
        super().setUp()
        self.now = 2_000_000_000.0
        clock = types.SimpleNamespace(time=lambda: self.now)
        patcher = mock.patch.object(history, "time", clock)
        patcher.start()
        self.addCleanup(patcher.stop)

    def listed(self, status):
        data = self.call("GET", f"{self.P}/puzzles?status={status}").json()
        self.assertEqual(data["total"], data["counts"][status])
        return [p["fens"][-1] for p in data["puzzles"]]

    def answer(self, puzzle, move, time_taken_ms=1500):
        body = {"game_id": puzzle["game_id"], "ply": puzzle["ply"], "move": move, "time_taken_ms": time_taken_ms}
        self.now += 1
        return self.call("POST", f"{self.P}/puzzles/check", json=body).json()

    def test_attempts_are_kept_and_decide_what_is_due(self):
        self.load(web.record(1, 1704100000, coach.MISSED_MATE), web.record(2, 1704100001, coach.MISSED_QUEEN))
        self.batch(max_games=2, depth=8)
        self.finished_batch()
        everything = self.listed("all")
        self.assertEqual((self.listed("due"), self.listed("solved"), self.listed("failed")), (everything, [], []))
        fourth = {p["url"][-1]: p for p in self.puzzles() if p["ply"] == 7}
        mate, queen = fourth["1"], fourth["2"]
        mate_fen, queen_fen = mate["fens"][-1], queen["fens"][-1]

        self.assertNotIn("state", self.answer(mate, "h5e5", None))  # practice isn't recorded
        solved = self.answer(mate, "h5f7")
        self.assertEqual((solved["state"]["last_result"], solved["state"]["due"]), ("solved", False))
        self.assertEqual(solved["state"]["due_at"], self.now + 3 * DAY)
        self.assertEqual(solved["progress"], {"attempts": 1, "solved": 1, "streak": 1, "best_streak": 1, "accuracy": 100.0})
        self.assertEqual(self.answer(queen, "b1c3")["state"]["last_result"], "failed")
        self.assertNotIn("position", solved)

        # Everything comes from the database again, as after a reload.
        self.assertEqual((self.listed("solved"), self.listed("failed")), ([mate_fen], [queen_fen]))
        self.assertNotIn(mate_fen, self.listed("due"))
        self.assertEqual(self.listed("due")[-1], queen_fen)  # still unsolved, but new ones go first
        with ui_db(self) as conn:
            self.assertEqual([tuple(r) for r in conn.execute("SELECT result, time_taken_ms FROM puzzle_attempts")],
                             [("solved", 1500), ("failed", 1500)])

        self.now += 700
        self.assertEqual(self.listed("due")[0], queen_fen)   # ten minutes later the miss is back
        self.assertEqual(self.answer(queen, None)["state"]["last_result"], "revealed")
        self.assertEqual(self.listed("failed"), [queen_fen])
        self.now += 3 * DAY
        self.assertIn(mate_fen, self.listed("due"))          # and after three days the solved one
        self.assertEqual(self.answer(mate, "h5f7")["state"]["due_at"], self.now + 7 * DAY)

        # A deeper analysis finds the same positions, so the history stays.
        self.batch(max_games=2, depth=10)
        self.finished_batch()
        self.assertEqual((self.listed("solved"), self.listed("failed")), ([mate_fen], [queen_fen]))
        self.call("GET", f"{self.P}/puzzles?status=x", 422)

    def test_an_answer_nobody_can_judge_is_not_recorded(self):
        self.load(web.record(1, 1704100000, coach.MISSED_MATE))
        self.batch(max_games=1, depth=8)
        self.finished_batch()
        puzzle = self.puzzles()[0]
        with mock.patch.object(web.ui_app, "find_stockfish", lambda: None):
            self.assertNotIn("state", self.answer(puzzle, "a2a3"))
        self.assertEqual(self.listed("failed"), [])


if __name__ == "__main__":
    unittest.main()

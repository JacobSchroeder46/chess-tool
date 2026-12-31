"""Offline tests for the web UI: real server, real exporter, fake Chess.com and engine.

    python -m unittest test_ui_app
"""

import os
import socket
import sys
import tempfile
import threading
import time
import unittest
from contextlib import closing
from pathlib import Path
from unittest import mock

import requests
import uvicorn

import chess_archive as archive
import chesscom_export as ce
import ui_app
from test_chesscom_export import PREFIX, FakeApi, game

HERE = Path(__file__).resolve().parent

# The real exporter, pointed at the fake API and without waiting between retries.
EXPORTER = f"""
import os, sys
sys.path.insert(0, {str(HERE)!r})
import chesscom_export as ce
ce.API_BASE = os.environ["FAKE_API"]
ce.time.sleep = lambda seconds: None
sys.exit(ce.main())
"""

# A minimal UCI engine: +0.50 for the side to move, first legal move.
ENGINE = """
import chess
board = chess.Board()
while True:
    words = input().split()
    if words[0] == "uci":
        print("id name FakeFish\\noption name UCI_Chess960 type check default false\\nuciok", flush=True)
    elif words[0] == "isready":
        print("readyok", flush=True)
    elif words[0] == "position":
        moves = words.index("moves") if "moves" in words else len(words)
        board = chess.Board() if words[1] == "startpos" else chess.Board(" ".join(words[2:moves]))
        for move in words[moves + 1:]:
            board.push_uci(move)
    elif words[0] == "go":
        move = next(iter(board.legal_moves)).uci()
        print(f"info depth 14 score cp 50 pv {move}\\nbestmove {move}", flush=True)
    elif words[0] == "quit":
        break
"""


def record(n, end_time, moves="1. e4 {[%clk 0:03:00]} 1... e5 {[%clk 0:03:00]}", result="1-0",
           white="Tester", black="Rival", tags="", **extra):
    codes = {"1-0": ("win", "resigned"), "0-1": ("timeout", "win"), "1/2-1/2": ("agreed", "agreed")}
    pgn = f'[Event "Game {n}"]\n[Result "{result}"]\n{tags}\n{moves} {result}\n'
    players = {c: {"username": u, "rating": 1500, "result": r}
               for c, u, r in zip(("white", "black"), (white, black), codes[result])}
    return game(n, end_time, pgn=pgn, time_control="180", **players, **extra)


def shuffle_moves(own_low, white_low=True):
    """Knights going back and forth; one side has `own_low` moves at 30 seconds."""
    cycle, parts = ("Nf3", "Nf6", "Ng1", "Ng8"), []
    for i in range(50):
        for j, white in enumerate((True, False)):
            low = white == white_low and i < own_low
            clock = "0:00:30.5" if low else "0:02:00"
            parts.append(f"{i + 1}{'.' if white else '...'} {cycle[(2 * i + j) % 4]} {{[%clk {clock}]}}")
    return " ".join(parts)


class IndexUnitTest(unittest.TestCase):
    def test_own_clocks_by_color_and_black_to_move(self):
        moves = "1. e4 {[%clk 0:00:59.9]} (1. d4 {[%clk 0:00:01]}) 1... e5 {[%clk 0:02:00]} 2. Nf3 {[%clk 0:00:58]}"
        self.assertEqual(archive.own_clocks({}, moves, "white"), (2, [59.9, 58.0]))
        self.assertEqual(archive.own_clocks({}, moves, "black"), (1, [120.0]))
        fen = {"FEN": "4k3/8/8/8/8/8/8/4K3 b - - 0 1"}
        self.assertEqual(archive.own_clocks(fen, "1... Kd7 {[%clk 0:00:05]} 2. Kd2", "black"), (1, [5.0]))

    def test_opening_name(self):
        url = "https://www.chess.com/openings/Closed-Sicilian-Defense-Fianchetto-Variation-3...g6-4.Bg2"
        self.assertEqual(archive.opening_name({"ECOUrl": url}, {}), "Closed Sicilian Defense Fianchetto Variation")
        url = "https://www.chess.com/openings/Pirc-Defense...3.Bd3-e5"
        self.assertEqual(archive.opening_name({}, {"eco": url}), "Pirc Defense")
        self.assertIsNone(archive.opening_name({}, {"eco": 5}))

    def test_replay_castling_chess960_and_unknown_variant(self):
        normal = archive.replay('[Event "x"]\n\n1. e4 e5 2. Nf3 Nf6 3. Bc4 Bc5 4. O-O O-O *')
        self.assertEqual((normal["moves"][6]["from"], normal["moves"][6]["to"]), ("e1", "g1"))
        self.assertIsNone(normal["moves"][0]["clock"])
        fischer = archive.replay('[Variant "Chess960"]\n[SetUp "1"]\n'
                                 '[FEN "4k3/8/8/8/8/8/8/1K4R1 w G - 0 1"]\n\n1. O-O *')
        self.assertTrue(fischer["chess960"])
        self.assertEqual(fischer["moves"][0]["to"], "g1")
        odd = archive.replay('[Variant "Bughouse"]\n\n1. e4 e5 *')
        self.assertEqual(odd["fens"], [])
        self.assertIn("can't be shown", odd["warning"])
        broken = archive.replay('[Event "x"]\n\n1. e4 e5 2. Ke5 *')
        self.assertEqual(len(broken["moves"]), 2)
        self.assertIn("up to move 2", broken["warning"])


class WebTest(unittest.TestCase):
    def setUp(self):
        self.api = FakeApi()
        self.addCleanup(self.api.server.server_close)
        self.addCleanup(self.api.server.shutdown)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(lambda: [p.chmod(0o600) for p in Path(tmp.name).rglob("*.pgn")])
        self.dir = Path(tmp.name)
        (self.dir / "exporter.py").write_text(EXPORTER)
        (self.dir / "engine.py").write_text(ENGINE)
        self.engine = [sys.executable, str(self.dir / "engine.py")]
        for patcher in (
            mock.patch.object(ui_app, "EXPORTER", self.dir / "exporter.py"),
            mock.patch.object(ui_app, "config", ui_app.Config(self.dir / "profiles", self.engine)),
            mock.patch.object(ui_app, "syncs", ui_app.SyncManager()),
            mock.patch.object(ui_app, "analyses", ui_app.AnalysisQueue()),
            mock.patch.dict(os.environ, FAKE_API=self.api.base),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

        sock = socket.create_server(("127.0.0.1", 0))
        self.base = f"http://127.0.0.1:{sock.getsockname()[1]}"
        server = uvicorn.Server(uvicorn.Config(ui_app.app, log_level="error"))
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]})
        thread.start()

        def stop():
            server.should_exit = True
            thread.join()
        self.addCleanup(stop)
        self.http = requests.Session()
        self.addCleanup(self.http.close)

    def call(self, method, path, status=200, **kwargs):
        response = self.http.request(method, self.base + path, timeout=20, **kwargs)
        self.assertEqual(response.status_code, status, response.text[:300])
        return response

    def create(self, username="Tester", **extra):
        return self.call("POST", "/api/profiles", 201, json={"username": username, **extra})

    def wait(self, path, finished):
        for _ in range(400):
            data = self.call("GET", path).json()
            if finished(data):
                return data
            time.sleep(0.05)
        self.fail(f"timed out: {data}")

    def sync(self, username="Tester"):
        self.call("POST", f"/api/profiles/{username}/sync", 202)
        return self.wait(f"/api/profiles/{username}/sync", lambda j: j["state"] not in ("running", "indexing"))

    def games(self, query=""):
        return self.call("GET", f"/api/profiles/Tester/games?{query}").json()

    def ids(self, query=""):
        """Game numbers, taken from their URLs."""
        return sorted(int(g["url"].rsplit("/", 1)[1]) for g in self.games(query)["games"])

    def game_id(self, n):
        return next(g["id"] for g in self.games()["games"] if g["url"].endswith(f"/{n}"))

    def test_profiles_are_isolated_and_validated(self):
        self.create(contact_email="me@example.com")
        self.create("other")
        for name in ("Tester", "other"):
            self.assertTrue((self.dir / "profiles" / name / "archive.db").exists())
        for body, status in (({"username": "TESTER"}, 409), ({"username": "../x"}, 400),
                             ({"username": "nul"}, 400), ({"username": "abc", "contact_email": "nope"}, 400)):
            self.call("POST", "/api/profiles", status, json=body)
        self.call("GET", "/api/profiles/missing/games", 404)
        self.api.months = {"2023/01": [record(1, 100)]}
        self.assertEqual(self.sync()["state"], "done")
        self.assertIn("me@example.com", self.api.requests[0][1]["User-Agent"])
        self.assertTrue((self.dir / "profiles/Tester/export/Tester_all_games.pgn").exists())
        self.assertFalse((self.dir / "profiles/other/export").exists())
        self.assertEqual(self.call("GET", "/api/profiles/other/games").json()["total"], 0)
        self.call("PATCH", "/api/profiles/Tester", json={"contact_email": "new@example.com"})
        emails = {p["username"]: p["contact_email"] for p in self.call("GET", "/api/profiles").json()}
        self.assertEqual(emails, {"Tester": "new@example.com", "other": ""})

    def test_sync_indexes_only_new_and_changed_games(self):
        self.create()
        self.api.months = {"2023/01": [record(1, 100), record(2, 200)], "2023/02": [record(3, 300)]}
        job = self.sync()
        self.assertEqual((job["state"], job["exit_code"], job["index"]["new"]), ("done", 0, 3))
        self.assertIn("304 not modified:   0", job["lines"])
        first = self.game_id(1)
        self.call("PUT", f"/api/profiles/Tester/games/{first}/annotations",
                  json={"note": "keep me", "tags": ["a"]})

        job = self.sync()
        self.assertEqual((job["index"]["new"], job["index"]["changed"], job["index"]["months_unchanged"]), (0, 0, 2))
        self.api.months["2023/01"][0] = record(1, 100, accuracies={"white": 90})
        self.api.months["2023/02"] += [record(4, 400), record(1, 100)]  # game 1 again: a duplicate
        job = self.sync()
        self.assertEqual((job["index"]["new"], job["index"]["changed"]), (1, 1))
        self.assertEqual(self.ids(), [1, 2, 3, 4])
        detail = self.call("GET", f"/api/profiles/Tester/games/{first}").json()
        self.assertEqual((detail["note"], detail["tags"]), ("keep me", ["a"]))

    def test_incomplete_and_failed_syncs(self):
        self.create()
        self.api.months = {"2023/01": [record(1, 100)], "2023/02": [record(2, 200)]}
        self.api.failures[PREFIX + "2023/01"] = [(500, {})] * 6
        job = self.sync()
        self.assertEqual((job["state"], job["exit_code"], job["index"]["new"]), ("incomplete", 1, 1))
        self.assertTrue(any(line.startswith("INCOMPLETE") for line in job["lines"]))
        self.assertEqual(self.sync()["state"], "done")
        self.assertEqual(self.ids(), [1, 2])
        self.api.failures[PREFIX + "archives"] = [(404, {})]
        job = self.sync()
        self.assertEqual((job["state"], job["exit_code"]), ("failed", 1))
        self.assertIn("no player named", " ".join(job["lines"]))

    def test_only_one_sync_at_a_time(self):
        self.create()
        self.create("other")
        ui_app.syncs.active = "other"
        self.call("POST", "/api/profiles/Tester/sync", 409)

    def test_filters_preset_and_download(self):
        self.create()
        sicilian = ('[ECO "B20"]\n[ECOUrl "https://www.chess.com/openings/Sicilian-Defense-2.Nc3"]\n')
        self.api.months = {"2023/01": [
            record(1, 100, shuffle_moves(20)),                                  # scramble win
            record(2, 200, shuffle_moves(19)),                                  # one move short
            record(3, 300, shuffle_moves(25), "0-1"),                           # scramble loss
            record(4, 400, shuffle_moves(25), "0-1", "Rival", "tester"),        # the rival was low
            record(5, 500, shuffle_moves(22, False), "0-1", "Rival", "tester", time_class="bullet"),
            record(6, 600, "1. e4 c5", "1/2-1/2", tags=sicilian, time_class="daily"),
            # Daily clock tags are time spent, so quick replies are not a scramble.
            record(7, 700, shuffle_moves(30), time_class="daily"),
        ]}
        self.sync()
        for query, expected in {
            "": [1, 2, 3, 4, 5, 6, 7], "scramble=true": [1, 5], "scramble=true&time_class=bullet": [5],
            "color=black": [4, 5], "result=loss": [3], "result=draw": [6], "opening=b2": [6],
            "opening=C": [], "opening=sicilian": [6], "opening=100%25": [],
            "has_clk_tags=false": [6], "has_clk_tags=true&color=white": [1, 2, 3, 7], "time_class=daily": [6, 7],
        }.items():
            with self.subTest(query):
                self.assertEqual(self.ids(query), expected)
                self.assertEqual(self.games(query)["total"], len(expected))
        self.assertEqual([g["url"][-1] for g in self.games("limit=2&offset=2")["games"]], ["5", "4"])
        response = self.call("GET", "/api/profiles/Tester/games.pgn?scramble=true")
        self.assertIn("attachment", response.headers["Content-Disposition"])
        months = self.api.months["2023/01"]
        expected = "".join(months[i]["pgn"].strip() + "\n\n" for i in (0, 4))
        self.assertEqual(response.content.decode(), expected)
        full = self.call("GET", "/api/profiles/Tester/games.pgn").content
        self.assertEqual(full, (self.dir / "profiles/Tester/export/Tester_all_games.pgn").read_bytes())

    def test_sync_indexes_positions_and_games_are_found_by_them(self):
        self.create()
        clocks = "1. e4 {[%clk 0:02:59]} 1... e5 {[%clk 0:02:50.5]} 2. Nf3 {[%clk 0:02:49]}"
        self.api.months = {"2023/01": [record(1, 100, clocks), record(2, 200, "1. d4 d5", "0-1"),
                                       record(3, 300, "1. e4 e5 2. Nf3 Nc6", "0-1")]}
        job = self.sync()
        self.assertEqual((job["state"], job["positions"]["indexed"]), ("done", 3))
        self.assertEqual(self.sync()["positions"]["unchanged"], 3)
        self.assertEqual(self.call("GET", "/api/profiles/Tester/facets").json()["positions_indexed"], 3)

        game = self.call("GET", f"/api/profiles/Tester/games/{self.game_id(1)}").json()
        self.assertEqual([m["spent"] for m in game["moves"]], [1, 9.5, 10])
        self.assertEqual(game["index"]["novelty_ply"], 1)
        self.assertEqual(len(game["index"]["positions"]), len(game["fens"]))

        # Every way to name the position after 2. Nf3, alone and with other filters.
        for position in (game["fens"][3], game["index"]["positions"][3]["zobrist"]):
            found = self.call("GET", "/api/profiles/Tester/games", params={"position": position}).json()
            self.assertEqual([(g["url"][-1], g["match_ply"]) for g in found["games"]], [("3", 3), ("1", 3)])
            found = self.call("GET", "/api/profiles/Tester/games", params={"position": position, "result": "win"})
            self.assertEqual(found.json()["total"], 1)
            pgn = self.call("GET", "/api/profiles/Tester/games.pgn", params={"position": position}).text
            self.assertEqual(pgn.count("[Event "), 2)
        self.assertIn("Not a FEN", self.call("GET", "/api/profiles/Tester/games?position=x", 400).json()["detail"])

        # Changed moves replace the old positions.
        self.api.months["2023/01"][0]["pgn"] = record(1, 100, "1. c4")["pgn"]
        self.assertEqual(self.sync()["positions"]["indexed"], 1)
        self.assertEqual(self.ids("position=" + game["index"]["positions"][3]["zobrist"]), [3])

    def test_annotations_leave_the_raw_archive_alone(self):
        self.create()
        self.api.months = {"2023/01": [record(1, 100), record(2, 200)]}
        self.sync()
        export = self.dir / "profiles/Tester/export"
        before = {p.name: p.read_bytes() for p in export.iterdir()}
        path = f"/api/profiles/Tester/games/{self.game_id(1)}"
        tags = self.call("PUT", path + "/annotations",
                         json={"note": "<b>hi</b>", "tags": [" time  trouble ", "Time Trouble", ""]}).json()["tags"]
        self.assertEqual(tags, ["time trouble"])
        self.assertEqual(self.ids("tag=TIME trouble"), [1])
        self.assertEqual(self.call("GET", path).json()["note"], "<b>hi</b>")
        self.call("PUT", path + "/annotations", json={"note": "", "tags": []})
        self.assertEqual(self.ids("tag=time trouble"), [])
        self.assertEqual({p.name: p.read_bytes() for p in export.iterdir()}, before)

    def test_stockfish_runs_on_demand_and_is_cached(self):
        self.create()
        mate = "1. f3 e5 2. g4 Qh4#"
        self.api.months = {"2023/01": [record(1, 100, mate, "0-1"), record(2, 200, rules="crazyhouse",
                                                                       tags='[Variant "Crazyhouse"]\n')]}
        self.sync()
        path = f"/api/profiles/Tester/games/{self.game_id(1)}"
        self.assertEqual(self.call("GET", path + "/analysis").json(),
                         {"job": None, "analysis": None, "engine_found": True})
        self.call("POST", path + "/analysis", 202)
        data = self.wait(path + "/analysis", lambda d: d["job"]["state"] in ("done", "failed"))
        self.assertIsNone(data["job"]["error"])
        self.assertEqual(data["analysis"]["engine"], "FakeFish")
        self.assertEqual([e["text"] for e in data["analysis"]["evals"]], ["+0.50", "-0.50", "+0.50", "-0.50", "0-1"])
        # Cached: answered without an engine.
        with mock.patch.object(ui_app, "find_stockfish", return_value=None):
            self.assertIsNotNone(self.call("POST", path + "/analysis", 202).json()["analysis"])
        self.call("POST", f"/api/profiles/Tester/games/{self.game_id(2)}/analysis", 400)
        # A changed record keeps the evaluations; changed moves drop them.
        self.api.months["2023/01"][0]["rated"] = True
        self.sync()
        self.assertIsNotNone(self.call("GET", path).json()["analysis"])
        self.api.months["2023/01"][0]["pgn"] += "\n{edited} 0-1"
        self.sync()
        self.assertIsNone(self.call("GET", path).json()["analysis"])
        with mock.patch.object(ui_app, "find_stockfish", return_value=None):
            self.call("POST", path + "/analysis", 503)

    def test_failed_analysis_is_reported_and_queue_continues(self):
        self.create()
        self.api.months = {"2023/01": [record(1, 100)]}
        self.sync()
        path = f"/api/profiles/Tester/games/{self.game_id(1)}/analysis"
        done = lambda d: d["job"]["state"] in ("done", "failed")
        ui_app.config.stockfish = [str(self.dir / "missing.exe")]
        self.call("POST", path, 202)
        self.assertEqual(self.wait(path, done)["job"]["state"], "failed")
        ui_app.config.stockfish = self.engine
        self.call("POST", path, 202)
        self.assertEqual(self.wait(path, done)["job"]["state"], "done")

    def test_job_finishing_during_a_status_request_is_not_reported_as_done_and_empty(self):
        self.create()
        self.api.months = {"2023/01": [record(1, 100)]}
        self.sync()
        game_id = self.game_id(1)
        job = ui_app.analyses.jobs["Tester", game_id] = ui_app.AnalysisJob(state="running")

        def finish_just_too_late(conn, game_id):
            job.state = "done"
            return None
        with mock.patch.object(archive, "get_analysis", finish_just_too_late):
            data = self.call("GET", f"/api/profiles/Tester/games/{game_id}/analysis").json()
        self.assertEqual(data["job"]["state"], "running")  # so the page asks again

    def test_finds_stockfish_under_its_release_name(self):
        ui_app.config.stockfish = None
        name = "stockfish-windows-x86-64.exe" if os.name == "nt" else "stockfish-linux"
        winget = self.dir / "Microsoft/WinGet/Packages/Stockfish.Stockfish_x/stockfish"
        on_path = self.dir / "bin"
        env = {"PATH": str(on_path), "LOCALAPPDATA": str(self.dir), "STOCKFISH_PATH": ""}
        with mock.patch.dict(os.environ, env), mock.patch.object(ui_app, "HERE", self.dir):
            self.assertIsNone(ui_app.find_stockfish())
            for folder in (winget, on_path):  # PATH is searched before winget's folder
                folder.mkdir(parents=True)
                (folder / name).write_text("")
                (folder / name).chmod(0o755)
                self.assertEqual(ui_app.find_stockfish(), [str(folder / name)])

    def test_legal_moves(self):
        start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
        self.assertEqual(len(self.call("GET", "/api/legal", params={"fen": start}).json()), 20)
        promote = self.call("GET", "/api/legal", params={"fen": "8/P7/8/8/8/8/8/K1k5 w - - 0 1"}).json()
        self.assertEqual(sorted(m["promotion"] for m in promote if m["promotion"]), ["b", "n", "q", "r"])
        self.call("GET", "/api/legal", 400, params={"fen": "nonsense"})

    def test_page_assets_and_foreign_sites(self):
        self.assertIn("Queue Stockfish (Selected Game)", self.call("GET", "/").text)
        for path in ("/static/app.js", "/static/style.css", "/piece/wK.svg", "/piece/bP.svg"):
            self.call("GET", path)
        self.call("POST", "/api/profiles", 403, json={"username": "abc"}, headers={"Origin": "https://evil.example"})
        self.call("POST", "/api/profiles", 201, json={"username": "abc"}, headers={"Origin": self.base})
        self.call("GET", "/api/profiles", 400, headers={"Host": "evil.example"})


if __name__ == "__main__":
    unittest.main()

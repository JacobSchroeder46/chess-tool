"""Offline tests: run the real CLI against a scripted local HTTP server.

    python -m unittest test_chesscom_export
"""

import contextlib
import gzip
import io
import json
import logging
import stat
import tempfile
import threading
import unittest
from collections import defaultdict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

import chesscom_export as ce

PREFIX = "/pub/player/tester/games/"


def game(n, end_time, clock=True, **extra):
    move = "1. e4 {[%clk 0:03:00]}" if clock else "1. e4"
    record = {
        "url": f"https://www.chess.com/game/live/{n}", "uuid": f"uuid-{n}",
        "end_time": end_time, "rules": "chess", "time_class": "blitz",
        "pgn": f'[Event "Game {n}"]\n[Result "1-0"]\n\n{move} 1-0\n',
    }
    record.update(extra)
    return {k: v for k, v in record.items() if v is not None}


class FakeApi:
    """Serves months with ETags and records each request."""

    def __init__(self):
        self.months = {}
        self.failures = defaultdict(list)  # path -> [(status, headers), ...]
        self.requests = []
        self.active = self.max_active = 0
        self.lock = threading.Lock()
        api = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                with api.lock:
                    api.active += 1
                    api.max_active = max(api.max_active, api.active)
                try:
                    api.respond(self)
                finally:
                    with api.lock:
                        api.active -= 1

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.base = f"http://127.0.0.1:{self.server.server_port}/pub/player"
        threading.Thread(target=self.server.serve_forever, args=(0.01,), daemon=True).start()

    def respond(self, h):
        self.requests.append((h.path, dict(h.headers)))
        if self.failures[h.path]:
            status, headers = self.failures[h.path].pop(0)
            return self.send(h, status, b"{}", headers)
        name = h.path.removeprefix(PREFIX)
        if name == "archives":
            urls = [f"https://api.chess.com{PREFIX}{m}" for m in self.months]
            return self.send(h, 200, json.dumps({"archives": urls}).encode())
        if name not in self.months:
            return self.send(h, 404, b"{}")
        body = self.months[name]
        if not isinstance(body, bytes):
            body = json.dumps({"games": body}).encode()
        etag = f'W/"{hash(body)}"'
        if h.headers.get("If-None-Match") == etag:
            return self.send(h, 304, b"", {"ETag": etag})
        self.send(h, 200, body, {"ETag": etag, "Last-Modified": "Mon, 01 Jan 2024 00:00:00 GMT"})

    @staticmethod
    def send(h, status, body, headers=None):
        h.send_response(status)
        for key, value in (headers or {}).items():
            h.send_header(key, value)
        if status != 304:
            body = gzip.compress(body)
            h.send_header("Content-Encoding", "gzip")
            h.send_header("Content-Length", str(len(body)))
        h.end_headers()
        h.wfile.write(body)

    def month_paths(self):
        return [p.removeprefix(PREFIX) for p, _ in self.requests if not p.endswith("archives")]


class ExporterTest(unittest.TestCase):
    def setUp(self):
        self.api = FakeApi()
        self.addCleanup(self.api.server.server_close)
        self.addCleanup(self.api.server.shutdown)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.out = Path(tmp.name) / "out"
        self.addCleanup(self.make_writable)
        for patcher in (mock.patch.object(ce, "API_BASE", self.api.base),
                        mock.patch.object(ce.time, "sleep")):
            started = patcher.start()
            self.addCleanup(patcher.stop)
        self.sleep = started
        logging.disable(logging.CRITICAL)
        self.addCleanup(logging.disable, logging.NOTSET)

    def make_writable(self):
        for path in self.out.glob("*.pgn"):
            path.chmod(stat.S_IREAD | stat.S_IWRITE)

    def run_cli(self, *extra, username="Tester"):
        self.api.requests.clear()
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = ce.main(["--username", username, "--out-dir", str(self.out), *extra])
        return code, out.getvalue()

    def pgn(self):
        return (self.out / "Tester_all_games.pgn").read_bytes().decode()

    def state(self):
        return json.loads((self.out / "sync_state.json").read_text())

    def edit_state(self, month, **changes):
        state = self.state()
        state["months"][month].update(changes)
        (self.out / "sync_state.json").write_text(json.dumps(state))

    def four_months(self):
        self.api.months = {f"2023/0{m}": [game(m, 1000 * m)] for m in (3, 1, 4, 2)}

    def test_first_run_headers_files_and_order(self):
        self.api.months = {"2023/02": [game(3, 300), game(2, 200)], "2023/01": [game(1, 100)]}
        code, summary = self.run_cli()
        self.assertEqual(code, 0)
        for _, headers in self.api.requests:
            self.assertEqual(headers["Accept-Encoding"], "gzip")
            self.assertIn("Tester", headers["User-Agent"])
            self.assertIn(ce.CONTACT_PLACEHOLDER, headers["User-Agent"])
        self.assertEqual(self.api.max_active, 1)
        self.assertEqual([self.pgn().index(f'"Game {n}"') for n in (1, 2, 3)],
                         sorted(self.pgn().index(f'"Game {n}"') for n in (1, 2, 3)))
        self.assertNotIn("\r", self.pgn())
        raw = json.dumps({"games": self.api.months["2023/01"]}).encode()
        self.assertEqual((self.out / "2023-01.json").read_bytes(), raw)
        entry = self.state()["months"]["2023-02"]
        self.assertEqual(entry["game_count"], 2)
        self.assertTrue(entry["etag"] and entry["last_modified"] and entry["fetched_at"])
        self.assertIn("New months fetched: 2", summary)
        self.assertIn("1970-01-01 to 1970-01-01", summary)

    def test_rerun_checks_only_latest_two_with_304(self):
        self.four_months()
        self.run_cli()
        before = self.pgn()
        code, summary = self.run_cli()
        self.assertEqual(code, 0)
        self.assertEqual(self.api.month_paths(), ["2023/03", "2023/04"])
        self.assertIn("304 not modified:   2", summary)
        self.assertIn("New months fetched: 0", summary)
        self.assertEqual(self.pgn(), before)

    def test_force_refresh_checks_all(self):
        self.four_months()
        self.run_cli()
        _, summary = self.run_cli("--force-refresh")
        self.assertEqual(len(self.api.month_paths()), 4)
        self.assertIn("304 not modified:   4", summary)

    def test_new_games_replace_read_only_pgn(self):
        self.four_months()
        self.run_cli()
        path = self.out / "Tester_all_games.pgn"
        self.assertFalse(path.stat().st_mode & stat.S_IWRITE)
        self.api.months["2023/04"].append(game(9, 9000))
        _, summary = self.run_cli()
        self.assertIn('"Game 9"', self.pgn())
        self.assertIn("Months updated:     1", summary)
        self.assertFalse(path.stat().st_mode & stat.S_IWRITE)

    def test_month_cached_while_in_progress_is_rechecked(self):
        self.four_months()
        self.run_cli()
        self.edit_state("2023-01", checked_at="2023-01-10T00:00:00+00:00")
        self.run_cli()
        self.assertEqual(self.api.month_paths(), ["2023/01", "2023/03", "2023/04"])
        self.run_cli()  # the 304 above updated checked_at, so it is settled now
        self.assertEqual(self.api.month_paths(), ["2023/03", "2023/04"])

    def test_december_month_end(self):
        entry = {"checked_at": "2024-01-02T23:00:00+00:00"}
        self.assertFalse(ce.was_checked_after_month_end("2023-12", entry))
        entry = {"checked_at": "2024-01-03T00:00:00+00:00"}
        self.assertTrue(ce.was_checked_after_month_end("2023-12", entry))

    def test_missing_or_corrupt_cache_is_downloaded_again(self):
        self.four_months()
        self.run_cli()
        (self.out / "2023-01.json").unlink()
        (self.out / "2023-04.json").write_text("{broken")
        code, summary = self.run_cli()
        self.assertEqual(code, 0)
        self.assertIn("New months fetched: 2", summary)
        self.assertIn("Total games:        4", summary)

    def test_corrupt_state_recovers(self):
        self.four_months()
        self.run_cli()
        (self.out / "sync_state.json").write_text("{broken")
        code, summary = self.run_cli()
        self.assertEqual(code, 0)
        self.assertIn("New months fetched: 4", summary)

    def test_retries_with_backoff_and_retry_after(self):
        self.four_months()
        self.api.failures[PREFIX + "2023/01"] = [(429, {"Retry-After": "42"}), (503, {}), (500, {})]
        code, _ = self.run_cli()
        self.assertEqual(code, 0)
        delays = [c.args[0] for c in self.sleep.call_args_list]
        self.assertEqual(delays[0], 42)
        self.assertTrue(4 <= delays[1] <= 5 and 8 <= delays[2] <= 10, delays)

    def test_retry_after_formats(self):
        self.assertEqual(ce.parse_retry_after("Mon, 01 Jan 2001 00:00:00 GMT"), 0)
        self.assertGreater(ce.parse_retry_after("Fri, 01 Jan 2100 00:00:00 GMT"), 0)
        self.assertEqual(ce.parse_retry_after("nonsense"), 0)
        self.assertLessEqual(ce.retry_delay(0, "999999"), ce.RETRY_AFTER_CAP)

    def test_broken_month_does_not_block_others(self):
        self.four_months()
        self.api.failures[PREFIX + "2023/01"] = [(500, {})] * 6
        code, summary = self.run_cli()
        self.assertEqual(code, 1)
        self.assertIn("Total games:        3", summary)
        self.assertIn("not synced: 2023-01", summary)
        self.assertEqual(self.run_cli()[0], 0)
        self.assertIn('"Game 1"', self.pgn())

    def test_persistent_429_stops_the_run(self):
        self.four_months()
        self.api.failures[PREFIX + "2023/02"] = [(429, {})] * 6
        code, summary = self.run_cli()
        self.assertEqual(code, 1)
        self.assertNotIn("2023/03", self.api.month_paths())
        self.assertIn("3 month(s) not synced", summary)

    def test_invalid_body_keeps_cached_month(self):
        self.four_months()
        self.run_cli()
        self.api.months["2023/04"] = b"<html>oops</html>"
        code, summary = self.run_cli()
        self.assertEqual(code, 1)
        self.assertIn("Total games:        4", summary)

    def test_deduplicates_by_uuid_or_url(self):
        self.api.months = {
            "2023/01": [game(1, 100), game(2, 200)],
            "2023/02": [game(1, 100, url="https://other"), game(2, 200, uuid=None), game(3, 300)],
        }
        _, summary = self.run_cli()
        self.assertIn("Total games:        3", summary)
        self.assertIn("Duplicates removed: 2", summary)

    def test_bad_records_are_logged_not_fatal(self):
        self.api.months = {"2023/01": [
            game(1, 100), game(2, 200, pgn=None), game(3, 300, pgn="  "), game(4, 400, pgn="1. e4 e5"),
            game(5, 500, pgn=7), None, "text", game(6, None), game(7, 700, pgn='[Event "Cut off"]\n\n1. e4'),
        ]}
        code, summary = self.run_cli()
        self.assertEqual(code, 0)
        self.assertIn("Total games:        3", summary)
        self.assertIn("PGN issues:         8 (6 games skipped)", summary)
        issues = (self.out / "pgn_issues.log").read_text()
        self.assertEqual(issues.count("missing PGN"), 3)
        self.assertIn("no end_time", issues)
        self.assertIn("no result", issues)

    def test_missing_clocks_and_variants(self):
        fen = '[Variant "Chess960"]\n[SetUp "1"]\n[FEN "nrbbqnkr/pppppppp/8/8/8/8/PPPPPPPP/NRBBQNKR w HBhb - 0 1"]\n\n1. e4 1-0\n'
        self.api.months = {"2023/01": [
            game(1, 100), game(2, 200, clock=False, time_class="daily"),
            game(3, 300, rules="chess960", pgn=fen),
        ]}
        _, summary = self.run_cli()
        self.assertIn("Total games:        3 (1 variant)", summary)
        self.assertIn("Missing clocks:     2 (1 daily)", summary)
        self.assertIn(fen.strip(), self.pgn())

    def test_folder_of_another_player_is_refused(self):
        self.four_months()
        self.run_cli()
        self.assertEqual(self.run_cli(username="someone")[0], 1)
        self.assertEqual(self.api.requests, [])

    def test_unknown_player_and_no_games(self):
        self.api.failures[PREFIX + "archives"] = [(404, {})]
        self.assertEqual(self.run_cli()[0], 1)
        code, summary = self.run_cli()
        self.assertEqual(code, 0)
        self.assertIn("not written (no games)", summary)

    def test_bad_username_is_rejected(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            ce.parse_args(["--username", "../evil"])


if __name__ == "__main__":
    unittest.main()

"""Offline tests for the position index and for move durations.

    python -m unittest test_position_index
"""

import contextlib
import io
import logging
import tempfile
import unittest
from pathlib import Path

import chess

import chess_archive as archive
import position_index as index

START = chess.STARTING_FEN


def clocked(*clocks, color="white"):
    """Moves as replay() returns them, alternating colors."""
    colors = ("white", "black") if color == "white" else ("black", "white")
    return [{"color": colors[i % 2], "clock": clock} for i, clock in enumerate(clocks)]


class MoveDurationTest(unittest.TestCase):
    def durations(self, clocks, control, time_class="blitz", **kwargs):
        return archive.move_durations(clocked(*clocks, **kwargs), control, time_class)

    def test_each_side_is_measured_against_its_own_clock(self):
        self.assertEqual(self.durations([180, 178.5, 170, 178.4], "180"), [0, 1.5, 10, 0.1])
        self.assertEqual(self.durations([180, 178.5], "180", color="black"), [0, 1.5])

    def test_increment_is_added_back(self):
        self.assertEqual(self.durations([181.9, 182, 178.9, 175], "180+2"), [0.1, 0, 5, 9])
        self.assertEqual(self.durations([60.4], "60+0.5"), [0.1])

    def test_unknown_time_control_falls_back(self):
        # No starting time, so first moves are unknown; later ones have a difference.
        for control in ("", None, "-", "?", "40/7200:3600"):
            with self.subTest(control):
                self.assertEqual(self.durations([100, 90, 95, 80], control), [None, None, 5, 10])

    def test_missing_clocks_never_merge_two_moves(self):
        self.assertEqual(self.durations([180, 180, None, 170, 150, 160, 140], "180"),
                         [0, 0, None, 10, None, 10, 10])
        self.assertEqual(self.durations([None, None], "180"), [None, None])

    def test_added_time_is_unknown_but_rounding_is_zero(self):
        self.assertEqual(self.durations([180.1, 180, 195], "180"), [0, 0, None])

    def test_daily_tags_are_durations_already(self):
        self.assertEqual(self.durations([5, 90000, None], "1/259200", "daily"), [5, 90000, None])


class PositionTest(unittest.TestCase):
    def test_published_polyglot_hashes(self):
        # From the Polyglot book format description.
        for fen, expected in {
            START: "463b96181691fc9c",
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1": "823c9b50fd114196",
            "rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3": "22a48b5a8e47ff78",
        }.items():
            self.assertEqual(index.to_hex(index.parse_position(fen)), expected)

    def test_position_can_be_given_as_fen_hex_or_decimal(self):
        stored = index.parse_position("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -")  # no counters
        self.assertLess(stored, 0)  # above 2**63, so stored as a negative number
        for text in ("823c9b50fd114196", "0x823C9B50FD114196", str(0x823C9B50FD114196), " 823c9b50fd114196 "):
            self.assertEqual(index.parse_position(text), stored)
        for text in ("", "hello", "823c9b50", str(1 << 64), "9/8 w - -"):
            with self.subTest(text), self.assertRaises(ValueError):
                index.parse_position(text)

    def test_fen_keeps_the_hash_when_the_en_passant_pawn_is_pinned(self):
        board = chess.Board("8/3p4/8/K3P2r/8/8/8/4k3 b - - 0 1")
        board.push_uci("d7d5")
        self.assertIn(" - ", board.fen().split(" ", 2)[2])  # the default FEN drops it
        self.assertEqual(index.parse_position(index.position_fen(board)),
                         index.to_signed(chess.polyglot.zobrist_hash(board)))

    def test_pawn_structure_ignores_everything_but_pawns(self):
        value = index.pawn_structure_hash(chess.Board())
        self.assertEqual(value, index.pawn_structure_hash(chess.Board("4k3/pppppppp/8/8/8/8/PPPPPPPP/4K3 b - - 0 1")))
        self.assertNotEqual(value, index.pawn_structure_hash(chess.Board("4k3/pppppppp/8/8/4P3/8/PPPP1PPP/4K3 b - - 0 1")))
        self.assertEqual(index.pawn_structure_hash(chess.Board("4k3/8/8/8/8/8/8/4K2R w - - 0 1")), 0)

    def test_material(self):
        self.assertEqual(index.material_balance(chess.Board()), 0)
        self.assertEqual(index.material_balance(chess.Board("q3k3/8/8/8/8/8/PP6/RNB1K3 w - - 0 1")), 4)

    def test_endgame_classes(self):
        for placement, expected in {
            "4k3/pppp4/8/8/8/8/PPPP4/4K3": "K+P",
            "4k3/8/8/8/8/8/P7/4K3": "K+P",  # also few pieces: the specific class wins
            "r3k3/pppp4/8/8/8/8/PPPP4/R3K3": "R+P",
            "rr2k3/pppp4/8/8/8/8/PPPP4/R3K3": "R+P",
            "4k3/pppppp2/8/8/8/8/PPPP4/R3K3": "none",  # rook against pawns
            "2b1k3/pppp4/8/8/8/8/PPPP4/2B1K3": "opposite_colored_bishops",
            "2b1k3/pppp4/8/8/8/8/PPPP4/4KB2": "none",  # both on light squares
            "2b1k3/pppp4/8/8/8/8/PPPP4/2B1KN2": "none",
            "r3k3/8/8/8/8/8/8/R3K3": "tablebase_le_7",
            "4k3/8/8/8/8/8/8/4K3": "tablebase_le_7",
            "qrb1k3/8/8/8/8/8/8/QR2K3": "tablebase_le_7",
            "qrb1k3/8/8/8/8/8/8/QRB1K3": "none",  # eight pieces
        }.items():
            with self.subTest(placement):
                self.assertEqual(index.endgame_class(chess.Board(f"{placement} w - - 0 1")), expected)
        self.assertEqual(index.endgame_class(chess.Board("4k3/8/8/8/8/8/8/4K2R w K - 0 1")), "none")


class IndexTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.profiles = Path(tmp.name)
        (self.profiles / "Tester").mkdir()
        self.db = self.profiles / "Tester/archive.db"
        self.conn = archive.connect(self.db)
        self.addCleanup(self.conn.close)
        logging.disable(logging.CRITICAL)
        self.addCleanup(logging.disable, logging.NOTSET)

    def add(self, time, moves, headers="", time_class="blitz"):
        """Add a game directly; its id is returned."""
        with self.conn:
            return self.conn.execute(
                "INSERT INTO games (url, month, record_hash, end_time, sort_time, time_class, rules, has_clk,"
                " own_moves, low_clock_moves, pgn) VALUES (?, '2023-01', '', ?, ?, ?, 'chess', 0, 0, 0, ?)",
                (f"https://www.chess.com/game/live/{time}", time, time, time_class,
                 f'[Event "x"]\n{headers}\n{moves} *')).lastrowid

    def novelty(self, game_id):
        return index.game_index(self.conn, game_id)["novelty_ply"]

    def fens(self, game_id):
        return [r[0] for r in self.conn.execute(
            "SELECT fen FROM positions WHERE game_id = ? ORDER BY ply", (game_id,))]

    def test_positions_match_the_board_including_custom_starts(self):
        for headers, moves in (
            ("", "1. e4 (1. d4 d5) 1... e5 2. Nf3"),
            ('[SetUp "1"]\n[FEN "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/R1BQKB1R w KQkq - 0 1"]\n', "1. e4 e5 2. Bc4"),
            ('[Variant "Chess960"]\n[SetUp "1"]\n[FEN "1k5r/8/8/8/8/8/8/1K4R1 w Gh - 0 1"]\n', "1. O-O Kc7"),
        ):
            with self.subTest(headers):
                game_id = self.add(100, moves, headers)
                index.index_positions(self.conn)
                pgn = self.conn.execute("SELECT pgn FROM games WHERE id = ?", (game_id,)).fetchone()[0]
                self.assertEqual(self.fens(game_id), archive.replay(pgn)["fens"])
                self.assertGreaterEqual(len(self.fens(game_id)), 3)
                for row in self.conn.execute("SELECT fen, zobrist FROM positions WHERE game_id = ?", (game_id,)):
                    self.assertEqual(index.parse_position(row["fen"]), row["zobrist"])

    def test_variants_and_unreadable_moves(self):
        house = self.add(100, "1. e4 e5", '[Variant "Crazyhouse"]\n')
        unknown = self.add(200, "1. e4 e5", '[Variant "Bughouse"]\n')
        broken = self.add(300, "1. e4 e5 2. Ke5 Nc6")
        result = index.index_positions(self.conn)
        self.assertEqual((result.indexed, result.unsupported, result.incomplete), (1, 2, 1))
        self.assertIn("crazyhouse", index.game_index(self.conn, house)["skipped"])
        self.assertEqual(self.fens(unknown), [])
        self.assertEqual(len(self.fens(broken)), 3)
        self.assertEqual(index.index_positions(self.conn).unchanged, 3)  # variants aren't tried again

    def test_only_new_and_changed_games_are_indexed(self):
        first, _ = self.add(100, "1. e4 e5"), self.add(200, "1. d4 d5")
        self.assertEqual(index.index_positions(self.conn).indexed, 2)
        self.add(300, "1. c4")
        with self.conn:
            self.conn.execute("UPDATE games SET pgn = replace(pgn, 'e5', 'c5 2. Nf3') WHERE id = ?", (first,))
        result = index.index_positions(self.conn)
        self.assertEqual((result.indexed, result.unchanged), (2, 1))
        self.assertEqual(len(self.fens(first)), 4)
        with self.conn:
            self.conn.execute("UPDATE position_games SET indexer_version = 0 WHERE game_id = ?", (first,))
        self.assertEqual(index.index_positions(self.conn).indexed, 1)

    def test_limit_continues_and_time_class_selects(self):
        games = [self.add(t, "1. e4", time_class=c) for t, c in ((300, "blitz"), (100, "blitz"), (200, "daily"))]
        result = index.index_positions(self.conn, "blitz", 1)
        self.assertEqual((result.indexed, result.remaining), (1, 1))
        self.assertIsNone(index.game_index(self.conn, games[0]))
        self.assertIsNotNone(index.game_index(self.conn, games[1]))  # the oldest first
        result = index.index_positions(self.conn, "blitz", 1)
        self.assertEqual((result.indexed, result.unchanged, result.remaining), (1, 1, 0))
        self.assertIsNone(index.game_index(self.conn, games[2]))

    def test_novelty_is_the_first_position_never_reached_before(self):
        first = self.add(100, "1. e4 e5 2. Nf3 Nc6")
        same = self.add(200, "1. e4 e5 2. Nf3 Nc6")
        # Another move order: only the first position on the way is new.
        transposed = self.add(300, "1. Nf3 Nc6 2. e4 e5 3. Bb5")
        later = self.add(400, "1. e4 e5 2. Nf3 Nf6")
        index.index_positions(self.conn)
        self.assertEqual([self.novelty(g) for g in (first, same, transposed, later)], [1, None, 1, 4])
        # An older game that arrives later takes the novelty away.
        self.add(50, "1. e4 e5 2. Nf3 Nf6")
        index.index_positions(self.conn)
        self.assertEqual([self.novelty(g) for g in (first, same, later)], [4, None, None])

    def test_find_games_by_fen_or_hash(self):
        self.add(100, "1. e4 e5 2. Nf3")
        self.add(200, "1. Nf3 e5 2. e4 Nc6 3. Ng1 Nb8 4. Nf3")
        self.add(300, "1. d4")
        index.index_positions(self.conn)
        # The same position by two move orders, and twice in the second game.
        found = index.find_games(self.conn, "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 9 9")
        self.assertEqual((found["total"], [g["match_ply"] for g in found["games"]]), (2, [3, 3]))
        self.assertEqual(index.find_games(self.conn, "463b96181691fc9c")["total"], 3)
        # The other side to move is another position.
        self.assertEqual(index.find_games(self.conn, START.replace(" w ", " b "))["total"], 0)

    def run_cli(self, *args):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = index.main(["--profiles-dir", str(self.profiles), *args])
        return code, out.getvalue()

    def test_command_line(self):
        self.add(100, "1. e4")
        self.add(200, "1. e4")
        code, text = self.run_cli("--username", "tester", "--limit-games", "1")
        self.assertEqual(code, 0)
        self.assertIn("Indexed: 1 ", text)
        self.assertIn("Remaining: 1", text)
        self.run_cli("--username", "tester")
        code, text = self.run_cli("--username", "tester", "--find", START)
        self.assertIn("2 game(s) reach this position", text)
        self.assertEqual(self.run_cli("--username", "tester", "--find", "nonsense")[0], 1)
        self.assertEqual(self.run_cli("--username", "nobody")[0], 1)
        with self.assertRaises(SystemExit):
            self.run_cli("--username", "tester", "--limit-games", "0")

    def test_a_database_from_before_the_index_is_upgraded_in_place(self):
        game_id = self.add(100, "1. e4")
        archive.save_annotations(self.conn, game_id, "keep me", ["mine"])
        self.conn.executescript("DROP TABLE positions; DROP TABLE position_games; PRAGMA user_version = 1")
        self.conn.close()
        self.conn = archive.connect(self.db)
        self.addCleanup(self.conn.close)
        self.assertEqual(index.index_positions(self.conn).indexed, 1)
        game = archive.get_game(self.conn, game_id)
        self.assertEqual((game["note"], game["tags"]), ("keep me", ["mine"]))


if __name__ == "__main__":
    unittest.main()

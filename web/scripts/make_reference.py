"""Writes test/reference.json: what the Python version makes of some made-up games.

    python web/scripts/make_reference.py

The web version has to agree with it. Run it again after changing the games here,
or after changing how the Python version reads them.
"""

import json
import random
import sys
from datetime import datetime
from pathlib import Path

import chess
import chess.pgn

WEB = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(WEB.parent))
import chess_archive as archive  # noqa: E402
import move_quality as quality  # noqa: E402
import position_index  # noqa: E402

HEAD = '[Event "x"]\n[Site "Chess.com"]\n[White "Tester"]\n[Black "Rival"]\n[Result "*"]\n'


def random_game(seed: int, chess960: bool = False, plies: int = 160) -> str:
    """Random moves reach castling, en passant, promotions and bare endgames."""
    rng = random.Random(seed)
    board = chess.Board.from_chess960_pos(rng.randrange(960)) if chess960 else chess.Board()
    game = chess.pgn.Game()
    game.headers["Site"] = "Chess.com"
    game.setup(board)
    node = game
    for _ in range(plies):
        moves = list(board.legal_moves)
        if not moves or board.is_insufficient_material():
            break
        special = [m for m in moves if board.is_castling(m) or board.is_en_passant(m) or m.promotion]
        captures = [m for m in moves if board.is_capture(m)]
        move = rng.choice(special or (captures if rng.random() < 0.5 else None) or moves)
        node = node.add_variation(move)
        board.push(move)
    return str(game)


PGNS = {
    "clocks, comments, variations": HEAD + '[TimeControl "180+2"]\n\n1. e4 {[%clk 0:03:01.5]} 1... c5 $1 {good [%clk 0:02:58]} '
        '(1... e5 {[%clk 0:00:01]} 2. Nf3 (2. d4)) 2. Nf3 {[%clk 0:02:40]} 2... d6 ; a remark\n3. d4 {[%clk 1:02:41]} cxd4 *',
    "unreadable move": HEAD + "\n1. e4 e5 2. Ke3 Nc6 *",
    "black moves first": HEAD + '[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/4P3/4K3 b - - 0 40"]\n\n40... Kd7 41. e4 Kd6 *',
    "knight odds": HEAD + '[SetUp "1"]\n[FEN "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/R1BQKB1R w KQkq - 0 1"]\n\n1. e4 e5 2. Bc4 Nf6 3. Qe2 Bc5 4. Qf3 O-O *',
    "castling both ways": HEAD + "\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. O-O d6 5. d3 Bg4 6. h3 Qd7 7. a3 O-O-O *",
    "pinned en passant": HEAD + '[SetUp "1"]\n[FEN "4k3/8/8/KP5r/8/8/2p5/8 w - - 0 1"]\n\n1. b6 *',
    "en passant that a pin forbids": HEAD + '[SetUp "1"]\n[FEN "4k3/2p5/8/KP5r/8/8/8/8 b - - 0 1"]\n\n1... c5 2. Ka6 *',
    "Chess960": HEAD + '[Variant "Chess960"]\n[SetUp "1"]\n[FEN "bqnrkrnb/pppppppp/8/8/8/8/PPPPPPPP/BQNRKRNB w KQkq - 0 1"]\n\n'
        "1. g3 g6 2. Nf3 Nf6 3. O-O O-O 4. Nb3 Nb6 *",
    "crazyhouse": HEAD + '[Variant "Crazyhouse"]\n\n1. e4 d5 2. Nc3 d4 3. Nf3 dxc3 4. bxc3 N@f4 *',
    "king of the hill": HEAD + '[Variant "King of the Hill"]\n\n1. e4 e5 2. Ke2 *',
    "three-check": HEAD + '[Variant "Three-check"]\n\n1. e4 e5 2. Bc4 Nc6 3. Bxf7+ Kxf7 *',
    "atomic": HEAD + '[Variant "Atomic"]\n\n1. Nf3 f6 2. Nd4 c6 3. Ne6 dxe6 *',
    "unknown variant": HEAD + '[Variant "Bughouse"]\n\n1. e4 e5 *',
    "no moves": HEAD + "\n*",
    **{f"random {seed}": random_game(seed) for seed in range(12)},
    **{f"random Chess960 {seed}": random_game(seed, True) for seed in range(8)},
}

POSITIONS = ["rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1", "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -",
             "4k3/8/8/8/3pP3/8/8/4K3 b - e3 0 1", "463b96181691fc9c", "0x1F", "5060803636482931868", "r3k2r/8/8/8/8/8/8/R3K2R w Kq - 3 9"]


def score(value) -> quality.Score:
    return quality.Score(*value)


def main() -> None:
    games = {}
    for name, pgn in PGNS.items():
        index = position_index.read_positions(pgn)
        shown = archive.replay(pgn)
        headers, movetext = archive.split_pgn(pgn)
        games[name] = {
            "pgn": pgn, "skipped": bool(index.skipped), "incomplete": index.incomplete,
            "positions": [[fen, position_index.to_hex(z), position_index.to_hex(p), m, n, e] for _, fen, z, p, m, n, e in index.rows],
            "replay": {**shown, "warning": bool(shown["warning"])},
            "columns": archive.move_columns(headers, movetext, "black", "blitz"),
            "durations": archive.move_durations(shown["moves"], headers.get("TimeControl"), "blitz"),
        }
        games[name]["columns"]["own_clocks"] = json.loads(games[name]["columns"]["own_clocks"])

    values = [(0,), (35,), (-120,), (290,), (310,), (-310,), (950,), (5000,), (None, 3), (None, -2), (10000, 0), (-10000, 0)]
    grades = [{"before": a, "after": b, "white": white, "grade": vars(quality.grade_move(score(a), score(b), white))}
              for a in values for b in values for white in (True, False)]
    texts = [{"score": v, "text": quality.Score(*v, *([None] * (2 - len(v))), "a2a3").text(), "chance": score(v).white_chance()}
             for v in values]
    boards, moves = archive.read_boards(PGNS["random 1"])
    rng = random.Random(5)
    scores = [quality.Score(rng.randint(-900, 900), None, "a2a3", "a3") for _ in boards]
    periods = [{"period": p, "start": archive.period_start(p, datetime(*now)).strftime("%Y-%m-%d %H:%M")}
               | {"now": list(now)} for now in ((2026, 3, 31, 12, 30), (2024, 2, 29, 0, 5), (2026, 1, 15, 8, 0))
               for p in ("1d", "45d", "1m", "3m", "13m", "1y", "2y")]
    data = {
        "games": games, "grades": grades, "texts": texts, "periods": periods,
        "graded_game": {"pgn": PGNS["random 1"], "scores": [s.cp for s in scores], "rows": quality.grade_game(boards, moves, scores)},
        "hashes": {text: position_index.to_hex(position_index.parse_position(text)) for text in POSITIONS},
    }
    path = WEB / "test" / "reference.json"
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8", newline="\n")
    print(f"{path}: {len(games)} games, {path.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()

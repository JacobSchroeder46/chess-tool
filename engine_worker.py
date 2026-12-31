"""Runs Stockfish in the background, one game at a time.

Games come from two queues: ones the user picked, which go first, and batches of
filtered games. The engine is kept open while there is work and closed after it.
Results are stored per game, depth and PGN, so a deeper run adds to a shallower one.
"""

from __future__ import annotations

import threading
import time
from collections import deque
from contextlib import closing
from dataclasses import asdict, dataclass, field
from pathlib import Path

import chess
import chess.engine

import chess_archive as archive
import move_quality as quality

HASH_MB = 128
LINE_MOVES = 6  # how much of the engine's line to keep


class Cancelled(Exception):
    pass


class Unsupported(Exception):
    pass


@dataclass
class AnalysisJob:
    state: str = "queued"  # queued, running, done, failed or cancelled
    done: int = 0          # positions
    total: int = 0
    error: str | None = None
    depth: int = 0


@dataclass
class Batch:
    depth: int
    total: int                # games queued
    already_analyzed: int = 0  # matching games left out because they have this depth
    state: str = "running"    # running, done, failed or cancelled
    done: int = 0
    failed: int = 0
    seconds: float = 0.0      # spent on finished games, for the time estimate
    error: str | None = None


@dataclass
class Task:
    username: str
    db_path: Path
    game_id: int
    command: list[str]
    depth: int
    seconds: float  # limit per position
    label: str = ""
    batch: Batch | None = None
    job: AnalysisJob = field(default_factory=AnalysisJob)
    cancelled: bool = False


# --- Engine ----------------------------------------------------------------

def open_engine(command: list[str]) -> chess.engine.SimpleEngine:
    engine = chess.engine.SimpleEngine.popen_uci(command)
    if "Hash" in engine.options:
        engine.configure({"Hash": HASH_MB})
    return engine


def score_position(engine, board: chess.Board, depth: int, seconds: float, game=None) -> tuple[quality.Score, bool]:
    """Return (score, whether the time limit cut the search short)."""
    if board.is_checkmate():
        return quality.Score(quality.CHECKMATE_CP * (-1 if board.turn else 1), 0), False
    if board.is_game_over():
        return quality.Score(0), False
    started = time.monotonic()
    info = engine.analyse(board, chess.engine.Limit(depth=depth, time=seconds), game=game)
    capped = info.get("depth", depth) < depth and time.monotonic() - started >= seconds * 0.9
    score, line, after = info["score"].white(), [], board.copy(stack=False)
    for move in info.get("pv", [])[:LINE_MOVES]:
        line.append(after.san(move))
        after.push(move)
    best = info["pv"][0].uci() if line else None
    return quality.Score(score.score(), score.mate(), best, " ".join(line) or None), capped


def evaluate_once(command: list[str], board: chess.Board, depth: int, seconds: float) -> quality.Score:
    """Evaluate a single position in an engine of its own, next to the queue."""
    with open_engine(command) as engine:
        return score_position(engine, board, depth, seconds)[0]


# --- Queue -----------------------------------------------------------------

class AnalysisQueue:
    def __init__(self) -> None:
        self.changed = threading.Condition()  # guards everything below
        self.selected: deque[Task] = deque()
        self.batched: deque[Task] = deque()
        self.current: Task | None = None
        self.jobs: dict[tuple[str, int], AnalysisJob] = {}
        self.batches: dict[str, Batch] = {}
        self.worker: threading.Thread | None = None

    def status(self, username: str, game_id: int) -> AnalysisJob | None:
        return self.jobs.get((username, game_id))

    def batch_status(self, username: str) -> dict | None:
        with self.changed:
            batch = self.batches.get(username)
            if batch is None:
                return None
            task = self.current if self.current and self.current.batch is batch else None
            current = {"game": task.label, "done": task.job.done, "total": task.job.total} if task else None
            return {**asdict(batch), "current": current}

    def add(self, task: Task) -> AnalysisJob:
        """Queue one game ahead of any batch."""
        key = (task.username, task.game_id)
        with self.changed:
            job = self.jobs.get(key)
            if job and job.state == "running":
                return job
            if job and job.state == "queued":
                # Already waiting: move it to the front, at the deeper of the two depths.
                waiting = next((t for t in (*self.selected, *self.batched) if t.job is job), None)
                if waiting:
                    waiting.depth = job.depth = max(waiting.depth, task.depth)
                    if waiting in self.batched:
                        self.batched.remove(waiting)
                        self.selected.append(waiting)
                return job
            self._put(self.selected, task)
            return task.job

    def add_batch(self, username: str, tasks: list[Task], batch: Batch) -> bool:
        """Queue several games. False if this player's previous batch is still running."""
        with self.changed:
            previous = self.batches.get(username)
            if previous and previous.state == "running":
                return False
            self.batches[username] = batch
            for task in tasks:
                task.batch = batch
                job = self.jobs.get((username, task.game_id))
                if job and job.state in ("queued", "running"):  # picked by hand just before
                    batch.total -= 1
                else:
                    self._put(self.batched, task)
            if batch.total == 0:
                batch.state = "done"
            return True

    def _put(self, target: deque, task: Task) -> None:
        task.job.depth = task.depth
        self.jobs[task.username, task.game_id] = task.job
        target.append(task)
        if self.worker is None:
            self.worker = threading.Thread(target=self._work, daemon=True)
            self.worker.start()
        self.changed.notify_all()

    def cancel(self, username: str | None = None) -> None:
        """Drop a player's waiting games and stop the running one (None: everyone's)."""
        with self.changed:
            for waiting in (self.selected, self.batched):
                for task in [t for t in waiting if username in (None, t.username)]:
                    waiting.remove(task)
                    task.job.state = "cancelled"
            if self.current and username in (None, self.current.username):
                self.current.cancelled = True  # noticed before the next position
            for name, batch in self.batches.items():
                if username in (None, name) and batch.state == "running":
                    batch.state = "cancelled"

    def _next(self, wait: bool) -> Task | None:
        with self.changed:
            while not (self.selected or self.batched):
                if not wait:
                    return None
                self.changed.wait()
            self.current = (self.selected or self.batched).popleft()
            self.current.job.state = "running"
            return self.current

    def _work(self) -> None:
        engine, command = None, None
        while True:
            task = self._next(wait=engine is None)
            if task is None or command != task.command:
                engine = self._close(engine)
            if task is None:
                continue
            started, state, error, broken = time.monotonic(), "done", None, False
            try:
                if engine is None:
                    broken = True  # until it has started
                    engine, command = open_engine(task.command), task.command
                    broken = False
                self._analyze(engine, task)
            except Cancelled:
                state = "cancelled"
            except Exception as exc:  # shown in the UI, then on to the next game
                state, error = "failed", str(exc) if isinstance(exc, Unsupported) else f"{type(exc).__name__}: {exc}"
                if not isinstance(exc, Unsupported):
                    engine = self._close(engine)  # it may have crashed: start afresh
            self._finish(task, state, error, time.monotonic() - started, broken)

    def _finish(self, task: Task, state: str, error: str | None, seconds: float, broken: bool) -> None:
        with self.changed:
            self.current = None
            task.job.error, task.job.state = error, state
            batch = task.batch
            if batch is None:
                return
            batch.error = error or batch.error
            if state == "done":
                batch.done += 1
                batch.seconds += seconds
            elif state == "failed":
                batch.failed += 1
            if broken and batch.state == "running":  # no engine: the other games would fail too
                batch.state = "failed"
                for other in [t for t in self.batched if t.batch is batch]:
                    self.batched.remove(other)
                    other.job.state = "cancelled"
            if batch.state == "running" and batch.done + batch.failed >= batch.total:
                batch.state = "done"

    @staticmethod
    def _close(engine) -> None:
        if engine is not None:
            try:
                engine.quit()
            except (chess.engine.EngineError, TimeoutError):
                engine.close()

    @staticmethod
    def _analyze(engine, task: Task) -> None:
        with closing(archive.connect(task.db_path)) as conn:
            row = conn.execute("SELECT pgn FROM games WHERE id = ?", (task.game_id,)).fetchone()
        if row is None:
            raise Unsupported("The game is no longer in the archive")
        boards, moves = archive.read_boards(row["pgn"])
        if not moves:
            raise Unsupported("Only standard and Chess960 games with moves can be analyzed")
        task.job.total = len(boards)
        scores, capped = [], 0
        for board in boards:
            if task.cancelled:
                raise Cancelled
            score, was_capped = score_position(engine, board, task.depth, task.seconds, game=task)
            scores.append(score)
            capped += was_capped
            task.job.done += 1
        name = engine.id.get("name", "Unknown engine")
        with closing(archive.connect(task.db_path)) as conn:
            archive.save_analysis(conn, task.game_id, row["pgn"], name, task.depth, capped,
                                  quality.grade_game(boards, moves, scores))

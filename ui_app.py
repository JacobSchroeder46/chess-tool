#!/usr/bin/env python3
"""Local web UI for an archive of Chess.com and Lichess games.

    python -m pip install -r requirements.txt
    python ui_app.py                      then open http://127.0.0.1:8765

Each profile is a folder: profiles/{username}/export (written only by
chesscom_export.py), archive.db (search index, notes, evaluations) and
profile.json. Stockfish is optional; it is found through --stockfish,
STOCKFISH_PATH, PATH, winget or an "engines" folder next to this file.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import threading
from collections.abc import Callable
from contextlib import asynccontextmanager, closing
from dataclasses import asdict, dataclass, field, replace
from datetime import date
from itertools import chain
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit

import chess
import chess.svg
import chess.variant
import uvicorn
from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, Field, StringConstraints, ValidationError
from starlette.middleware.trustedhost import TrustedHostMiddleware

import chess_archive as archive
import chesscom_export as ce
import coaching
import lichess_import
import position_index
import puzzle_history
import trends
import user_data
from engine_worker import AnalysisJob, AnalysisQueue, Batch, Task

HERE = Path(__file__).resolve().parent
EXPORTER = HERE / "chesscom_export.py"
STATIC = HERE / "static"
EMAIL_RE = re.compile(r"[^@\s()]+@[^@\s()]+\.[^@\s()]+")
# Windows treats these as devices, not folders.
RESERVED_NAMES = {"con", "prn", "aux", "nul", *(f"{d}{n}" for d in ("com", "lpt") for n in range(1, 10))}


@dataclass
class Config:
    profiles_dir: Path = HERE / "profiles"
    stockfish: list[str] | None = None  # command line; None = search for it
    depth: int = 14
    seconds_per_position: float = 10.0  # upper limit for hard positions


config = Config()


# --- Profiles --------------------------------------------------------------

@dataclass
class Profile:
    username: str
    contact_email: str
    folder: Path
    lichess_username: str = ""  # as last used for an import

    @property
    def export_dir(self) -> Path:
        return self.folder / "export"

    @property
    def db_path(self) -> Path:
        return self.folder / "archive.db"

    def save(self) -> None:
        data = {"username": self.username, "contact_email": self.contact_email,
                "lichess_username": self.lichess_username}
        ce.atomic_write(self.folder / "profile.json", json.dumps(data, indent=2).encode())


def list_profiles() -> list[Profile]:
    profiles = []
    for path in sorted(config.profiles_dir.glob("*/profile.json")):
        try:
            data = json.loads(path.read_bytes())
            profiles.append(Profile(data["username"], data.get("contact_email", ""), path.parent,
                                    data.get("lichess_username", "")))
        except (OSError, ValueError, KeyError, TypeError) as exc:
            print(f"Ignoring {path}: {exc}", file=sys.stderr)
    return profiles


def get_profile(username: str) -> Profile:
    """Look the name up among existing profiles; it is never used to build a path."""
    for profile in list_profiles():
        if profile.username.lower() == username.lower():
            return profile
    raise HTTPException(404, f"No profile named '{username}'")


def clean_email(value: str) -> str:
    value = value.strip()
    if value and not (value.isascii() and value.isprintable() and EMAIL_RE.fullmatch(value)):
        raise HTTPException(400, "That doesn't look like an email address")
    return value


ProfileDep = Annotated[Profile, Depends(get_profile)]


# --- Sync ------------------------------------------------------------------

@dataclass
class SyncJob:
    source: str = "Chess.com"
    # idle, running, indexing, done, incomplete (some months missing) or failed
    state: str = "idle"
    exit_code: int | None = None
    lines: list[str] = field(default_factory=list)
    index: dict | None = None
    positions: dict | None = None
    error: str | None = None


class SyncManager:
    """Runs the exporter and imports, one at a time across all profiles.

    Both sites ask for serial requests, so two profiles must not sync at once.
    """

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.jobs: dict[str, SyncJob] = {}
        self.active: str | None = None
        self.process: subprocess.Popen | None = None

    def status(self, profile: Profile) -> SyncJob:
        return self.jobs.get(profile.username) or SyncJob()

    def start(self, profile: Profile, source: str = "Chess.com", load: Callable | None = None) -> SyncJob:
        """Run load(profile, job), which returns the final state, then index what it brought."""
        with self.lock:
            if self.active:
                raise HTTPException(409, f"A sync for '{self.active}' is still running")
            self.active = profile.username
            job = self.jobs[profile.username] = SyncJob(source, "running")
        threading.Thread(target=self._run, args=(profile, job, load or self._load_chesscom), daemon=True).start()
        return job

    def _load_chesscom(self, profile: Profile, job: SyncJob) -> str:
        self._export(profile, job)
        incomplete = any(line.startswith("INCOMPLETE") for line in job.lines)
        # Index even after a failure: months that did arrive are complete.
        job.state = "indexing"
        with closing(archive.connect(profile.db_path)) as conn:
            job.index = asdict(archive.index_export(
                conn, profile.export_dir, profile.username,
                lambda month: job.lines.append(f"Indexing {month}")))
        return "done" if job.exit_code == 0 else "incomplete" if incomplete else "failed"

    def _run(self, profile: Profile, job: SyncJob, load: Callable) -> None:
        final = "failed"
        try:
            outcome = load(profile, job)
            job.state = "indexing"
            with closing(archive.connect(profile.db_path)) as conn:
                job.positions = asdict(position_index.index_positions(
                    conn, on_progress=lambda done: job.lines.append(f"Indexing positions: {done} games")))
                job.lines.append(f"Positions indexed: {job.positions['indexed']} new or changed games")
            final = outcome
        except lichess_import.ImportProblem as exc:
            job.error = str(exc)
        except Exception as exc:  # shown in the UI; a thread has nowhere else to report
            job.error = f"{type(exc).__name__}: {exc}"
        finally:
            with self.lock:
                self.active = None
            job.state = final

    def _export(self, profile: Profile, job: SyncJob) -> None:
        # --name=value, so a username starting with "-" isn't read as an option.
        command = [sys.executable, "-u", str(EXPORTER), f"--username={profile.username}",
                   f"--out-dir={profile.export_dir}"]
        if profile.contact_email:
            command.append(f"--contact={profile.contact_email}")
        with subprocess.Popen(
            command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            encoding="utf-8", errors="replace", env={**os.environ, "PYTHONIOENCODING": "utf-8"},
        ) as process:
            self.process = process
            for line in process.stdout:
                if line.strip():
                    job.lines.append(line.rstrip())
        self.process = None
        job.exit_code = process.returncode

    def shutdown(self) -> None:
        # Safe at any point: the exporter saves after each month and resumes.
        if process := self.process:
            process.terminate()


# --- Stockfish -------------------------------------------------------------

def find_stockfish() -> list[str] | None:
    if config.stockfish:
        return config.stockfish
    path = os.environ.get("STOCKFISH_PATH") or shutil.which("stockfish")
    if path and Path(path).is_file():
        return [path]
    # Downloads and winget keep the release name, e.g. stockfish-windows-x86-64.exe,
    # which a plain PATH lookup misses. Looking in winget's own folder also finds
    # an install made after this app (and so its copy of PATH) was started.
    pattern = "stockfish*.exe" if os.name == "nt" else "stockfish*"
    folders = [Path(p) for p in os.environ.get("PATH", "").split(os.pathsep) if p]
    if local := os.environ.get("LOCALAPPDATA"):
        folders += Path(local, "Microsoft/WinGet/Packages").glob("Stockfish.Stockfish_*/**/")
    for found in chain((HERE / "engines").rglob(pattern), *(f.glob(pattern) for f in folders)):
        if found.is_file() and os.access(found, os.X_OK):
            return [str(found)]
    return None


syncs = SyncManager()
analyses = AnalysisQueue()


# --- App -------------------------------------------------------------------

@asynccontextmanager
async def lifespan(_: FastAPI):
    yield
    syncs.shutdown()
    analyses.cancel()


app = FastAPI(title="Chess archive", lifespan=lifespan, docs_url=None, redoc_url=None)


@app.middleware("http")
async def block_cross_site_writes(request: Request, call_next):
    """Other websites open in the browser must not be able to start syncs or edit notes."""
    origin = request.headers.get("origin")
    if request.method not in ("GET", "HEAD") and origin:
        if urlsplit(origin).netloc != request.headers.get("host"):
            return JSONResponse({"detail": "Cross-site request refused"}, 403)
    return await call_next(request)


# Rejects foreign host names that were pointed at 127.0.0.1 (DNS rebinding).
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])
app.mount("/static", StaticFiles(directory=STATIC), name="static")


Depth = Annotated[int, Field(ge=6, le=30)]
MAX_MS = 10**12
MAX_PGN_BYTES = 200_000_000


class NewProfile(BaseModel):
    username: str
    contact_email: str = ""


class ProfileUpdate(BaseModel):
    contact_email: str


class Annotations(BaseModel):
    note: str = Field(max_length=20_000)
    tags: list[Annotated[str, Field(max_length=50)]] = Field(max_length=30)


class FilterParams(BaseModel):
    """Every filter, as used in query strings, saved filters and batches.

    The names match archive.Filters. "scramble" is short for the saved filter
    "Scramble wins".
    """
    time_class: str | None = Field(None, max_length=20)
    color: Literal["white", "black"] | None = None
    result: Literal["win", "loss", "draw"] | None = None
    opening: str | None = Field(None, max_length=100)
    has_clk_tags: bool | None = None
    tag: str | None = Field(None, max_length=50)
    scramble: bool = False
    position: str | None = Field(None, max_length=200)  # FEN or Zobrist hash
    last_games: int | None = Field(None, ge=1, le=1_000_000)
    last_period: str | None = Field(None, pattern=r"^[1-9]\d{0,3}[dmy]$")
    start_date: date | None = None
    end_date: date | None = None
    clock_moves: int | None = Field(None, ge=1, le=1000)
    clock_seconds: float | None = Field(None, ge=0, le=1_000_000, allow_inf_nan=False)
    opp_rating_min: int | None = Field(None, ge=0, le=5000)
    opp_rating_max: int | None = Field(None, ge=0, le=5000)
    rating_diff_min: int | None = Field(None, ge=-5000, le=5000)
    rating_diff_max: int | None = Field(None, ge=-5000, le=5000)
    moves_min: int | None = Field(None, ge=0, le=1000)
    moves_max: int | None = Field(None, ge=0, le=1000)
    termination: Literal["checkmate", "timeout", "resignation", "abandoned", "draw"] | None = None
    endgame: Literal["K+P", "R+P", "opposite_colored_bishops", "tablebase_le_7"] | None = None
    pieces_max: int | None = Field(None, ge=2, le=32)
    source: Literal["chesscom", "lichess"] | None = None
    opponent: str | None = Field(None, max_length=100)

    def to_filters(self) -> archive.Filters:
        try:
            position = position_index.parse_position(self.position) if self.position else None
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        return archive.Filters(**{**dict(self), "position": position})


def first_problem(errors) -> str:
    """'clock_moves: Input should be ...', instead of pydantic's list of objects."""
    names = [str(part) for part in errors[0]["loc"] if part not in ("query", "body", "filters")]
    return f"{' '.join(names)}: {errors[0]['msg']}".lstrip(": ")


@app.exception_handler(RequestValidationError)
async def explain_invalid_request(_: Request, exc: RequestValidationError) -> JSONResponse:
    return JSONResponse({"detail": first_problem(exc.errors())}, 422)


def query_filters(request: Request) -> archive.Filters:
    params = {k: v for k, v in request.query_params.items() if k in FilterParams.model_fields}
    try:
        return FilterParams.model_validate(params).to_filters()
    except ValidationError as exc:
        raise HTTPException(422, first_problem(exc.errors())) from exc


class SavedFilter(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
    params: FilterParams


class BatchRequest(BaseModel):
    filters: FilterParams = FilterParams()
    max_games: int = Field(20, ge=1, le=500)
    depth: Depth


class Guess(BaseModel):
    game_id: int
    ply: int = Field(ge=1)
    move: str | None = Field(None, max_length=5)  # UCI; None shows the answer
    # Given for the first answer to a puzzle, which is the one that is recorded.
    time_taken_ms: int | None = Field(None, ge=0, le=MAX_MS)


class LichessPlayer(BaseModel):
    username: str


Timestamp = Annotated[str, Field(max_length=40)]


class GameBackup(BaseModel):
    url: str | None = Field(None, max_length=500)
    uuid: str | None = Field(None, max_length=100)
    note: str | None = Field(None, max_length=20_000)
    note_updated_at: Timestamp | None = None
    tags: list[Annotated[str, Field(max_length=50)]] = []


class FilterBackup(SavedFilter):
    saved_at: Timestamp


class AttemptBackup(BaseModel):
    position: str = Field(min_length=1, max_length=120)
    result: Literal[puzzle_history.RESULTS]
    attempted_at: float = Field(gt=0, allow_inf_nan=False)
    time_taken_ms: int | None = Field(None, ge=0, le=MAX_MS)


class UserData(BaseModel):
    """The file made by user_data.export_data."""
    format: Literal[user_data.FORMAT]
    version: Literal[user_data.VERSION]
    games: list[GameBackup]
    saved_filters: list[FilterBackup]
    puzzle_attempts: list[AttemptBackup]


FiltersDep = Annotated[archive.Filters, Depends(query_filters)]


def open_db(profile: Profile):
    return closing(archive.connect(profile.db_path))


def require_pgn(conn, game_id: int) -> str:
    row = conn.execute("SELECT pgn FROM games WHERE id = ?", (game_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "No such game")
    return row["pgn"]


@app.get("/")
def index() -> FileResponse:
    return FileResponse(STATIC / "index.html")


@app.get("/piece/{code}.svg")
def piece(code: str) -> Response:
    if not re.fullmatch(r"[wb][KQRBNP]", code):
        raise HTTPException(404)
    symbol = code[1] if code[0] == "w" else code[1].lower()
    return Response(chess.svg.piece(chess.Piece.from_symbol(symbol)), media_type="image/svg+xml",
                    headers={"Cache-Control": "max-age=86400"})


@app.get("/api/profiles")
def profiles() -> list[dict]:
    return [{"username": p.username, "contact_email": p.contact_email, "lichess_username": p.lichess_username}
            for p in list_profiles()]


@app.post("/api/profiles", status_code=201)
def create_profile(body: NewProfile) -> dict:
    username, email = body.username.strip(), clean_email(body.contact_email)
    if not ce.USERNAME_RE.fullmatch(username) or username.lower() in RESERVED_NAMES:
        raise HTTPException(400, "Usernames use only letters, digits, '_' and '-'")
    if any(p.username.lower() == username.lower() for p in list_profiles()):
        raise HTTPException(409, f"There is already a profile for '{username}'")
    profile = Profile(username, email, config.profiles_dir / username)
    profile.folder.mkdir(parents=True, exist_ok=True)
    with open_db(profile):
        pass  # creates the schema
    profile.save()
    return {"username": username, "contact_email": email}


@app.patch("/api/profiles/{username}")
def update_profile(profile: ProfileDep, body: ProfileUpdate) -> dict:
    profile.contact_email = clean_email(body.contact_email)
    profile.save()
    return {"username": profile.username, "contact_email": profile.contact_email}


@app.post("/api/profiles/{username}/sync", status_code=202)
def start_sync(profile: ProfileDep) -> SyncJob:
    return syncs.start(profile)


@app.get("/api/profiles/{username}/sync")
def sync_status(profile: ProfileDep) -> SyncJob:
    return syncs.status(profile)


def clean_lichess_name(name: str) -> str:
    name = name.strip()
    if not ce.USERNAME_RE.fullmatch(name):
        raise HTTPException(400, "Lichess usernames use only letters, digits, '_' and '-'")
    return name


def remember_lichess_name(profile: Profile, name: str) -> None:
    profile = get_profile(profile.username)  # it may have been edited during the import
    profile.lichess_username = name
    profile.save()


@app.post("/api/profiles/{username}/lichess/sync", status_code=202)
def sync_lichess(profile: ProfileDep, body: LichessPlayer) -> SyncJob:
    name = clean_lichess_name(body.username)

    def load(_: Profile, job: SyncJob) -> str:
        with closing(archive.connect(profile.db_path)) as conn:
            result, complete = lichess_import.sync(conn, name, job.lines.append)
        job.index = asdict(result)
        remember_lichess_name(profile, name)
        return "done" if complete else "incomplete"

    return syncs.start(profile, "Lichess", load)


@app.post("/api/profiles/{username}/lichess/pgn", status_code=202)
async def import_lichess_pgn(profile: ProfileDep, request: Request, player: str) -> SyncJob:
    """The request body is the PGN file."""
    raw = bytearray()
    async for chunk in request.stream():
        raw += chunk
        if len(raw) > MAX_PGN_BYTES:
            raise HTTPException(413, f"The file is larger than {MAX_PGN_BYTES // 10**6} MB")
    name = clean_lichess_name(player)

    def load(_: Profile, job: SyncJob) -> str:
        with closing(archive.connect(profile.db_path)) as conn:
            job.index = asdict(lichess_import.import_pgn(
                conn, raw.decode("utf-8-sig", "replace"), name, job.lines.append))
        remember_lichess_name(profile, name)
        return "done"

    return syncs.start(profile, "PGN file", load)


@app.get("/api/profiles/{username}/user-data")
def export_user_data(profile: ProfileDep) -> Response:
    with open_db(profile) as conn:
        data = user_data.export_data(conn, profile.username)
    name = f"{profile.username}_user_data_{date.today()}.json"
    return Response(json.dumps(data, indent=1, ensure_ascii=False), media_type="application/json",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})


@app.post("/api/profiles/{username}/user-data")
def import_user_data(profile: ProfileDep, body: UserData) -> dict:
    for item in body.saved_filters:
        item.params.to_filters()  # refuses a position that can't be searched for
    data = body.model_dump(mode="json")
    for item, saved in zip(data["saved_filters"], body.saved_filters, strict=True):
        item["params"] = saved.params.model_dump(mode="json", exclude_defaults=True)
    with open_db(profile) as conn:
        return user_data.import_data(conn, data)


@app.get("/api/profiles/{username}/facets")
def get_facets(profile: ProfileDep) -> dict:
    with open_db(profile) as conn:
        return archive.facets(conn)


@app.get("/api/profiles/{username}/games")
def list_games(
    profile: ProfileDep, filters: FiltersDep,
    limit: Annotated[int, Query(ge=1, le=200)] = 50, offset: Annotated[int, Query(ge=0)] = 0,
) -> dict:
    with open_db(profile) as conn:
        return archive.search(conn, filters, limit, offset)


@app.get("/api/profiles/{username}/games.pgn")
def download_pgn(profile: ProfileDep, filters: FiltersDep) -> Response:
    with open_db(profile) as conn:
        data = archive.export_pgn(conn, filters)
    name = f"{profile.username}_filtered_{date.today()}.pgn"
    return Response(data, media_type="application/x-chess-pgn",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})


@app.get("/api/profiles/{username}/games/{game_id}")
def get_game(profile: ProfileDep, game_id: int) -> dict:
    with open_db(profile) as conn:
        game = archive.get_game(conn, game_id)
        if game is None:
            raise HTTPException(404, "No such game")
        return {**game, "index": position_index.game_index(conn, game_id)}


@app.put("/api/profiles/{username}/games/{game_id}/annotations")
def put_annotations(profile: ProfileDep, game_id: int, body: Annotations) -> dict:
    with open_db(profile) as conn:
        require_pgn(conn, game_id)
        return {"tags": archive.save_annotations(conn, game_id, body.note, body.tags)}


@app.get("/api/profiles/{username}/games/{game_id}/analysis")
def analysis_status(profile: ProfileDep, game_id: int) -> dict:
    # Copy the job before reading the result. The worker saves first and then sets
    # "done", so a copy that says "done" guarantees that the result is there.
    job = analyses.status(profile.username, game_id)
    job = replace(job) if job else None
    with open_db(profile) as conn:
        return {"job": job, "analysis": archive.get_analysis(conn, game_id),
                "engine_found": find_stockfish() is not None}


@app.post("/api/profiles/{username}/games/{game_id}/analysis", status_code=202)
def queue_analysis(profile: ProfileDep, game_id: int, depth: Depth | None = None) -> dict:
    """Queue a game, unless it has an analysis of at least this depth."""
    depth = depth or config.depth
    with open_db(profile) as conn:
        pgn = require_pgn(conn, game_id)
        cached = archive.get_analysis(conn, game_id)
    if cached and cached["depth"] >= depth:
        return {"job": None, "analysis": cached, "engine_found": True}
    if not archive.read_boards(pgn)[1]:
        raise HTTPException(400, "Stockfish can only analyze standard and Chess960 games with moves")
    job = analyses.add(analysis_task(profile, game_id, depth, require_stockfish()))
    return {"job": job, "analysis": cached, "engine_found": True}


def require_stockfish() -> list[str]:
    command = find_stockfish()
    if command is None:
        raise HTTPException(503, "Stockfish was not found")
    return command


def analysis_task(profile: Profile, game_id: int, depth: int, command: list[str], label: str = "") -> Task:
    return Task(profile.username, profile.db_path, game_id, command, depth, config.seconds_per_position, label)


@app.get("/api/profiles/{username}/analysis-batch")
def batch_status(profile: ProfileDep) -> dict:
    return {"batch": analyses.batch_status(profile.username), "default_depth": config.depth,
            "engine_found": find_stockfish() is not None}


@app.post("/api/profiles/{username}/analysis-batch", status_code=202)
def queue_batch(profile: ProfileDep, body: BatchRequest) -> dict:
    """Queue the newest matching games that don't have an analysis this deep yet."""
    command = require_stockfish()
    where, params = body.filters.to_filters().where()
    # The rules Stockfish knows; odds games are standard chess from another start.
    where += " AND rules IN ('chess', 'chess960', 'oddschess') AND move_count > 0"
    has_depth = "id IN (SELECT game_id FROM engine_runs WHERE depth >= ?)"
    with open_db(profile) as conn:
        cached = conn.execute(f"SELECT count(*) FROM games WHERE {where} AND {has_depth}",
                              [*params, body.depth]).fetchone()[0]
        games = conn.execute(f"SELECT id, white, black FROM games WHERE {where} AND NOT {has_depth} "
                             "ORDER BY sort_time DESC, id DESC LIMIT ?",
                             [*params, body.depth, body.max_games]).fetchall()
    tasks = [analysis_task(profile, g["id"], body.depth, command, f"{g['white']} – {g['black']}") for g in games]
    if not analyses.add_batch(profile.username, tasks, Batch(body.depth, len(tasks), cached)):
        raise HTTPException(409, "A batch is still running. Cancel it first.")
    return batch_status(profile)


@app.delete("/api/profiles/{username}/analysis-batch")
def cancel_analysis(profile: ProfileDep) -> dict:
    """Stop everything queued for this profile. Finished games keep their analysis."""
    analyses.cancel(profile.username)
    return batch_status(profile)


@app.get("/api/profiles/{username}/saved-filters")
def saved_filters(profile: ProfileDep) -> list[dict]:
    with open_db(profile) as conn:
        return archive.list_saved_filters(conn)


@app.put("/api/profiles/{username}/saved-filters")
def put_saved_filter(profile: ProfileDep, body: SavedFilter) -> list[dict]:
    body.params.to_filters()  # refuses a position that can't be searched for
    with open_db(profile) as conn:
        archive.save_filter(conn, body.name, body.params.model_dump(mode="json", exclude_defaults=True))
        return archive.list_saved_filters(conn)


@app.delete("/api/profiles/{username}/saved-filters")
def remove_saved_filter(profile: ProfileDep, name: str) -> list[dict]:
    with open_db(profile) as conn:
        if not archive.delete_filter(conn, name):
            raise HTTPException(404, f"No saved filter named '{name}'")
        return archive.list_saved_filters(conn)


@app.get("/api/profiles/{username}/insights")
def get_insights(profile: ProfileDep, filters: FiltersDep) -> dict:
    with open_db(profile) as conn:
        return coaching.insights(conn, filters)


@app.get("/api/profiles/{username}/trends")
def get_trends(profile: ProfileDep, filters: FiltersDep,
               session_gap: Annotated[float, Query(ge=1, le=1440)] = trends.DEFAULT_GAP) -> dict:
    with open_db(profile) as conn:
        return trends.trends(conn, filters, session_gap)


@app.get("/api/profiles/{username}/puzzles")
def get_puzzles(profile: ProfileDep, filters: FiltersDep, limit: Annotated[int, Query(ge=1, le=100)] = 30,
                status: Literal["due", "failed", "solved", "all"] = "all") -> dict:
    with open_db(profile) as conn:
        return coaching.puzzles(conn, filters, limit, status)


@app.post("/api/profiles/{username}/puzzles/check")
def check_puzzle(profile: ProfileDep, body: Guess) -> dict:
    with open_db(profile) as conn:
        try:
            result = coaching.check_guess(conn, body.game_id, body.ply, body.move, find_stockfish(),
                                          config.seconds_per_position)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        if result is None:
            raise HTTPException(404, "No such puzzle")
        position = result.pop("position")
        # Without an engine an answer may stay unjudged. Then there is nothing to record.
        if body.time_taken_ms is not None and result["verdict"] != "unknown":
            outcome = "solved" if result["correct"] else "revealed" if body.move is None else "failed"
            result["state"] = puzzle_history.record(conn, position, outcome, body.time_taken_ms)
            result["progress"] = puzzle_history.progress(conn)
    return result


@app.get("/api/legal")
def legal_moves(fen: str, variant: str = "chess", chess960: bool = False) -> list[dict]:
    """Every legal move with the position it leads to, for trying moves on the board."""
    try:
        board = chess.variant.find_variant(variant)(fen, chess960=chess960)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    moves = []
    for move in board.legal_moves:
        if move.drop:  # crazyhouse drops can't be made by clicking two squares
            continue
        after = board.copy(stack=False)
        after.push(move)
        moves.append({"from": chess.square_name(move.from_square), "to": chess.square_name(move.to_square),
                      "promotion": chess.piece_symbol(move.promotion) if move.promotion else None,
                      "uci": move.uci(), "san": board.san(move), "fen": position_index.position_fen(after)})
    return moves


def main() -> None:
    parser = argparse.ArgumentParser(description="Local web UI for your Chess.com games.")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--profiles-dir", type=Path, default=config.profiles_dir)
    parser.add_argument("--stockfish", help="path to the Stockfish program")
    parser.add_argument("--depth", type=int, default=config.depth,
                        help="Stockfish search depth (default: %(default)s)")
    args = parser.parse_args()
    if not 6 <= args.depth <= 30:
        parser.error("--depth must be from 6 to 30")
    if args.stockfish and not Path(args.stockfish).is_file():
        parser.error(f"no such file: {args.stockfish}")
    config.profiles_dir = args.profiles_dir.resolve()
    config.stockfish = [args.stockfish] if args.stockfish else None
    config.depth = args.depth
    # Loopback only: there is no login, so the app must not be reachable from the network.
    print(f"Chess archive: http://127.0.0.1:{args.port}  (Ctrl+C to stop)", flush=True)
    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning")


if __name__ == "__main__":
    main()

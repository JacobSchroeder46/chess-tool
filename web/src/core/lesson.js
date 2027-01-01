import { normalizeMove } from "chessops/chess";
import { makeSanAndPlay, parseSan } from "chessops/san";
import { parseUci } from "chessops/util";
import { readBoards } from "./pgn.js";
import { positionFen, positionKey, materialBalance, writeUci } from "./position.js";
import { gradeMove, scoreText } from "./quality.js";
import { motifs } from "./motifs.js";

export const acceptable = (grade) => grade.missed !== "missed_mate" && (grade.cpl <= 50 || grade.win_drop < 2.5);

async function source(archive, profile, { gameId, ply, position }) {
  const { pgn, pgn_sha256 } = await archive.gameRecord(profile, gameId);
  const run = await archive.deepestRun(gameId);
  const game = readBoards(pgn);
  const before = run?.rows[ply - 1], played = run?.rows[ply], start = game.boards[ply - 1];
  if (!played || !before?.best_move_uci || !start || run.pgn_sha256 !== pgn_sha256
      || before.position !== position || positionKey(positionFen(start)) !== position) {
    throw new Error("This puzzle changed. Refresh your list and reopen it.");
  }
  return { game, before, played, start, depth: run.depth };
}

export async function puzzleHint(archive, profile, puzzle) {
  const { before, start } = await source(archive, profile, puzzle);
  const from = before.best_move_uci.slice(0, 2);
  const move = parseUci(before.best_move_uci);
  if (!move || !start.isLegal(move)) throw new Error("No valid hint for this move.");
  return "Look at the " + start.board.get(move.from).role + " on " + from + ".";
}

// Replay only legal moves. Scores describe the decision, not later steps
// of a variation. Material is measured separately from the player's side.
function frames(start, chess960, uci, rest) {
  const pos = start.clone(), material = materialBalance(pos.board);
  const sign = pos.turn === "white" ? 1 : -1;
  const steps = [];
  for (const token of [uci, ...rest].slice(0, 12)) {
    const raw = steps.length ? parseSan(pos, token) : parseUci(token);
    const move = raw && normalizeMove(pos, raw);
    if (!move || !pos.isLegal(move)) {
      if (!steps.length) throw new Error("Illegal puzzle move.");
      break;
    }
    const code = writeUci(pos, move, chess960);
    const tags = motifs(positionFen(pos), code);
    const color = pos.turn, number = pos.fullmoves;
    const san = makeSanAndPlay(pos, move);
    steps.push({ san, uci: code, color, number, from: code.slice(0, 2), to: code.slice(2, 4), fen: positionFen(pos), tags,
      material: sign * (materialBalance(pos.board) - material) });
  }
  return steps;
}

const saved = (row) => ({ cp: row.eval_cp, mate: row.mate_in, best: row.best_move_uci, line: row.best_line });
const tail = (line) => line?.trim().split(/\s+/) ?? [];

export async function puzzleLesson(archive, profile, puzzle, engine = null, cancelled = () => false) {
  const { game, before, played, start, depth } = await source(archive, profile, puzzle);
  const request = { fen: positionFen(game.boards[0]), chess960: game.chess960,
    depth: Math.min(30, Math.max(20, depth + 2)), ucis: game.ucis.slice(0, puzzle.ply - 1) };
  if (cancelled()) return null;
  const baseline = engine ? (await engine.evaluate(request))?.[0] : saved(before);
  if (cancelled()) return null;
  if (!baseline?.best) throw new Error("There is no continuation here.");
  const branches = [];
  function add(name, uci, rest, score, loss, good) {
    const steps = frames(start, game.chess960, uci, rest);
    branches.push({ name, steps, text: score && scoreText(score), depth: score && (engine ? score.depth : depth), loss, good });
  }
  add(engine ? "Fresh best" : "Saved best", baseline.best, tail(baseline.line).slice(1), baseline, 0, true);
  const candidates = new Map([[played.move_uci, "In the game"]]);
  if (puzzle.guess && puzzle.guess !== played.move_uci && puzzle.guess !== baseline.best) candidates.set(puzzle.guess, "Your try");
  if (engine && baseline.best !== before.best_move_uci) candidates.set(before.best_move_uci, "Saved solution");
  for (const [uci, name] of candidates) {
    if (uci === baseline.best) { branches[0].name += " · " + name; continue; }
    if (!engine) {
      if (uci === played.move_uci) add(name, uci, tail(played.best_line), saved(played), played.cpl, false);
      else add(name, uci, [], null, null, null);
      continue;
    }
    const after = (await engine.evaluate({ ...request, ucis: [...request.ucis, uci] }))?.[0];
    if (cancelled() || !after) return null;
    const grade = gradeMove(baseline, after, start.turn === "white");
    add(name, uci, tail(after.line), after, grade.cpl, acceptable(grade));
  }
  return { root: positionFen(start), chess960: game.chess960, branches, requested: engine ? request.depth : depth,
    changed: baseline.best !== before.best_move_uci, fresh: Boolean(engine) };
}

import { normalizeMove } from "chessops/chess";
import { makeSan } from "chessops/san";
import { makeSquare, parseUci } from "chessops/util";
import { done, startingWith, transact } from "./db.js";
import { replay } from "./pgn.js";
import { positionFen, writeUci } from "./position.js";
import { replayFrom } from "./practice.js";

const fields = ["title", "note", "candidates", "plan", "reply", "estimate", "pressure", "confidence", "cause", "lesson", "question", "theme"];
const square = /^[a-h][1-8]$/;
const invalid = () => { throw new Error("Invalid saved position or variation."); };
const validTime = (value) => Number.isSafeInteger(value) && value >= 0 && value < 8.64e15;
const text = (s, max = 256) => typeof s === "string" && s.length <= max;

// Reconstruct all board states from legal moves instead of trusting saved SAN,
// piece placement or HTML from a backup.
export function expandLine(root, path, chess960) {
  if (!text(root, 180) || !text(path, 6000)) invalid();
  const ucis = path ? path.split(" ") : [];
  if (ucis.length > 1000 || ucis.some((u) => !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(u))) invalid();
  const boards = replayFrom({ fen: root, ucis });
  return ucis.map((uci, i) => {
    const pos = boards[i], move = normalizeMove(pos, parseUci(uci));
    if (writeUci(pos, move, chess960) !== uci) invalid();
    return { san: makeSan(pos, move), uci, from: makeSquare(move.from), to: uci.slice(2, 4),
      fen: positionFen(boards[i + 1]), color: pos.turn, number: pos.fullmoves };
  });
}

export function cleanStudy(item) {
  const { revision, ply, root, path, flipped, chess960, marks, updated, due, pinned, attempts, reviews } = item;
  if (!text(revision, 64) || !/^[a-f0-9]{64}$/.test(revision) || !Number.isInteger(ply) || ply < 0 || ply > 100000
      || !validTime(updated) || !validTime(due) || ![flipped, chess960, pinned].every((x) => typeof x === "boolean")
      || !Array.isArray(marks) || marks.length > 128 || !Array.isArray(attempts) || !Array.isArray(reviews)) invalid();
  const moves = expandLine(root, path, chess960);
  const fen = moves.at(-1)?.fen ?? root;
  const study = { revision, ply, root, path, flipped, chess960, updated, due, pinned };
  for (const name of fields) {
    const value = item[name] ?? "";
    if (!text(value, name === "note" ? 20000 : 2000)) invalid();
    study[name] = value;
  }
  study.marks = marks.map(({ from, to, color }) => {
    if (!text(from) || !text(to) || !square.test(from) || !square.test(to) || !["green", "red", "blue", "gold"].includes(color)) invalid();
    return { from, to, color };
  });
  study.attempts = attempts.map(({ at, side, level, prediction, target, result, hints, undos, path }) => {
    if (!validTime(at) || !["white", "black"].includes(side) || ![level, prediction, result].every((s) => text(s))
        || ![target, hints, undos].every((n) => Number.isSafeInteger(n) && n >= 0)) invalid();
    expandLine(fen, path, chess960);
    return { at, side, level, prediction, target, result, hints, undos, path };
  });
  study.reviews = reviews.map(({ at, guess, rating, grade, path = guess }) => {
    if (!validTime(at) || !text(guess, 5) || !text(grade) || !["again", "hard", "good", "easy"].includes(rating)) invalid();
    const moves = expandLine(fen, path, chess960);
    if ((moves[0]?.uci ?? "") !== guess) invalid();
    return { at, guess, rating, grade, path };
  });
  return study;
}

export const studyKey = (profile, id, s) => [profile, id, s.revision, s.ply, s.path];

export function studyList(archive, profile, id) {
  const range = id === undefined ? startingWith(profile) : startingWith(profile, id);
  return transact(archive.db, ["studies"], "readonly", (tx) => done(tx.objectStore("studies").getAll(range)));
}

export async function reviewInbox(archive, profile, filters) {
  const [games, studies] = await Promise.all([archive.find(profile, filters), studyList(archive, profile)]);
  const byId = new Map(games.map((g) => [g.id, g]));
  return studies.filter((s) => byId.has(s.game_id)).map((s) => {
    const game = byId.get(s.game_id);
    return { ...s, players: `${game.white} – ${game.black}`, end: game.end_time, stale: game.pgn_sha256 !== s.revision };
  }).sort((a, b) => b.pinned - a.pinned || b.updated - a.updated);
}

export function matchesAnchor(game, study) {
  return game.variant === "chess" && game.chess960 === study.chess960 && game.fens[study.ply] === study.root;
}

export async function storeStudy(archive, profile, id, value, remove = false) {
  const study = cleanStudy(value);
  const game = await archive.gameRecord(profile, id);
  if (!remove && (study.revision !== game.pgn_sha256 || !matchesAnchor(replay(game.pgn), study))) {
    throw new Error("The archived game changed. Reopen it to save a new review.");
  }
  await transact(archive.db, ["studies"], "readwrite", async (tx) => {
    const store = tx.objectStore("studies"), key = studyKey(profile, id, study);
    const prior = await done(store.get(key));
    if (prior && prior.updated > study.updated) throw new Error("A newer edit exists. Reopen this game to load it.");
    if (remove) store.delete(key);
    else store.put({ ...study, profile, game_id: id });
  });
  return study;
}

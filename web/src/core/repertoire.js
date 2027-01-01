// One prepared decision per board and side to move. Keep an example route
// for reopening and PGN export. All accepted replies share the recall record.
import { ChildNode, defaultGame, makePgn } from "chessops/pgn";
import { INITIAL_FEN, parseFen } from "chessops/fen";
import { setupPosition } from "chessops/variant";
import { done, startingWith, transact } from "./db.js";
import { parsePosition, positionFen, positionKey } from "./position.js";
import { opponentOf } from "./filters.js";
import { expandLine } from "./studies.js";
import { legalMoves } from "./legal.js";
import { LEVELS } from "./practice-session.js";

export const PLAY_DECISIONS = 3;

const invalid = () => { throw new Error("Invalid opening position, move or training history."); };
const timestamp = (n) => Number.isSafeInteger(n) && n > 0 && n < 8.64e15;
const colorAt = (fen) => fen.split(" ")[1] === "w" ? "white" : "black";
const day = 86400000;

function route(root, path) {
  if (typeof root !== "string" || root.length > 180 || typeof path !== "string" || path.length > 1200) invalid();
  const start = positionFen(setupPosition("chess", parseFen(root).unwrap()).unwrap());
  const moves = expandLine(start, path, false);
  const fen = moves.at(-1)?.fen ?? start;
  return { root: start, path, moves, fen, key: positionKey(fen), color: colorAt(fen) };
}

// A continuation begins with the prepared move and an opponent reply.
// The first graded decision is always ply 3, including when playing Black.
function cleanPlay({ at, path, grades, level, root, prefix }, position, attempt, updated) {
  if (!timestamp(at) || at < attempt || at > updated || !LEVELS.includes(level)
      || typeof path !== "string" || path.length > 60 || !Array.isArray(grades)
      || grades.length < 1 || grades.length > PLAY_DECISIONS) invalid();
  const origin = root === undefined && prefix === undefined ? position : route(root, prefix);
  if (origin.key !== position.key) invalid();
  const moves = expandLine(origin.fen, path, false);
  if (![2 * grades.length + 1, 2 * grades.length + 2].includes(moves.length)) invalid();
  const checks = grades.map(({ best, loss, depth }, i) => {
    const legal = legalMoves(moves[2 * i + 1].fen);
    if (!legal.some((m) => m.uci === best) || !Number.isInteger(loss) || loss < 0 || loss > 2000 ||
        !Number.isInteger(depth) || depth < 1 || depth > 30) invalid();
    return { best, loss, depth };
  });
  return { at, path, level, grades: checks, root: origin.root, prefix: origin.path };
}

export function cleanRepertoire({ root, path, choices, attempts, updated }) {
  const pos = route(root, path);
  if (!timestamp(updated) || !Array.isArray(choices) || !choices.length || !Array.isArray(attempts)) invalid();
  const legal = new Set(legalMoves(pos.fen).map((m) => m.uci));
  const seen = new Set();
  const answers = choices.map(({ uci, plan }) => {
    if (!legal.has(uci) || seen.has(uci) || typeof plan !== "string" || plan.length > 2000) invalid();
    seen.add(uci);
    return { uci, plan };
  });
  let last = 0;
  const history = attempts.map(({ at, answer, hit, play }) => {
    if (!timestamp(at) || at <= last || at > updated || typeof hit !== "boolean"
        || !(legal.has(answer) || (answer === null && !hit))) invalid();
    last = at;
    const item = { at, answer, hit };
    if (play !== undefined) item.play = cleanPlay(play, pos, at, updated);
    return item;
  });
  return { root: pos.root, path, key: pos.key, color: pos.color, updated, choices: answers, attempts: history };
}

export function playHistory(rows) {
  return rows.flatMap((row) => row.attempts.filter((a) => a.play).map(({ play }) => ({ row, ...play })))
    .sort((a, b) => b.at - a.at);
}

// Only count a decision if the game began after that position was trained.
// The latest prior practice is the comparison, even if more practice came later.
export async function laterDecisions(archive, profile, color, params) {
  const sessions = playHistory(await repertoireList(archive, profile, color));
  if (!sessions.length) return [];
  const trained = new Map();
  for (const { row, path, at, grades } of sessions) {
    const moves = expandLine(row.key, path, false);
    grades.forEach(({ loss }, i) => {
      const fen = moves[2 * i + 1].fen, key = parsePosition(fen);
      if (!trained.has(key)) trained.set(key, { legal: new Map(legalMoves(fen).map((m) => [parsePosition(m.fen), m.san])), tries: [] });
      trained.get(key).tries.push({ at, loss, played: moves[2 * i + 2].san });
    });
  }
  const [games, lines] = await Promise.all([archive.find(profile, { ...params, color }), archive.lines(profile)]);
  const decisions = [];
  for (const game of games) {
    const line = lines.get(game.id);
    if (!line || !game.start_time || game.rules !== "chess") continue;
    const seen = new Set();
    for (let ply = 0; ply + 1 < line.zobrist.length; ply++) {
      const key = line.zobrist[ply], position = trained.get(key);
      if (!position || seen.has(key)) continue;
      const prior = position.tries.find((t) => t.at < game.start_time * 1000);
      const san = position.legal.get(line.zobrist[ply + 1]);
      if (!prior || !san) continue;
      seen.add(key);
      decisions.push({ gameId: game.id, ply, san, date: game.start_time, opponent: opponentOf(game),
        loss: line.cpl?.[ply + 1] ?? null, prior });
    }
  }
  return decisions.sort((a, b) => b.date - a.date);
}

export function dueAt({ attempts }) {
  if (!attempts.length) return 0;
  const last = attempts.at(-1);
  if (!last.hit) return last.at + 10 * 60000;
  const streak = attempts.length - 1 - attempts.findLastIndex((a) => !a.hit);
  return last.at + [1, 3, 7, 14, 30][Math.min(4, streak - 1)] * day;
}

export function repertoireList(archive, profile, color) {
  return transact(archive.db, ["repertoire"], "readonly", async (tx) => {
    const rows = await done(tx.objectStore("repertoire").getAll(startingWith(profile)));
    return rows.filter((r) => !color || r.color === color).map((r) => ({ ...r, due: dueAt(r) }))
      .sort((a, b) => a.due - b.due || a.path.length - b.path.length || b.updated - a.updated);
  });
}

// Compare with today's choices, even for games played before they were saved.
// Count at most one departure per game. Avoid treating the entire unfamiliar
// continuation as a series of errors.
export async function repertoireReport(archive, profile, color, params) {
  const [rows, games, lines] = await Promise.all([
    repertoireList(archive, profile, color), archive.find(profile, { ...params, color }), archive.lines(profile),
  ]);
  const prepared = new Map(rows.map((r) => [parsePosition(r.key), r]));
  const moves = new Map(), departures = new Map();
  let reached = 0, outside = 0;
  for (const game of games) {
    const line = lines.get(game.id);
    if (!line) continue;
    let matched = false;
    for (let ply = 0; ply + 1 < line.zobrist.length; ply++) {
      const row = prepared.get(line.zobrist[ply]);
      if (!row) continue;
      if (!moves.has(row.key)) {
        moves.set(row.key, new Map(legalMoves(row.key).map((m) => [parsePosition(m.fen), m])));
      }
      const move = moves.get(row.key).get(line.zobrist[ply + 1]);
      if (!move) continue;
      matched = true;
      if (row.choices.some((choice) => choice.uci === move.uci)) continue;
      outside++;
      const key = row.key + " " + move.uci;
      if (!departures.has(key)) {
        departures.set(key, { key: row.key, uci: move.uci, san: move.san, count: 0, gameId: game.id, ply,
          opponent: opponentOf(game), date: game.end_time, cpl: line.cpl?.[ply + 1] ?? null });
      }
      departures.get(key).count++;
      break;
    }
    if (matched) reached++;
  }
  return { reached, outside, examples: [...departures.values()].sort((a, b) => b.count - a.count).slice(0, 12) };
}

// Read, modify and write inside one transaction, including bulk saves.
// A route crossing a position twice can teach two acceptable answers.
export async function editRepertoire(archive, profile, action) {
  const { root, path, kind, color } = action;
  const pos = route(root, path);
  if (!["white", "black"].includes(color)) invalid();
  const edits = [];
  if (kind === "line") {
    const prefix = [];
    for (const move of pos.moves) {
      if (move.color === color) edits.push({ path: prefix.join(" "), uci: move.uci });
      prefix.push(move.uci);
    }
    if (!edits.length) throw new Error("Play a move for your side first.");
  } else {
    if (pos.color !== color) invalid();
    edits.push({ path, uci: action.uci });
  }
  return transact(archive.db, ["repertoire"], "readwrite", async (tx) => {
    const store = tx.objectStore("repertoire");
    let added = 0, result;
    for (const edit of edits) {
      const point = kind === "line" ? route(pos.root, edit.path) : pos;
      const key = [profile, point.key];
      const old = await done(store.get(key));
      const record = old ?? { root: point.root, path: point.path, choices: [], attempts: [] };
      const found = record.choices.find((choice) => choice.uci === edit.uci);
      const updated = Math.max(Date.now(), (old?.updated ?? 0) + 1);
      if (kind === "main" || kind === "also") {
        // Array order is already portable. Reordering keeps every plan and attempt.
        if (kind === "also" && found) continue;
        if (!found && record.choices.length >= 3) throw new Error("Edit your saved moves in Repertoire before adding another preference.");
        if (!found) added++;
        const choice = found ?? { uci: edit.uci, plan: "" };
        if (kind === "main") record.choices = [choice, ...record.choices.filter((c) => c !== found)];
        else record.choices.push(choice);
      } else if (kind === "save" || kind === "line") {
        if (!found) {
          record.choices.push({ uci: edit.uci, plan: action.plan ?? "" });
          added++;
        } else if (kind === "save" && action.plan !== undefined) found.plan = action.plan;
        else continue;
      } else if (kind === "remove" && found) {
        record.choices = record.choices.filter((choice) => choice !== found);
        if (!record.choices.length) { store.delete(key); continue; }
      } else if (kind === "answer" && old) {
        if (action.updated !== old.updated) throw new Error("Your repertoire changed. Reopen the drill.");
        result = { at: updated, answer: edit.uci, hit: Boolean(found) };
        record.attempts.push(result);
      } else if (kind === "play" && old) {
        const attempt = record.attempts.at(-1);
        if (!attempt || attempt.play || old.updated !== action.updated || attempt.at !== action.updated) {
          throw new Error("This recall attempt has changed. Reopen the drill.");
        }
        const first = action.play?.path?.split(" ")[0];
        if (!record.choices.some((c) => c.uci === first) || (attempt.hit && attempt.answer !== first)) invalid();
        attempt.play = { ...action.play, at: updated };
      } else invalid();
      store.put({ ...cleanRepertoire({ ...record, updated }), profile });
    }
    return { added, result };
  });
}

// Personal frequencies supply the denominator. Engine-only and prepared
// replies are worth showing even when no matching game has reached them.
export function replyPlan(legal, personal, engine, records) {
  const replies = [];
  let covered = 0, total = 0;
  for (const move of legal) {
    const games = personal.find((m) => m.san === move.san)?.games ?? 0;
    const rank = engine.indexOf(move.uci) + 1;
    const saved = records.get(positionKey(move.fen))?.choices ?? [];
    if (!games && !rank && !saved.length) continue;
    total += games;
    if (saved.length) covered += games;
    replies.push({ move, games, rank, saved });
  }
  // Engine results can arrive after the player starts tapping. Keep the
  // recorded replies in the same order while adding the new candidates.
  replies.sort((a, b) => b.games - a.games ||
    (!a.games && (a.rank || Infinity) - (b.rank || Infinity)) || a.move.san.localeCompare(b.move.san));
  return { replies, covered, total };
}

// Stay inside the saved tree where possible. Personal game counts determine
// the sampling weights. With no observed continuations, sample prepared ones.
export function chooseReply(moves, records, frequencies, visited, random = Math.random) {
  const options = moves.map((move) => {
    const key = positionKey(move.fen);
    return { move, key, prepared: records.has(key), games: frequencies.find((f) => f.san === move.san)?.games ?? 0 };
  }).filter((o) => !visited.has(o.key));
  const prepared = options.filter((o) => o.prepared);
  const pool = prepared.length ? prepared : options;
  const observed = pool.filter((o) => o.games > 0);
  if (!observed.length) return prepared.length ? prepared[Math.floor(random() * prepared.length)] : null;
  let ticket = random() * observed.reduce((sum, o) => sum + o.games, 0);
  return observed.find((o) => (ticket -= o.games) < 0) ?? observed.at(-1);
}

export function repertoirePgn(rows, color) {
  const games = new Map();
  for (const row of rows) {
    if (row.color !== color) continue;
    if (!games.has(row.root)) {
      const game = defaultGame();
      game.headers.set("Event", color === "white" ? "White repertoire" : "Black repertoire");
      if (row.root !== INITIAL_FEN) {
        game.headers.set("SetUp", "1");
        game.headers.set("FEN", row.root);
      }
      games.set(row.root, game);
    }
    for (const { uci, plan } of row.choices) {
      let node = games.get(row.root).moves;
      for (const { san } of expandLine(row.root, [row.path, uci].filter(Boolean).join(" "), false)) {
        let child = node.children.find((c) => c.data.san === san);
        if (!child) { child = new ChildNode({ san }); node.children.push(child); }
        node = child;
      }
      if (plan) node.data.comments = [plan.replace(/[{}]/g, "")];
    }
  }
  return [...games.values()].map((game) => makePgn(game)).join("\n\n");
}

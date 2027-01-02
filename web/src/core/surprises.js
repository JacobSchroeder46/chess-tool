// Replies to your saved moves that you have no saved answer for: those your
// opponents already played, then those in the opening book. The player finds an
// answer on the board, and may keep it.
import { loadLines } from "./openings.js";
import { orderBy } from "./coaching.js";
import { legalMoves } from "./legal.js";
import { parsePosition } from "./position.js";
import { repertoireList } from "./repertoire.js";

const LIMIT = 40;

export async function surprises(archive, profile, params, color, book) {
  const rows = await repertoireList(archive, profile, color);
  const saved = new Set(rows.map((row) => parsePosition(row.key))), after = new Map();
  for (const { root, path, key, choices } of rows) {
    const legal = legalMoves(key);
    for (const { uci } of choices) {
      const move = legal.find((m) => m.uci === uci), hash = parsePosition(move.fen);
      if (!after.has(hash)) after.set(hash, { root, path: [path, uci].filter(Boolean).join(" "), fen: move.fen, met: new Map() });
    }
  }
  for (const line of rows.length ? await loadLines(archive, profile, params, color) : []) {
    const seen = new Set();
    for (let ply = 0; ply + 1 < line.zobrist.length; ply++) {
      const here = after.get(line.zobrist[ply]), next = line.zobrist[ply + 1];
      if (!here || saved.has(next) || seen.has(next)) continue;
      seen.add(next);
      here.met.set(next, (here.met.get(next) ?? 0) + 1);
    }
  }
  const found = new Map();
  for (const { root, path, fen, met } of after.values()) {
    const lines = new Map(book(fen).choices.map(({ moves: [move], name, count }) => [move.uci, { name, count }]));
    if (!met.size && !lines.size) continue;
    for (const move of legalMoves(fen)) {
      const hash = parsePosition(move.fen), games = met.get(hash) ?? 0, known = lines.get(move.uci);
      if (saved.has(hash) || (!games && !known) || !legalMoves(move.fen).length) continue;
      const item = { root, path: `${path} ${move.uci}`, san: move.san, games, name: known?.name ?? null, lines: known?.count ?? 0 };
      const other = found.get(hash);
      if (!other) found.set(hash, item);
      else if (games > other.games) found.set(hash, { ...item, games });
    }
  }
  return [...found.values()].sort(orderBy(({ games, lines, path }) => [-games, -lines, path.length])).slice(0, LIMIT);
}

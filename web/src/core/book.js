// Lazy-loaded in the archive worker. The same board can be reached by a
// different move order, so index every step by position, including castling.
import { Chess } from "chessops/chess";
import { parseSan } from "chessops/san";
import { parsePosition, positionFen, positionKey, writeUci } from "./position.js";
import { expandLine } from "./studies.js";

const tables = import.meta.glob("../../opening-data/*.tsv", { query: "?raw", eager: true, import: "default" });
const index = new Map();
const fold = (s) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const key = (pos) => positionKey(positionFen(pos));
const root = Chess.default();
for (const table of Object.values(tables)) {
  for (const row of table.trim().split(/\r?\n/).slice(1)) {
    const [eco, name, pgn] = row.split("\t");
    const entry = { eco, name, search: fold(eco + " " + name), moves: [] };
    const pos = root.clone();
    for (const san of pgn.split(/\s+/)) {
      if (/^\d+\.$/.test(san)) continue;
      const move = parseSan(pos, san);
      if (!move) throw new Error("Invalid opening move " + san + " in " + name);
      const board = key(pos);
      if (!index.has(board)) index.set(board, { lines: [] });
      index.get(board).lines.push({ entry, start: entry.moves.length });
      entry.moves.push(writeUci(pos, move, false));
      pos.play(move);
    }
    const board = key(pos);
    if (!index.has(board)) index.set(board, { lines: [] });
    const node = index.get(board);
    node.title ??= eco + " · " + name;
    node.name ??= name;
  }
}

let names;
/** Zobrist hash -> name, for every named position. For indexed games, which have no moves. */
export function openingNames() {
  return names ??= new Map([...index].filter(([, { name }]) => name).map(([board, { name }]) => [parsePosition(board), name]));
}

export const hasBookMove = (fen) => Boolean(index.get(positionKey(fen))?.lines.length);

export function openingBook(fen, query = "") {
  const node = index.get(positionKey(fen)), needle = fold(query.trim());
  const matches = (node?.lines ?? []).filter(({ entry }) => entry.search.includes(needle))
    .sort((a, b) => (a.entry.moves.length - a.start) - (b.entry.moves.length - b.start));
  const groups = new Map();
  for (const line of matches) {
    const uci = line.entry.moves[line.start];
    if (!groups.has(uci)) groups.set(uci, { ...line, count: 0 });
    groups.get(uci).count++;
  }
  const choices = needle ? matches : [...groups.values()].sort((a, b) => b.count - a.count);
  return {
    title: node?.title, total: matches.length,
    choices: choices.slice(0, 40).map(({ entry, start, count }) => ({
      eco: entry.eco, name: entry.name, count,
      moves: expandLine(fen, entry.moves.slice(start).join(" "), false),
    })),
  };
}

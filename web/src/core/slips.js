// Likely mis-taps: a blunder with the right piece that landed right next to the best square.
// Nobody can tell a slip from a misjudgment afterwards except the player, so these are
// only offered, and count as slips once the player has said so.
import { opponentOf } from "./filters.js";
import { done, startingWith, transact } from "./db.js";
import { legalMoves } from "./legal.js";

const EXAMPLES = 12;

/** The piece letter on a square of a FEN, or null. */
export function pieceAt(fen, square) {
  const row = fen.split("/", 8)[8 - Number(square[1])];
  let file = "abcdefgh".indexOf(square[0]);
  for (const ch of row) {
    if (ch === " ") return null;
    if (ch >= "1" && ch <= "8") { file -= Number(ch); if (file < 0) return null; }
    else if (file-- === 0) return ch;
  }
  return null;
}

/**
 * Whether a move went one square past the best one. All squares a king or a pawn can
 * reach are next to each other, so for them this says nothing.
 */
export function nextTo(fen, played, best) {
  if (!played || !best || played.slice(0, 2) !== best.slice(0, 2)) return false;
  const [a, b] = [played, best].map((uci) => [uci.charCodeAt(2), uci.charCodeAt(3)]);
  if (Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) !== 1) return false;
  return !"kp".includes(pieceAt(fen, played)?.toLowerCase() ?? "k");
}

/** The possible slips of one analyzed game. */
export function summarizeSlips(game, run, positions) {
  const fens = positions?.fens;
  if (!run || !fens) return [];
  return run.rows.flatMap((row, ply) => {
    const before = run.rows[ply - 1], fen = fens[ply - 1];
    if (row.mover !== game.color || row.severity !== "blunder" || !fen || !nextTo(fen, row.move_uci, before.best_move_uci)) return [];
    return [{ ply: ply - 1, key: before.position, fen, number: Number(fen.split(" ")[5]), uci: row.move_uci, best: before.best_line?.split(" ")[0] ?? null }];
  });
}

/** position -> whether the player called the move there a slip. */
export async function slipMarks(archive, profile) {
  const rows = await transact(archive.db, ["training"], "readonly", (tx) => done(tx.objectStore("training").getAll(startingWith(profile, "slip"))));
  return new Map(rows.filter((row) => row.slip !== null).map((row) => [row.id, row.slip]));
}

const newest = (a, b) => (b.sort_time ?? 0) - (a.sort_time ?? 0) || b.id - a.id;

/** games with `slips` from summarizeSlips. */
export function slipReport(games, marks) {
  const all = games.toSorted(newest).flatMap((game) => (game.slips ?? []).map((slip) => ({ game, slip })));
  const open = all.filter(({ slip }) => !marks.has(slip.key));
  return { open: open.length, marked: all.filter(({ slip }) => marks.get(slip.key)).length,
    examples: open.slice(0, EXAMPLES).map(({ game, slip: { fen, uci, ...slip } }) => ({ gameId: game.id, date: game.end_time, opponent: opponentOf(game), ...slip,
      san: legalMoves(fen).find((move) => move.uci === uci)?.san ?? uci })) };
}

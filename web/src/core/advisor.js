// Model concrete opening habits for each color. A game contributes at most
// once per pattern. Neither the game's result nor the opponent's rating enters
// the model. The engine screens the shortlist independently.
import { INITIAL_FEN } from "chessops/fen";
import { hasBookMove, openingBook } from "./book.js";
import { replay } from "./pgn.js";
import { positionKey } from "./position.js";
import { gradeMove } from "./quality.js";

const SAMPLE = 80, MINIMUM = 5;
function themes({ san, to, from }) {
  const traits = [];
  if (/^O-O/.test(san)) traits.push(san.startsWith("O-O-O") ? "castle queenside" : "castle kingside");
  if (/^B[bg][27]/.test(san)) traits.push("fianchetto a bishop");
  if (/^N/.test(san) && /[18]$/.test(from)) traits.push("develop a knight");
  if (/^B/.test(san) && /[18]$/.test(from)) traits.push("develop a bishop");
  if (/^[a-h]/.test(san) && !san.includes("x")) {
    if (/^[de][45]$/.test(to)) traits.push("occupy the center with a pawn");
    if (/^[bg][36]$/.test(to)) traits.push("advance the b- or g-pawn one square");
    if (/^[cf][45]$/.test(to)) traits.push("challenge the center with a c- or f-pawn");
    if (/^[ah]/.test(to)) traits.push("advance a rook pawn");
  }
  if (san.includes("x")) traits.push("make early captures");
  if (san.includes("+")) traits.push("give an early check");
  return traits;
}

export function rankBook(fen, games, color) {
  const book = openingBook(fen);
  const samples = games.map(({ moves }) => moves.filter((m) => m.color === color && m.number <= 8));
  const habits = samples.map((moves) => new Set(moves.flatMap(themes)));
  const enough = games.length >= MINIMUM;
  const candidates = book.choices.map((choice) => {
    const move = choice.moves[0];
    const sameMove = (m) => m.uci === move.uci && m.san[0] === move.san[0];
    const same = samples.filter((moves) => moves.some(sameMove)).length;
    const sameStage = samples.filter((moves) => moves.some((m) => sameMove(m) && m.number === move.number)).length;
    const features = themes(move).map((name) => ({ name, n: habits.filter((h) => h.has(name)).length }))
      .sort((a, b) => b.n - a.n);
    const trait = features[0];
    const fits = enough && (same >= 3 || trait?.n >= 3);
    const evidence = [];
    if (fits && trait?.n >= 3) evidence.push(`You ${trait.name} in ${trait.n} of ${games.length} openings.`);
    if (fits && same >= 3) evidence.push(`You played ${move.from}–${move.to} in ${same} of ${games.length}.`);
    // Exact moves are stronger evidence than a general preference. Keep
    // book coverage as the stable tie-breaker, especially for new players.
    return { ...choice, reason: evidence.join(" "), fit: fits ? (same + sameStage + 0.45 * (trait?.n ?? 0)) / games.length : 0 };
  }).sort((a, b) => b.fit - a.fit);
  return { title: book.title, sample: games.length, candidates };
}

export async function suggest(archive, profile, color, fen, engine, cancelled) {
  if (fen.split(" ")[1] !== color[0]) throw new Error("Select your opponent's move first.");
  const recent = (await archive.find(profile, { color })).filter((g) => g.rules === "chess").slice(0, SAMPLE);
  const games = [...(await archive.pgns(recent.map((g) => g.id))).values()].map(replay)
    .filter((g) => g.fens[0] === INITIAL_FEN && !g.chess960 && g.moves.length >= 6);
  const { sample, title, candidates } = rankBook(fen, games, color);
  const result = { sample, title, picks: [], excluded: [], checked: 0 };
  if (!candidates.length || cancelled()) return result;
  const search = (ucis) => engine.evaluate({ fen, ucis, depth: 13 });
  const before = (await search([]))?.[0];
  if (!before?.best || cancelled()) return result;
  result.best = before.moves[0].san;
  result.score = before.text;
  const shortlist = candidates.slice(0, 4);
  const best = candidates.find((c) => c.moves[0].uci === before.best);
  if (best && !shortlist.includes(best)) shortlist.push(best);
  for (const c of shortlist) {
    const move = c.moves[0];
    const after = (await search([move.uci]))?.[0];
    if (!after || cancelled()) return null;
    result.checked++;
    const grade = gradeMove(before, after, color === "white", move.uci === before.best);
    if (grade.missed || grade.cpl > 60 || grade.severity) {
      result.excluded.push({ san: move.san, loss: grade.cpl });
      continue;
    }
    result.picks.push({ ...c, score: after.text, loss: grade.cpl, depth: after.depth, reply: after.moves.slice(0, 5) });
  }
  result.picks.sort((a, b) => (b.fit - a.fit) || (a.loss - b.loss));
  return result;
}

// Find an actual decision for this ECO and color, favoring repeat losses
// of evaluation. If no grades exist, prefer a recurring move in the line.
export async function openingDecision(archive, profile, filters, eco, color) {
  const games = (await archive.find(profile, { ...filters, color })).filter((g) => g.eco === eco).slice(0, SAMPLE);
  const [pgns, lines] = await Promise.all([archive.pgns(games.map((g) => g.id)), archive.lines(profile)]);
  const groups = new Map();
  for (const g of games) {
    const game = replay(pgns.get(g.id)), seen = new Set();
    if (game.chess960 || game.fens[0] !== INITIAL_FEN) continue;
    game.moves.slice(0, 20).forEach((move, i) => {
      const fen = game.fens[i], key = positionKey(fen);
      if (move.color !== color || seen.has(key) || !hasBookMove(fen)) return;
      seen.add(key);
      if (!groups.has(key)) groups.set(key, { game, i, count: 0, loss: 0, graded: 0, moves: new Map() });
      const entry = groups.get(key), cp = lines.get(g.id)?.cpl?.[i + 1];
      entry.count++;
      entry.moves.set(move.san, (entry.moves.get(move.san) ?? 0) + 1);
      if (typeof cp === "number") { entry.loss += Math.min(cp, 500); entry.graded++; }
    });
  }
  const weight = (g) => g.loss / (g.graded + 3) + Math.min(g.count, 12) + Math.min(g.i, 8);
  const decision = [...groups.values()].sort((a, b) => weight(b) - weight(a))[0];
  if (!decision) throw new Error("No matching standard opening with a book choice was found.");
  const { game, i, count, graded, moves } = decision;
  const [usual, times] = [...moves].sort((a, b) => b[1] - a[1])[0];
  return { path: game.moves.slice(0, i).map((m, j) => ({ ...m, fen: game.fens[j + 1] })),
    context: `${eco} · You played ${usual} in ${times} of ${count} games here. ${graded} analyzed.` };
}

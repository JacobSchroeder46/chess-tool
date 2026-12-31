// Interactive searches use their own worker. They never become game grades
// or puzzle evidence. Keep the continuation's history for repetition draws.
import { normalizeMove } from "chessops/chess";
import { makeSanAndPlay } from "chessops/san";
import { parseUci } from "chessops/util";
import { Engine, isOver, scorePosition } from "./engine.js";
import { positionFen, writeUci } from "./position.js";
import { replayFrom } from "./practice.js";
import { gradeMove, scoreText, whiteChance } from "./quality.js";

function describe(score, moves, depth) {
  return { ...score, text: scoreText(score), white_pct: whiteChance(score), moves, depth };
}

function variation(position, info, chess960) {
  const pos = position.clone(), sign = pos.turn === "white" ? 1 : -1;
  const moves = [];
  for (const uci of info.pv.slice(0, 12)) {
    const parsed = parseUci(uci), move = parsed && normalizeMove(pos, parsed);
    if (!move || !pos.isLegal(move)) break;
    const code = writeUci(pos, move, chess960);
    const san = makeSanAndPlay(pos, move);
    moves.push({ uci: code, san, from: code.slice(0, 2), to: code.slice(2, 4), fen: positionFen(pos) });
  }
  if (!moves.length) return null;
  return describe({
    cp: info.cp === null ? null : info.cp * sign || 0,
    mate: info.mate === null ? null : info.mate * sign,
    best: moves[0].uci, line: moves.map((m) => m.san).join(" "),
  }, moves, info.depth);
}

export class LiveAnalysis {
  constructor(createWorker) {
    this.createWorker = createWorker;
    this.cache = new Map();
    this.serial = 0;
  }

  stop() {
    this.serial++;
    this.engine?.then((engine) => engine.close(), () => {});
    this.engine = null;
    this.busy = false;
  }

  async evaluate({ fen, ucis, chess960 = false, depth = 16, count = 1, guess = null }, progress) {
    if (!Number.isInteger(depth) || depth < 6 || depth > 30) throw new Error("Choose a depth from 6 to 30.");
    if (!Number.isInteger(count) || count < 1 || count > 5) throw new Error("Choose one to five lines.");
    if (this.busy || this.chess960 !== chess960) this.stop();
    const mine = ++this.serial;
    this.busy = true;
    this.chess960 = chess960;
    const search = async (path) => {
      const key = JSON.stringify([fen, path, chess960, depth, count]);
      if (this.cache.has(key)) return this.cache.get(key);
      const boards = replayFrom({ fen, ucis: path }), ply = path.length;
      if (isOver(boards, ply)) {
        const { score } = await scorePosition(null, { boards }, ply, depth, 0);
        return [describe(score, [], null)];
      }
      this.engine ??= Engine.open(this.createWorker).then(async (sf) => {
        try { await sf.newGame(chess960); return sf; }
        catch (error) { sf.close(); throw error; }
      });
      const engine = await this.engine;
      if (mine !== this.serial) return null;
      const position = `position fen ${positionFen(boards[0])}` + (ply ? ` moves ${path.join(" ")}` : "");
      const infos = await engine.searchLines(position, depth, depth > 16 ? 4 : 1.6, count,
        progress && !guess ? (info) => {
          if (mine !== this.serial) return;
          const best = variation(boards[ply], info, chess960);
          if (best) progress(best);
        } : undefined);
      const lines = infos.map((info) => variation(boards[ply], info, chess960)).filter(Boolean);
      if (!lines.length) throw new Error("No legal engine line was returned.");
      if (this.cache.size >= 128) this.cache.delete(this.cache.keys().next().value);
      this.cache.set(key, lines);
      return lines;
    };
    try {
      const lines = await search(ucis);
      if (mine !== this.serial) return null;
      if (!guess) return lines;
      const compared = await search([...ucis, guess]);
      if (mine !== this.serial) return null;
      const before = lines[0], after = compared[0];
      const white = (fen.split(" ")[1] === "w") === (ucis.length % 2 === 0);
      return { before, after, grade: gradeMove(before, after, white, before.best === guess) };
    } catch (error) {
      if (mine !== this.serial) return null;
      this.stop();
      throw error;
    } finally {
      if (mine === this.serial) this.busy = false;
    }
  }
}

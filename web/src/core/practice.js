// The other side of "Play From Here": Stockfish as an opponent with a chosen strength.

import { normalizeMove } from "chessops/chess";
import { parseFen } from "chessops/fen";
import { parseUci } from "chessops/util";
import { setupPosition } from "chessops/variant";
import { Engine, EngineClosed } from "./engine.js";
import { legalMoves } from "./legal.js";
import { strengthOptions } from "./practice-session.js";
import { positionFen } from "./position.js";
import { scoreText } from "./quality.js";
import { timesReached } from "./records.js";

const CAPPED_SECONDS = 0.5; // a limited strength is reached well before that
const FULL_SECONDS = 1;

/** Every position of a practice game, from its start. */
export function replayFrom({ fen, ucis = [] }) {
  const boards = [setupPosition("chess", parseFen(fen).unwrap()).unwrap()];
  for (const uci of ucis) {
    const pos = boards.at(-1).clone(), parsed = parseUci(uci);
    const move = parsed && normalizeMove(pos, parsed);
    if (!move || !pos.isLegal(move)) throw new Error("That move isn't legal here");
    pos.play(move);
    boards.push(pos);
  }
  return boards;
}

/** How a practice game has ended: {winner, text}, or null if it goes on. */
export function outcome(boards) {
  const pos = boards.at(-1);
  if (pos.isCheckmate()) return { winner: pos.turn === "white" ? "black" : "white", text: "Checkmate" };
  const text = pos.isStalemate() ? "Stalemate"
    : pos.isInsufficientMaterial() ? "Draw: neither side can give mate"
      : timesReached(boards, boards.length - 1) >= 3 ? "Draw by threefold repetition"
        : pos.halfmoves >= 100 ? "Draw by the 50-move rule" : null;
  return text && { winner: null, text };
}

/** One opponent at a time. Analyses in the queue wait until the player is done. */
export class Practice {
  constructor(createWorker, queue) {
    this.createWorker = createWorker;
    this.queue = queue;
    this.engine = null; // promise of an engine
    this.last = 0; // number of the newest request
    this.turn = Promise.resolve(); // the engine answers one request at a time
  }

  /** Resolves to {over, paused}: paused if an analysis has to wait now. */
  start(request) {
    const over = outcome(replayFrom(request));
    this.stop();
    if (over) return { over, paused: false };
    this.queue.pause();
    this.open(request.chess960).catch(() => {}); // so that it is ready for the first move, which reports any problem
    return { over, paused: Boolean(this.queue.working) };
  }

  stop() {
    this.last++;
    this.close();
    this.queue.resume();
  }

  open(chess960) {
    this.engine ??= Engine.open(this.createWorker).then(async (engine) => {
      await engine.newGame(Boolean(chess960));
      return engine;
    });
    return this.engine;
  }

  close() {
    this.engine?.then((engine) => engine.close(), () => {});
    this.engine = null;
  }

  /** Run a search after the one before it. Resolves to null if the player has moved on. */
  ask(request, options, seconds) {
    const mine = ++this.last;
    const answer = this.turn.then(async () => {
      if (mine !== this.last) return null;
      try {
        const engine = await this.open(request.chess960);
        for (const [name, value] of options) engine.send(`setoption name ${name} value ${value}`);
        const moves = request.ucis.length ? ` moves ${request.ucis.join(" ")}` : "";
        return await engine.play(`position fen ${request.fen}${moves}`, seconds);
      } catch (error) {
        if (mine !== this.last || error instanceof EngineClosed) return null;
        this.close(); // it may have crashed: the next request starts afresh
        throw error;
      }
    });
    this.turn = answer.catch(() => {});
    return answer;
  }

  /** Stockfish's move, and whether the game is over before or after it: {move, over}. */
  async reply(request) {
    const options = strengthOptions(request.level), boards = replayFrom(request);
    const over = outcome(boards);
    if (over) return { move: null, over };
    const answer = await this.ask(request, options, request.level === "max" ? FULL_SECONDS : CAPPED_SECONDS);
    if (!answer) return null;
    const move = describe(boards, answer.best, request.chess960);
    return { move, over: outcome(replayFrom({ ...request, ucis: [...request.ucis, move.uci] })) };
  }

  /** The best move for the player, at full strength: {move, text}. */
  async hint(request) {
    const boards = replayFrom(request);
    const answer = await this.ask(request, strengthOptions("max"), FULL_SECONDS);
    if (!answer) return null;
    const sign = boards.at(-1).turn === "white" ? 1 : -1, { info, best } = answer;
    const score = info && { cp: info.cp === null ? null : sign * info.cp, mate: info.mate === null ? null : sign * info.mate, best };
    return { move: describe(boards, best, request.chess960), text: score && scoreText(score) };
  }
}

function describe(boards, uci, chess960) {
  const move = legalMoves(positionFen(boards.at(-1)), "chess", Boolean(chess960)).find((item) => item.uci === uci);
  if (!move) throw new Error("Stockfish gave no legal move");
  return move;
}

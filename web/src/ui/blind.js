import { legalMoves, typedMove } from "../core/legal.js";
import { motifs } from "../core/motifs.js";
import { drawBoard } from "./board.js";
import { core } from "./core.js";
import { $, guard } from "./dom.js";
import { livePosition, stopLive } from "./live.js";
import { offerExplore } from "./explore.js";

const delays = { again: 600000, hard: 86400000, good: 259200000, easy: 604800000 };
let page, selected, save, drill;

function draw() {
  const d = drill;
  drawBoard($("blind-board"), { fen: d.fen, flipped: d.flipped, picked: d.picked, moves: d.legal, move: d.move });
  offerExplore($("blind-board"), {
    root: d.root, path: d.path, history: { fen: d.request.fen, ucis: d.request.ucis.slice(0, d.start) },
    color: d.root.split(" ")[1] === "w" ? "white" : "black",
    flipped: d.flipped, chess960: d.request.chess960, free: d.checked,
    enter() {
      if (d.checked || d.busy) return;
      d.explored = true;
      $("blind-feedback").textContent = "Analysis used · You can still rate this review.";
    },
  });
}

function ask(text) {
  const d = drill;
  d.legal = legalMoves(d.fen, "chess", d.request.chess960);
  d.picked = null;
  d.hints = 0;
  d.explored = false;
  d.checked = false;
  d.busy = false;
  $("blind-form").hidden = !d.legal.length;
  $("blind-form").reset();
  $("blind-result").hidden = true;
  $("blind-prompt").textContent = d.legal.length ? (d.fen.split(" ")[1] === "w" ? "White" : "Black") + " to move" : "No legal moves";
  $("blind-feedback").textContent = text;
  draw();
}

export function startBlind() {
  const s = selected();
  if (!s) return;
  const { game, ply, line, flipped } = page.state();
  page.stopPlaying();
  stopLive();
  const fen = line?.at(-1)?.fen ?? game.fens[ply];
  drill = { s, flipped, fen, root: fen, request: livePosition(game, ply, line), steps: [], path: [] };
  drill.start = drill.request.ucis.length;
  $("blind").showModal();
  ask("Find a move before revealing the analysis.");
}

async function check(mode) {
  const d = drill;
  if (!d || d.busy || d.checked) return;
  const field = $("blind-form").elements.guess;
  let guess;
  if (mode === "move") {
    try { guess = typedMove(field.value, d.legal); }
    catch (e) { $("blind-feedback").textContent = e.message; return; }
  }
  d.busy = true;
  $("blind-feedback").textContent = "Checking with Stockfish…";
  try {
    const result = await core("liveEvaluation", { ...d.request, guess: guess?.uci });
    if (d !== drill || !result) return;
    const before = guess ? result.before : result[0];
    if (mode === "hint" && before.best) {
      d.hints++;
      $("blind-feedback").textContent = d.hints === 1 ? "Look at the piece on " + before.best.slice(0, 2) + "."
        : "Try a move to " + before.best.slice(2, 4) + ".";
      return;
    }
    const grade = !guess ? "Revealed" : before.best === guess.uci ? "Best move"
      : result.grade.missed ? result.grade.missed.replaceAll("_", " ")
        : result.grade.cpl <= 50 || result.grade.win_drop < 2.5 ? "Good alternative" : "Try another idea";
    d.steps.push({ guess: guess?.uci ?? "", grade: grade + (d.explored ? " (analysis)" : d.hints ? " (hint)" : "") });
    d.checked = true;
    d.picked = null;
    d.reply = guess && result.after.moves[0];
    const reasons = motifs(d.fen, before.best).map((tag) => tag.why);
    if (guess) {
      d.request.ucis.push(guess.uci);
      d.path.push(guess);
      d.fen = guess.fen;
      d.move = guess;
    }
    draw();
    $("blind-form").hidden = true;
    $("blind-result").hidden = false;
    $("blind-continue").hidden = !d.reply || !legalMoves(d.reply.fen, "chess", d.request.chess960).length;
    $("blind-lesson").textContent = [d.s.question, d.s.lesson, d.s.note].filter(Boolean).join(" · ");
    $("blind-feedback").textContent = [
      grade + (guess ? ` · ${guess.san} (${result.after.text})` : ""),
      before.line ? `Best line (${before.text}): ${before.line}` : before.text,
      reasons.join(" "),
      d.reply ? "Best reply: " + d.reply.san : "",
    ].filter(Boolean).join(" · ");
  } catch (error) {
    if (drill === d) $("blind-feedback").textContent = error.message;
  } finally { d.busy = false; }
}

export function setupBlind(parts, current, store) {
  page = parts;
  selected = current;
  save = store;
  $("blind").addEventListener("close", () => {
    drill = null;
    core("stopLive").catch(() => {});
    if (page.state().game) page.renderEval();
  });
  $("blind-close").onclick = () => $("blind").close();
  $("blind-flip").onclick = () => { drill.flipped = !drill.flipped; draw(); };
  $("blind-form").onsubmit = guard(() => check("move"));
  $("blind-reveal").onclick = () => check("reveal");
  $("blind-hint").onclick = () => check("hint");
  $("blind-board").onclick = (event) => {
    const d = drill, square = event.target.closest(".square")?.dataset.square;
    if (!square || d.checked || d.busy) return;
    const found = d.legal.filter((m) => m.from === d.picked && m.to === square);
    if (found.length) {
      $("blind-form").elements.guess.value = found[0].san;
      if (found.length > 1) $("blind-feedback").textContent = "Edit the promotion in your move if needed.";
    }
    d.picked = d.legal.some((m) => m.from === square) ? square : null;
    draw();
  };
  $("blind-continue").onclick = () => {
    const d = drill;
    d.request.ucis.push(d.reply.uci);
    d.path.push(d.reply);
    d.move = d.reply;
    d.fen = d.reply.fen;
    ask("Stockfish played " + d.move.san + ". Find your follow-up.");
  };
  $("blind-grade").onclick = guard(async (event) => {
    const d = drill, rating = event.target.dataset.rating;
    if (!rating || !d || d.busy) return;
    d.busy = true;
    const at = Date.now();
    const review = { at, rating, guess: d.steps[0].guess, path: d.request.ucis.slice(d.start).join(" "),
      grade: d.steps.map((step) => step.grade).join(" / ").slice(0, 256) };
    try {
      await save({ ...d.s, reviews: [...d.s.reviews, review], due: at + delays[rating] });
      if (d === drill) $("blind").close();
    } catch (e) { $("blind-feedback").textContent = e.message; }
    finally { d.busy = false; }
  });
}

// "Play From Here": a game against Stockfish from the position on the board.

import { core } from "./core.js";
import { $, capital, el, guard, showError } from "./dom.js";
import { LEVELS, PracticeSession } from "../core/practice-session.js";

const levelName = (level) => (level === "max" ? "full strength" : `about ${level}`);

let page; // the parts of app.js needed here: see its call of setUpPractice
let session = null;
let starting = false;
let thinking = false, hinting = false, problem = "", hint = "", paused = false;
let request = 0; // answers to older ones are dropped

export const practice = () => session;
export const practiceInProgress = () => starting || Boolean(session);

export function setUpPractice(parts) {
  page = parts;
  const { level } = $("practice-setup").elements;
  level.replaceChildren(...LEVELS.map((value) => el("option", { value, textContent: value === "max" ? "Max" : value })));
  level.value = LEVELS.includes(localStorage.getItem("practice-level")) ? localStorage.getItem("practice-level") : "1600";
  $("practice-show").addEventListener("click", () => showSetup($("practice-setup").hidden));
  $("practice-setup").addEventListener("submit", guard(start));
  $("practice-undo").addEventListener("click", guard(undo));
  $("practice-hint").addEventListener("click", guard(giveHint));
  $("practice-retry").addEventListener("click", guard(answer));
  $("practice-exit").addEventListener("click", () => { if (endPractice()) page.leave(); });
}

export function showSetup(show) {
  $("practice-setup").hidden = !show;
  $("practice-show").setAttribute("aria-expanded", String(show));
  if (!show) return;
  $("practice-setup").elements.side.value = page.position().side;
  $("practice-setup").scrollIntoView({ block: "nearest" });
}

async function start() {
  const { side, level, prediction, target } = $("practice-setup").elements;
  const { fen, chess960 } = page.position();
  localStorage.setItem("practice-level", level.value);
  const mine = ++request;
  const opened = new PracticeSession({ fen, side: side.value, level: level.value, chess960 });
  Object.assign(opened, { prediction: prediction.value, target: Number(target.value), hints: 0, undos: 0, at: Date.now() });
  $("practice-saved").textContent = "";
  starting = true;
  let result;
  try {
    result = await core("practiceStart", opened.request);
  } finally {
    if (mine === request) starting = false;
  }
  if (mine !== request) return;
  const { over, paused: waiting } = result;
  if (over) throw new Error(`The game is already over in this position: ${over.text}.`);
  session = opened;
  thinking = hinting = false;
  problem = hint = "";
  paused = waiting;
  showSetup(false);
  page.enter(session);
  await update();
}

/** Stop practicing, without changing the board. False if there was nothing to stop. */
export function endPractice() {
  request++; // also gives up a start that is still on its way
  const wasOn = Boolean(session);
  if (wasOn || starting) core("practiceStop").catch(showError); // or the queue would stay paused
  session = null;
  starting = false;
  return wasOn;
}

export async function playMove(move) {
  request++; // a hint for the position before
  hinting = false;
  session.play(move);
  await update();
}

async function undo() {
  request++;
  thinking = hinting = false;
  session.undo();
  session.undos++;
  await update();
}

/** Show the position, and let Stockfish move if it is its turn. */
async function update() {
  problem = hint = "";
  page.draw(session.moves);
  if (session.over || session.ownTurn) render(); else await answer();
}

async function answer() {
  const mine = ++request;
  thinking = true;
  problem = "";
  render();
  try {
    const result = await core("practiceMove", session.request);
    if (mine !== request || !result) return;
    if (result.move) session.play(result.move);
    session.over = result.over;
  } catch (error) {
    if (mine !== request) return;
    problem = error.message;
  }
  thinking = false;
  page.draw(session.moves);
  render();
}

async function giveHint() {
  const mine = ++request;
  hinting = true;
  render();
  try {
    const result = await core("practiceHint", session.request);
    if (mine !== request || !result) return;
    hint = `Hint: ${result.move.san}${result.text ? ` (${result.text})` : ""}`;
    session.hints++;
    page.draw(session.moves, result.move);
  } finally {
    if (mine === request) {
      hinting = false;
      render();
    }
  }
}

function describeState() {
  const { over, side, ownTurn } = session;
  if (over) return `${over.text}.${over.winner ? (over.winner === side ? " You won!" : " Stockfish won.") : ""}`;
  if (problem) return `Stockfish didn't answer. ${problem}`;
  if (thinking) return "Stockfish is thinking…";
  if (hinting) return "Looking for the best move…";
  return ownTurn ? hint || "Your move." : "";
}

function render() {
  $("practice-about").textContent = `You play ${capital(session.side)} against Stockfish at ${levelName(session.level)}. Nothing here changes the archived game.`;
  $("practice-state").textContent = describeState();
  $("practice-note").hidden = !paused;
  $("practice-moves").textContent = movesText();
  $("practice-undo").disabled = !session.canUndo;
  $("practice-hint").disabled = !session.ownTurn || hinting;
  $("practice-retry").hidden = !problem;
}

/** "12… Nf6 13. O-O" from the position practice started in. */
function movesText() {
  const [, turn, , , , first] = session.start.split(" ");
  let number = Number(first), white = turn === "w";
  return session.moves.map(({ san }, index) => {
    const text = white ? `${number}. ${san}` : index ? san : `${number}… ${san}`;
    if (!white) number++;
    white = !white;
    return text;
  }).join(" ");
}

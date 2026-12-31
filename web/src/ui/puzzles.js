// The Puzzles tab, and solving a puzzle on the board.

import { core } from "./core.js";
import { $, capital, el, formatDate, guard, percent } from "./dom.js";

const EMPTY_LIST = {
  due: "Nothing is due. Solved puzzles come back here when it's time to review them.",
  failed: "No failed puzzles.", solved: "No solved puzzles yet.",
};
const STATES = { solved: "✓ Solved", failed: "✗ Failed", revealed: "Answer shown" };

const isSame = (a, b) => a.game_id === b.game_id && a.ply === b.ply;
const opponent = (p) => (p.color === "white" ? p.black : p.white);

let list = [];
let board; // the parts of app.js needed here: see its call of setUpPuzzles
export function setUpPuzzles(parts) {
  board = parts;
  $("puzzle-status").addEventListener("change", guard(loadPuzzles));
  $("puzzle-retry").addEventListener("click", resetPuzzle);
  $("puzzle-show").addEventListener("click", guard(showAnswer));
  $("puzzle-next").addEventListener("click", guard(() => openPuzzle(list[nextIndex()])));
  $("puzzle-game").addEventListener("click", guard(() => {
    const { game_id: id, ply } = board.game().puzzle;
    return board.openGame(id, ply - 1);
  }));
}

// --- The list --------------------------------------------------------------

let request = 0;
export async function loadPuzzles() {
  const mine = ++request;
  const status = $("puzzle-status").value;
  const data = await core("puzzles", board.profile(), board.filters(), status);
  if (mine !== request) return;
  list = data.puzzles;
  renderProgress(data.counts, data.progress);
  $("puzzles-text").textContent = !data.counts.all
    ? "No puzzles yet. They come from analyzed games that match your filters: use Queue Stockfish (Filtered Games) first."
    : !list.length ? EMPTY_LIST[status]
      : `${list.length < data.total ? `The first ${list.length} of ${data.total}` : list.length} `
        + `position${data.total === 1 ? "" : "s"} where you blundered or missed a win or a mate.`
        + (status === "due" ? " Reviews that are due come first, then new ones." : " Big and recent mistakes come first.");
  renderList();
}

function renderProgress(counts, p) {
  for (const option of $("puzzle-status").options) {
    option.dataset.name ??= option.textContent;
    option.textContent = `${option.dataset.name} (${counts[option.value]})`;
  }
  $("puzzle-progress").textContent = p.attempts
    ? `Streak ${p.streak} (best ${p.best_streak}) · Accuracy ${percent(p.accuracy)} of ${p.attempts}` : "";
  $("puzzle-progress").title = "First tries only. Showing the answer counts as a miss.";
}

function describeState(p) {
  if (!p.last_result) return "";
  if (p.due) return `${STATES[p.last_result]}, review due`;
  return p.last_result === "solved" ? `${STATES.solved}, back ${formatDate(p.due_at)}` : STATES[p.last_result];
}

function renderList() {
  const open = board.game()?.puzzle;
  $("puzzle-list").replaceChildren(...list.map((p) => {
    const button = el("button", { className: "open" },
      `Move ${p.number} against ${opponent(p)}`,
      el("span", { className: "hint", textContent: `${formatDate(p.end_time)}, ${p.time_class}` }),
      el("span", { className: "hint", textContent: describeState(p) }));
    if (open && isSame(open, p)) button.setAttribute("aria-current", "true");
    button.addEventListener("click", guard(() => openPuzzle(p)));
    return el("li", {}, button);
  }));
  $("puzzle-next").disabled = nextIndex() >= list.length;
}

/** The one after the open puzzle, or the first if the list has changed since. */
const nextIndex = () => list.findIndex((p) => board.game()?.puzzle && isSame(p, board.game().puzzle)) + 1;

// --- Solving ---------------------------------------------------------------

function openPuzzle(p) {
  // Shaped like a game, so that the board code works, but holding only what may be seen.
  const opened = board.open({
    puzzle: p, over: false, recorded: false, openedAt: performance.now(), id: null, fens: p.fens, moves: p.moves, color: p.color,
    white: p.white, black: p.black, time_class: p.time_class, has_clk: true, variant: "chess", chess960: p.chess960, analysis: null, index: null,
  });
  if (!opened) return;
  $("puzzle-title").textContent = `Find the best move for ${capital(p.color)}`;
  $("puzzle-about").textContent = `Move ${p.number} against ${opponent(p)}, ${formatDate(p.end_time)}. You played ${p.played}.`;
  resetPuzzle();
  renderList();
}

function showResult(text, state = "") {
  $("puzzle-result").textContent = text;
  $("puzzle-result").dataset.state = state;
}

function resetPuzzle() {
  showResult("");
  $("puzzle-retry").hidden = true;
  $("puzzle-show").hidden = false;
  board.showLast();
}

/** The first move tried in a puzzle is the answer. Once it is over, moves just explore. */
export async function guessMove(move) {
  const game = board.game();
  board.tryOut(move);
  showResult("Checking…");
  let result;
  try {
    result = await check(game, move.uci);
  } catch (error) {
    if (board.game() === game) resetPuzzle();
    throw error;
  }
  if (board.game() !== game || board.tried() !== move) return;
  const lost = result.cpl === null ? "" : ` It loses ${result.cpl} centipawns.`;
  finish(result, {
    best: `${move.san} is the best move.`,
    good: `${move.san} is good too.${lost} Stockfish prefers ${result.best}.`,
    played: `That's what you played in the game.${lost}`,
    wrong: result.misses_mate ? `${move.san} misses a forced mate.` : `Not the best.${lost}`,
  }[result.verdict]);
}

async function showAnswer() {
  const game = board.game();
  const result = await check(game, null);
  if (board.game() !== game) return;
  board.showLast();
  finish(result, `The best move is ${result.best} (${result.best_text}).`);
}

// The first answer after opening a puzzle goes into its history, with the time it
// took. Trying again after that is only practice.
async function check(game, guess) {
  const { game_id: gameId, ply } = game.puzzle;
  const timeTaken = game.recorded ? null : Math.round(performance.now() - game.openedAt);
  const profile = board.profile();
  game.recorded = true; // also while the answer is being checked, so that it is never counted twice
  let result;
  try {
    result = await core("checkPuzzle", profile, { gameId, ply, guess, timeTaken });
  } catch (error) {
    if (timeTaken !== null) game.recorded = false; // nothing was stored
    throw error;
  }
  if (result.state && profile === board.profile()) {
    Object.assign(game.puzzle, result.state);
    renderList();
    // Update the counters, but leave the list as it is while the player works through it.
    const { counts, progress } = await core("puzzles", profile, board.filters(), "all", 0);
    if (profile === board.profile()) renderProgress(counts, progress);
  }
  return result;
}

function finish(result, text) {
  const over = result.correct || result.verdict === "shown";
  if (over && result.best_line.includes(" ")) text += ` Best line: ${result.best_line}.`;
  showResult(text, result.correct ? "right" : over ? "" : "wrong");
  $("puzzle-retry").hidden = $("puzzle-show").hidden = over;
  if (over) board.endPuzzle();
}

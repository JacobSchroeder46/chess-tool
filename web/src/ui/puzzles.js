// The Puzzles tab, and solving a puzzle on the board.

import { core } from "./core.js";
import { $, capital, el, formatDate, guard, percent, showError } from "./dom.js";

const PAGE = 30;
const STATES = { solved: "✓ Solved", failed: "✗ Failed", revealed: "Answer shown" };
const n = (value) => value.toLocaleString();
const opponent = (p) => (p.color === "white" ? p.black : p.white);
const count = (value, name) => `${n(value)} ${name}${value === 1 ? "" : "s"}`;

let board, session, coverage, selection;
let request = 0, pageRequest = 0, coverageRequest = 0;
// Returning through a different filter or page is still practice until the
// next scheduled review. Keep this local to the current profile and visit.
const recorded = new Map();

export function resetPuzzles() {
  request++;
  pageRequest++;
  coverageRequest++;
  session = selection = coverage = null;
  recorded.clear();
  $("puzzle-theme").value = "";
}

export function setUpPuzzles(parts) {
  board = parts;
  $("puzzle-status").addEventListener("change", guard(() => loadPuzzles()));
  $("puzzle-theme").addEventListener("change", guard(() => loadPuzzles()));
  $("puzzle-refresh").addEventListener("click", guard(() => loadPuzzles(true)));
  $("puzzle-action").addEventListener("click", guard(() => {
    if (session.theme && !selection.counts.all) {
      $("puzzle-theme").value = "";
      return loadPuzzles();
    }
    if (!selection.counts.all) return $("clear").click();
    $("puzzle-status").value = "all";
    return loadPuzzles();
  }));
  $("puzzle-analyse").addEventListener("click", guard(async () => { await board.analyseRest(); await loadCoverage(); }));
  $("puzzle-retry").addEventListener("click", resetPuzzle);
  $("puzzle-show").addEventListener("click", guard(showAnswer));
  $("puzzle-prev-page").addEventListener("click", guard(() => showPage(session.offset - PAGE)));
  $("puzzle-next-page").addEventListener("click", guard(() => showPage(session.offset + PAGE)));
  $("puzzle-next").addEventListener("click", guard(() => {
    const index = nextIndex();
    if (index < session.order.length) return showPage(index, true);
  }));
  $("puzzle-game").addEventListener("click", guard(() => {
    const { game_id: id, ply } = board.game().puzzle;
    return board.openGame(id, ply - 1);
  }));
}

// The counters follow the archive. Once someone starts working through a set,
// keep its order until they refresh or change profile, filters or status.
export async function loadPuzzles(refresh = false) {
  const mine = ++request;
  const profile = board.profile(), filters = board.filters(), status = $("puzzle-status").value;
  const theme = $("puzzle-theme").value;
  const key = JSON.stringify([profile, filters, status, theme]);
  if (session?.key !== key) {
    session = null;
    selection = coverage = null;
    $("puzzle-list").replaceChildren();
    $("puzzle-counts").replaceChildren();
    for (const id of ["puzzle-progress", "coverage-text", "puzzle-review"]) $(id).textContent = "";
    for (const id of ["puzzle-pager", "puzzle-action", "puzzle-analyse"]) $(id).hidden = true;
    $("puzzle-next").disabled = true;
    $("puzzles-text").textContent = "Loading puzzles…";
  }
  const [data] = await Promise.all([core("puzzleSelection", profile, filters, status, theme), loadCoverage()]);
  if (mine !== request || profile !== board.profile()) return;

  selection = data;
  const available = Object.keys(data.themes);
  if (theme && !available.includes(theme)) available.push(theme);
  $("puzzle-theme").replaceChildren(new Option("All themes", ""), ...available.sort().map((name) =>
    new Option(`${name} (${n(data.themes[name] ?? 0)})`, name)));
  $("puzzle-theme").value = theme;
  if (refresh || !session?.started) {
    session = { key, profile, status, theme, filtered: Boolean(Object.keys(filters).length),
      order: data.order, offset: 0, list: [], started: false };
    await showPage(0);
    if (mine !== request) return;
  }
  renderProgress(data.counts, data.progress);
  renderSummary();
}

export async function loadCoverage() {
  const mine = ++coverageRequest;
  const profile = board.profile();
  const data = await core("analysisCoverage", profile, board.filters());
  if (mine !== coverageRequest || profile !== board.profile()) return;
  coverage = data;
  const { games, analyzed, waiting, max } = data;
  $("coverage-text").textContent = `${n(analyzed)} of ${n(games)} filtered ${games === 1 ? "game" : "games"} analyzed`;
  $("puzzle-batch-note").hidden = !board.batchRunning();
  $("puzzle-analyse").hidden = !waiting;
  $("puzzle-analyse").disabled = board.batchRunning();
  $("puzzle-analyse").textContent = waiting > max ? `Analyze newest ${n(max)} of ${n(waiting)}` : `Analyze ${count(waiting, "game")}`;
  renderSummary();
}

function renderSummary() {
  if (!session || !coverage || !selection) return;
  const { games, analyzed, waiting } = coverage;
  const { counts, occurrences, next_review, order } = selection;
  const { status, filtered } = session;
  const excluded = games - analyzed - waiting;
  const rows = [
    ["Games matching filters", games], ["Analyzed", analyzed], ["Eligible without analysis", waiting],
    ["Unsupported variant or no moves", excluded], ["Qualifying mistakes", occurrences],
    ["Repeated positions removed", occurrences - selection.distinct], ["Distinct puzzles", selection.distinct],
    ...(session.theme ? [[session.theme, counts.all]] : []),
    [$("puzzle-status").selectedOptions[0].dataset.name ?? "Current selection", counts[status]],
  ];
  $("puzzle-counts").replaceChildren(...rows.flatMap(([name, value]) =>
    [el("dt", { textContent: name }), el("dd", { textContent: n(value) })]));
  const review = next_review ? "Next scheduled review: " + new Date(next_review * 1000).toLocaleString(undefined,
    { dateStyle: "medium", timeStyle: "short" }) + "." : "";
  $("puzzle-review").textContent = review;
  const changed = order.length !== session.order.length || order.some((p, i) =>
    p.position !== session.order[i].position || p.game_id !== session.order[i].game_id || p.ply !== session.order[i].ply);
  let text, action = "";
  if (changed) {
    text = `Keeping your place in ${count(session.order.length, "puzzle")}. Refresh for the updated list (${n(order.length)}).`;
    if (!order.length && status === "due" && review) text += " " + review;
  } else if (!games) {
    text = filtered ? "No games match these filters." : "Sync or import games to build your first puzzles.";
  } else if (!analyzed) {
    text = waiting ? "Analyze games to find your missed chances." : "No playable games here. Check for unsupported variants or missing moves.";
  } else if (!counts.all && session.theme) {
    text = "No matching puzzles for this theme.";
  } else if (!counts.all) {
    text = "No qualifying blunders, missed wins or missed mates in the analyzed games.";
    if (waiting) text += " Try analyzing more games.";
  } else if (!order.length) {
    text = status === "due" ? `Nothing due. ${review}` : status === "failed" ? "No failed puzzles." : "No solved puzzles yet.";
    action = "Show all puzzles";
  } else {
    text = `${count(order.length, "puzzle")} · ` + (status === "due" ? "Due reviews first, then new positions." : "Big, recent mistakes first.");
  }
  if (!counts.all && filtered && !changed) action = "Clear filters";
  if (!counts.all && session.theme && !changed) action = "All themes";
  $("puzzles-text").textContent = text;
  $("puzzle-action").hidden = !action;
  $("puzzle-action").textContent = action;
  $("puzzle-refresh").classList.toggle("primary", changed);
}

function renderProgress(counts, p) {
  for (const option of $("puzzle-status").options) {
    option.dataset.name ??= option.textContent;
    option.textContent = `${option.dataset.name} (${n(counts[option.value])})`;
  }
  $("puzzle-progress").textContent = p.attempts
    ? `Profile accuracy ${percent(p.accuracy)} · ${n(p.attempts)} first ${p.attempts === 1 ? "try" : "tries"} · Streak ${p.streak} (best ${p.best_streak})` : "";
}

function describeState(p) {
  if (!p.last_result) return "";
  if (p.due) return `${STATES[p.last_result]}, review due`;
  return p.last_result === "solved" ? `${STATES.solved}, back ${formatDate(p.due_at)}` : STATES[p.last_result];
}

async function showPage(index, open = false) {
  const current = session, mine = ++pageRequest, game = board.game();
  const offset = Math.floor(index / PAGE) * PAGE;
  if (offset < 0 || (offset && offset >= current.order.length)) return;
  if (current.list.length === 0 || offset !== current.offset) {
    const entries = current.order.slice(offset, offset + PAGE);
    const page = entries.length ? await core("puzzlePage", current.profile, entries) : [];
    if (current !== session || mine !== pageRequest || current.profile !== board.profile() || (open && game !== board.game())) return;
    current.offset = offset;
    current.list = page.map((p, i) => ({ ...p, position: entries[i].position }));
  }
  if (open) openPuzzle(current.list[index - offset]);
  else {
    if (offset) current.started = true;
    renderList();
  }
}

function renderList() {
  const { list, order, offset } = session;
  const open = board.game()?.puzzle;
  $("puzzle-pager").hidden = order.length <= PAGE;
  $("puzzle-prev-page").disabled = offset === 0;
  $("puzzle-next-page").disabled = offset + PAGE >= order.length;
  $("puzzle-range").textContent = list.length ? `${n(offset + 1)}–${n(offset + list.length)} of ${n(order.length)}` : "";
  $("puzzle-list").replaceChildren(...list.map((p) => {
    const button = el("button", { className: "open" },
      `Move ${p.number} against ${opponent(p)}`,
      el("span", { className: "hint", textContent: `${formatDate(p.end_time)}, ${p.time_class}` }),
      el("span", { className: "hint", textContent: describeState(p) }));
    if (open?.position === p.position) button.setAttribute("aria-current", "true");
    button.addEventListener("click", guard(() => openPuzzle(p)));
    return el("li", {}, button);
  }));
  $("puzzle-next").disabled = nextIndex() >= order.length;
}

function nextIndex() {
  const position = board.game()?.puzzle?.position;
  return session.order.findIndex((item) => item.position === position) + 1;
}

// --- Solving ---------------------------------------------------------------

function openPuzzle(p) {
  if (!p || board.profile() !== session?.profile) return;
  const practice = recorded.get(p.position) > Date.now() / 1000;
  // Shaped like a game, so that the board code works, but holding only what may be seen.
  const opened = board.open({
    puzzle: p, over: false, recorded: practice, openedAt: performance.now(), id: null, fens: p.fens, moves: p.moves, color: p.color,
    white: p.white, black: p.black, time_class: p.time_class, has_clk: true, variant: "chess", chess960: p.chess960, analysis: null, index: null,
  });
  if (!opened) return;
  session.started = true;
  $("puzzle-title").textContent = `Find the best move for ${capital(p.color)}`;
  $("puzzle-about").textContent = `Move ${p.number} against ${opponent(p)}, ${formatDate(p.end_time)}. You played ${p.played}.`
    + (practice ? " Practice only · first try already counted." : "");
  resetPuzzle();
  renderList();
  if (matchMedia("(max-width: 1100px)").matches) $("board").scrollIntoView({ block: "start" });
}

function showResult(text, state = "") {
  $("puzzle-result").textContent = text;
  $("puzzle-result").dataset.state = state;
}

function resetPuzzle() {
  $("puzzle-drill").hidden = true;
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
  const { game_id: gameId, ply, position } = game.puzzle;
  const timeTaken = game.recorded ? null : Math.round(performance.now() - game.openedAt);
  const profile = board.profile();
  if (timeTaken !== null) recorded.set(position, Infinity);
  game.recorded = true; // also while the answer is being checked, so that it is never counted twice
  let result;
  try {
    result = await core("checkPuzzle", profile, { gameId, ply, guess, timeTaken, expectedPosition: position });
  } catch (error) {
    if (timeTaken !== null) {
      game.recorded = false;
      if (profile === board.profile()) recorded.delete(position);
    }
    throw error;
  }
  if (result.state && profile === board.profile()) {
    recorded.set(position, result.state.due_at);
    Object.assign(game.puzzle, result.state);
    const item = session?.order.find((p) => p.position === position);
    if (item) {
      item.state = result.state;
      const visible = session.list.find((p) => p.position === position);
      if (visible) Object.assign(visible, result.state);
      renderList();
    }
    // A failed or slow counter refresh must not block feedback on the move.
    loadPuzzles().catch(showError);
  }
  return result;
}

function finish(result, text) {
  const over = result.correct || result.verdict === "shown";
  $("puzzle-drill").hidden = !over;
  if (over && result.best_line.includes(" ")) text += ` Best line: ${result.best_line}.`;
  if (over && result.themes?.length) text += " Engine move · " + result.themes.map((t) => t.name + ": " + t.why).join(" ");
  showResult(text, result.correct ? "right" : over ? "" : "wrong");
  $("puzzle-retry").hidden = $("puzzle-show").hidden = over;
  if (over) board.endPuzzle();
}

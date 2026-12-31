"use strict";
// Batch analysis, the Insights tab and the Puzzles tab. Uses the helpers in app.js;
// trends.js adds the Trends tab.

// --- Tabs ------------------------------------------------------------------

let view = "games";
const views = { games: async () => {}, insights: () => loadInsights(), puzzles: () => loadPuzzles() };

function showView(name) {
  view = name;
  for (const tab of document.querySelectorAll("[role=tab]")) {
    const selected = tab.dataset.view === name;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    $(tab.getAttribute("aria-controls")).hidden = !selected;
  }
}

// The list is always loaded: its count and download belong to the filter, not to a tab.
const loadView = () => Promise.all([loadGames(), views[view]()]);

// --- Batch analysis --------------------------------------------------------

let batchPoll = 0;
async function pollBatch(username) {
  const mine = ++batchPoll;
  let wasRunning = false;
  while (mine === batchPoll && username === profile) {
    const status = await api(profileUrl("analysis-batch")).catch((error) => { showError(error); });
    if (!status || mine !== batchPoll) return;
    renderBatch(status);
    if (status.batch?.state !== "running") {
      if (wasRunning) {
        if (game?.id) pollAnalysis(game.id);  // it may have been one of them
        await views[view]().catch(showError);
      }
      return;
    }
    wasRunning = true;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

function renderBatch({ batch, default_depth: depth, engine_found: found }) {
  for (const input of [$("batch-form").elements.depth, $("analyse-depth")]) {
    if (!input.value) input.value = depth;
  }
  const running = batch?.state === "running";
  $("show-batch").disabled = running || !found;
  $("show-batch").title = found ? "" : "Stockfish wasn't found";
  $("batch").hidden = !batch;
  if (!batch) return;
  if (running) togglePanel($("show-batch"), $("batch-form"), false);
  $("batch-cancel").hidden = $("batch-progress").hidden = !running;
  const finished = batch.done + batch.failed;
  const current = batch.current;
  $("batch-progress").max = batch.total || 1;
  $("batch-progress").value = finished + (current?.total ? current.done / current.total : 0);
  const games = (n) => `${n} ${n === 1 ? "game" : "games"}`;
  let text;
  if (running) {
    text = `Analyzing game ${Math.min(finished + 1, batch.total)} of ${batch.total} at depth ${batch.depth}`;
    if (current?.total) text += `: ${current.game}, position ${current.done} of ${current.total}`;
    if (batch.done) {
      const left = (batch.seconds / batch.done) * (batch.total - finished);
      text += left < 90 ? `. About ${Math.max(5, Math.round(left / 5) * 5)} s left.` : `. About ${Math.round(left / 60)} min left.`;
    }
  } else if (!batch.total) {
    text = batch.already_analyzed ? `Nothing to do: all ${games(batch.already_analyzed)} already have depth ${batch.depth} or more.`
      : "Nothing to do: no game that Stockfish can analyze matches these filters.";
  } else {
    text = { done: "Finished", cancelled: "Cancelled", failed: "Stopped" }[batch.state] + `: ${games(batch.done)} analyzed`;
    if (batch.failed) text += `, ${batch.failed} failed (${batch.error})`;
    text += ".";
    if (batch.already_analyzed) text += ` ${games(batch.already_analyzed)} already had depth ${batch.depth} or more.`;
  }
  $("batch-text").textContent = text;
}

// --- Insights --------------------------------------------------------------

const ENDGAME_NAMES = {
  "K+P": "Pawn endgames", "R+P": "Rook endgames", opposite_colored_bishops: "Opposite-colored bishops",
  tablebase_le_7: "Other, 7 pieces or fewer",
};
const whole = (value) => (value === null ? "–" : `${Math.round(value)}%`);
const number = (value) => (value === null ? "–" : String(Math.round(value)));

function table(headers, rows) {
  return el("div", { className: "table-wrap" }, el("table", { className: "stats" },
    el("thead", {}, el("tr", {}, ...headers.map((text) => el("th", { textContent: text })))),
    el("tbody", {}, ...rows)));
}

const cells = (...values) => values.map((value) => (value instanceof Node ? el("td", {}, value) : el("td", { textContent: value })));

function resultBar(r) {
  const label = `Win ${whole(r.win)}, draw ${whole(r.draw)}, loss ${whole(r.loss)}`;
  const parts = ["win", "draw", "loss"].filter((key) => r[key]);
  const bar = el("span", { className: "result-bar" }, ...parts.map((key) => {
    const part = el("span", { className: `part ${key}` });
    part.style.flexGrow = r[key];
    return part;
  }));
  bar.setAttribute("aria-hidden", "true");
  return el("div", { className: "result", title: label }, bar,
    el("span", { textContent: r.games ? [r.win, r.draw, r.loss].map(Math.round).join(" / ") : "–" }));
}

function rateBar(value, max, text) {
  const fill = el("span", { className: "rate-fill" });
  fill.style.width = `${max ? (100 * value) / max : 0}%`;
  return el("div", { className: "rate" }, el("span", { className: "rate-track" }, fill), el("span", { textContent: text }));
}

function openingTable(openings, withReasons) {
  const headers = ["Opening", "Games", "Win / draw / loss %", "Opening CPL", "CPL"];
  if (withReasons) headers.push("Why");
  return table(headers, openings.map((o) => {
    const open = el("button", { className: "open", textContent: `${o.eco} ${o.name}`, title: "Show these games" });
    open.addEventListener("click", guard(async () => {
      const elements = $("filters").elements;
      elements.opening.value = o.eco;
      elements.color.value = o.color;
      offset = 0;
      showView("games");
      await loadView();
    }));
    const name = el("div", {}, open, el("div", { className: "hint", textContent: `as ${capital(o.color)}` }));
    const row = el("tr", {}, ...cells(name, o.games, resultBar(o), number(o.opening_cpl), number(o.cpl)));
    if (withReasons) row.append(el("td", { textContent: capital(o.reasons.join("; ")) }));
    return row;
  }));
}

let insightsRequest = 0;
async function loadInsights() {
  const mine = ++insightsRequest;
  const data = await api(profileUrl(`insights?${filterParams()}`));
  if (mine === insightsRequest) renderInsights(data);
}

function renderInsights(data) {
  const { summary: s, openings, phases, endgames } = data;
  const heading = (text) => el("h2", { textContent: text });
  const hint = (text) => el("p", { className: "hint", textContent: text });
  const tile = (label, value) => el("div", { className: "tile" }, el("span", { textContent: label }), el("strong", { textContent: value }));
  const out = $("insights");
  if (!s.games) {
    out.replaceChildren(hint("No finished games match these filters."));
    return;
  }
  const legend = el("p", { className: "legend hint" }, ...["win", "draw", "loss"].flatMap((key) =>
    [el("span", { className: `swatch ${key}` }), `${capital(key)} `]));
  const parts = [el("div", { className: "tiles" },
    tile("Games", s.games.toLocaleString()), tile("Score", whole(s.score)),
    tile("Analyzed", s.analyzed.toLocaleString()), tile("Average CPL", number(s.cpl)))];
  parts.push(hint("Score counts a draw as half a win. CPL is the average centipawn loss of your moves: lower is better."));
  if (s.analyzed < s.games) {
    parts.push(hint(`CPL and mistakes come from the ${s.analyzed.toLocaleString()} analyzed games. `
      + "Use Queue Stockfish (Filtered Games) to add more."));
  }

  parts.push(heading("Openings to play and to avoid"));
  if (!data.judged_by_score) parts.push(hint("You're filtering by result, so openings are judged by CPL only."));
  const pick = (verdict) => openings.filter((o) => o.verdict === verdict).slice(0, 8);
  const [play, avoid] = [pick("play"), pick("avoid")];
  if (play.length || avoid.length) parts.push(legend);
  if (play.length) parts.push(el("h3", { textContent: "Play" }), openingTable(play, false));
  if (avoid.length) parts.push(el("h3", { textContent: "Avoid, or study" }), openingTable(avoid, true));
  if (!play.length && !avoid.length) parts.push(hint(`No opening with ${data.min_games} or more games stands out.`));
  if (openings.length) {
    parts.push(el("details", {}, el("summary", { textContent: `All ${openings.length} openings` }), openingTable(openings, false)));
  }

  parts.push(heading("Things to work on"));
  for (const text of data.focus) parts.push(el("p", { className: "focus", textContent: text }));
  if (s.analyzed) {
    const rate = (p) => (p.mistake_rate ?? 0) + (p.blunder_rate ?? 0);
    const max = Math.max(...phases.map(rate));
    parts.push(table(["Phase", "Moves", "CPL", "Mistakes and blunders", "Mistakes", "Blunders", "Missed mates", "Missed wins"],
      phases.map((p) => el("tr", {}, ...cells(capital(p.phase), p.moves, number(p.cpl),
        rateBar(rate(p), max, p.moves ? `${rate(p).toFixed(1)}% of moves` : "–"),
        p.mistakes, p.blunders, p.missed_mates, p.missed_wins)))));
  } else {
    parts.push(hint("Analyze some games to see where your mistakes happen."));
  }
  parts.push(el("h3", { textContent: "Endgames" }));
  const reached = endgames.filter((e) => e.games);
  if (reached.length) {
    parts.push(table(["Endgame", "Games", "Win / draw / loss %", "Entered ahead", "Won from there"], reached.map((e) =>
      el("tr", {}, ...cells(ENDGAME_NAMES[e.endgame], e.games, resultBar(e), e.winning,
        e.winning ? rateBar(e.conversion, 100, `${whole(e.conversion)}`) : "–")))));
    parts.push(hint("Ahead means at least +2.00 for Stockfish, or 2 pawns of material in games that aren't analyzed. "
      + "A game can count in more than one row."));
  } else {
    parts.push(hint("No indexed game that matches reached one of these endgames."));
  }
  out.replaceChildren(...parts);
}

// --- Puzzles ---------------------------------------------------------------

let puzzleList = [];
const puzzleKey = (p) => `${p.game_id}/${p.ply}`;
const opponent = (p) => (p.color === "white" ? p.black : p.white);

const EMPTY_LIST = {
  due: "Nothing is due. Solved puzzles come back here when it's time to review them.",
  failed: "No failed puzzles.", solved: "No solved puzzles yet.",
};

let puzzlesRequest = 0;
async function loadPuzzles() {
  const mine = ++puzzlesRequest;
  const status = $("puzzle-status").value;
  const params = filterParams();
  params.set("status", status);
  const data = await api(profileUrl(`puzzles?${params}`));
  if (mine !== puzzlesRequest) return;
  puzzleList = data.puzzles;
  renderProgress(data.counts, data.progress);
  $("puzzles-text").textContent = !data.counts.all
    ? "No puzzles yet. They come from analyzed games that match your filters: use Queue Stockfish (Filtered Games) first."
    : !puzzleList.length ? EMPTY_LIST[status]
      : `${puzzleList.length < data.total ? `The first ${puzzleList.length} of ${data.total}` : puzzleList.length} `
        + `position${data.total === 1 ? "" : "s"} where you blundered or missed a win or a mate.`
        + (status === "due" ? " Reviews that are due come first, then new ones." : " Big and recent mistakes come first.");
  renderPuzzleList();
}

function renderProgress(counts, p) {
  for (const option of $("puzzle-status").options) {
    option.dataset.name ??= option.textContent;
    option.textContent = `${option.dataset.name} (${counts[option.value]})`;
  }
  $("puzzle-progress").textContent = p.attempts
    ? `Streak ${p.streak} (best ${p.best_streak}) · Accuracy ${whole(p.accuracy)} of ${p.attempts}` : "";
  $("puzzle-progress").title = "First tries only. Showing the answer counts as a miss.";
}

function puzzleState(p) {
  if (!p.last_result) return "";
  const text = { solved: "✓ Solved", failed: "✗ Failed", revealed: "Answer shown" }[p.last_result];
  if (p.due) return `${text}, review due`;
  return p.last_result === "solved" ? `${text}, back ${formatDate(p.due_at)}` : text;
}

function renderPuzzleList() {
  $("puzzle-list").replaceChildren(...puzzleList.map((p, index) => {
    const button = el("button", { className: "open" },
      `Move ${p.number} against ${opponent(p)}`,
      el("span", { className: "hint", textContent: `${formatDate(p.end_time)}, ${p.time_class}` }),
      el("span", { className: "hint", textContent: puzzleState(p) }));
    if (game?.puzzle && puzzleKey(game.puzzle) === puzzleKey(p)) button.setAttribute("aria-current", "true");
    button.addEventListener("click", guard(() => openPuzzle(index)));
    return el("li", {}, button);
  }));
}

function openPuzzle(index) {
  if (!leaveGame()) return;
  const p = puzzleList[index];
  gameRequest++;   // drop a game that is still loading
  analysisPoll++;
  stopPlaying();
  // Shaped like a game, so that the board code works, but holding only what may be seen.
  game = {
    puzzle: p, puzzleIndex: index, over: false, recorded: false, openedAt: performance.now(), id: null, fens: p.fens, moves: p.moves, color: p.color,
    white: p.white, black: p.black, time_class: p.time_class, has_clk: true, variant: "chess", chess960: p.chess960,
    analysis: null, index: null,
  };
  flipped = p.color === "black";
  annotationsDirty = false;
  for (const row of $("games").rows) row.classList.remove("selected");
  $("no-game").hidden = true;
  $("game").hidden = false;
  $("game").classList.add("puzzle");
  $("scrub").max = p.moves.length;
  $("moves").replaceChildren();
  $("puzzle-title").textContent = `Find the best move for ${capital(p.color)}`;
  $("puzzle-about").textContent = `Move ${p.number} against ${opponent(p)}, ${formatDate(p.end_time)}. You played ${p.played}.`;
  resetPuzzle();
  renderPuzzleList();
}

function resetPuzzle() {
  $("puzzle-result").textContent = "";
  $("puzzle-result").dataset.state = "";
  $("puzzle-retry").hidden = true;
  $("puzzle-show").hidden = false;
  $("puzzle-next").disabled = game.puzzleIndex + 1 >= puzzleList.length;
  show(game.moves.length);
}

// Called by tryMove in app.js. The first move is the guess; after the puzzle is
// over, further moves just explore the position.
async function guessMove(move) {
  const current = game;
  line = [move];
  renderPosition();
  $("puzzle-result").textContent = "Checking…";
  $("puzzle-result").dataset.state = "";
  let result;
  try {
    result = await checkPuzzle(current, move.uci);
  } catch (error) {
    if (game === current) resetPuzzle();
    throw error;
  }
  if (game !== current || line?.[0] !== move) return;
  const lost = result.cpl === null ? "" : ` It loses ${result.cpl} centipawns.`;
  const text = {
    best: `${move.san} is the best move.`,
    good: `${move.san} is good too.${lost} Stockfish prefers ${result.best}.`,
    played: `That's what you played in the game.${lost}`,
    wrong: result.misses_mate ? `${move.san} misses a forced mate.` : `Not the best.${lost}`,
    unknown: `${move.san} isn't Stockfish's choice. Without Stockfish, the app can't tell how good it is.`,
  }[result.verdict];
  finishGuess(result, text);
}

// The first answer after opening a puzzle goes into its history, with the time it
// took. Trying again after that is only practice.
async function checkPuzzle(current, move) {
  const { game_id, ply: at } = current.puzzle;
  const time = current.recorded ? null : Math.round(performance.now() - current.openedAt);
  const username = profile;
  const result = await api(profileUrl("puzzles/check"), "POST", { game_id, ply: at, move, time_taken_ms: time });
  if (result.state && username === profile) {
    current.recorded = true;
    Object.assign(current.puzzle, result.state);
    renderPuzzleList();
    // Update the counters, but leave the list as it is while the player works through it.
    const { counts, progress } = await api(profileUrl(`puzzles?${filterParams()}`));
    if (username === profile) renderProgress(counts, progress);
  }
  return result;
}

function finishGuess(result, text) {
  const over = result.correct || result.verdict === "shown";
  if (over && result.best_line?.includes(" ")) text += ` Best line: ${result.best_line}.`;
  $("puzzle-result").textContent = text;
  $("puzzle-result").dataset.state = result.correct ? "right" : over ? "" : "wrong";
  $("puzzle-retry").hidden = over;
  $("puzzle-show").hidden = over;
  if (!over) return;
  game.over = true;
  loadLegal();
}

async function showAnswer() {
  const current = game;
  const result = await checkPuzzle(current, null);
  if (game !== current) return;
  show(game.moves.length);
  finishGuess(result, `The best move is ${result.best} (${result.best_text}).`);
}

// --- Events ----------------------------------------------------------------

for (const tab of document.querySelectorAll("[role=tab]")) {
  tab.addEventListener("click", guard(async () => { showView(tab.dataset.view); await views[view](); }));
  tab.addEventListener("keydown", (event) => {
    const tabs = [...document.querySelectorAll("[role=tab]")];
    const by = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!by) return;
    event.stopPropagation();  // the arrows also step through a game
    const next = tabs[(tabs.indexOf(tab) + by + tabs.length) % tabs.length];
    next.focus();
    next.click();
  });
}

$("show-batch").addEventListener("click", () => togglePanel($("show-batch"), $("batch-form"), $("batch-form").hidden));
$("batch-form").addEventListener("submit", guard(async () => {
  const { max_games: max, depth } = $("batch-form").elements;
  const filters = Object.fromEntries(filterParams());
  renderBatch(await api(profileUrl("analysis-batch"), "POST",
    { filters, max_games: max.valueAsNumber, depth: depth.valueAsNumber }));
  togglePanel($("show-batch"), $("batch-form"), false);
  pollBatch(profile);
}));
$("batch-cancel").addEventListener("click", guard(async () => {
  renderBatch(await api(profileUrl("analysis-batch"), "DELETE"));
  await views[view]();
}));

$("puzzle-status").addEventListener("change", guard(loadPuzzles));
$("puzzle-retry").addEventListener("click", resetPuzzle);
$("puzzle-show").addEventListener("click", guard(showAnswer));
$("puzzle-next").addEventListener("click", guard(() => openPuzzle(game.puzzleIndex + 1)));
$("puzzle-game").addEventListener("click", guard(() => openGame(game.puzzle.game_id, game.puzzle.ply - 1)));

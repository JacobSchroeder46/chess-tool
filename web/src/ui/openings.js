// The Openings tab: the tree of moves on a board of its own, weaknesses and traps.

import { drawBoard } from "./board.js";
import { offerExplore } from "./explore.js";
import { createBook } from "./book.js";
import { setupDepth } from "./opening-depth.js";
import { setupNext } from "./opening-next.js";
import { setupPositions } from "./opening-positions.js";
import { setupHealth } from "./repertoire-health.js";
import { setupRepertoire } from "./repertoire.js";
import { renderBuilder } from "./builder.js";
import { versusRatings } from "./versus.js";
import { legalMoves } from "../core/legal.js";
import { INITIAL_FEN } from "chessops/fen";
import { core } from "./core.js";
import { $, capital, cells, el, foldList, formatDate, guard, hint, percent, resultBar, resultLegend, showError, labelCells, table } from "./dom.js";

let page; // the parts of app.js needed here: see its call of setUpOpenings
let chosen = "white"; // perspective, unless the Color filter decides
let root; // FEN the path starts from; undefined for the normal starting position
let path = []; // moves up to the position shown: [{san, from, to, number, color, fen}]
let tree = null; // the position shown, as last received
let picked = null;
const folds = { games: { open: false }, weaknesses: { open: false }, traps: { open: false } };
let book, depth, health, next, positions, repertoire, mode = "book", choices = [], context = "", panelRequest = 0;

const perspective = () => page.filters().color ?? chosen;
const snapshot = () => ({ profile: page.profile(), color: perspective(), root: root ?? INITIAL_FEN, path, tree, choices });
const modes = ["book", "style", "games", "engine", "repertoire", "build"];
const pawns = (cp) => (cp === null ? "–" : `${cp < 0 ? "−" : "+"}${(Math.abs(cp) / 100).toFixed(2)}`);
const games = (n) => `${n.toLocaleString()} ${n === 1 ? "game" : "games"}`;
const cpl = (value) => (value === null ? "–" : String(Math.round(value)));
const numbered = ({ san, number, color }, first) => (color === "white" ? `${number}. ${san}` : first ? `${number}… ${san}` : san);
const lineText = (moves) => moves.map((move, i) => numbered(move, i === 0)).join(" ");

export function setUpOpenings(parts) {
  page = parts;
  book = createBook("tree-book", (moves) => goTo([...path, ...moves], root), 4);
  next = setupNext({ snapshot, lineText, act: {
    train: (first, all) => repertoire.train(first, all), prepare: (item) => showPosition(item.path, item.root, "build"),
    build: () => showPosition(path, root, "build"), analyze: () => page.analyze(perspective()),
  } });
  $("recall").addEventListener("close", guard(() => updateAdvice()));
  repertoire = setupRepertoire({
    snapshot, refreshBuilder: () => renderPanel(), changed: guard(() => updateAdvice()),
    saveFile: page.saveFile, goTo, filters: page.filters, openGame: page.openGame,
    open: () => { mode = "repertoire"; return renderPanel(); },
  });
  const reports = {
    profile: page.profile, filters: page.filters, color: perspective, openGame: page.openGame, analyze: page.analyze,
    goTo: showPosition, practice: (...args) => repertoire.practice(...args),
  };
  health = setupHealth(reports);
  depth = setupDepth(reports);
  positions = setupPositions(reports);
  $("show-reports").onclick = () => {
    $("health").scrollIntoView({ block: "start" });
    $("health").querySelector("summary").focus({ preventScroll: true });
  };
  $("rep-health").onclick = () => openReport("health");
  for (const key of modes) {
    $("browse-" + key).onclick = guard(() => {
      mode = key;
      if (key === "build") $("tree").scrollIntoView({ block: "start" });
      return renderPanel();
    });
  }
  for (const color of ["white", "black"]) {
    $(`as-${color}`).addEventListener("click", guard(() => { chosen = color; context = ""; return loadOpenings(); }));
  }
  $("tree-back").addEventListener("click", guard(back));
  $("tree-reset").addEventListener("click", guard(() => goTo([])));
  $("tree-games").addEventListener("click", () => {
    const more = { position: tree.fen, color: perspective() };
    // "Last N" is applied after all other filters, so on its own it would now find
    // older games as well. The newest ones with this position are those counted here.
    if (page.filters().last_games) more.last_games = tree.games;
    page.showGames(more);
  });
  $("tree-board").addEventListener("click", guard((event) => {
    const name = event.target.closest(".square")?.dataset.square;
    if (!name || !tree) return;
    const options = choices.filter((m) => m.from === picked && m.to === name);
    const piece = options.length > 1 ? prompt("Promote to q, r, b or n", "q")?.toLowerCase() : null;
    const move = options.length > 1 ? options.find((m) => m.promotion === piece) : options[0];
    if (move) return play(move);
    picked = picked !== name && choices.some((m) => m.from === name) ? name : null;
    renderBoard();
  }));
}

/** After a choice is saved or a position trained. The reports below only need it while they show. */
async function updateAdvice() {
  await next.refresh();
  await health.refresh();
  next.cover(health.gap());
  return next.refresh();
}

/** Unfold one of the reports below the board and go there. */
export function openReport(id) {
  const section = $(id);
  health.stay();
  depth.stay();
  positions.stay();
  section.open = true;
  section.scrollIntoView({ block: "start" });
  section.querySelector("summary").focus({ preventScroll: true });
}

export function drillDecision(row) {
  repertoire.drill(row);
}

/** Back to the starting position, for another profile. */
export function resetOpenings() {
  stopExplorer();
  health?.reset();
  depth?.reset();
  positions?.reset();
  chosen = "white";
  mode = "book";
  context = "";
  root = undefined;
  path = [];
  tree = null;
}

/** Show the position after these moves, seen by the given color. */
export function exploreFrom(moves, start, color, reason = "") {
  health.stay();
  depth.stay();
  positions.stay();
  root = start;
  path = moves;
  mode = reason ? "style" : "book";
  context = reason;
  if (color) chosen = color;
}

/** Open the builder on a position, to save an answer there. */
export async function prepareFrom(moves, start, color) {
  exploreFrom(moves, start, color);
  mode = "build";
  await loadOpenings();
  $("tree").scrollIntoView({ block: "start" });
}

/** What the arrow keys and Home do while this tab is open. True if the key was used. */
export function openingsKey(key) {
  const button = { ArrowLeft: "tree-back", Home: "tree-reset" }[key];
  if (button) $(button).click();
  return Boolean(button);
}

let reportRequest = 0;
export async function loadOpenings() {
  const mine = ++reportRequest;
  const color = perspective(), locked = page.filters().color;
  for (const side of ["white", "black"]) {
    $(`as-${side}`).setAttribute("aria-pressed", String(side === color));
    $(`as-${side}`).disabled = Boolean(locked) && side !== color;
  }
  $("perspective-note").textContent = locked ? `The Color filter is set to ${capital(locked)}.` : "";
  next.clear();
  health.clear();
  await loadTree(); // first, because it is what the player looks at
  if (mine !== reportRequest) return;
  try {
    const [report] = await Promise.all([core("openingReport", page.profile(), page.filters(), color), health.refresh(), depth.refresh(), positions.refresh()]);
    if (mine !== reportRequest) return;
    renderReport(report);
    next.cover(health.gap());
    await next.update(report);
  } catch (error) {
    if (mine === reportRequest) next.hide();
    throw error;
  }
}

// --- Tree ------------------------------------------------------------------

let treeRequest = 0;
async function loadTree() {
  const mine = ++treeRequest;
  const found = await core("openingTree", page.profile(), page.filters(), perspective(), path.at(-1)?.fen ?? root);
  if (mine !== treeRequest) return;
  tree = found;
  renderTree();
}

function goTo(moves, start) {
  context = "";
  root = start;
  path = moves;
  return loadTree();
}
/** Show a position from a report, with the panel that helps there. */
async function showPosition(moves, start, panel = mode) {
  mode = panel;
  await goTo(moves, start);
  $("tree").scrollIntoView({ block: "start" });
}
const play = (move) => goTo([...path, move], root);
const back = () => (path.length ? goTo(path.slice(0, -1), root) : undefined);

function renderBoard() {
  drawBoard($("tree-board"), { fen: tree.fen, move: path.at(-1), flipped: perspective() === "black", picked, moves: choices });
  offerExplore($("tree-board"), { root: tree.fen, flipped: perspective() === "black",
    color: perspective(), refreshPlan: guard(renderPanel),
    history: { fen: root ?? INITIAL_FEN, ucis: path.map((m) => m.uci ?? m.from + m.to) } });
}

export function stopExplorer() {
  panelRequest++;
  treeRequest++;
  reportRequest++;
  repertoire?.leave();
  core("cancelSuggestions").catch(() => {});
  if (mode === "engine" || mode === "build") core("stopLive").catch(() => {});
}

function trail(moves) {
  const row = el("div", { className: "book-path" });
  moves.forEach((m, i) => {
    const button = el("button", { textContent: m.san, title: "Play through " + m.san });
    button.onclick = guard(() => {
      const extra = moves.slice(0, i + 1).map((m, j) => {
        const [, turn, , , , num] = (j ? moves[j - 1].fen : tree.fen).split(" ");
        return { ...m, color: turn === "w" ? "white" : "black", number: Number(num) };
      });
      return goTo([...path, ...extra], root);
    });
    row.append(button);
  });
  return row;
}

async function renderPanel() {
  if (!tree) return;
  const mine = ++panelRequest;
  core("cancelSuggestions").catch(() => {});
  if (!$("recall").open) core("stopLive").catch(() => {});
  for (const key of modes) {
    $("browse-" + key).setAttribute("aria-pressed", String(mode === key));
    $("tree-" + (key === "games" ? "personal" : key)).hidden = mode !== key;
  }
  repertoire.position();
  next.refresh().catch(showError);
  if (mode === "build") return renderBuilder(snapshot(), page.filters(), goTo, () => mine === panelRequest, guard(() => updateAdvice()));
  if (mode === "repertoire") return repertoire.render();
  if (mode === "games") return;
  if (mode === "book") return book(tree.fen);
  const panel = $("tree-" + mode);
  if (mode === "style" && !tree.own_turn) {
    panel.replaceChildren(hint("Choose an opponent reply below or play it on the board to get your next recommendation."));
    $("tree-book").hidden = false;
    return book(tree.fen);
  }
  panel.replaceChildren(hint("Checking this position with Stockfish…"));
  if (mode === "engine") {
    const lines = await core("liveEvaluation", { fen: root ?? INITIAL_FEN, ucis: path.map((m) => m.uci ?? m.from + m.to), depth: 16, count: 3 });
    if (!lines || mine !== panelRequest) return;
    panel.replaceChildren(hint("Stockfish · White’s perspective"), ...lines.map((l) =>
      el("div", { className: "engine-line" }, el("strong", { textContent: l.text }), trail(l.moves))));
    return;
  }
  const advice = await core("suggestions", page.profile(), perspective(), tree.fen);
  if (mine !== panelRequest || !advice) return;
  panel.replaceChildren(el("h2", { textContent: advice.title ?? "Book choices" }));
  if (context) panel.append(hint(context));
  if (!advice.checked) return panel.append(hint("No further book moves to check. Use Engine to continue."));
  panel.append(hint(advice.sample >= 5
    ? `Based on your first eight moves in ${advice.sample} recent games as ${capital(perspective())}, across all results.`
    : "Fewer than five recent games for this side. Showing screened book options without a style preference."));
  for (const [i, pick] of advice.picks.slice(0, 3).entries()) {
    const play = el("button", { className: "pick", textContent: pick.moves[0].san + " · " + pick.name });
    play.onclick = guard(() => goTo([...path, pick.moves[0]], root));
    const section = el("section", { className: "advice" }, play,
      ...(pick.reason ? [hint(pick.reason)] : []), hint(`${pick.eco} · White eval ${pick.score} · ${pick.loss} cp loss · depth ${pick.depth}`));
    const head = el("div", { className: "bar" }, play, el("span", { className: "spacer" }), repertoire.saveButton(pick.moves[0]));
    section.prepend(head);
    if (!i) section.prepend(el("strong", { className: "hint", textContent: pick.fit ? "Recommended for your style" : "Book choice" }));
    if (pick.reply.length) section.append(trail([pick.moves[0], ...pick.reply]));
    panel.append(section);
  }
  await repertoire.markSaved();
  if (mine !== panelRequest) return;
  if (!advice.picks.length) panel.append(hint("None of these book choices passed the engine check. Try Engine for alternatives."));
  const method = el("details", { className: "depth-method" }, el("summary", { textContent: `Stockfish prefers ${advice.best} (${advice.score})` }));
  panel.append(method);
  if (advice.excluded.length) method.append(hint("Screened out · " + advice.excluded.map((m) => m.san + " (" + m.loss + " cp loss)").join(", ")));
  method.append(hint(`Checked ${advice.checked} book moves at up to depth 13. Lines show engine replies. Moves losing over 60 centipawns or flagged as mistakes are excluded. Scores are estimates.`));
}

function renderTree() {
  const hadFocus = $("tree-moves").contains(document.activeElement);
  picked = null;
  const [, turn, , , , num] = tree.fen.split(" ");
  choices = legalMoves(tree.fen).map((move) => ({ ...move, number: Number(num), color: turn === "w" ? "white" : "black" }));
  renderBoard();
  guard(renderPanel)();
  $("tree-route").hidden = !path.length && !root;
  $("tree-back").disabled = !path.length;
  $("tree-reset").disabled = !path.length && !root;
  $("tree-games").disabled = !tree.games;

  const crumb = (text, length) => {
    const button = el("button", { type: "button", textContent: text });
    if (length === path.length) button.setAttribute("aria-current", "true");
    button.addEventListener("click", guard(() => goTo(path.slice(0, length), root)));
    return el("li", {}, button);
  };
  $("tree-path").replaceChildren(crumb("Start", 0), ...path.map((move, i) => crumb(numbered(move, i === 0), i + 1)));

  const about = [games(tree.games)];
  if (tree.score !== null) about.push(`you score ${percent(tree.score)}`);
  if (tree.eval_cp !== null) about.push(`evaluation ${pawns(tree.eval_cp)}`);
  $("tree-about").textContent = tree.games ? about.join(" · ") : "";
  $("tree-turn").textContent = tree.own_turn ? "Your moves" : "Your opponents' moves";
  if (!tree.moves.length) {
    $("tree-moves").replaceChildren(hint(tree.games ? "These games end here." : "No game that matches the filters reaches this position."));
    return;
  }
  const rows = tree.moves.map((move) => {
    const button = el("button", { type: "button", className: "open move", textContent: numbered(move, true) });
    const row = el("tr", { className: "link" }, ...cells(button, `${move.games.toLocaleString()} (${percent(move.share)})`, resultBar(move),
      percent(move.score), move.rated ? versusRatings(move.rated, move.opponent_rating) : move.opponent_rating ? `vs ${move.opponent_rating}` : "–", pawns(move.eval_cp), cpl(move.cpl)));
    row.addEventListener("click", guard(() => play(choices.find((m) => m.san === move.san))));
    return row;
  });
  const headers = ["Move", "Games", "Win / draw / loss %", "Score", "For the ratings", "Eval", "CPL"];
  const grid = table(headers, []);
  labelCells(headers, rows);
  $("tree-moves").replaceChildren(grid, foldList(grid.querySelector("tbody"), rows, 5, "moves", folds.games), resultLegend());
  if (hadFocus) $("tree-moves").querySelector("button").focus({ preventScroll: true });
}

// --- Weaknesses and traps -------------------------------------------------

/** A line of moves that opens in the tree. */
function lineButton({ root: start, path: moves }) {
  const button = el("button", { type: "button", className: "open", textContent: lineText(moves) || "Starting position", title: "Show this position in the tree" });
  button.addEventListener("click", guard(async () => {
    await goTo(moves, start);
    $("openings-view").scrollIntoView({ block: "start" });
  }));
  return button;
}

function renderReport(report) {
  $("gaps-count").textContent = report.total.weaknesses;
  $("traps-count").textContent = report.total.traps;
  const byResult = report.judged_by_score ? [] : [hint("You're filtering by result, so the scores here say nothing about how good a move is.")];
  const more = (shown, total) => (shown.length < total ? [hint(`The first ${shown.length} of ${total}.`)] : []);

  const { checked, standard, affected, median } = report.depth;
  const issue = (item) => {
    const mistake = item.kind === "mistake";
    const evidence = mistake
      ? `Your first costly move came here in ${item.games} of ${item.reached} analyzed games at this position. Average loss on those moves was ${item.loss} cp.`
      : `You scored ${percent(item.score)} in ${games(item.games)} here, against ${percent(item.baseline)} in ${item.others} other ${item.speed} games. Later play may explain the difference.`;
    return el("section", { className: "gap" },
      el("h3", {}, lineButton(item)),
      el("strong", { textContent: mistake ? "Recurring early mistake" : "Lower score at move 5" }),
      hint(evidence),
      el("div", { className: "bar" },
        el("button", { textContent: "Open game", onclick: guard(() => page.openGame(item.game_id, item.ply)) }),
        el("button", { className: "suggest", textContent: "Prepare →", onclick: guard(() => showPosition(item.path, item.root, "build")) })),
      table([mistake ? "Costly move" : "Your move", "Games", "Score", "Avg. CPL"], item.responses.map((move) =>
        el("tr", {}, ...cells(numbered(move, true), move.games, percent(move.score), cpl(move.cpl))))));
  };
  const gaps = el("div");
  const moreGaps = foldList(gaps, report.weaknesses.map(issue), 3, "positions", folds.weaknesses);
  $("gaps-content").replaceChildren(
    el("strong", { textContent: checked
      ? `Early mistakes in ${affected} of ${checked} analyzed games${median === null ? "" : ` · Median first mistake on move ${median}`}`
      : "Use Analyze games to check your first 10 moves." }),
    hint(`${checked} of ${games(standard)} from the usual starting position checked. We count your first loss of at least 100 cp or 10 percentage points in winning chances. A position appears after two such games.`),
    ...(report.judged_by_score
      ? [hint("Scores before your fifth move are flagged when at least 15 points below your other games of the same color and speed, with at least 10 games here and 20 elsewhere.")]
      : byResult),
    gaps, moreGaps,
    ...(report.weaknesses.length ? more(report.weaknesses, report.total.weaknesses) : [hint("No recurring mistakes or lower scores found with these filters and sample sizes.")]));

  const trapRow = (trap) => {
    const open = el("button", { type: "button", textContent: "Open game", title: `Against ${trap.opponent}, ${formatDate(trap.end_time)}` });
    open.addEventListener("click", guard(() => page.openGame(trap.game_id, trap.ply)));
    // The button is next to the line, where a phone shows it without scrolling sideways.
    const line = el("div", { className: "trap" }, lineButton(trap), el("div", { className: "hint",
      textContent: `${numbered(trap.path.at(-1), true)} is the mistake${trap.best ? `. Better: ${trap.best}` : ""}` }), open);
    return el("tr", {}, ...cells(line, trap.own ? "You" : "Opponent", trap.games, `−${(trap.cpl / 100).toFixed(1)}`, resultBar(trap)));
  };
  const columns = ["Line", "Who errs", "Games", "Pawns lost", "Win / draw / loss %"], traps = table(columns, []);
  const moreTraps = foldList(traps.querySelector("tbody"), labelCells(columns, report.traps.map(trapRow)), 5, "traps", folds.traps);
  $("traps-content").replaceChildren(
    hint("Moves in the first 10 that lose 2.5 pawns or more, or as much in winning chances, and were played in several of your games. "
      + `Found by Stockfish in the ${games(report.analyzed)} you have analyzed, of ${report.games.toLocaleString()}.`),
    ...byResult, ...(report.traps.length
      ? [traps, moreTraps, ...more(report.traps, report.total.traps)]
      : [hint(report.analyzed ? "None found so far. Analyzing more games may bring some to light." : "Use Analyze games to check your openings.")]));
}

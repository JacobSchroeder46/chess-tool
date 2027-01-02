// Free play runs on a copy. It has its own engine so it can't interrupt an
// opponent, a pending answer check, or the lines in the underlying viewer.
// A board on the page opens in a dialog. In a drill, which is a dialog already, the
// copy takes the place of the drill's own board: for a while during an exercise, and
// by itself once it is answered, with the lines to compare right there.
import { covers } from "./back.js";
import { legalMoves, typedMove } from "../core/legal.js";
import { drawBoard, enableDragging } from "./board.js";
import { core, exploreSearch } from "./core.js";
import { $, el, hint, showError } from "./dom.js";
import { lineRows } from "./live.js";
import { offerSave } from "./save-plan.js";

const dialog = $("explore"), board = $("explore-board"), live = $("explore-live");
const count = $("explore-count"), lines = $("explore-lines"), note = $("explore-note");
const input = $("explore-input"), promo = $("explore-promo"), error = $("explore-error");
const stage = $("explore-stage"), info = $("explore-info"), context = $("explore-context");
const sources = new WeakMap(), hosts = new WeakSet();
let session, timer, serial = 0, compareRequest = 0;
const drillOf = (node) => node.closest("dialog.drill");
const fenOf = (s) => s.path[s.at - 1]?.fen ?? s.root;
const moveButton = (textContent, onclick) => el("button", { type: "button", textContent, onclick });
const preferredCount = localStorage.getItem("explore-count");
count.value = ["1", "2", "3"].includes(preferredCount) ? preferredCount : "2";

// A completed exercise or read-only diagram can also start a new analysis
// by moving a piece directly. Never intercept an active training answer.
function bindDiagram(node) {
  function choices() {
    const s = sources.get(node);
    if (!s?.free) return [];
    return s.legal ??= legalMoves(s.path?.at(-1)?.fen ?? s.root, s.variant, s.chess960);
  }
  function pick(square) {
    const s = sources.get(node);
    if (!s?.free) return;
    s.picked = square;
    for (const cell of node.querySelectorAll(".square")) {
      cell.classList.toggle("picked", cell.dataset.square === square);
      cell.classList.toggle("target", choices().some((m) => m.from === square && m.to === cell.dataset.square));
      const image = cell.querySelector(".dragged");
      if (image) { image.style.transform = ""; image.classList.remove("dragged"); }
    }
  }
  function tap(square) {
    const s = sources.get(node);
    if (!s?.free) return;
    const options = choices().filter((m) => m.from === s.picked && m.to === square);
    if (!options.length) {
      pick(s.picked !== square && choices().some((m) => m.from === square) ? square : null);
      return;
    }
    pick(null);
    openExplore(s, options);
  }
  enableDragging(node, {
    canDrag: (sq) => choices().some((m) => m.from === sq),
    pickUp: pick, drop: tap,
  });
  node.addEventListener("click", (event) => {
    if (!sources.get(node)?.free) return;
    event.stopImmediatePropagation();
    tap(event.target.closest(".square")?.dataset.square);
  }, true);
  return () => pick(null);
}

// root is the exercise start. path leads to the visible board, while history
// supplies earlier game moves for Stockfish without showing them in the UI.
// free: nothing is being asked, so any move on the board explores. compare: the lines
// to choose from, as {branches} or as {profile, puzzle} to get them from the analysis.
export function offerExplore(node, source, button = $(node.id + "-explore")) {
  const drill = drillOf(node), review = Boolean(drill && source?.free);
  let reset = sources.get(node)?.reset;
  if (source?.free && !drill && !reset) reset = bindDiagram(node);
  sources.set(node, { ...source, reset });
  node.classList.toggle("explorable", Boolean(source?.free));
  if (session?.node === node && session.drill) {
    if (!session.review && source && !review) return; // the drill goes on below
    release();
  }
  button.classList.remove("primary");
  button.hidden = !source || review;
  button.disabled = Boolean(source?.busy);
  button.textContent = source?.assisted ? "Explore unscored" : source?.compare ? "Compare lines" : "Explore";
  button.title = source?.assisted ? "See lines now and make this attempt practice only" : "Play both sides from this position";
  button.onclick = source ? () => { reset?.(); openExplore(source, [], node, button); } : null;
  if (review && drill.open) openExplore(source, [], node);
}

function openExplore(source, options = [], node = null, button = null) {
  if (session || source.busy) return;
  const path = [...(source.path ?? [])], resume = source.enter?.();
  const drill = node && drillOf(node), review = Boolean(drill && source.free);
  session = { ...source, path, at: path.length, resume, node, drill, review, branch: null, data: null,
    color: source.color ?? (source.flipped ? "black" : "white") };
  live.disabled = Boolean(source.variant && source.variant !== "chess");
  live.checked = !live.disabled && localStorage.getItem("explore-live") !== "false";
  context.textContent = live.disabled ? "Play both sides. Stockfish is unavailable for this variant."
    : source.assisted ? "Unscored practice. Go back any time to finish the exercise."
      : "Move any piece or tap a line to try it. Only moves you save are kept.";
  if (drill) settleIn(drill, node, button);
  else {
    dialog.append(stage, info);
    dialog.showModal();
    dialog.scrollTop = 0;
  }
  $("branches").hidden = true;
  if (source.compare?.branches) showBranches(source.compare);
  else if (source.compare) compare(false);
  if (options.length === 1) follow(options);
  else {
    render();
    if (options.length) promote(options);
  }
}

/** Take the place of a drill's board. */
function settleIn(drill, node, button) {
  const s = session;
  node.after(stage);
  drill.append(info);
  node.classList.add("replaced");
  drill.classList.toggle("exploring", !s.review);
  if (button) {
    button.textContent = "Back to exercise";
    button.title = "";
    button.classList.add("primary");
    button.onclick = closeExplore;
    s.uncover = covers(closeExplore);
  }
  if (hosts.has(drill)) return;
  hosts.add(drill);
  drill.addEventListener("keydown", steer);
  drill.addEventListener("close", () => { if (session?.drill === drill && !drill.open) release(); });
  drill.addEventListener("cancel", (event) => { // Escape
    if (session?.drill !== drill || session.review) return;
    event.preventDefault();
    closeExplore();
  });
}

// --- Lines to compare ------------------------------------------------------

/** Get the saved lines of a puzzle, or with fresh check each of them again. */
async function compare(fresh) {
  const s = session, mine = ++compareRequest, status = $("branch-status"), button = $("branch-deep");
  $("branches").hidden = false;
  if (!fresh) $("branch-lines").replaceChildren();
  $("branch-why").textContent = "";
  button.hidden = !fresh;
  button.disabled = true;
  status.textContent = fresh ? "Checking each move with Stockfish…" : "Reading the analysis…";
  try {
    const data = await core("puzzleLesson", s.compare.profile, s.compare.puzzle, fresh);
    if (mine !== compareRequest || !data) return;
    showBranches(data);
    button.hidden = fresh;
    status.textContent = fresh ? (data.changed ? "Stockfish now prefers a different move. " : "Stockfish still prefers the same move. ") + "Your score is unchanged." : "";
  } catch (problem) {
    if (mine === compareRequest) status.textContent = problem.message;
  } finally {
    if (mine === compareRequest) button.disabled = false;
  }
}

function showBranches(data) {
  const s = session;
  s.data = data;
  $("branches").hidden = !data.branches.length;
  $("branch-deep").hidden = true;
  $("branch-status").textContent = "";
  $("branch-lines").replaceChildren(...data.branches.map((branch, i) => {
    const moves = el("div", { className: "book-path" });
    branch.steps.forEach((move, j) => {
      const prefix = move.color === "white" ? move.number + "." : j === 0 ? move.number + "…" : "";
      moves.append(moveButton(prefix + move.san, () => enter(i, j + 1)));
    });
    const facts = [branch.text, branch.note, branch.depth && `depth ${branch.depth}`, i && branch.loss != null ? `${branch.loss} cp loss` : "",
      i && data.fresh ? branch.good ? "good enough" : "too costly" : ""].filter(Boolean).join(" · ");
    return el("section", {}, el("strong", { textContent: branch.name }), hint(facts), moves);
  }));
  // The move on the board may be the start of one of the lines.
  const own = s.branch === null && s.at === 1 && s.path.length === 1 ? data.branches.findIndex((branch) => branch.steps[0]?.uci === s.path[0].uci) : -1;
  if (own >= 0) enter(own, 1);
  else { s.branch = null; markBranch(); }
}

function enter(branch, at) {
  Object.assign(session, { branch, at, path: [...session.data.branches[branch].steps] });
  render();
}

function markBranch() {
  const s = session, move = s.branch === null ? null : s.path[s.at - 1];
  for (const [i, group] of [...$("branch-lines").children].entries()) {
    group.classList.toggle("active", i === s.branch);
    for (const [j, button] of [...group.querySelectorAll("button")].entries()) button.setAttribute("aria-pressed", String(i === s.branch && s.at === j + 1));
  }
  const material = move?.material, why = move ? move.tags.map((tag) => tag.why) : [];
  if (material) why.push(`Material since the start: ${material > 0 ? "+" : ""}${material} for ${s.root.split(" ")[1] === "w" ? "White" : "Black"}.`);
  $("branch-why").textContent = why.join(" ");
}

function draw() {
  const s = session;
  drawBoard(board, { fen: fenOf(s), move: s.path[s.at - 1], flipped: s.flipped, picked: s.picked, moves: s.legal, arrow: s.arrow });
}

function follow(moves) {
  const s = session;
  s.path.splice(s.at, Infinity, ...moves);
  s.branch = null;
  s.at = s.path.length;
  render();
}

function seek(index) {
  if (!session) return;
  session.at = Math.max(0, Math.min(index, session.path.length));
  render();
}

function render() {
  const s = session, fen = fenOf(s);
  s.legal = legalMoves(fen, s.variant, s.chess960);
  s.picked = s.arrow = null;
  promo.hidden = true;
  error.textContent = input.value = "";
  draw();
  const [, turn, , , , number] = fen.split(" ");
  $("explore-turn").textContent = `${turn === "w" ? "White" : "Black"} to move · ${number ?? 1}`;
  $("explore-at").textContent = `${s.at} / ${s.path.length}`;
  $("explore-prev").disabled = $("explore-reset").disabled = !s.at;
  $("explore-next").disabled = s.at === s.path.length;
  $("explore-form").hidden = !s.legal.length;
  offerSave("explore", !live.disabled && !s.chess960 && s.at ? {
    root: s.history?.fen ?? s.root, prefix: s.history?.ucis ?? [], moves: s.path.slice(0, s.at),
    color: s.color, saved: () => { s.saved = true; },
  } : null);
  const path = $("explore-path");
  path.replaceChildren(...s.path.map((move, i) => {
    const [, side, , , , num] = (s.path[i - 1]?.fen ?? s.root).split(" ");
    const prefix = side === "w" ? (num ?? 1) + ". " : i ? "" : (num ?? 1) + "… ";
    const button = moveButton(prefix + move.san, () => seek(i + 1));
    button.setAttribute("aria-pressed", String(i + 1 === s.at));
    return button;
  }));
  const active = path.children[s.at - 1];
  path.hidden = s.branch !== null; // those moves are in the line above
  markBranch();
  path.scrollLeft = active ? active.offsetLeft - path.clientWidth / 2 : 0;
  search();
}

function stopSearch() {
  serial++;
  clearTimeout(timer);
  core("stopExploring").catch(showError);
}

function search() {
  const mine = ++serial, s = session;
  clearTimeout(timer);
  lines.replaceChildren();
  $("explore-score").textContent = "";
  count.hidden = !live.checked;
  // Keep the board stationary as each new search replaces its results.
  lines.style.minHeight = live.checked && s.legal.length ? Number(count.value) * 44 + "px" : "";
  if (!live.checked) {
    stopSearch();
    note.textContent = s.legal.length ? "Live lines off. You can still move." : "No legal moves.";
    return;
  }
  note.textContent = "Checking with Stockfish…";
  const fen = fenOf(s);
  const showLines = (found) => lines.replaceChildren(...lineRows(found, fen, {
    follow: (moves) => { if (mine === serial) follow(moves); },
    arrow: (move) => { if (mine === serial) { s.arrow = move; draw(); } },
  }));
  const paint = (best) => {
    if (mine !== serial) return;
    $("explore-score").textContent = best.text;
    note.textContent = best.moves.length ? `White’s evaluation · depth ${best.depth}` : "Game over";
    if (!lines.childElementCount && best.depth >= 9 && best.moves.length) showLines([best]);
  };
  timer = setTimeout(async () => {
    const request = {
      fen: s.history?.fen ?? s.root, chess960: Boolean(s.chess960), depth: 16, count: Number(count.value),
      ucis: [...(s.history?.ucis ?? []), ...s.path.slice(0, s.at).map((m) => m.uci)],
    };
    try {
      const found = await exploreSearch(request, paint);
      if (!found?.length || mine !== serial) return;
      paint(found[0]);
      if (found[0].moves.length) showLines(found);
    } catch (e) {
      if (mine === serial) note.textContent = "Live lines unavailable. " + e.message;
    }
  }, 120);
}

function promote(options) {
  promo.replaceChildren("Promote to", ...options.map((m) => moveButton(m.san, () => follow([m]))));
  promo.hidden = false;
}
function tap(square) {
  const s = session;
  const options = s.legal.filter((m) => m.from === s.picked && m.to === square);
  if (options.length === 1) return follow(options);
  promo.hidden = true;
  s.picked = s.picked !== square && s.legal.some((m) => m.from === square) ? square : null;
  draw();
  if (options.length > 1) promote(options);
}
enableDragging(board, {
  canDrag: (square) => session?.legal.some((m) => m.from === square),
  pickUp: (square) => { session.picked = square; promo.hidden = true; draw(); },
  drop: tap,
});
board.onclick = (event) => tap(event.target.closest(".square")?.dataset.square);
$("explore-form").onsubmit = (event) => {
  event.preventDefault();
  try { follow([typedMove(input.value, session.legal)]); }
  catch (e) { error.textContent = e.message; }
};
live.onchange = () => { localStorage.setItem("explore-live", live.checked); search(); };
count.onchange = () => { localStorage.setItem("explore-count", count.value); search(); };
$("explore-prev").onclick = () => seek(session.at - 1);
$("explore-next").onclick = () => seek(session.at + 1);
$("explore-reset").onclick = () => seek(0);
$("explore-flip").onclick = () => { session.flipped = !session.flipped; draw(); };
$("branch-deep").onclick = () => compare(true);
function steer(e) {
  if (!session || e.target.closest("input:not([type=checkbox]), select, textarea")) return;
  const keys = { ArrowLeft: session.at - 1, ArrowRight: session.at + 1, Home: 0, End: session.path.length };
  if (!Object.hasOwn(keys, e.key)) return;
  e.preventDefault();
  seek(keys[e.key]);
}
dialog.onkeydown = steer;

/** Give everything back. Returns what to do next. */
function release() {
  const { node, drill, uncover, compare: compared } = session;
  stopSearch();
  compareRequest++;
  if (compared?.puzzle) core("cancelLesson").catch(() => {});
  session = null;
  if (drill) {
    dialog.append(stage, info);
    node.classList.remove("replaced");
    drill.classList.remove("exploring");
  }
  uncover?.();
}
export function closeExplore() {
  if (!session) return;
  const { resume, saved, refreshPlan, node, drill } = session;
  release();
  if (dialog.open) dialog.close();
  if (drill) offerExplore(node, sources.get(node));
  resume?.();
  if (saved) refreshPlan?.();
}
$("explore-close").onclick = closeExplore;
// Not if it has opened again by now, or the session is one in a drill.
dialog.onclose = () => { if (!dialog.open && !session?.drill) closeExplore(); };

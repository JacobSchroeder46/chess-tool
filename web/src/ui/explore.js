// Free play runs on a copy. It has its own engine so it can't interrupt an
// opponent, a pending answer check, or the lines in the underlying viewer.
import { legalMoves, typedMove } from "../core/legal.js";
import { drawBoard, enableDragging } from "./board.js";
import { core, exploreSearch } from "./core.js";
import { $, el, showError } from "./dom.js";
import { lineRows } from "./live.js";
import { offerSave } from "./save-plan.js";

const dialog = $("explore"), board = $("explore-board"), live = $("explore-live");
const count = $("explore-count"), lines = $("explore-lines"), note = $("explore-note");
const input = $("explore-input"), promo = $("explore-promo"), error = $("explore-error");
const sources = new WeakMap();
let session, timer, serial = 0;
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
export function offerExplore(node, source, button = $(node.id + "-explore")) {
  button.hidden = !source;
  button.disabled = Boolean(source?.busy);
  button.textContent = source?.assisted ? "Explore unscored" : "Explore";
  button.title = source?.assisted ? "See lines now and make this attempt practice only" : "Play both sides from this position";
  let reset = sources.get(node)?.reset;
  if (source?.free && !reset) reset = bindDiagram(node);
  sources.set(node, { ...source, reset });
  node.classList.toggle("explorable", Boolean(source?.free));
  button.onclick = source ? () => { reset?.(); openExplore(source); } : null;
}

function openExplore(source, options = []) {
  if (dialog.open || source.busy) return;
  const path = [...(source.path ?? [])];
  session = { ...source, path, at: path.length, resume: source.enter?.(),
    color: source.color ?? (source.flipped ? "black" : "white") };
  live.disabled = Boolean(source.variant && source.variant !== "chess");
  live.checked = !live.disabled && localStorage.getItem("explore-live") !== "false";
  $("explore-context").textContent = source.assisted
    ? "Unscored practice. Close to return to your exercise."
    : live.disabled ? "Play both sides. Stockfish is unavailable for this variant."
      : "Play either side or tap a line. Only moves you explicitly save are kept.";
  dialog.showModal();
  dialog.scrollTop = 0;
  if (options.length === 1) follow(options);
  else {
    render();
    if (options.length) promote(options);
  }
}

function draw() {
  const s = session;
  drawBoard(board, { fen: fenOf(s), move: s.path[s.at - 1], flipped: s.flipped, picked: s.picked, moves: s.legal, arrow: s.arrow });
}

function follow(moves) {
  const s = session;
  s.path.splice(s.at, Infinity, ...moves);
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
    if (mine !== serial || !dialog.open) return;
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
      if (!found?.length || mine !== serial || !dialog.open) return;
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
dialog.onkeydown = (e) => {
  if (!session || e.target.closest("#explore-input, select")) return;
  const keys = { ArrowLeft: session.at - 1, ArrowRight: session.at + 1, Home: 0, End: session.path.length };
  if (!Object.hasOwn(keys, e.key)) return;
  e.preventDefault();
  seek(keys[e.key]);
};
function finish() {
  if (!session || dialog.open) return;
  stopSearch();
  const { resume, saved, refreshPlan } = session;
  session = null;
  resume?.();
  if (saved) refreshPlan?.();
}
export function closeExplore() {
  if (dialog.open) dialog.close();
  finish();
}
$("explore-close").onclick = closeExplore;
dialog.onclose = finish;

import { core, liveSearch } from "./core.js";
import { $, el } from "./dom.js";

let page, timer, serial = 0, active = false, current = null;

export function setupLive(parts) {
  page = parts;
  const narrow = matchMedia("(max-width: 600px)");
  const placeLines = () => {
    // On a phone the moves and the next action come right under the board.
    const panel = ["promotion", "switcher", "moves", "game-book", "board-tools"].map($), run = [$("analyse"), $("analysis-state"), $("game-moments")];
    if (narrow.matches) $("graph").before($("line"), $("top-lines"), ...run, ...panel);
    else {
      $("study-continuations").before($("line"), $("top-lines"));
      $("study-continuations").after(...panel);
      $("position-eval").after(...run);
    }
  };
  narrow.addEventListener("change", placeLines);
  placeLines();
  $("pv-wrap").onclick = () => {
    const expanded = $("pv-list").classList.toggle("expanded");
    $("pv-wrap").setAttribute("aria-pressed", String(expanded));
    $("pv-wrap").textContent = expanded ? "Compact" : "Wrap lines";
  };
  $("live-on").checked = localStorage.getItem("live-on") !== "false";
  for (const id of ["pv-count", "pv-depth", "live-on"]) {
    const input = $(id);
    const saved = localStorage.getItem(id);
    if (input.options && [...input.options].some((o) => o.value === saved)) input.value = saved;
    input.addEventListener("change", () => {
      localStorage.setItem(id, input.options ? input.value : input.checked);
      page.redraw();
    });
  }
}

export function stopLive() {
  clearTimeout(timer);
  serial++;
  current = null;
  if (active) core("stopLive").catch(() => {});
  active = false;
  $("top-lines").hidden = $("live-score").hidden = true;
  $("pv-list").replaceChildren();
}

export function livePosition(game, ply, line) {
  return { fen: game.fens[0], chess960: game.chess960,
    ucis: [...game.moves.slice(0, ply), ...(line ?? [])].map((move) => move.uci) };
}

export function lineRows(lines, fen, { follow, arrow }) {
  const fields = fen.split(" "), first = Number(fields[5] ?? 1), black = fields[1] === "b";
  return lines.map((entry, index) => {
    const score = el("strong", { className: "pv-score", textContent: entry.text });
    score.dataset.side = entry.white_pct >= 50 ? "white" : "black";
    const moves = el("div", { className: "pv-moves" });
    for (const [i, move] of entry.moves.entries()) {
      const half = i + Number(black), num = first + Math.floor(half / 2);
      const prefix = half % 2 === 0 ? `${num}.` : i === 0 ? `${num}…` : "";
      const button = el("button", { textContent: prefix + move.san, title: `Play through ${num}${half % 2 ? "…" : "."} ${move.san}` });
      button.addEventListener("click", () => follow(entry.moves.slice(0, i + 1)));
      button.addEventListener("mouseenter", () => arrow(entry.moves[0]));
      button.addEventListener("mouseleave", () => arrow(null));
      moves.append(button);
    }
    const row = el("div", { className: "pv-row" }, score, moves);
    row.setAttribute("aria-label", `Line ${index + 1}`);
    return row;
  });
}

function showLines(lines, fen) {
  $("pv-list").replaceChildren(...lineRows(lines, fen, page));
  $("pv-note").textContent = lines[0].moves.length ? "White’s perspective" : "Game over";
}

// Use saved game grades immediately. A fresh search then describes the actual
// board, including every move in an unsaved branch. Ignore late worker replies.
export function renderLive(game, ply, line, disabled) {
  if (disabled || !$("live-on").checked || game.variant !== "chess" || !game.fens.length) {
    stopLive();
    return;
  }
  const request = { ...livePosition(game, ply, line), count: Number($("pv-count").value), depth: Number($("pv-depth").value) };
  const key = JSON.stringify(request);
  const fen = line?.at(-1)?.fen ?? game.fens[ply];
  const paint = (best) => {
    $("eval-bar").hidden = false;
    $("eval-fill").style.height = `${best.white_pct}%`;
    $("live-score").textContent = `${line ? "Variation" : "Live"} · ${best.text}` + (best.depth ? ` · depth ${best.depth}` : " · final");
    if (line) $("position-eval").textContent = best.moves.length ? "The graph follows the original game." : "End of variation.";
  };
  $("top-lines").hidden = $("live-score").hidden = false;
  if (current?.key === key) {
    if (current.best) paint(current.best);
    else if (!game.analysis || line) $("eval-bar").hidden = false;
    return;
  }
  const mine = ++serial;
  clearTimeout(timer);
  current = { key };
  $("pv-list").replaceChildren();
  $("pv-note").textContent = "Calculating best moves…";
  $("live-score").textContent = line ? "Evaluating variation…" : "Evaluating position…";
  if (line || !game.analysis) {
    $("eval-bar").hidden = false;
    $("eval-fill").style.height = "50%";
  }
  timer = setTimeout(async () => {
    active = true;
    try {
      const lines = await liveSearch(request, (best) => {
        if (mine !== serial) return;
        current.best = best;
        paint(best);
      });
      if (mine !== serial || !lines) return;
      current.best = lines[0];
      paint(lines[0]);
      showLines(lines, fen);
    } catch (error) {
      if (mine !== serial) return;
      current = null;
      $("live-score").textContent = "Live evaluation unavailable";
      $("pv-note").textContent = error.message;
      if (line || !game.analysis) $("eval-bar").hidden = true;
    }
  }, 160);
}

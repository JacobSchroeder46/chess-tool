// Small helpers for building the page, used by all of its parts.

export const $ = (id) => document.getElementById(id);

// All text goes through textContent: notes and PGN data must never become HTML.
export function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

export function showError(error) {
  if (error) console.error(error);
  $("message").textContent = error ? error.message || String(error) : "";
  $("message").hidden = !error;
}

// Run an event handler and show anything that goes wrong.
export const guard = (fn) => async (event) => {
  event?.preventDefault?.();
  showError(null);
  try { await fn(event); } catch (error) { showError(error); }
};

export function formatClock(seconds) {
  if (seconds === null || seconds === undefined) return "";
  const days = Math.floor(seconds / 86400), hours = Math.floor(seconds / 3600);
  if (days) return `${days}d ${hours % 24}h`;
  const two = (n) => String(n).padStart(2, "0");
  const minutes = Math.floor(seconds / 60) % 60;
  const tenths = Math.floor(seconds * 10 + 1e-6) / 10 % 60;
  const secs = seconds < 20 ? tenths.toFixed(1).padStart(4, "0") : two(Math.floor(seconds) % 60);
  return hours ? `${hours}:${two(minutes)}:${secs}` : `${minutes}:${secs}`;
}

export const formatDate = (t) => (t ? new Date(t * 1000).toLocaleDateString("en-CA") : "unknown");
export const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
export const SITES = { chesscom: "Chess.com", lichess: "Lichess" };

// --- Statistics ------------------------------------------------------------

export const percent = (value) => (value === null ? "–" : `${Math.round(value)}%`);
export const heading = (text) => el("h2", { textContent: text });
export const hint = (text) => el("p", { className: "hint", textContent: text });
export const focus = (text) => el("p", { className: "focus", textContent: text });

export const tiles = (values) => el("div", { className: "tiles" }, ...Object.entries(values).map(([label, value]) =>
  el("div", { className: "tile" }, el("span", { textContent: label }), el("strong", { textContent: value }))));

/** On phones a wide table becomes a card for each row, where every value carries its own label. */
export function labelCells(headers, rows) {
  for (const row of rows) [...row.cells].forEach((cell, i) => { cell.dataset.label = headers[i] ?? ""; });
  return rows;
}

export function table(headers, rows) {
  labelCells(headers, rows);
  return el("div", { className: "table-wrap" }, el("table", { className: headers.length > 4 ? "stats cards" : "stats" },
    el("thead", {}, el("tr", {}, ...headers.map((text) => el("th", { textContent: text })))),
    el("tbody", {}, ...rows)));
}

/**
 * Fill a list with its first items and return a button that shows the rest.
 * state.open is kept by the caller, so a list stays as the player left it.
 */
export function foldList(list, items, limit, noun, state) {
  const short = items.length <= limit + 1; // a button for one more would save nothing
  const button = el("button", { type: "button", className: "show-all", hidden: short });
  const draw = () => {
    list.replaceChildren(...(short || state.open ? items : items.slice(0, limit)));
    button.textContent = state.open ? "Show fewer" : `Show all ${items.length} ${noun}`;
    button.setAttribute("aria-expanded", String(state.open));
  };
  button.addEventListener("click", () => {
    state.open = !state.open;
    draw();
    if (!state.open) button.scrollIntoView({ block: "nearest" });
  });
  draw();
  return button;
}

export const cells = (...values) => values.map((value) => (value instanceof Node ? el("td", {}, value) : el("td", { textContent: value })));

export const resultLegend = () => el("p", { className: "legend hint" }, ...["win", "draw", "loss"].flatMap((key) =>
  [el("span", { className: `swatch ${key}` }), `${capital(key)} `]));

export function resultBar(r) {
  const parts = ["win", "draw", "loss"].filter((key) => r[key]);
  const bar = el("span", { className: "result-bar" }, ...parts.map((key) => {
    const part = el("span", { className: `part ${key}` });
    part.style.flexGrow = r[key];
    return part;
  }));
  bar.setAttribute("aria-hidden", "true");
  return el("div", { className: "result", title: `Win ${percent(r.win)}, draw ${percent(r.draw)}, loss ${percent(r.loss)}` }, bar,
    el("span", { textContent: r.games ? [r.win, r.draw, r.loss].map(Math.round).join(" / ") : "–" }));
}

export function rateBar(value, max, text) {
  const fill = el("span", { className: "rate-fill" });
  fill.style.width = `${max ? (100 * value) / max : 0}%`;
  return el("div", { className: "rate" }, el("span", { className: "rate-track" }, fill), el("span", { textContent: text }));
}

// The graph under the board: Stockfish's evaluation and both clocks over the game.

import { $, formatClock } from "./dom.js";
import { clockAt, clockTicks, EVAL_LIMIT, graphData, mateStarts, plyAt, shownSeries } from "./graph-data.js";

const MARGIN = { top: 8, right: 44, bottom: 6, left: 28 };
const CHOICES = ["eval", "clocks", "both"];

let page; // the parts of app.js needed here: see its call of setUpGraph
let data = null, shown = null; // of the open game
let choice = CHOICES.find((name) => name === localStorage.getItem("graph")) ?? "both";
let cursor = null, dot = null;
let size = { width: 0, height: 0 };

const svg = (tag, attributes = {}, ...children) => {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
};
const inner = () => ({ width: size.width - MARGIN.left - MARGIN.right, height: size.height - MARGIN.top - MARGIN.bottom });
const xOf = (ply) => MARGIN.left + (inner().width * ply) / data.plies;
const evalY = (value) => MARGIN.top + (inner().height * (EVAL_LIMIT - value)) / (2 * EVAL_LIMIT);

export function setUpGraph(parts) {
  page = parts;
  for (const name of CHOICES) {
    $(`graph-${name}`).addEventListener("click", () => {
      choice = name;
      localStorage.setItem("graph", name);
      drawGraph();
    });
  }
  new ResizeObserver(() => { if (page.game() && $("graph-plot").clientWidth !== size.width) drawGraph(); }).observe($("graph-plot"));

  const plot = $("graph-plot");
  const pointed = (event) => plyAt(event.clientX - plot.getBoundingClientRect().left, MARGIN.left, inner().width, data.plies);
  plot.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    plot.setPointerCapture(event.pointerId); // keep following a drag that leaves the graph
    page.jump(pointed(event));
    showTip(pointed(event));
  });
  plot.addEventListener("pointermove", (event) => {
    const ply = pointed(event);
    if (plot.hasPointerCapture(event.pointerId) && ply !== page.ply()) page.jump(ply);
    showTip(ply);
  });
  for (const type of ["pointerleave", "pointercancel"]) plot.addEventListener(type, hideTip);
  plot.addEventListener("pointerup", (event) => { if (event.pointerType !== "mouse") hideTip(); });
}

/** Draw the open game's graph afresh: after opening it, a new analysis, or a new size. */
export function drawGraph() {
  const game = page.game();
  hideTip();
  data = graphData(game);
  shown = shownSeries(choice, data);
  $("graph").hidden = !data.plies || !(data.evals || data.clocks);
  if ($("graph").hidden) return;

  const active = shown.evals && shown.clocks ? "both" : shown.evals ? "eval" : "clocks";
  for (const name of CHOICES) {
    $(`graph-${name}`).setAttribute("aria-pressed", String(name === active));
    $(`graph-${name}`).disabled = name !== active && !(data.evals && data.clocks);
  }
  $("graph-legend-eval").hidden = !shown.evals;
  $("graph-legend-clocks").hidden = !shown.clocks;
  $("graph-note").textContent = data.evals ? "" : "Analyze the full game to plot its evaluation.";
  $("graph-note").hidden = Boolean(data.evals);

  const plot = $("graph-plot");
  size = { width: plot.clientWidth, height: plot.clientHeight };
  if (inner().width <= 0) return; // not in sight; the observer draws it later
  const picture = svg("svg", { width: size.width, height: size.height, "aria-hidden": "true" });
  if (shown.evals) drawEvals(picture);
  if (shown.clocks) drawClocks(picture);
  cursor = svg("line", { class: "cursor", y1: MARGIN.top, y2: size.height - MARGIN.bottom });
  dot = svg("circle", { class: "cursor-dot", r: 4 });
  picture.append(cursor, dot);
  plot.querySelector("svg")?.remove();
  plot.prepend(picture);
  moveCursor();
}

const label = (x, y, text, end) => {
  const node = svg("text", { x, y: y + 4, class: "axis", ...(end && { "text-anchor": "end" }) });
  node.textContent = text;
  return node;
};

function drawEvals(picture) {
  for (const value of [EVAL_LIMIT, EVAL_LIMIT / 2, 0, -EVAL_LIMIT / 2, -EVAL_LIMIT]) {
    picture.append(svg("line", { class: value ? "grid" : "grid zero", x1: MARGIN.left, x2: size.width - MARGIN.right, y1: evalY(value), y2: evalY(value) }),
      label(MARGIN.left - 6, evalY(value), value > 0 ? `+${value}` : String(value).replace("-", "−"), true));
  }
  const points = data.evals.map(({ value }, ply) => `${xOf(ply).toFixed(1)},${evalY(value).toFixed(1)}`);
  picture.append(
    svg("polygon", { class: "eval-area", points: [`${xOf(0)},${evalY(0)}`, ...points, `${xOf(data.evals.length - 1)},${evalY(0)}`].join(" ") }),
    svg("polyline", { class: "eval-line", points: points.join(" ") }));
  for (const ply of mateStarts(data.evals)) {
    const { value, text } = data.evals[ply], y = evalY(value);
    const nearEnd = xOf(ply) > size.width - MARGIN.right - 30;
    const name = svg("text", { class: "mate", x: xOf(ply) + (nearEnd ? -7 : 7), y: y + (value > 0 ? 11 : -3), "text-anchor": nearEnd ? "end" : "start" });
    name.textContent = text;
    picture.append(svg("circle", { class: "mate-dot", cx: xOf(ply), cy: y, r: 4 }), name);
  }
}

function drawClocks(picture) {
  const longest = Math.max(1, ...Object.values(data.clocks).flat().map(({ seconds }) => seconds));
  const y = (seconds) => MARGIN.top + inner().height * (1 - seconds / longest);
  for (const seconds of clockTicks(longest)) {
    if (!shown.evals) picture.append(svg("line", { class: "grid", x1: MARGIN.left, x2: size.width - MARGIN.right, y1: y(seconds), y2: y(seconds) }));
    picture.append(label(size.width - MARGIN.right + 6, y(seconds), seconds ? formatClock(seconds) : "0"));
  }
  for (const [color, points] of Object.entries(data.clocks)) {
    picture.append(svg("polyline", { class: `clock-line ${color}`, points: points.map((p) => `${xOf(p.ply).toFixed(1)},${y(p.seconds).toFixed(1)}`).join(" ") }));
  }
}

/** Show which position is on the board. */
export function moveCursor() {
  if (!cursor || $("graph").hidden) return;
  const ply = page.ply(), x = xOf(ply), point = shown.evals && data.evals[ply];
  cursor.setAttribute("x1", x);
  cursor.setAttribute("x2", x);
  dot.setAttribute("visibility", point ? "visible" : "hidden");
  if (!point) return;
  dot.setAttribute("cx", x);
  dot.setAttribute("cy", evalY(point.value));
}

function hideTip() {
  $("graph-tip").hidden = true;
}

function showTip(ply) {
  const tip = $("graph-tip"), clocks = data.clocks;
  const clock = (color) => formatClock(clockAt(clocks[color], ply)) || "–";
  $("graph-tip-move").textContent = ply ? page.moveName(ply) : "Start";
  $("graph-tip-eval").textContent = data.evals?.[ply] ? data.evals[ply].text : "–";
  $("graph-tip-eval").parentElement.hidden = !data.evals;
  for (const color of ["white", "black"]) {
    $(`graph-tip-${color}`).parentElement.hidden = !clocks;
    if (clocks) $(`graph-tip-${color}`).textContent = clock(color);
  }
  tip.hidden = false;
  // Beside the pointer, on the side with room, so that it doesn't cover the lines there.
  const x = xOf(ply), left = x + 12 + tip.offsetWidth > size.width ? x - 12 - tip.offsetWidth : x + 12;
  tip.style.left = `${Math.max(0, left)}px`;
}

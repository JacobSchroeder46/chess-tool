import { drawBoard } from "./board.js";
import { offerExplore } from "./explore.js";
import { chartData, nearestPoint } from "./clock-chart-data.js";
import { capital, el, hint, showError } from "./dom.js";

const count = (n, noun) => `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;
const svgNS = "http://www.w3.org/2000/svg";

function selector(name, options) {
  return el("select", { ariaLabel: name }, ...options.map(([value, label]) => new Option(label, value)));
}

// A path per series instead of a DOM node per move. Round, non-scaling
// strokes keep markers circular at any aspect ratio and in both themes.
function scatter({ moves, coords, xTicks, yTicks }) {
  const plot = el("div", { className: "move-scatter" });
  for (let i = 0; i <= 4; i++) {
    const x = el("span", { className: "tick-x", textContent: xTicks[i] });
    const y = el("span", { className: "tick-y", textContent: yTicks[i] });
    x.style.left = y.style.bottom = `${25 * i}%`;
    plot.append(x, y);
  }
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("viewBox", "0 0 1000 1000");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  const series = [[], []];
  coords.forEach(([x, y], i) => {
    series[Number(moves[i].major)].push(`M${(x * 1000).toFixed(2)} ${(y * 1000).toFixed(2)}h0.01`);
  });
  for (const dots of series) {
    const path = document.createElementNS(svgNS, "path");
    path.setAttribute("d", dots.join(""));
    svg.append(path);
  }
  plot.append(svg);
  return plot;
}

export function clockChart(points, example, markSeen) {
  const phase = selector("Game phase", [["", "All phases"], ["opening", "Opening"], ["middlegame", "Middlegame"], ["endgame", "Endgame"]]);
  const choices = selector("Legal moves", [["", "All positions"], ["few", "1–10 legal moves"], ["some", "11–30 legal moves"], ["many", "31+ legal moves"]]);
  const errors = el("input", { type: "checkbox" });
  const filters = el("div", { className: "bar chart-filters" }, phase, choices, el("label", { className: "inline" }, errors, "Major errors only"));
  const body = el("div");
  function render() {
    const data = chartData(points, phase.value, choices.value, errors.checked);
    const { moves, coords } = data;
    if (!moves.length) {
      body.replaceChildren(hint("No matching graded moves. Try a different phase or number of legal moves."),
        el("button", { type: "button", textContent: "Clear chart filters", onclick: () => {
          phase.value = choices.value = "";
          errors.checked = false;
          render();
        } }));
      return;
    }

    const plot = scatter(data);
    const marker = el("span", { className: "chart-marker", hidden: true });
    const value = el("span", { className: "chart-value", hidden: true });
    plot.append(marker, value);
    const preview = el("div", { className: "chart-preview", role: "status" });
    const previous = el("button", { type: "button", textContent: "←", ariaLabel: "Previous decision" });
    const next = el("button", { type: "button", textContent: "→", ariaLabel: "Next decision" });
    const index = el("span", { className: "hint", textContent: "Select a dot or use the arrows" });
    let selected = -1;

    function select(i) {
      if (i === selected || i < 0 || i >= moves.length) return;
      selected = i;
      const item = moves[i];
      marker.hidden = value.hidden = false;
      const [x, y] = coords[i];
      marker.style.left = value.style.left = `${100 * x}%`;
      marker.style.top = value.style.top = `${100 * y}%`;
      value.style.transform = `translate(${x > 0.5 ? "calc(-100% - 10px)" : "10px"}, ${y < 0.3 ? "10px" : "calc(-100% - 10px)"})`;
      value.textContent = `${item.spent}s · ${item.cpl} cp`;
      index.textContent = `${(i + 1).toLocaleString()} / ${moves.length.toLocaleString()} · by think time`;
      const info = example(item);
      const details = [item.timeControl, item.phase && capital(item.phase), item.choices != null && count(item.choices, "legal move")];
      info.querySelector(".clock-example-info").append(hint(details.filter(Boolean).join(" · ")));
      preview.replaceChildren(info);
      if (item.position) {
        const board = el("div", { className: "board", role: "img" });
        drawBoard(board, { fen: item.position, flipped: item.color === "black", moves: [] });
        const explore = el("button", { type: "button" });
        const root = item.position + " 0 " + item.number; // position keys omit the move counters
        offerExplore(board, { root, flipped: item.color === "black", chess960: item.chess960, free: true }, explore);
        info.querySelector(".clock-example-actions").append(explore);
        preview.prepend(board);
        markSeen(item.position).catch(showError);
      }
    }

    plot.onclick = (event) => {
      const box = plot.getBoundingClientRect();
      select(nearestPoint(coords, event.clientX - box.left, event.clientY - box.top, box.width, box.height, selected));
    };
    previous.onclick = () => select(selected <= 0 ? moves.length - 1 : selected - 1);
    next.onclick = () => select((selected + 1) % moves.length);
    const nav = el("div", { className: "chart-nav" }, previous, index, next);
    nav.onkeydown = (event) => {
      const keys = { ArrowLeft: Math.max(0, selected - 1), ArrowRight: selected + 1, Home: 0, End: moves.length - 1 };
      if (!Object.hasOwn(keys, event.key)) return;
      event.preventDefault();
      select(keys[event.key]);
    };

    body.replaceChildren(
      hint(`${count(moves.length, "move")} in ${count(data.games, "game")} · ${data.mean} average CPL · ${count(data.errors, "major error")}`),
      el("div", { className: "chart-key hint" }, el("strong", { textContent: "Loss (cp)" }),
        el("span", { className: "spacer" }), el("span", { textContent: "Other moves" }), el("span", { textContent: "Major errors" })),
      plot, el("div", { className: "chart-x hint", textContent: "Think time (seconds)" }), nav, preview);
  }
  filters.onchange = render;
  render();
  return el("section", { id: "clock-chart" },
    el("h3", { textContent: "Think time vs. move quality" }), filters, body,
    hint("Lower dots lost fewer centipawns. Both axes use square-root spacing. Tap a shared dot again to cycle moves. A position with many legal moves can still be easy."));
}

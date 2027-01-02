// Openings → Repertoire and Train: the same saved positions in games before and
// after their first practice, one line for each opening.
import { ENOUGH } from "../core/practice-progress.js";
import { core } from "./core.js";
import { cells, el, hint, table } from "./dom.js";

const share = (part, whole) => (whole ? `${Math.round((100 * part) / whole)}%` : "–");
const WORDS = { better: "Better", worse: "Worse", unclear: "No clear change", few: "Too few games yet" };

function figure(before, after, part, whole, verdict) {
  if (!before[whole] && !after[whole]) return el("div", { className: "progress-change" }, el("strong", { textContent: "–" }), el("small", { textContent: "Not analyzed" }));
  return el("div", { className: "progress-change" }, el("strong", { textContent: `${share(before[part], before[whole])} → ${share(after[part], after[whole])}` }),
    el("small", { textContent: WORDS[verdict] }));
}

/** Fills `area`. color: one side, or undefined for both. */
export async function renderProgress(area, { profile, filters = {}, color, current }) {
  area.replaceChildren(hint("Comparing your games before and after practice…"));
  const report = await core("practiceProgress", profile, filters, color);
  if (!current()) return;
  const { practiced, openings, total, undated } = report;
  if (!openings.length) {
    area.replaceChildren(hint(practiced ? "No later game reached a position you practiced. Play some games and come back."
      : "Train a saved opening first. Later games are then compared with the ones before."));
    return;
  }
  const row = (name, note, item) => el("tr", {}, el("td", {}, el("div", { textContent: name }), el("div", { className: "hint", textContent: note })),
    ...cells(figure(item.before, item.after, "prepared", "decisions", item.followed), figure(item.before, item.after, "costly", "graded", item.mistakes),
      `${item.before.decisions} → ${item.after.decisions}`));
  const rows = openings.map((item) => row(item.name, `as ${item.color === "white" ? "White" : "Black"} · ${item.positions} practiced ${item.positions === 1 ? "position" : "positions"}`, item));
  if (openings.length > 1) rows.unshift(row("All practiced openings", "together", total));
  const grid = table(["Opening", "Played a saved move", "Costly move", "Times reached"], rows);
  grid.firstChild.classList.add("cards", "thirds");
  area.replaceChildren(grid, el("details", { className: "depth-method" }, el("summary", { textContent: "How this is counted" }),
    hint("Before and after your first practice of each position, using today’s saved moves for both. A costly move loses at least 100 cp or 10 percentage points, in analyzed games."),
    hint(`“Better” and “Worse” need at least ${ENOUGH} decisions on each side and a difference that is unlikely to be chance. Other things change over time too, so this cannot prove that practice was the reason.`),
    ...(undated ? [hint(`Left out: ${undated} ${undated === 1 ? "game" : "games"} without a known start.`)] : [])));
}

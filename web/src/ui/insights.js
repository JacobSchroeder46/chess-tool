// The Insights tab.

import { $, capital, cells, el, focus, hint, percent, rateBar, resultBar, resultLegend, table, tiles } from "./dom.js";
import { renderTimeManagement } from "./clock.js";
import { renderEndgamePacks } from "./endgames.js";
import { renderStructures } from "./structures.js";
import { renderKing, renderLeads } from "./game-course.js";
import { judgeOpening } from "../core/adjusted.js";

const ENDGAME_NAMES = {
  "K+P": "Pawn endgames", "R+P": "Rook endgames", opposite_colored_bishops: "Opposite-colored bishops",
  tablebase_le_7: "Other, 7 pieces or fewer",
};
const LISTED = 8; // openings to play and to avoid
const number = (value) => (value === null ? "–" : String(Math.round(value)));

/** showOpening({opening, color}) lists the games of an opening. */
export function renderInsights(data, showOpening, recommend, clock = null, endgame = null, structure = null, course = null, adjusted = null) {
  const { summary: s, phases, endgames } = data;
  const openings = data.openings.map((o) => {
    const rated = adjusted?.openings[`${o.eco} ${o.color}`];
    return { ...o, rated, ...judgeOpening(o, rated) };
  });
  if (!s.games) return $("insights").replaceChildren(hint("No finished games match these filters."));
  const parts = [
    tiles({ Games: s.games.toLocaleString(), Score: percent(s.score), Analyzed: s.analyzed.toLocaleString(), "Average CPL": number(s.cpl) }),
    hint("Score counts a draw as half a win. CPL is the average centipawn loss of your moves: lower is better."),
  ];
  if (s.analyzed < s.games) {
    parts.push(hint(`CPL and mistakes come from the ${s.analyzed.toLocaleString()} analyzed games. `
      + "Use Analyze games to add more."));
  }

  const links = el("nav", { className: "insights-links", ariaLabel: "Jump to report" });
  function shortcut(label, id) {
    links.append(el("button", { type: "button", textContent: label, onclick: () => {
      const target = $(id);
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "start" });
    } }));
  }
  shortcut("Openings", "insights-openings");
  shortcut("Quality", "insights-quality");
  shortcut("Endgames", "insights-endgames");
  if (course) {
    shortcut("Leads", "leads-title");
    shortcut("King", "king-safety-title");
  }
  if (structure) shortcut("Structures", "pawn-structures-title");
  if (clock) shortcut("Time", "time-management-title");
  parts.push(links, el("h2", { id: "insights-openings", textContent: "Opening choices" }));
  if (openings.length) parts.push(hint("Results describe whole games. Choose Suggest for book moves matched to your opening habits and checked by Stockfish."));
  if (openings.some((o) => o.rated)) {
    parts.push(hint("“For the ratings” compares your score with what both ratings and your usual results with that color suggest. Small differences are often chance, so only clear ones are marked."
      + (adjusted.unrated ? ` ${adjusted.unrated.toLocaleString()} games without ratings are left out of it.` : "")));
  }
  if (!data.judged_by_score) parts.push(hint("You're filtering by result, so openings are judged by CPL only."));
  const [play, avoid] = ["play", "avoid"].map((verdict) => openings.filter((o) => o.verdict === verdict).slice(0, LISTED));
  if (openings.length) parts.push(resultLegend());
  if (avoid.length) parts.push(el("h3", { textContent: "Worth reviewing" }), openingTable(avoid, showOpening, recommend, true));
  if (play.length) parts.push(el("h3", { textContent: "Strong results" }), openingTable(play, showOpening, recommend));
  if (!play.length && !avoid.length) parts.push(hint(`No opening with ${data.min_games} or more games stands out.`));
  if (openings.length) {
    parts.push(el("details", { open: !play.length && !avoid.length }, el("summary", { textContent: `All ${openings.length} openings` }), openingTable(openings, showOpening, recommend)));
  }

  parts.push(el("h2", { id: "insights-quality", textContent: "Things to work on" }), ...data.focus.map(focus));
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
  parts.push(el("h3", { id: "insights-endgames", textContent: "Endgames" }));
  const reached = endgames.filter((e) => e.games);
  if (reached.length) {
    parts.push(table(["Endgame", "Games", "Win / draw / loss %", "Entered ahead", "Won from there"], reached.map((e) =>
      el("tr", {}, ...cells(ENDGAME_NAMES[e.endgame], e.games, resultBar(e), e.winning,
        e.winning ? rateBar(e.conversion, 100, percent(e.conversion)) : "–")))));
    parts.push(hint("Ahead means at least +2.00 for Stockfish, or 2 pawns of material in games that aren't analyzed. "
      + "A game can count in more than one row."));
    if (endgame) parts.push(renderEndgamePacks(endgame.data, endgame));
  } else {
    parts.push(hint("No indexed game that matches reached one of these endgames."));
  }
  if (course) parts.push(renderLeads(course.data, course), renderKing(course.data, course));
  if (structure) parts.push(renderStructures(structure.data, structure));
  if (clock) parts.push(renderTimeManagement(clock.data, clock));
  $("insights").replaceChildren(...parts);
}

/** "+8" with the expected score, and a word when the difference is unlikely to be chance. */
function versusRatings(rated) {
  if (!rated) return "–";
  const diff = Math.round(rated.diff), clear = { above: "Clearly better", below: "Clearly worse" }[rated.verdict];
  const cell = el("div", { className: "versus", title: `${rated.games} rated games. Give or take ${Math.round(rated.margin)} points.` },
    el("strong", { textContent: `${diff > 0 ? "+" : diff < 0 ? "−" : "±"}${Math.abs(diff)}` }),
    el("small", { textContent: clear ?? `expected ${Math.round(rated.expected)}%` }));
  if (rated.verdict) cell.dataset.verdict = rated.verdict;
  return cell;
}

function openingTable(openings, showOpening, recommend, withReasons = false) {
  const headers = ["Opening", "Games", "Win / draw / loss %", "For the ratings", "Opening CPL", "CPL"];
  if (withReasons) headers.push("Why");
  return table(headers, openings.map((o) => {
    const open = el("button", { className: "open", textContent: `${o.eco} ${o.name}`, title: "Show these games" });
    open.addEventListener("click", () => showOpening({ opening: o.eco, color: o.color }));
    const name = el("div", {}, open, el("div", { className: "hint", textContent: `as ${capital(o.color)}` }));
    const suggest = el("button", { className: "suggest", textContent: "Suggest →", title: "Find book moves for this opening" });
    suggest.onclick = () => recommend(o);
    name.append(suggest);
    const row = el("tr", {}, ...cells(name, o.games, resultBar(o), versusRatings(o.rated), number(o.opening_cpl), number(o.cpl)));
    if (withReasons) row.append(...cells(capital(o.reasons.join("; "))));
    return row;
  }));
}

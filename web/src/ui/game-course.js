// Insights → Leads and comebacks, and King safety.
import { capital, cells, el, focus, foldList, formatDate, guard, heading, hint, percent, resultBar, table } from "./dom.js";

const plural = (n, word) => `${n.toLocaleString()} ${n === 1 ? word : word + "s"}`;
const pawns = (cp) => (Math.abs(cp) >= 1000 ? `${cp < 0 ? "−" : "+"}10 or more` : `${cp < 0 ? "−" : "+"}${(Math.abs(cp) / 100).toFixed(1)}`);
const folds = {};

function section(id, text) {
  const title = heading(text);
  title.id = `${id}-title`;
  const box = el("section", { id }, title);
  box.setAttribute("aria-labelledby", title.id);
  return box;
}

const resultRow = (label, note, data) => el("tr", {}, ...cells(el("div", {}, el("div", { textContent: label }), el("div", { className: "hint", textContent: note })),
  data.games, resultBar(data), percent(data.score)));
function resultTable(first, rows) {
  const grid = table([first, "Games", "Win / draw / loss %", "Score"], rows);
  grid.firstChild.classList.add("cards");
  return grid;
}

/** Example positions, each to open on its board or to play on from. */
function examples(key, title, items, describe, { openPosition, practicePosition }) {
  if (!items.length) return [];
  const list = el("div", { className: "structure-examples" });
  const rows = items.map((item) => el("div", { className: "structure-example" },
    el("div", { className: "structure-example-info" }, el("strong", { textContent: `${formatDate(item.date)} vs ${item.opponent}` }), el("span", { className: "hint", textContent: describe(item) })),
    el("div", { className: "structure-example-actions" }, el("button", { type: "button", textContent: "Open", onclick: guard(() => openPosition(item)) }),
      el("button", { type: "button", className: "primary", textContent: "Practice", title: "Play on from here against Stockfish", onclick: guard(() => practicePosition(item)) }))));
  folds[key] ??= { open: false };
  const box = el("details", { className: "structure-card" }, el("summary", { textContent: title }), list, foldList(list, rows, 4, "positions", folds[key]));
  box.dataset.course = key;
  return [box];
}

export function renderLeads({ judged, leads }, act) {
  const box = section("leads", "Leads and comebacks");
  if (!leads.analyzed) {
    box.append(hint("Analyze some games to see how often you hold a lead and how often you come back."));
    return box;
  }
  box.append(hint(`From ${plural(leads.analyzed, "fully analyzed game")}${leads.waiting ? `. ${leads.waiting.toLocaleString()} more wait for analysis` : ""}. A game can count as both ahead and behind.`));
  const rows = [["ahead", "Clearly ahead", "+2 or better"], ["winning", "Winning", "+5 or better"], ["behind", "Clearly behind", "−2 or worse"], ["losing", "Losing", "−5 or worse"]]
    .filter(([key]) => leads[key].games).map(([key, label, note]) => resultRow(label, note, leads[key]));
  if (!rows.length) { box.append(hint("None of these games had a clear lead for either side.")); return box; }
  if (!judged) box.append(hint("You’re filtering by result, so these percentages only describe the filter."));
  box.append(resultTable("You were", rows));
  const where = Object.entries({ opening: "in the opening", middlegame: "in the middlegame", endgame: "in the endgame", clock: "on the clock", other: "without a slip on the board" })
    .filter(([key]) => leads.slips[key]).map(([key, text]) => `${leads.slips[key]} ${text}`);
  if (leads.lost) box.append(focus(`${plural(leads.lost, "lead")} did not become ${leads.lost === 1 ? "a win" : "wins"}: ${where.join(", ")}.`));
  box.append(...examples("lost", `Where leads slipped away (${leads.lostExamples.length})`, leads.lostExamples,
      ({ had, number, loss, result }) => `Move ${number} · you had ${pawns(had)} · lost ${loss} cp · ${capital(result)}`, act),
    ...examples("saved", `Comebacks (${leads.savedExamples.length}${leads.saved > leads.savedExamples.length ? ` of ${leads.saved}` : ""})`, leads.savedExamples,
      ({ worst, number, result }) => `Move ${number} · you were at ${pawns(worst)} · ${capital(result)}`, act),
    el("details", { className: "structure-method" }, el("summary", { textContent: "How leads are counted" }),
      hint("A lead has to last for two positions in a row, so a chance you missed at once does not count. Evaluations are Stockfish’s, in pawns from your side."),
      hint("A lead slips away when it drops below +1. The example shows the board before your most costly move on the way there. “On the clock” means you lost on time while still ahead.")));
  return box;
}

export function renderKing({ judged, king }, act) {
  const box = section("king-safety", "King safety");
  if (!king.games) {
    box.append(hint("No matching standard game lasted ten moves yet."));
    return box;
  }
  const names = { kingside: ["Castled kingside", `by move ${king.by}`], queenside: ["Castled queenside", `by move ${king.by}`], late: ["Castled later or never", `not by move ${king.by}`],
    same: ["Both on the same side", "at any time"], opposite: ["On opposite sides", "at any time"] };
  box.append(hint(`From ${plural(king.games, "game")} of at least ten moves.${king.typical ? ` When you castle, it is typically on move ${king.typical}.` : ""}`));
  if (!judged) box.append(hint("You’re filtering by result, so these percentages only describe the filter."));
  box.append(resultTable("Your king", king.castling.map((row) => resultRow(...names[row.key], row))));
  if (king.sides.length > 1) box.append(resultTable("When both castled", king.sides.map((row) => resultRow(...names[row.key], row))));
  const { shield, safe, center } = king.moves;
  const rates = [["Pawn moves in front of your castled king", shield], ["Your other moves after castling", safe], [`Moves with the king in the center after move ${king.by}`, center]].filter(([, { moves }]) => moves);
  if (rates.length) {
    box.append(el("h3", { textContent: "How often a move was costly" }),
      table(["Kind of move", "Moves", "Costly"], rates.map(([name, { moves, rate }]) => el("tr", {}, ...cells(name, moves.toLocaleString(), `${rate}%`)))));
  } else box.append(hint("Analyze games to see how costly pawn moves in front of your king are."));
  const describe = ({ number, loss, result }) => `Move ${number} · lost ${loss} cp · ${capital(result)}`;
  box.append(...examples("shield", `Costly pawn moves in front of your king (${king.shieldExamples.length})`, king.shieldExamples, describe, act),
    ...examples("center", `Costly moves with the king in the center (${king.centerExamples.length})`, king.centerExamples, describe, act),
    el("details", { className: "structure-method" }, el("summary", { textContent: "How king safety is counted" }),
      hint("Shorter games are left out of the results, because they ended before castling could matter. Games from other starting positions are left out too."),
      hint("Costly means a loss of at least 100 cp or 10 percentage points, in analyzed games and only while the opponent has a queen. In front of the king means the f, g and h pawns, or a, b and c after castling queenside."),
      hint("Players often stay in the center because something already went wrong, so a lower score there is not only the effect of castling late.")));
  return box;
}

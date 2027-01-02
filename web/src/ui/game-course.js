// Insights → Leads and comebacks, and King safety.
import { capital, cells, el, focus, foldList, formatClock, formatDate, guard, heading, hint, percent, rateBar, resultBar, table } from "./dom.js";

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

const exampleRow = (item, text, { openPosition, practicePosition }) => el("div", { className: "structure-example" },
  el("div", { className: "structure-example-info" }, el("strong", { textContent: `${formatDate(item.date)} vs ${item.opponent}` }), el("span", { className: "hint", textContent: text })),
  el("div", { className: "structure-example-actions" }, el("button", { type: "button", textContent: "Open", onclick: guard(() => openPosition(item)) }),
    el("button", { type: "button", textContent: "Play on", title: "Play on from here against Stockfish", onclick: guard(() => practicePosition(item)) })));

/** Example positions, each to open on its board or to play on from. */
function examples(key, title, items, describe, act) {
  if (!items.length) return [];
  const list = el("div", { className: "structure-examples" });
  const rows = items.map((item) => exampleRow(item, describe(item), act));
  folds[key] ??= { open: false };
  const box = el("details", { className: "structure-card" }, el("summary", { textContent: title }), list, foldList(list, rows, 4, "positions", folds[key]));
  box.dataset.course = key;
  return [box];
}

const PLACES = {
  opening: ["In the opening", "opening", ["Openings report", "insights-openings"]], middlegame: ["In the middlegame", "middlegame", null],
  endgame: ["In the endgame", "endgame", ["Endgame report", "insights-endgames"]],
  slip: ["By a slip of the finger", null, null],
  clock: ["On the clock", null, ["Time report", "time-management-title"]], other: ["Without falling behind for good", null, null],
};
const ROUND = 5; // positions to practice in one go

/** Insights opens with this: one group for every lost game, by where it was still a game for the last time. */
export function renderLosses({ losses }, act) {
  const box = section("losses", "Where your losses start");
  if (!losses.lost) { box.append(hint("No lost games match these filters.")); return box; }
  if (!losses.analyzed) {
    box.append(hint(`Analyze your ${plural(losses.lost, "lost game")} to see where they slip away, and practice those positions.`),
      el("button", { type: "button", className: "primary", textContent: "Analyze games", onclick: () => act.analyze() }));
    return box;
  }
  const most = losses.groups.toSorted((a, b) => b.games - a.games), [top, next] = most, single = losses.groups.reduce((sum, group) => sum + group.single, 0);
  const named = PLACES[top.where][1], share = `${top.games} of ${losses.analyzed}`;
  // A few games or a tie say little about a habit.
  if (losses.analyzed >= 5 && named && top.games > (next?.games ?? 0)) box.append(focus(`Most often in the ${named}: ${share} lost games.`));
  box.append(hint(`From ${plural(losses.analyzed, "analyzed lost game")}${losses.lost > losses.analyzed ? `, ${losses.lost - losses.analyzed} more wait for analysis` : ""}. `
    + (single ? `In ${single} of them, a single move gave it away.` : "None was given away by a single move.")));
  for (const group of losses.groups) {
    const [label, , report] = PLACES[group.where], bar = rateBar(group.games, losses.analyzed, `${group.games}`);
    const head = el("summary", {}, el("span", { textContent: label }), bar);
    const ready = (group.where === "slip" ? [] : group.examples).filter((item) => item.playable).slice(0, ROUND), tools = el("div", { className: "bar" });
    if (ready.length) {
      tools.append(el("button", { type: "button", className: "primary", textContent: ready.length === 1 ? "Practice this position" : `Practice the newest ${ready.length}`,
        onclick: guard(() => act.replay(ready.map(({ gameId, revision, key, ply }) => ({ gameId, revision, key, ply })))) }));
    }
    if (report) tools.append(el("button", { type: "button", textContent: `${report[0]} ↓`, onclick: () => act.goTo(report[1]) }));
    const list = el("div", { className: "structure-examples" }), rows = group.examples.map((item) => exampleRow(item, describeLoss(item), act));
    folds[`loss-${group.where}`] ??= { open: false };
    const card = el("details", { className: "structure-card loss-group" }, head, tools);
    if (rows.length) card.append(list, foldList(list, rows, 4, "positions", folds[`loss-${group.where}`]));
    else if (group.where === "clock") card.append(hint("You lost these on time while still in the game."));
    else card.append(hint("You were still in the game when it ended, for example by resigning or leaving."));
    card.dataset.course = group.where;
    box.append(card);
  }
  box.append(el("details", { className: "structure-method" }, el("summary", { textContent: "How this is counted" }),
    hint("Every analyzed loss counts once. We look for the last position where your winning chances were at least 40%, and then for your most costly move on the way down. The phase is that of the move."),
    hint("A single move gave it away if it cost at least 15 points of winning chances, as much as a blunder. Your opponent’s good play and the clock can matter too.")));
  return box;
}
/** Lost games given up while there was still something to play for. */
export function renderResigned({ resigned }, act) {
  if (!resigned.resigned) return [];
  const box = section("resigned", "Resigned too early?"), { early, even } = resigned;
  box.append(hint(early ? `You resigned ${early} of ${plural(resigned.resigned, "analyzed game")} with more than a 25% chance left${even ? `, ${even} of them in a position that was still about even` : ""}.`
    : `No. In all ${plural(resigned.resigned, "analyzed game")} you resigned, the position was lost.`.replace("all 1 analyzed game", "the one analyzed game")));
  if (early) {
    const list = el("div", { className: "structure-examples" });
    const rows = resigned.examples.map((item) => exampleRow(item, `Move ${item.number} · winning chances ${item.chance}%${item.clock === null ? "" : ` · ${formatClock(item.clock)} left`}`, act));
    folds.resigned ??= { open: false };
    box.append(list, foldList(list, rows, 3, "games", folds.resigned),
      hint("Chances are Stockfish’s and assume good moves, so some of these were hard to hold. Press Play on to find out. Lichess games you left count as resigned too."));
  }
  return [box];
}

/** Blunders right next to the best square. Only the player knows which were slips. */
export function renderSlips({ slips }, { openPosition, mark }) {
  if (!slips.open && !slips.marked) return [];
  const box = section("slips", "Slips of the finger"), list = el("div", { className: "structure-examples" });
  const describe = (open, marked) => (open ? `${plural(open, "blunder")} landed right next to the best square. Some will be real mistakes, so you decide. ` : "")
    + (marked ? `${plural(marked, "move")} marked as ${marked === 1 ? "a slip stays" : "slips stay"} out of your puzzles and training.` : "");
  const text = hint(describe(slips.open, slips.marked)), counts = { ...slips };
  const rows = slips.examples.map((item) => {
    const row = el("div", { className: "structure-example" }), actions = el("div", { className: "structure-example-actions" });
    const decide = (slip) => guard(async () => {
      await mark(item.key, slip);
      if (slip !== null) { counts.open--; counts.marked += Number(slip); } else { counts.open++; counts.marked -= Number(row.dataset.slip === "true"); }
      row.dataset.slip = String(slip);
      text.textContent = describe(counts.open, counts.marked);
      draw(slip);
    });
    const draw = (slip) => actions.replaceChildren(...(slip === null
      ? [["Open", guard(() => openPosition(item))], ["Slip", decide(true)], ["Mistake", decide(false)]] : [["Undo", decide(null)]])
      .map(([textContent, onclick]) => el("button", { type: "button", textContent, onclick })), ...(slip === null ? [] : [el("span", { className: "hint", textContent: slip ? "Marked as a slip" : "A real mistake" })]));
    draw(null);
    row.append(el("div", { className: "structure-example-info" }, el("strong", { textContent: `${formatDate(item.date)} vs ${item.opponent}` }),
      el("span", { className: "hint", textContent: `Move ${item.number} · ${item.san} instead of ${item.best}` })), actions);
    return row;
  });
  folds.slips ??= { open: false };
  box.append(text, list, foldList(list, rows, 3, "moves", folds.slips));
  if (rows.length) box.append(hint("King and pawn moves are left out, because their squares are always next to each other. Centipawn loss still counts every move."));
  return [box];
}

const describeLoss = ({ number, from, to, single }) => `Move ${number} · winning chances ${from}%\u00a0→\u00a0${to}%${single ? "" : " · little by little"}`;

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

// Openings → Positions after moves 5, 10 and 15: playable share by line and over
// time, and games that open on the move where the position slipped.
import { core } from "./core.js";
import { $, capital, cells, el, formatDate, guard, hint, table } from "./dom.js";
import { lineText, plural, san } from "./opening-depth.js";

const PAGE = 5, LINES = 8, FEW = 5;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const SORTS = { games: "Most played", share: "Least playable" };
const pawns = (cp) => (cp === null ? "–" : `${cp < 0 ? "−" : cp > 0 ? "+" : ""}${(Math.abs(cp) / 100).toFixed(2)}`);
const share = (value) => (value === null ? "–" : `${Math.round(value)}%`);

function periodName({ year, month }, unit, short = false) {
  if (unit === "year") return String(year);
  const name = unit === "quarter" ? `Q${1 + month / 3}` : MONTHS[month];
  return short ? name : `${name} ${year}`;
}

/** page: as in setupDepth. */
export function setupPositions(page) {
  const box = $("positions"), content = $("positions-content");
  const initial = () => ({ move: 10, line: null, period: null, quiet: false, sort: "games", shown: PAGE, lines: LINES });
  let state = initial(), report = null, color = null, request = 0, listRequest = 0, back = null;

  async function refresh() {
    if (!box.open) { report = null; return; }
    const mine = ++request;
    if (color !== page.color()) Object.assign(state, { line: null, period: null, lines: LINES });
    color = page.color();
    if (!report) content.replaceChildren(hint("Comparing your positions…"));
    try {
      const { move, line, period, quiet } = state;
      const found = await core("openingPositions", page.profile(), page.filters(), color, { move, line, period, quiet });
      if (mine !== request) return;
      report = found;
      state.period = found.period; // it may be gone under other filters
      render();
    } catch (error) {
      if (mine !== request) return;
      report = null;
      content.replaceChildren(hint(error.message), el("button", { type: "button", textContent: "Try again", onclick: refresh }));
    }
  }

  /** Change what is shown and keep the focus on the control that did it. */
  async function change(values, focus) {
    Object.assign(state, { shown: PAGE }, values);
    await refresh();
    if (focus) content.querySelector(focus)?.focus({ preventScroll: true });
  }

  function crumbs() {
    const step = (text, line) => el("button", { type: "button", textContent: text, onclick: () => change({ line, period: null, lines: LINES }, ".position-crumbs button:last-of-type") });
    if (!state.line) return [];
    const family = state.line.split(":")[0], parts = [step("All lines", null), " › "];
    if (family !== state.line) parts.push(step(family, family), " › ");
    parts.push(el("strong", { textContent: family === state.line ? family : state.line.slice(family.length + 1).trim() }));
    return [el("nav", { className: "position-crumbs", ariaLabel: "Opening line" }, ...parts)];
  }

  function tile(point) {
    const button = el("button", { type: "button", className: "depth-event" },
      el("span", { textContent: `Move ${point.move}` }), el("strong", { textContent: share(point.share) }),
      el("small", { textContent: point.games ? `${point.playable} of ${plural(point.games)}` : "No games to check" }),
      el("small", { textContent: point.games ? `${pawns(point.typical)} typical` : "" }));
    button.dataset.move = point.move;
    button.setAttribute("aria-pressed", String(point.move === state.move));
    button.onclick = () => change({ move: point.move }, `[data-move="${point.move}"]`);
    return button;
  }

  function sample(point) {
    const notes = [];
    if (point.ended) notes.push(`${plural(point.ended)} ended before both sides made ${point.move} moves${point.ended_lost ? `, ${point.ended_lost} of them lost` : ""}`);
    if (report.waiting) notes.push(`${plural(report.waiting)} ${report.waiting === 1 ? "is" : "are"} waiting for analysis`);
    if (point.partial) notes.push(`${plural(point.partial)} ${point.partial === 1 ? "has" : "have"} incomplete analysis`);
    return notes.length ? [hint(`Not in this sample: ${notes.join(", ")}.`)] : [];
  }

  function chart() {
    const { unit, periods, undated, older } = report.time;
    const withGames = periods.filter(({ games }) => games);
    if (withGames.length < 2) return [];
    const readout = el("p", { className: "position-readout", role: "status" });
    const say = (p) => { readout.replaceChildren(el("strong", { textContent: periodName(p, unit) }),
      ` · ${share(p.share)} playable in ${plural(p.games)} · typically ${pawns(p.typical)}${p.games < FEW ? " · small sample" : ""}`); };
    const current = () => say(periods.find(({ key }) => key === state.period) ?? withGames.at(-1));
    const bars = el("div", { className: "position-bars", role: "group", ariaLabel: `Playable positions after move ${report.move} over time` }, ...periods.map((p, i) => {
      const bar = el("span", { className: "position-bar" });
      bar.style.height = `${p.share ?? 0}%`;
      const label = periods.length > 7 && (periods.length - 1 - i) % 2 ? "" : periodName(p, unit, true);
      const button = el("button", { type: "button", disabled: !p.games, title: p.games ? `${periodName(p, unit)}: ${share(p.share)} playable in ${plural(p.games)}` : "" },
        el("span", { className: "position-plot" }, bar), el("small", { textContent: label }));
      button.dataset.period = p.key;
      button.classList.toggle("few", p.games > 0 && p.games < FEW);
      button.setAttribute("aria-label", `${periodName(p, unit)}, ${p.games ? `${share(p.share)} playable in ${plural(p.games)}` : "no games"}`);
      button.setAttribute("aria-pressed", String(p.key === state.period));
      // A bar that appears under the last tap counts as hovered in WebKit, so wait for a real movement.
      button.onpointermove = (event) => { if (p.games && event.pointerType === "mouse" && (event.movementX || event.movementY)) say(p); };
      button.onfocus = () => { if (p.games) say(p); };
      button.onpointerleave = button.onblur = current;
      button.onclick = () => change({ period: state.period === p.key ? null : p.key }, `[data-period="${p.key}"]`);
      return button;
    }));
    current();
    const first = withGames[0].year, last = withGames.at(-1).year;
    const notes = [`${unit === "year" ? "By year" : `By ${unit}, ${first === last ? first : `${first}–${last}`}`}. Tap a bar to see its games below.`];
    if (withGames.some(({ games }) => games < FEW)) notes.push(`Outlined bars have fewer than ${FEW} games.`);
    if (older) notes.push(`${plural(older)} from earlier years ${older === 1 ? "is" : "are"} not shown.`);
    if (undated) notes.push(`${plural(undated)} without a date ${undated === 1 ? "is" : "are"} not shown.`);
    return [el("h3", { textContent: `Playable after move ${report.move} over time` }), readout,
      el("div", { className: "position-chart" }, el("div", { className: "position-axis", ariaHidden: "true" }, ...["100%", "50%", "0"].map((text) => el("span", { textContent: text }))), bars),
      hint(notes.join(" ")),
      el("details", { className: "depth-method" }, el("summary", { textContent: "Show as a table" }),
        table([capital(unit), "Playable", "Typical", "Games"], withGames.map((p) => el("tr", {}, ...cells(periodName(p, unit), share(p.share), pawns(p.typical), p.games)))))];
  }

  function lines() {
    if (!report.lines.length || (state.line && report.lines.length < 2)) return [];
    const at = [5, 10, 15].indexOf(report.move);
    const sorted = state.sort === "games" ? report.lines : [...report.lines].sort((a, b) => {
      const [x, y] = [a.points[at], b.points[at]];
      return (y.games >= FEW) - (x.games >= FEW) || (x.share ?? 101) - (y.share ?? 101) || y.games - x.games;
    });
    const sort = el("select", {}, ...Object.entries(SORTS).map(([value, text]) => new Option(text, value)));
    sort.value = state.sort;
    sort.setAttribute("aria-label", "Order of the lines");
    sort.onchange = () => { Object.assign(state, { sort: sort.value, lines: LINES }); render(); content.querySelector(".position-lines select").focus({ preventScroll: true }); };
    const rows = sorted.slice(0, state.lines).map(({ name, games, points, open }) => {
      const label = state.line ? (open ? name.slice(state.line.length + 1).trim() : "No named variation") : name;
      const about = el("small", { className: "hint", textContent: plural(games) });
      const first = open ? el("button", { type: "button", className: "open", textContent: label, title: `Show only ${name}`, onclick: async () => {
        await change({ line: name, period: null, lines: LINES }, ".position-crumbs button");
        box.scrollIntoView({ block: "start" });
      } }) : el("span", { textContent: label });
      return el("tr", {}, ...cells(el("div", {}, first, about), ...points.map((p, i) => {
        const cell = el("div", { className: p.games < FEW ? "few" : "" }, el(i === at ? "strong" : "span", { textContent: share(p.share) }),
          el("small", { className: "hint", textContent: p.games ? `${pawns(p.typical)} · ${p.games}` : "" }));
        return cell;
      })));
    });
    const grid = table([state.line ? "Variation" : "Opening", "Move 5", "Move 10", "Move 15"], rows);
    const more = el("button", { type: "button", textContent: `Show more (${state.lines} of ${sorted.length})`, hidden: sorted.length <= state.lines,
      onclick: () => { state.lines += LINES; render(); } });
    return [el("section", { className: "position-lines", ariaLabel: "By opening line" },
      el("div", { className: "bar" }, el("h3", { textContent: state.line ? "By variation" : "By opening" }), el("span", { className: "spacer" }), sort),
      grid, more, hint(`Playable share, typical evaluation and games. Faded cells have fewer than ${FEW} games.`))];
  }

  function slipText(slip, route) {
    const start = slip.before === null ? "Level at the start" : `${pawns(slip.before)} after move ${report.move - 5}`;
    const scores = `${start}, ${pawns(slip.now)} after move ${report.move}.`;
    const move = route ? san(route.played) : "Your worst move";
    if (!slip.quiet) return `${scores} Largest loss: ${move} (${slip.loss} cp).`;
    return slip.losses > 1 ? `${scores} No single costly move: ${slip.losses} small losses add up to ${slip.total} cp. The largest was ${move} (${slip.loss} cp).`
      : `${scores} No costly move. Largest loss: ${move} (${slip.loss} cp).`;
  }

  function slipCard(slip, route) {
    const open = el("button", { type: "button", className: "depth-chip current", textContent: `Open at move ${1 + Math.floor(slip.ply / 2)}`, onclick: guard(() => {
      back = `[data-slip="${slip.id}"]`;
      const key = route?.positions[slip.ply];
      if (key) core("markSeen", page.profile(), key).catch(() => {}); // no longer an unseen test
      return page.openGame(slip.id, slip.ply);
    }) });
    open.dataset.slip = slip.id;
    const show = (mode) => guard(() => page.goTo(route.path, route.root, mode));
    return el("article", { className: "depth-card" },
      ...(route ? [el("div", { className: "bar" },
        el("h3", {}, el("button", { type: "button", className: "open", textContent: lineText(route.path, 6), title: `${lineText(route.path)}. Show on the board above`, onclick: show() })),
        el("span", { className: "spacer" }), el("button", { type: "button", className: "depth-prepare", textContent: "Prepare →", onclick: show("build") }))] : []),
      el("p", { textContent: slipText(slip, route) }),
      el("div", { className: "depth-game" }, el("span", { className: "hint", textContent: `${formatDate(slip.date)} vs ${slip.opponent}${slip.result ? ` · ${capital(slip.result)}` : ""}` }), open));
  }

  async function examples(list) {
    const mine = ++listRequest, all = report.slips.examples;
    const more = el("button", { type: "button", textContent: "Loading games…" });
    let count = 0;
    async function append(wanted) {
      more.disabled = true;
      while (count < Math.min(wanted, all.length)) {
        const next = all.slice(count, count + PAGE);
        const routes = await core("depthRoutes", page.profile(), next.map(({ id, ply }) => ({ id, ply, plies: [ply] })));
        if (mine !== listRequest) return;
        next.forEach((slip, i) => more.before(slipCard(slip, routes[i])));
        count += next.length;
      }
      state.shown = Math.max(PAGE, count);
      more.disabled = false;
      more.hidden = count >= all.length;
      more.textContent = `Show more (${count} of ${all.length})`;
    }
    more.onclick = guard(() => append(count + PAGE));
    list.replaceChildren(more);
    await append(state.shown);
    if (mine !== listRequest) return;
    if (report.slips.matching > all.length) list.append(hint(`The latest ${all.length} of ${report.slips.matching} games.`));
    if (back) {
      const button = list.querySelector(back);
      back = null;
      button?.scrollIntoView({ block: "center" });
      button?.focus({ preventScroll: true });
    }
  }

  function slipSection(point) {
    const { total, quiet, already, recovered, matching } = report.slips;
    if (!point.games) return [];
    const when = report.move === 5 ? "in the first 5 moves" : `between moves ${report.move - 5} and ${report.move}`;
    const period = report.time.periods.find(({ key }) => key === report.period);
    const about = [period ? `${periodName(period, report.time.unit)}: ` : "", `${total ? `${plural(total)} slipped` : "No game slipped"} below −1.00 ${when}.`];
    if (already) about.push(` ${already} ${already === 1 ? "was" : "were"} already below it.`);
    if (recovered) about.push(` ${recovered} recovered.`);
    const only = el("button", { type: "button", textContent: `Quiet slips (${quiet})`, disabled: !quiet && !state.quiet,
      title: "Games without a single costly move", onclick: () => change({ quiet: !state.quiet }, ".position-quiet") });
    only.className = "position-quiet";
    only.setAttribute("aria-pressed", String(state.quiet));
    const clear = period ? [el("button", { type: "button", textContent: "All dates", onclick: () => change({ period: null }, ".position-quiet") })] : [];
    const list = el("div", { className: "depth-list" });
    if (matching) guard(() => examples(list))();
    else { listRequest++; if (total) list.append(hint("None without a costly move here.")); }
    return [el("h3", { textContent: "Where it slipped" }), hint(about.join("")), ...(total ? [el("div", { className: "bar" }, only, ...clear)] : clear), list];
  }

  function render() {
    const point = report.checkpoints.find(({ move }) => move === report.move);
    const analyze = report.waiting && !state.line ? [el("button", { type: "button", textContent: `Analyze ${plural(Math.min(500, report.waiting))}`, onclick: guard(() => page.analyze(page.color())) })] : [];
    content.replaceChildren(...crumbs(), hint("How often you stand at −1.00 or better once both sides have made this many moves."),
      el("div", { className: "position-tiles", role: "group", ariaLabel: "Checkpoint" }, ...report.checkpoints.map(tile)),
      ...sample(point), ...analyze, ...chart(), ...lines(), ...slipSection(point),
      el("details", { className: "depth-method" }, el("summary", { textContent: "How this is counted" }),
        hint("Playable means Stockfish has you at −1.00 or better once both sides have made that many moves. The typical evaluation is the median from your side, in pawns, with winning positions capped at 10."),
        hint("The three samples differ, because some games end sooner. Lines use the deepest named position each game reached in the Lichess opening book within 15 moves, so transpositions count together and names can differ from your game list."),
        hint("A quiet slip has no move that lost 100 cp or 10 percentage points in winning chances. Games are analyzed at different depths, and opponents differ between periods, so small changes mean little."),
        ...(report.custom ? [hint(`${plural(report.custom)} from other starting positions ${report.custom === 1 ? "is" : "are"} not included.`)] : [])));
  }

  box.addEventListener("toggle", () => { if (box.open && !report) refresh(); });
  return {
    refresh,
    stay() { back = null; },
    reset() {
      request++;
      listRequest++;
      state = initial();
      report = back = color = null;
      content.replaceChildren();
    },
  };
}

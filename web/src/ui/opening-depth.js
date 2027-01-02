// Openings → Depth and execution. Four events with separate samples, and games
// that open on the exact decision. Reads clocks and plans only once opened.
import { core } from "./core.js";
import { $, el, formatClock, formatDate, guard, hint } from "./dom.js";

const PAGE = 5;
const EVENTS = {
  ended: { title: "Preparation ends", chip: "Prep ends", about: "Your first decision without a saved answer, after at least one prepared move. Running out of preparation is not a mistake." },
  departed: { title: "Left your plan", chip: "Off plan", about: "Your first move outside the choices saved for that board. It can still be a good move." },
  slow: { title: "First long think", chip: "Long think", about: "Your first move that took 8s or more in Bullet, 15s in Blitz, 30s in Rapid or 60s in Other live. A long think can be well spent." },
  costly: { title: "First costly move", chip: "Costly", about: "Your first loss of at least 100 cp or 10 percentage points in winning chances." },
};
const KEYS = Object.keys(EVENTS);
export const plural = (n, word = "game") => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;
const numberAt = (ply) => 1 + Math.floor(ply / 2);
export const san = ({ san, number, color }) => `${number}${color === "white" ? "." : "…"} ${san}`;
const think = (seconds) => (seconds < 60 ? `${Math.round(seconds)}s` : formatClock(seconds));

/** The last moves before the decision. The button's title has the whole line. */
export function lineText(path, last = path.length) {
  const shown = path.slice(-last);
  const text = shown.map((move, i) => (i && move.color === "black" ? move.san : san(move))).join(" ");
  return (shown.length < path.length ? "… " : "") + (text || "Starting position");
}

function exclusions(event, report) {
  const reasons = {
    start: "without a recorded start time",
    plan: report.retrospective ? "that met none of your saved moves" : "that met no plan saved before they began",
    daily: "played as daily games", clock: "without usable clock times", gap: "with missing clock times before a long think",
    analysis: "waiting for analysis", partial: "with incomplete analysis",
  };
  const notes = Object.entries(event.skipped).map(([key, n]) => `${n.toLocaleString()} ${reasons[key]}`);
  return notes.length ? `Left out: ${notes.join(", ")}.` : "";
}

/** What happened to the games in the sample that don't have the event. */
function without(event, through) {
  const notes = [];
  if (event.left) notes.push(`${event.left} left the plan first`);
  if (event.reached) notes.push(`${event.reached} reached move ${through} without it`);
  if (event.short) notes.push(`${event.short} ended before move ${through} without it`);
  return notes.length ? `Of the other games, ${notes.join(", ")}.` : "";
}

function relationText(after, what) {
  if (!after.games) return "";
  const parts = [];
  if (after.earlier) parts.push(`before preparation ended in ${after.earlier}`);
  if (after.same) parts.push(`on that same decision in ${after.same}`);
  if (after.later) parts.push(`later in ${after.later}${after.gap === null ? "" : ` (typically ${after.gap} ${after.gap === 1 ? "move" : "moves"} later)`}`);
  return `In ${plural(after.games)} with both, ${what} came ${parts.join(", ")}.`;
}

/**
 * page: profile(), filters(), color(), openGame(id, ply), analyze(color) and
 * goTo(moves, root, mode), which shows a position in the explorer above.
 */
export function setupDepth(page) {
  const box = $("depth"), content = $("depth-content");
  const initial = () => ({ through: 10, retrospective: false, event: null, range: null, shown: PAGE });
  let state = initial(), report = null, request = 0, listRequest = 0;
  let back = null; // the chip that led to a game, to return to it

  async function refresh() {
    if (!box.open) { report = null; return; }
    const mine = ++request;
    if (!report) content.replaceChildren(hint("Following your openings…"));
    try {
      const { through, retrospective } = state;
      const found = await core("openingDepth", page.profile(), page.filters(), page.color(), { through, retrospective });
      if (mine !== request) return;
      report = found;
      render();
    } catch (error) {
      if (mine !== request) return;
      report = null;
      content.replaceChildren(hint(error.message), el("button", { type: "button", textContent: "Try again", onclick: refresh }));
    }
  }

  const change = (values) => { Object.assign(state, { range: null, shown: PAGE }, values); return refresh(); };

  function controls() {
    const through = el("select", {}, ...[10, 15, 20].map((n) => new Option(`First ${n} moves`, n)));
    through.value = String(state.through);
    through.setAttribute("aria-label", "How far into the game");
    through.onchange = () => change({ through: Number(through.value) });
    const bar = el("div", { className: "bar depth-controls" }, through);
    if (report.plans) {
      const plan = el("select", {}, new Option("Plan at game time", ""), new Option("Today’s plan", "1"));
      plan.value = state.retrospective ? "1" : "";
      plan.setAttribute("aria-label", "Which plan to compare with");
      plan.onchange = () => change({ retrospective: Boolean(plan.value) });
      bar.append(plan);
    }
    return bar;
  }

  function card(event) {
    const { key, games, events, median } = event, selected = key === state.event;
    const button = el("button", { type: "button", className: "depth-event" },
      el("span", { textContent: EVENTS[key].title }),
      el("strong", { textContent: median === null ? "–" : `Move ${median}` }),
      el("small", { textContent: games ? `${events} of ${plural(games)}` : "No games to check" }));
    button.dataset.event = key;
    button.setAttribute("aria-pressed", String(selected));
    button.onclick = () => {
      if (state.event === key) return;
      Object.assign(state, { event: key, range: null, shown: PAGE });
      render();
      content.querySelector(`[data-event=${key}]`).focus({ preventScroll: true });
    };
    return button;
  }

  /** What to do when a sample is empty or much smaller than it could be. */
  function nextStep(event) {
    const { key, skipped } = event;
    if (key === "ended" || key === "departed") {
      if (!report.plans) {
        return [hint("Save your opening choices to see how far they carry you."),
          el("button", { type: "button", textContent: "Build repertoire", onclick: guard(() => page.goTo([], undefined, "build")) })];
      }
      if (!event.games && !report.retrospective) {
        return [hint("None of these games began after you saved a plan they reached. You can still compare them with the plan you have now."),
          el("button", { type: "button", textContent: "Compare with today’s plan", onclick: () => change({ retrospective: true }) })];
      }
    }
    if (key === "costly" && skipped.analysis) {
      return [el("button", { type: "button", textContent: `Analyze ${plural(Math.min(500, skipped.analysis))}`,
        onclick: guard(() => page.analyze(page.color())) })];
    }
    return [];
  }

  function ranges(event) {
    const most = Math.max(...event.ranges.map(({ games }) => games));
    return el("div", { className: "depth-ranges", role: "group", ariaLabel: "Filter examples by move" }, ...event.ranges.map((range) => {
      const fill = el("span");
      fill.style.width = `${most ? (100 * range.games) / most : 0}%`;
      const button = el("button", { type: "button", disabled: !range.games },
        el("span", { textContent: `Moves ${range.from}–${range.to}` }), el("span", { className: "depth-track" }, fill),
        el("strong", { textContent: range.games }));
      button.setAttribute("aria-pressed", String(state.range === range.from));
      button.onclick = () => {
        Object.assign(state, { range: state.range === range.from ? null : range.from, shown: PAGE });
        render();
        content.querySelectorAll(".depth-ranges button")[(range.from - 1) / 5].focus({ preventScroll: true });
      };
      return button;
    }));
  }

  function render() {
    const events = new Map(report.events.map((event) => [event.key, event]));
    state.event ??= KEYS.find((key) => events.get(key).events) ?? KEYS.find((key) => events.get(key).games) ?? "costly";
    const event = events.get(state.event), { title, about } = EVENTS[state.event];
    const notes = [about];
    if (report.custom) notes.push(`${plural(report.custom)} from other starting positions ${report.custom === 1 ? "is" : "are"} not included.`);
    const relation = state.event === "slow" ? relationText(report.after.slow, "the long think")
      : state.event === "costly" ? relationText(report.after.costly, "the costly move") : "";
    const list = el("div", { className: "depth-list" });
    content.replaceChildren(controls(),
      el("div", { className: "depth-events", role: "group", ariaLabel: "Opening events" }, ...report.events.map(card)),
      el("section", { className: "depth-detail", ariaLabel: title },
        ...[event.games ? without(event, report.through) : "No games to check for this with these filters.", exclusions(event, report)]
          .filter(Boolean).map(hint),
        ...(report.retrospective && ["ended", "departed"].includes(state.event)
          ? [hint("This compares past games with today’s plan. You may not have known these moves then.")] : []),
        ...(relation ? [hint(relation)] : []), ...nextStep(event),
        ...(event.events ? [ranges(event)] : []), list,
        el("details", { className: "depth-method" }, el("summary", { textContent: "How this is counted" }),
          ...notes.filter(Boolean).map(hint),
          hint("The typical move is the median of games where it happened. Each card has its own sample, so the numbers can’t be added up. These are observations and don’t show that one event caused another."))));
    if (event.events) guard(() => examples(event, list))();
    else listRequest++;
  }

  function openAt(game, ply, positions) {
    back = `[data-game="${game.id}"][data-event=${state.event}]`;
    const key = positions?.[ply];
    if (key) core("markSeen", page.profile(), key).catch(() => {}); // no longer an unseen test
    return page.openGame(game.id, ply);
  }

  function gameRow(game, positions) {
    const chips = KEYS.filter((key) => game.events[key]).sort((a, b) => game.events[a].ply - game.events[b].ply).map((key) => {
      const { ply, spent, loss } = game.events[key];
      const extra = key === "slow" ? ` · ${think(spent)}` : key === "costly" ? ` · −${loss} cp` : "";
      const button = el("button", { type: "button", className: "depth-chip", textContent: `${EVENTS[key].chip} ${numberAt(ply)}${extra}`,
        title: `Open this game before move ${numberAt(ply)}`, onclick: guard(() => openAt(game, ply, positions)) });
      button.dataset.event = key;
      button.dataset.game = game.id;
      button.classList.toggle("current", key === state.event);
      return button;
    });
    return el("div", { className: "depth-game" }, el("span", { className: "hint", textContent: `${formatDate(game.date)} vs ${game.opponent}` }),
      el("div", { className: "depth-chips" }, ...chips));
  }

  function describe(event, route) {
    const move = san(route.played);
    if (state.event === "ended") return `No saved answer here. You played ${move}.`;
    if (state.event === "departed") return `You played ${move}. Your plan was ${event.planned.join(" or ")}.`;
    if (state.event === "slow") return `${think(event.spent)} on ${move}, with ${formatClock(event.before)} on your clock.`;
    return `${move} lost ${event.loss} cp.`;
  }

  async function examples(event, list) {
    const mine = ++listRequest;
    const chosen = event.ranges.filter(({ from }) => state.range === null || state.range === from);
    const groups = chosen.flatMap((range) => range.groups).sort((a, b) => b.count - a.count || (b.games[0].date ?? 0) - (a.games[0].date ?? 0));
    const positions = chosen.reduce((n, range) => n + range.positions, 0);
    const more = el("button", { type: "button" });
    let count = 0;
    async function append(wanted) {
      more.disabled = true;
      while (count < Math.min(wanted, groups.length)) {
        const next = groups.slice(count, count + PAGE);
        const items = next.flatMap(({ games }) => games.map(({ id, events }) =>
          ({ id, ply: events[event.key].ply, plies: KEYS.flatMap((key) => events[key]?.ply ?? []) })));
        const routes = await core("depthRoutes", page.profile(), items);
        if (mine !== listRequest) return;
        for (const group of next) {
          const own = routes.splice(0, group.games.length), route = own[0];
          if (route) more.before(groupCard(event.key, group, route, own));
        }
        count += next.length;
      }
      state.shown = count;
      more.disabled = false;
      more.hidden = count >= groups.length;
      more.textContent = `Show more (${count} of ${groups.length})`;
    }
    more.onclick = guard(() => append(count + PAGE));
    list.replaceChildren(more);
    more.textContent = "Loading examples…";
    await append(state.shown);
    if (mine === listRequest && back) {
      const chip = list.querySelector(back);
      back = null;
      chip?.scrollIntoView({ block: "center" });
      chip?.focus({ preventScroll: true });
    }
    if (mine === listRequest && positions > groups.length) list.append(hint(`The ${groups.length} most frequent of ${positions} positions. Filter by opening or date to see others.`));
  }

  function groupCard(key, group, route, routes) {
    const open = (mode) => guard(() => page.goTo(route.path, route.root, mode));
    const line = el("button", { type: "button", className: "open", textContent: lineText(route.path, 6), title: `${lineText(route.path)}. Show on the board above`, onclick: open() });
    const plan = key === "departed";
    const text = (group.count > 1 ? `Same position in ${group.count} games. Latest: ` : "") + describe(group.games[0].events[key], route);
    return el("article", { className: "depth-card" },
      el("div", { className: "bar" }, el("h3", {}, line), el("span", { className: "spacer" }),
        el("button", { type: "button", className: "depth-prepare", textContent: plan ? "Review plan" : "Prepare →", onclick: open(plan ? "repertoire" : "build") })),
      el("p", { textContent: text }),
      ...group.games.map((game, i) => gameRow(game, routes[i]?.positions)),
      ...(group.count > group.games.length ? [hint(`And ${plural(group.count - group.games.length, "older game")}.`)] : []));
  }

  box.addEventListener("toggle", () => { if (box.open && !report) refresh(); });
  return {
    refresh,
    /** Another board was asked for, so don't scroll down to the last example. */
    stay() { back = null; },
    /** For another profile: forget the numbers and what was selected. */
    reset() {
      request++;
      listRequest++;
      state = initial();
      report = back = null;
      content.replaceChildren();
    },
  };
}

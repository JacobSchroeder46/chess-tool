// Openings → Repertoire health: coverage, recall, depth and execution side by
// side, the positions behind each, and one session on the weakest of them.
import { expandLine } from "../core/studies.js";
import { core } from "./core.js";
import { lineText, plural, san } from "./opening-depth.js";
import { $, el, formatDate, guard, hint } from "./dom.js";

const PAGE = 5;
const KEYS = ["coverage", "recall", "depth", "execution"];
const TITLES = { coverage: "Coverage", recall: "Recall", depth: "Depth", execution: "Execution" };
const STATES = { missed: "Missed last time", due: "Due for review", new: "Not practiced yet" };
const share = (part, whole) => (whole ? `${Math.round((100 * part) / whole)}%` : "–");
const button = (textContent, onclick, className = "") => el("button", { type: "button", className, textContent, onclick: guard(onclick) });

/**
 * page: as for Depth and execution, with practice(first, queue, all saved
 * positions, play-on lines by key), which opens the training board.
 */
export function setupHealth(page) {
  const box = $("health"), content = $("health-content");
  let report = null, gap = null, chosen = null, shown = PAGE, request = 0, listRequest = 0, back = null;

  const routesOf = (items) => core("depthRoutes", page.profile(), items.map(({ game, ply }) => ({ id: game.id, ply, plies: [ply] })));

  /** Also read while folded: the most frequent missing reply is a suggestion under the board. */
  async function refresh() {
    const mine = ++request;
    if (box.open && !report) content.replaceChildren(hint("Checking your repertoire…"));
    try {
      const found = await core("repertoireHealth", page.profile(), page.filters(), page.color());
      const top = found.coverage?.examples[0];
      const [route] = top?.count > 1 ? await routesOf([top]) : [];
      if (mine !== request) return;
      report = found;
      gap = route ? { root: route.root, path: route.path, key: route.positions[top.ply], count: top.count } : null;
      if (box.open) render();
    } catch (error) {
      if (mine !== request) return;
      report = gap = null;
      content.replaceChildren(hint(error.message), button("Try again", refresh));
    }
  }

  const figures = {
    coverage: ({ answered, replies }) => [share(answered, replies), replies ? `${answered} of ${replies} ${replies === 1 ? "reply" : "replies"}` : "No replies met yet"],
    recall: ({ recalled, practiced, fresh }) => [share(recalled, practiced), practiced ? `${recalled} of ${practiced} remembered` : `${fresh} to learn`],
    depth: ({ median, ended, games }) => [median === null ? "–" : `Move ${median}`, games ? `ran out in ${ended} of ${plural(games)}` : "No games to check"],
    execution: ({ clean, games }) => [share(clean, games), games ? `held up in ${clean} of ${plural(games)}` : "No games to check"],
  };

  function tile(key) {
    const [value, note] = figures[key](report[key]);
    const item = el("button", { type: "button", className: "depth-event" }, el("span", { textContent: TITLES[key] }),
      el("strong", { textContent: value }), el("small", { textContent: note }));
    item.dataset.health = key;
    item.setAttribute("aria-pressed", String(key === chosen));
    item.onclick = () => {
      if (key === chosen) return;
      chosen = key;
      shown = PAGE;
      render();
      content.querySelector(`[data-health=${key}]`).focus({ preventScroll: true });
    };
    return item;
  }

  const about = {
    coverage: ({ missing, replies }) => [
      !replies ? "None of these games reached a point where you have prepared replies."
        : missing ? "Replies you met without a saved answer, where you have prepared for others. Most frequent first."
          : "Every reply you met at these points has a saved answer."],
    recall: ({ due, fresh, next, examples }) => [
      examples.length ? [due && `${due} to review`, fresh && `${fresh} not practiced yet`].filter(Boolean).join(", ") + ". Reviews first, then the ones your games reach most."
        : `Nothing is due.${Number.isFinite(next) ? ` Next review ${new Date(next).toLocaleDateString()}.` : ""}`],
    depth: ({ ended, atGap, examples }) => [
      !ended ? "Your saved moves lasted through these games, or the games left them first."
        : examples.length ? "Where your lines end in games. Extend the ones you reach most." : "These games ran out of preparation only at missing replies.",
      atGap ? `${plural(atGap, "game")} of ${ended} ran out at a missing reply, listed under Coverage.` : ""],
    execution: ({ games, waiting, reached, outside, examples }) => [
      examples.length ? "Costly moves within three moves of your preparation ending." : games ? "No costly moves within three moves of your preparation ending." : "No analyzed game ran out of preparation yet.",
      reached ? `You followed the plan you had at the time in ${reached - outside} of ${plural(reached)}.` : "",
      waiting ? `Left out: ${plural(waiting)} waiting for analysis.` : ""],
  };

  const open = (route, mode) => page.goTo(route.path, route.root, mode);
  function card(title, route, text, actions, extra) {
    return el("article", { className: "depth-card" },
      el("div", { className: "bar" }, el("h3", {}, el("button", { type: "button", className: "open", textContent: title,
        title: `${lineText(route.path)}. Show on the board above`, onclick: guard(() => open(route)) })), el("span", { className: "spacer" }), ...actions),
      el("p", { textContent: text }), ...(extra ? [extra] : []));
  }
  const gameLink = ({ game, ply, move }, key) => {
    const link = button(`Open at move ${move}`, () => {
      back = `[data-game="${game.id}"]`;
      if (key) core("markSeen", page.profile(), key).catch(() => {}); // no longer an unseen test
      return page.openGame(game.id, ply);
    }, "depth-chip");
    link.dataset.game = game.id;
    return el("div", { className: "depth-game" }, el("span", { className: "hint", textContent: `${formatDate(game.date)} vs ${game.opponent}` }), link);
  };

  /** The card of one example. Recall has saved routes, the others come from a game. */
  function example(key, item, route) {
    const times = item.count > 1 ? `In ${plural(item.count)}. ` : "";
    const last = route.path.slice(0, item.ply), played = route.played && san(route.played);
    if (key === "recall") {
      return card(lineText(route.path, 6), route, STATES[item.state] + (item.met ? ` · reached in ${plural(item.met)}` : ""),
        [button("Train", () => practice([item.key]), "depth-prepare")]);
    }
    const title = lineText(last, 6), link = gameLink(item, route.positions[item.ply]);
    if (key === "coverage") return card(title, route, `${times || "In 1 game. "}No saved answer. ${item.count > 1 ? "Last time you" : "You"} played ${played}.`, [button("Prepare →", () => open(route, "build"), "depth-prepare")], link);
    if (key === "depth") return card(title, route, `${times || "In 1 game. "}Your line ends here. ${item.count > 1 ? "Last time you" : "You"} played ${played}.`, [button("Extend →", () => open(route, "build"), "depth-prepare")], link);
    const late = (item.ply - item.from) / 2;
    return card(title, route, `${times}${played} lost ${item.loss} cp, ${late ? `${plural(late, "move")} after` : "on the first move after"} your preparation ended.`,
      [item.key ? button("Practice", () => practice([], [{ key: item.key, from: item.from, id: item.game.id }]), "depth-prepare")
        : button("Prepare →", () => open(route, "build"), "depth-prepare")], link);
  }

  async function practice(keys, lines = []) {
    const profile = page.profile();
    const [rows, routes] = await Promise.all([core("repertoire", profile, page.color()),
      lines.length ? core("depthRoutes", profile, lines.map(({ id, from }) => ({ id, ply: from, plies: [] }))) : []]);
    const known = new Map(rows.map((row) => [row.key, row])), focus = new Map();
    lines.forEach(({ key }, i) => {
      const [own, reply] = routes[i]?.path.slice(-2) ?? [];
      if (reply) focus.set(key, { own: own.uci, reply: reply.uci });
    });
    const queue = [...new Set([...keys, ...focus.keys()])].map((key) => known.get(key)).filter(Boolean);
    if (!queue.length) return refresh(); // removed since the report
    page.practice(queue[0], queue, rows, focus);
  }

  function focusBar() {
    const { recall, playOn } = report.focus, keys = new Set([...recall, ...playOn.map(({ key }) => key)]);
    if (!keys.size) return [];
    return [el("div", { className: "health-focus" },
      button(`Practice weakest (${keys.size})`, () => practice(recall, playOn), "primary"), hint("Recall each position." + (playOn.length
        ? ` ${playOn.length === 1 ? "One continues" : `${playOn.length} continue`} against Stockfish, where your games went wrong.` : "")))];
  }

  function doubts() {
    if (!report.doubtful.length) return [];
    const list = el("div", { className: "depth-list" });
    const section = el("details", { className: "health-doubts" }, el("summary", { textContent: `Saved moves to check (${report.doubtful.length})` }),
      hint("These saved moves lost at least 100 cp or 10 percentage points in most of your analyzed games. Check them before training them further."), list);
    section.addEventListener("toggle", guard(async () => {
      if (!section.open || list.childElementCount) return;
      const items = report.doubtful.slice(0, 20), routes = await routesOf(items);
      list.replaceChildren(...items.flatMap((item, i) => (routes[i] ? [card(lineText(routes[i].path, 6), routes[i],
        `${san(routes[i].played)} was costly in ${item.count} of ${plural(item.graded, "analyzed game")}. Last time it lost ${item.loss} cp.`,
        [button("Review plan", () => open(routes[i], "repertoire"), "depth-prepare")], gameLink(item, routes[i].positions[item.ply]))] : [])));
    }));
    return [section];
  }

  function render() {
    listRequest++;
    if (!report.plans) {
      content.replaceChildren(hint("Save your opening choices to see how well they hold up."), button("Build repertoire", () => page.goTo([], undefined, "build")));
      return;
    }
    chosen ??= report.recall.examples.length ? "recall" : report.coverage.missing ? "coverage" : report.execution.examples.length ? "execution" : "depth";
    const list = el("div", { className: "depth-list" }), part = report[chosen];
    content.replaceChildren(...focusBar(),
      el("div", { className: "depth-events", role: "group", ariaLabel: "Repertoire health" }, ...KEYS.map(tile)),
      el("section", { className: "depth-detail", ariaLabel: TITLES[chosen] }, ...about[chosen](part).filter(Boolean).map(hint),
        ...(chosen === "execution" && part.waiting ? [button("Analyze games", () => page.analyze(page.color()))] : []), list),
      ...doubts(),
      el("details", { className: "depth-method" }, el("summary", { textContent: "How this is counted" }),
        hint("Your first ten moves in matching games, compared with today’s plan. You may not have known these moves then."),
        hint("Coverage counts replies only where you have prepared at least one, so the end of a line is not a gap. Recall uses your last try at each position and ignores the filters. Depth is the median move where saved answers run out. Execution is the share of analyzed games without a loss of 100 cp or 10 percentage points in your next three moves, including games that ended sooner."),
        hint("The four have different samples, so they are not added into one score.")));
    guard(() => examples(chosen, part.examples, list))();
  }

  async function examples(key, items, list) {
    const mine = listRequest, more = el("button", { type: "button", hidden: true });
    let count = 0;
    async function append(wanted) {
      more.disabled = true;
      while (count < Math.min(wanted, items.length)) {
        const next = items.slice(count, count + PAGE);
        const routes = key === "recall" ? next.map(({ root, path }) => ({ root, path: expandLine(root, path, false) })) : await routesOf(next);
        if (mine !== listRequest) return;
        next.forEach((item, i) => { if (routes[i]) more.before(example(key, item, routes[i])); });
        count += next.length;
      }
      shown = Math.max(PAGE, count);
      more.disabled = false;
      more.hidden = count >= items.length;
      more.textContent = `Show more (${count} of ${items.length})`;
    }
    more.onclick = guard(() => append(count + PAGE));
    list.replaceChildren(more);
    await append(shown);
    if (mine !== listRequest || !back) return;
    const link = list.querySelector(back);
    back = null;
    link?.scrollIntoView({ block: "center" });
    link?.focus({ preventScroll: true });
  }

  box.addEventListener("toggle", () => { if (!box.open) return; if (report) render(); else refresh(); });
  return {
    refresh,
    /** The most frequent reply without an answer, for the suggestion under the board. */
    gap: () => gap,
    /** Another board was asked for, so don't scroll down to the last example. */
    stay() { back = null; },
    /** Games or filters may have changed, so the old suggestion no longer stands. */
    clear() { gap = null; },
    reset() {
      request++;
      listRequest++;
      report = gap = chosen = back = null;
      shown = PAGE;
      content.replaceChildren();
    },
  };
}

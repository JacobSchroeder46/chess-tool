import { $, el, guard, hint, showError } from "./dom.js";
import { core } from "./core.js";

const sources = { games: "Game decisions", practice: "Puzzle practice", tests: "Delayed tests", recall: "Opening recall" };
const ratio = (s) => s.n ? s.hits + "/" + s.n : "—";
const date = (time) => new Date(time).toLocaleDateString("en-CA");
const range = (period) => date(period.start) + " – " + date(period.end);
const method = "Each score uses the first decision per board in that category and period. Game decisions count good moves when Stockfish suggested a tactic, excluding previously practiced puzzle boards. After practice counts the subset played after training that theme. Good alternatives count.";
const thresholds = "Trends need five boards in each period. A rise or fall of 15 percentage points is flagged. Below 70% suggests more practice, and 85% or higher suggests maintenance. These are coaching guidelines. Game mix and search depth can change the results.";
const title = (s) => s.theme + " · " + sources[s.source];
const delta = (s) => s.change == null ? "" : " · " + (s.change > 0 ? "+" : "") + s.change + " pp";
const rows = (data) => [
  ["Training days", data.active + "/" + data.activity.length],
  ["Games analyzed", data.games ? data.analyzed + "/" + data.games : "—"],
  ["Saved reviews", String(data.reviews)],
  ...Object.entries(sources).map(([key, label]) => [label, ratio(data.scores[key])]),
  ["After practice", ratio(data.later)],
];

function focus(report) {
  const skill = report.skills.find((s) => s.current.n);
  const { games, analyzed } = report.current;
  if (!skill) {
    if (games > analyzed) return ["Analyze your games", "Use Analyze games to check the positions that have no saved analysis yet."];
    return ["Build a baseline", "Try today’s training. First attempts at puzzles, delayed tests and opening recall will appear here."];
  }
  const { current, previous, advice, theme } = skill;
  const verb = advice === "Small sample" ? "Explore" : advice === "Repeated difficulty" ? "Practice" : advice;
  const sample = advice === "Small sample" ? "Small sample. " : "";
  const score = `${sources[skill.source]} · ${ratio(current)}${previous.n ? " vs " + ratio(previous) : ""}${delta(skill)}`;
  const next = advice === "Maintain" ? "Keep this in your normal review rotation."
    : advice === "Improving" ? "Check whether this holds on new boards."
      : advice === "Repeated difficulty" ? "Below 70% in both periods." : "";
  return [verb + " · " + theme, score, sample + [next, skill.tip].filter(Boolean).join(" ")];
}

function description(item) {
  const loss = item.loss == null ? "" : ` · ${item.loss} cp loss`;
  const game = item.gameId ? ` · vs ${item.opponent} · move ${Math.floor(item.ply / 2) + 1}` : "";
  return date(item.at) + " · " + (item.good ? "Good" : "Miss") + loss + game;
}

// Only make links to the public game providers. Keep imported player names
// and other PGN text literal when the Markdown is rendered.
function gameLink(item) {
  if (!item.url) return "";
  try {
    const u = new URL(item.url);
    if (u.protocol !== "https:" || !["www.chess.com", "chess.com", "lichess.org"].includes(u.hostname)
        || !/^\/[\w/-]+$/.test(u.pathname)) return "";
    return ` [Game](${u.origin}${u.pathname})`;
  } catch { return ""; }
}
const safe = (value) => value.replace(/[\r\n]/g, " ").replace(/[\\`*_{}[\]()<>#+|!~&]/g, "\\$&");
export function coachingMarkdown(report) {
  const { current, previous, tasks, skills } = report;
  const prior = rows(previous);
  const lines = [
    "# Chess coaching report", "", range(current) + " compared with " + range(previous), "",
    ...focus(report).map(safe), "", "| Measure | Selected | Prior |", "|---|---:|---:|",
    ...rows(current).map(([name, value], i) => `| ${name} | ${value} | ${prior[i][1]} |`), "",
    "## Training activity", "", "Distinct boards per local day", "",
    ...current.activity.map((d) => `- ${date(d.start)} · ${d.count}`),
  ];
  if (tasks.length) {
    lines.push("", "## Positions to replay", "");
    for (const item of tasks) lines.push("- " + safe(item.theme + " · " + description(item)) + gameLink(item),
      "  - FEN `" + item.key + " 0 1`");
  }
  for (const s of skills) {
    lines.push("", "## " + safe(title(s)), "", s.advice + " · " + ratio(s.current) + " vs " + ratio(s.previous) + delta(s), "", s.tip, "");
    for (const group of [s.recent, s.older]) {
      for (const item of group) lines.push("- " + safe(description(item)) + gameLink(item));
    }
  }
  return [...lines, "", "## Reading the report", "", method, "", thresholds, ""].join("\n");
}

export function setupWeekly({ profile, saveFile, replay, openGame }) {
  const details = $("weekly"), body = $("weekly-body"), days = $("weekly-days");
  let offset = 0, request = 0, report;
  const button = (textContent, action, className = "") => el("button", { type: "button", textContent, className, onclick: guard(action) });

  function evidence(skill, key) {
    const heading = el("summary", {}, document.createTextNode(title(skill)),
      el("span", { textContent: `${skill.advice} · ${ratio(skill.current)} vs ${ratio(skill.previous)}${delta(skill)}` }));
    const list = el("div", { className: "week-events" });
    const block = el("details", {}, heading, hint(skill.tip), list);
    block.ontoggle = () => {
      if (!block.open || list.childElementCount) return;
      for (const [label, events] of [["Selected", skill.recent], ["Prior", skill.older]]) {
        if (!events.length) continue;
        list.append(el("strong", { textContent: label }));
        for (const item of events) {
          const text = description(item);
          if (item.gameId) list.append(button(text, async () => {
            if (profile() !== key) return;
            await core("markSeen", key, item.key);
            if (profile() === key) return openGame(item.gameId, item.ply);
          }));
          else if (item.source === "recall") list.append(button(text + " · Rehearse", () => replay([item])));
          else list.append(hint(text));
        }
      }
    };
    return block;
  }

  function render(key) {
    const { current, previous, skills, tasks } = report;
    const chart = el("div", { className: "week-activity" });
    const max = Math.max(1, ...current.activity.map((d) => d.count));
    for (const d of current.activity) {
      const name = new Date(d.start).toLocaleDateString(undefined, { weekday: "short" });
      const bar = el("i", { className: d.count ? "" : "empty" });
      bar.style.height = Math.max(3, Math.round(d.count / max * 32)) + "px";
      const item = el("span", { title: date(d.start) + " · " + d.count + " positions" }, bar);
      item.setAttribute("aria-label", item.title);
      if (current.activity.length === 7) {
        item.prepend(String(d.count));
        item.append(name);
      }
      chart.append(item);
    }
    const [heading, ...lines] = focus(report);
    const card = el("div", { className: "week-focus" }, el("strong", { textContent: heading }),
      ...lines.map((textContent) => el("p", { textContent })));
    if (tasks.length) card.append(button("Replay " + tasks.length + (tasks.length === 1 ? " miss" : " misses"),
      () => replay(tasks), "primary"));
    const grid = el("div", { className: "week-grid" });
    const prior = rows(previous);
    const values = rows(current).map(([label, value], i) => [label, value, prior[i][1]]);
    for (const [i, row] of [["Measure", "Selected", "Prior"], ...values].entries()) {
      for (const textContent of row) grid.append(el(i ? "span" : "strong", { textContent }));
    }
    body.replaceChildren(el("strong", { textContent: range(current) + (offset ? "" : " · Today so far") }),
      hint("Prior · " + range(previous)),
      card, hint("Distinct positions trained per day"), chart, grid,
      ...skills.map((s) => evidence(s, key)),
      el("details", {}, el("summary", { textContent: "How to read these scores" }), hint(method), hint(thresholds),
        hint("This report covers the whole profile. Save report downloads a Markdown file with game links and replay positions.")));
    $("weekly-save").disabled = false;
  }

  async function load() {
    const key = profile(), mine = ++request;
    $("weekly-forward").disabled = !offset;
    $("weekly-back").disabled = offset >= 520;
    $("weekly-save").disabled = true;
    const openSections = () => new Set([...body.querySelectorAll("details[open]")].map((d) => d.querySelector("summary").textContent));
    const replacing = !report || report.current.activity.length !== Number(days.value);
    const previous = replacing ? openSections() : null;
    if (replacing) body.replaceChildren(hint("Reviewing games and practice…"));
    const result = await core("weeklyReport", key, Number(days.value), offset);
    if (mine !== request || profile() !== key) return;
    // A player can open a section while the report refreshes after a replay.
    const expanded = previous ?? openSections();
    report = result;
    render(key);
    for (const d of body.querySelectorAll("details")) {
      if (expanded.has(d.querySelector("summary").textContent)) d.open = true;
    }
  }
  const refresh = () => { if (details.open) load().catch(showError); };
  details.ontoggle = refresh;
  days.onchange = () => { offset = 0; refresh(); };
  $("weekly-back").onclick = () => { offset++; refresh(); };
  $("weekly-forward").onclick = () => { offset--; refresh(); };
  $("weekly-save").onclick = guard(() => saveFile(new Blob([coachingMarkdown(report)], { type: "text/markdown" }),
    "chess-report-" + date(report.current.end) + "-" + days.value + "d.md"));
  return {
    refresh,
    reset() {
      request++;
      offset = 0;
      days.value = "7";
      details.open = false;
      report = null;
      body.replaceChildren();
    },
  };
}

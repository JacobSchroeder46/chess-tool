// The Trends tab: sessions, tilt, time of day and opponents.

import { $, SITES, cells, el, focus, formatDate, heading, hint, percent, resultBar, resultLegend, table, tiles } from "./dom.js";
import { renderHeatmap, renderSessionDepth } from "./habits.js";

const OPPONENT_LISTS = {
  most_played: "Most played", nemeses: "Worst results", took_rating: "Took the most rating", gave_rating: "Gave the most rating",
};
let opponentList = "most_played";

/** showOpponent({opponent, source}) lists the games against an opponent. */
export function renderTrends(data, showOpponent, { habits = null, profileKey = "", openGame = null, openOpenings = null } = {}) {
  const { overall, sessions, opponents } = data;
  const resultTable = (title, rows) => table([title, "Games", "Win / draw / loss %", "Score"],
    rows.map((r) => el("tr", {}, ...cells(r.label, r.games, r.games ? resultBar(r) : "–", percent(r.score)))));

  const parts = [];
  if (overall.games) {
    parts.push(tiles({
      "Live games": overall.games.toLocaleString(), Score: percent(overall.score), Sessions: sessions.count.toLocaleString(),
      "Games per session": sessions.average_games, Longest: sessions.longest,
    }));
    if (!data.judged_by_score) parts.push(hint("You're filtering by result, so the percentages below say nothing about how well you play."));
    if (data.daily_games) parts.push(hint(`${data.daily_games.toLocaleString()} daily games are left out here: they don't belong to a session or an hour.`));
    parts.push(resultLegend(),
      heading("Tilt and fatigue"), ...data.notes.map(focus),
      resultTable("Losses in a row before the game", data.tilt), resultTable("Point in the session", data.fatigue),
      hint("Sessions and losing streaks include all your live games. Your filters choose which of them are counted."));
    if (habits) parts.push(renderSessionDepth(habits, profileKey));
    parts.push(heading("When you play"));
    if (habits && openGame) {
      parts.push(renderHeatmap(habits, openGame),
        el("details", { className: "habits-details" },
          el("summary", { textContent: "Detailed time-of-day and weekday tables" }),
          resultTable("Time of day", data.hours), resultTable("Day", data.days)));
    } else {
      parts.push(resultTable("Time of day", data.hours), resultTable("Day", data.days));
    }
    parts.push(hint("By the start of each game, in your local time."));
  } else {
    parts.push(hint("No live games match these filters."));
  }

  if (openOpenings) {
    parts.push(heading("Openings"), hint("See how playable your positions are after moves 5, 10 and 15, by opening and over time."),
      el("button", { type: "button", id: "trends-openings", textContent: "Opening positions over time →", onclick: openOpenings }));
  }
  parts.push(heading("Opponents"));
  if (!opponents.most_played.length) {
    parts.push(hint("No opponents match these filters."));
  } else {
    const select = el("select", {}, ...Object.entries(OPPONENT_LISTS).map(([value, textContent]) => el("option", { value, textContent })));
    select.value = opponentList;
    const list = el("div");
    const showList = () => list.replaceChildren(...opponentTable(opponents[opponentList], data, showOpponent));
    select.addEventListener("change", () => { opponentList = select.value; showList(); });
    showList();
    parts.push(el("label", { className: "inline" }, "Show ", select), list);
  }
  $("trends-content").replaceChildren(...parts);
}

function opponentTable(list, { min_opponent_games: minGames, new_rating_games: newGames }, showOpponent) {
  const about = opponentList === "nemeses" ? `Opponents you score less than half against, with ${minGames} or more games.`
    : `Your rating: what you gained or lost in these games. The first ${newGames} games of each rating don't count, as a new rating jumps around.`;
  if (!list.length) return [hint(`None. ${about}`)];
  return [table(["Opponent", "Games", "Win / draw / loss %", "Your rating", "Last played"], list.map((o) => {
    const open = el("button", { className: "open", textContent: o.name, title: "Show these games" });
    open.addEventListener("click", () => showOpponent({ opponent: o.name, source: o.source }));
    const change = o.rating_change === null ? "–" : o.rating_change > 0 ? `+${o.rating_change}` : String(o.rating_change).replace("-", "−");
    return el("tr", {}, ...cells(el("div", {}, open, el("div", { className: "hint", textContent: SITES[o.source] })),
      o.games, resultBar(o), change, formatDate(o.last_played)));
  })), hint(about)];
}

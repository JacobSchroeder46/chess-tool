"use strict";
// The Trends tab: sessions, tilt, time of day and opponents. Uses the table
// helpers in coaching.js.

const OPPONENT_LISTS = {
  most_played: "Most played", nemeses: "Worst results", took_rating: "Took the most rating", gave_rating: "Gave the most rating",
};
let opponentList = "most_played";

let trendsRequest = 0;
async function loadTrends() {
  const mine = ++trendsRequest;
  const params = filterParams();
  if ($("session-gap").checkValidity() && $("session-gap").value) params.set("session_gap", $("session-gap").value);
  const data = await api(profileUrl(`trends?${params}`));
  if (mine === trendsRequest) renderTrends(data);
}
views.trends = loadTrends;

function renderTrends(data) {
  const { overall, sessions, opponents } = data;
  const heading = (text) => el("h2", { textContent: text });
  const hint = (text) => el("p", { className: "hint", textContent: text });
  const tile = (label, value) => el("div", { className: "tile" }, el("span", { textContent: label }), el("strong", { textContent: value }));
  const resultTable = (title, rows) => table([title, "Games", "Win / draw / loss %", "Score"],
    rows.map((r) => el("tr", {}, ...cells(r.label, r.games, r.games ? resultBar(r) : "–", whole(r.score)))));

  const parts = [];
  if (overall.games) {
    parts.push(el("div", { className: "tiles" },
      tile("Live games", overall.games.toLocaleString()), tile("Score", whole(overall.score)),
      tile("Sessions", sessions.count.toLocaleString()), tile("Games per session", sessions.average_games),
      tile("Longest", sessions.longest)));
    if (!data.judged_by_score) parts.push(hint("You're filtering by result, so the percentages below say nothing about how well you play."));
    if (data.daily_games) parts.push(hint(`${data.daily_games.toLocaleString()} daily games are left out here: they don't belong to a session or an hour.`));
    parts.push(el("p", { className: "legend hint" }, ...["win", "draw", "loss"].flatMap((key) =>
      [el("span", { className: `swatch ${key}` }), `${capital(key)} `])));

    parts.push(heading("Tilt and fatigue"));
    for (const note of data.notes) parts.push(el("p", { className: "focus", textContent: note }));
    parts.push(resultTable("Losses in a row before the game", data.tilt), resultTable("Point in the session", data.fatigue),
      hint("Sessions and losing streaks include all your live games. Your filters choose which of them are counted."));

    parts.push(heading("When you play"), resultTable("Time of day", data.hours), resultTable("Day", data.days),
      hint("By the start of each game, in your local time."));
  } else {
    parts.push(hint("No live games match these filters."));
  }

  parts.push(heading("Opponents"));
  if (!opponents.most_played.length) {
    parts.push(hint("No opponents match these filters."));
  } else {
    const select = el("select", {}, ...Object.entries(OPPONENT_LISTS).map(([value, textContent]) => el("option", { value, textContent })));
    select.value = opponentList;
    const list = el("div");
    const showList = () => list.replaceChildren(...opponentRows(opponents[opponentList], data));
    select.addEventListener("change", () => { opponentList = select.value; showList(); });
    showList();
    parts.push(el("label", { className: "inline" }, "Show ", select), list);
  }
  $("trends-content").replaceChildren(...parts);
}

function opponentRows(list, { min_opponent_games: minGames, new_rating_games: newGames }) {
  const note = {
    nemeses: `Opponents you score less than half against, with ${minGames} or more games.`,
    most_played: "", took_rating: "", gave_rating: "",
  }[opponentList] 
    || `Your rating: what you gained or lost in these games. The first ${newGames} games of each rating don't count, as a new rating jumps around.`;
  const hint = el("p", { className: "hint", textContent: list.length ? note : `None. ${note}` });
  if (!list.length) return [hint];
  return [table(["Opponent", "Games", "Win / draw / loss %", "Your rating", "Last played"], list.map((o) => {
    const open = el("button", { className: "open", textContent: o.name, title: "Show these games" });
    open.addEventListener("click", guard(async () => {
      setFilters({ ...Object.fromEntries(filterParams()), opponent: o.name, source: o.source });
      showSaved(saved);
      showView("games");
      await loadView();
    }));
    const change = o.rating_change === null ? "–" : o.rating_change > 0 ? `+${o.rating_change}` : String(o.rating_change).replace("-", "−");
    return el("tr", {}, ...cells(el("div", {}, open, el("div", { className: "hint", textContent: SITES[o.source] })),
      o.games, resultBar(o), change, formatDate(o.last_played)));
  })), hint];
}

const storedGap = Number(localStorage.getItem("session-gap"));
if (storedGap) $("session-gap").value = storedGap;
$("session-gap").addEventListener("change", guard(async () => {
  if (!$("session-gap").reportValidity() || !$("session-gap").value) return;
  localStorage.setItem("session-gap", $("session-gap").value);
  await loadTrends();
}));

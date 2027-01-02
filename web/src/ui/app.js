// The page: list, filters, board and playback. Ported from static/app.js of the
// Python version; core() takes the place of its requests to the server.

import { SOURCE_REPO_URL } from "../config.js";
import { covers, setupBack } from "./back.js";
import { drawBoard, enableDragging } from "./board.js";
import { closeExplore, offerExplore } from "./explore.js";
import { core, started } from "./core.js";
import { $, SITES, capital, el, formatClock, formatDate, guard, showError } from "./dom.js";
import { drawGraph, moveCursor, setUpGraph } from "./graph.js";
import { setupClockDrill } from "./clock.js";
import { setupEndgameDrill } from "./endgames.js";
import { setupInstall } from "./install.js";
import { setupDue, showDue } from "./due.js";
import { bookmark, readLink } from "../core/links.js";
import { renderInsights } from "./insights.js";
import { renderLive, setupLive, stopLive } from "./live.js";
import { addHabit, describeHabit, renderMoments } from "./moments.js";
import { initStudy, study } from "./study.js";
import { setupDaily } from "./daily.js";
import { typedMove } from "../core/legal.js";
import { drillDecision, exploreFrom, loadOpenings, openingsKey, openReport, resetOpenings, setUpOpenings, stopExplorer } from "./openings.js";
import { offerSave, setupPlanSaver } from "./save-plan.js";
import { createBook } from "./book.js";
import { endPractice, playMove, practice, setUpPractice, showSetup } from "./practice.js";
import { assistPuzzle, guessMove, loadCoverage, loadPuzzles, resetPuzzles, setUpPuzzles } from "./puzzles.js";
import { backupDue } from "../core/reminder.js";
import { neighbor, shortcutFor } from "./shortcuts.js";
import { renderTrends } from "./trends.js";

const PAGE_SIZE = 50;
const LOW_CLOCK = 60;

let profiles = [];
let profile = null;        // key of the selected profile: its username in lower case
let offset = 0;
let game = null;           // the open game, as sent by the core worker, or a puzzle in the same shape
let ply = 0;               // position shown: 0 is the start
let flipped = false;
let line = null;           // moves tried on the board: [{san, fen, from, to}]
let future = [];           // the rest of a variation after stepping back
let legal = [];            // legal moves in the position shown
let picked = null;         // square picked up
let arrow = null;          // a move to point out: {from, to}
let beforePractice = null; // what was on the board: {line, flipped}
let playTimer = null;      // the timer for the next move; null when paused
let shownAt = 0;           // when the current position came up during playback
let facets = {};           // counts and filter values
let annotationsDirty = false;

// --- Helpers ---------------------------------------------------------------

// Offer a file made in the browser as a download.
function saveFile(blob, name) {
  const link = el("a", { href: URL.createObjectURL(blob), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

/** Games to analyze at once: half the processor at most, and less on a phone, which gets hot. */
const cores = navigator.hardwareConcurrency || 2, phone = /Mobi|Android|iPhone|iPad/.test(navigator.userAgent) || navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent);
const usual = Math.max(1, Math.min(Math.floor(cores / 2), phone ? 2 : 4));
const today = () => new Date().toLocaleDateString("en-CA");
const profileName = () => profiles.find((p) => p.key === profile).username;

function formatTimeControl(value) {
  const daily = /^1\/(\d+)$/.exec(value);
  if (daily) return `${daily[1] / 86400}d/move`;
  const live = /^(\d+)(?:\+(\d+))?$/.exec(value);
  if (!live) return value;
  const base = live[1] >= 60 ? `${+(live[1] / 60).toFixed(1)}` : `${live[1]}s`;
  return live[2] ? `${base}+${live[2]}` : `${base} min`.replace("s min", "s");
}

// In daily games [%clk] is the time spent on a move; in live games, the time left.
const isLow = (seconds) => game.time_class !== "daily" && seconds <= LOW_CLOCK;

// --- Profiles --------------------------------------------------------------

function togglePanel(button, form, show) {
  form.hidden = !show;
  button.setAttribute("aria-expanded", String(show));
  if (show) form.querySelector("input").focus();
}

async function loadProfiles(select) {
  profiles = await core("profiles");
  const known = (key) => profiles.some((p) => p.key === key);
  const wanted = [select, localStorage.getItem("profile"), profiles[0]?.key].find((key) => key && known(key));
  $("profile").replaceChildren(...profiles.map((p) => el("option", { value: p.key, textContent: p.username })));
  for (const id of ["profile-picker", "sync", "show-import", "show-backup", "show-new", "show-menu", "main"]) $(id).hidden = !wanted;
  $("new-form").classList.toggle("first", !wanted);
  if (!wanted) return togglePanel($("show-new"), $("new-form"), true);
  $("profile").value = wanted;
  await openProfile(wanted);
}

async function openProfile(key) {
  closeExplore();
  profile = key;
  localStorage.setItem("profile", key);
  const { username, lichess_username: lichess } = profiles.find((p) => p.key === key);
  for (const id of ["lichess-form", "pgn-form", "backup-form"]) $(id).reset();
  $("lichess-form").elements.username.value = lichess;
  $("pgn-form").elements.username.value = username;
  $("backup-result").textContent = "";
  if (!$("backup-form").hidden) refreshSummary().catch(showError);
  closeGame();
  clockDrill.close();
  endgameDrill.close();
  selectedClockControl = null;
  setFilters({});
  showSaved([]);
  resetOpenings();
  resetPuzzles();
  renderSync(null);
  await Promise.all([loadFacets(), loadSavedFilters(), loadView()]);
  offerAnalysis(0);
  showDue(0);
  pollSync(key).then(openShared).then(autoSync).catch(console.error);
  setTimeout(() => countDue().catch(console.error), 1500); // after everything on the screen
  pollBatch(key);
  remindBackup(key).catch(console.error);
}

// --- Sync ------------------------------------------------------------------

function renderSync(job, quiet = false) {
  const busy = job && (job.state === "running" || job.state === "indexing");
  for (const button of [$("sync"), ...$("import-panel").querySelectorAll("button"), ...$("start-card").querySelectorAll("button")]) button.disabled = Boolean(busy);
  const status = $("sync-state");
  status.dataset.state = job ? job.state : "";
  if (!job || job.state === "idle") {
    status.textContent = "";
    $("sync-panel").hidden = true;
    return;
  }
  const found = job.index ? `: ${job.index.new} new, ${job.index.changed} changed` : "";
  status.textContent = {
    running: job.source === "PGN file" ? "Reading the PGN file…" : `Syncing with ${job.source}…`,
    indexing: "Indexing positions…",
    done: `${job.source}: complete${found}`,
    incomplete: `${job.source}: INCOMPLETE${found}. Some games are missing; sync again to continue.`,
    failed: `${job.source}: failed. ${job.error || "See the log."}`,
  }[job.state];
  if (quiet) { // nobody asked for this one, so it only says what is useful
    const added = job.index?.new ?? 0;
    status.dataset.state = added ? "done" : "";
    status.textContent = busy ? "Checking for new games…" : job.state !== "done" && !added ? "Couldn’t check for new games."
      : added ? `${added} new ${added === 1 ? "game" : "games"}` : "";
    return;
  }
  const log = $("sync-log");
  const atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 20;
  log.textContent = job.lines.join("\n");
  if (atEnd) log.scrollTop = log.scrollHeight;
  $("sync-panel").hidden = false;
  $("sync-panel").open = job.state !== "done";  // keep the log in view unless all went well
}

let syncPoll = 0;
async function pollSync(key, refresh = false, quiet = false) {
  const mine = ++syncPoll;  // a newer poll replaces this one
  while (mine === syncPoll && key === profile) {
    let job;
    try {
      job = await core("syncStatus", key);
    } catch (error) {
      if (mine === syncPoll) { showError(error); $("sync").disabled = false; }
      return;
    }
    if (mine !== syncPoll) return;
    renderSync(job, quiet);
    if (job.state !== "running" && job.state !== "indexing") {
      // Leave an open report alone: it is up to date the next time it is opened.
      if (quiet) { if (job.index?.new || job.index?.changed) await Promise.all([loadFacets(), loadGames()]).catch(showError); }
      else if (refresh) await Promise.all([loadFacets(), loadView()]).catch(showError);
      if ((refresh || quiet) && mine === syncPoll) offerAnalysis(job.index?.new ?? 0);
      return job;
    }
    refresh = true;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

async function startSync(method, ...args) {
  const key = profile;
  renderSync(await core(method, key, ...args));
  // Very short syncs may be over before the first poll, so always refresh.
  return pollSync(key, true);
}

// --- Links to games --------------------------------------------------------

/** Open the game a text links to, after getting it if it isn't here yet. */
async function openLink(text) {
  const key = profile, link = readLink(text);
  if (!link) throw new Error("That isn’t a link to a game on Chess.com or Lichess.");
  const find = () => core("findGame", key, link);
  if ($("sync").disabled) await pollSync(key, true); // another import may be bringing it
  let id = await find();
  if (id === null) {
    const job = await (link.site === "lichess" ? startSync("importLink", link) : startSync("syncChesscom"));
    if (key !== profile || job?.state === "failed") return; // the reason is next to the button
    id = await find();
    if (id === null) throw new Error(`Chess.com doesn’t list this game for ${profileName()}. A new game can take a few minutes to appear there, so try again soon.`);
  }
  if (key !== profile) return;
  togglePanel($("show-import"), $("import-panel"), false);
  $("link-form").reset();
  showView("games");
  await reviewGame(id);
}
$("link-form").addEventListener("submit", guard(() => openLink($("link-form").elements.link.value)));
$("paste-link").hidden = !navigator.clipboard?.readText;
$("paste-link").addEventListener("click", guard(async () => {
  const { link } = $("link-form").elements;
  try { link.value = (await navigator.clipboard.readText()).trim().slice(0, 500); } catch { return link.focus(); } // not allowed: paste it by hand
  await openLink(link.value);
}));
$("bookmark-help").hidden = phone;
$("bookmark").href = bookmark(location.origin + location.pathname);
$("bookmark").addEventListener("click", (event) => event.preventDefault()); // it is for dragging

/** Open a game to learn from it: what isn't analyzed yet starts by itself. */
async function reviewGame(id) {
  const key = profile;
  await openGame(id);
  if (key !== profile || game?.id !== id) return;
  scrollToGame();
  if (game.variant !== "chess" || (await core("analyzedGames", key, [id]))[0] || game?.id !== id) return;
  const { value, defaultValue } = $("analyse-depth");
  renderAnalysis(await core("analyze", key, id, value || defaultValue || 14));
  pollAnalysis(id);
}

const WEEK = 7 * 86_400;
/** A game that is new since the last one opened here gets a card of its own, with one button. */
async function loadLatest() {
  const key = profile, found = await core("latestGame", key);
  if (key !== profile) return;
  const shown = found?.playable && Date.now() / 1000 - found.date < WEEK && String(found.id) !== localStorage.getItem(`latest-seen:${key}`);
  $("latest").hidden = !shown;
  if (!shown) return;
  $("latest-title").textContent = `New: ${{ win: "you beat", loss: "you lost to" }[found.result] ?? "you drew with"} ${found.opponent}`;
  $("latest-about").textContent = !found.analyzed ? "See the moves that mattered, and whether you’ve made the same mistakes in other games."
    : describeHabit(found) || "Analyzed. See the moves that mattered.";
  $("latest-open").textContent = found.analyzed ? "Review it" : "Analyze and review it";
  $("latest-open").onclick = guard(() => reviewGame(found.id));
}

// What another app shared with this one, or a shortcut on its icon. Out of the address at once, so that it isn't opened twice.
let wanted = new URLSearchParams(location.search).get("open");
let shared = ["shared-url", "shared-text", "shared-title"].map((name) => new URLSearchParams(location.search).get(name)).filter(Boolean).join(" ");
if (location.search) history.replaceState(history.state, "", location.pathname);
const openShared = guard(async () => {
  const text = shared;
  shared = "";
  if (text) await openLink(text);
  const way = wanted;
  wanted = null;
  if (way === "train") $("tab-review").click();
  if (way === "latest") {
    await autoSync();
    const found = await core("latestGame", profile);
    if (found) await reviewGame(found.id);
  }
});

async function countDue() {
  const key = profile;
  if (!key) return;
  const due = await core("reviewsDue", key);
  if (key === profile) showDue(due);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) countDue().catch(console.error); });

// New games say nothing about mistakes until they are analyzed, so that is one tap away.
const NEWEST = 20; // at a time: a phone takes a minute or so for each
let fresh = 0;
function offerAnalysis(added) {
  fresh = added ? fresh + added : 0;
  const n = Math.min(fresh, NEWEST), button = $("sync-analyze");
  button.hidden = !n || batchRunning;
  button.textContent = fresh > NEWEST ? `Analyze the newest ${NEWEST}` : n === 1 ? "Analyze it" : `Analyze all ${n}`;
  if (n && !batchRunning && localStorage.getItem("auto-analyze") === "on") button.click();
}
$("sync-analyze").addEventListener("click", guard(async () => {
  const n = Math.min(fresh, NEWEST), key = profile, { value, defaultValue } = $("batch-form").elements.depth;
  if (!n) return;
  offerAnalysis(0);
  renderBatch(await core("analyzeBatch", key, {}, n, value || defaultValue || 14, "new"));
  pollBatch(key).catch(showError);
}));

/** Progress lives in this browser only. Ask for a copy when the last one is old, and never twice in two weeks. */
async function remindBackup(key) {
  const time = (name) => { const value = localStorage.getItem(`${name}-${key}`); return value ? Date.parse(value) : null; };
  $("backup-reminder").hidden = true;
  if (!facets.games) return;
  if (!time("backup-since")) localStorage.setItem("backup-since-" + key, new Date().toISOString());
  const due = backupDue({ full: time("last-full"), since: time("backup-since"), later: time("backup-later") });
  if (!due) return;
  const counts = await core("profileSummary", key);
  if (key !== profile || !["puzzles", "positions", "practice", "repertoire", "analyzed"].some((name) => counts[name])) return;
  $("backup-reminder-text").textContent = due.never ? "Your progress is kept in this browser only. Save a copy, so that you can’t lose it."
    : `Your last full backup is ${due.days} days old. Save a fresh copy, so that you can’t lose your progress.`;
  $("backup-reminder").hidden = false;
}
$("reminder-later").addEventListener("click", () => {
  localStorage.setItem("backup-later-" + profile, new Date().toISOString());
  $("backup-reminder").hidden = true;
});
$("reminder-save").addEventListener("click", guard(async () => {
  if ($("backup-form").hidden) $("show-backup").click();
  await downloadBackup(true)();
  $("backup-result").scrollIntoView({ block: "center" });
}));

const AUTO_EVERY = 3 * 60_000;
/** Get new games from the sites this profile has used before, soon enough for the game one just finished. */
async function autoSync() {
  const key = profile, stamp = `auto-sync-at:${key}`;
  if (!key || localStorage.getItem("auto-sync") === "off" || document.hidden || !navigator.onLine) return;
  if (Math.abs(Date.now() - Number(localStorage.getItem(stamp) ?? 0)) < AUTO_EVERY || $("sync").disabled) return;
  const { chesscom, lichess } = await core("syncSources", key);
  for (const call of [chesscom && ["syncChesscom"], lichess && ["syncLichess", lichess]].filter(Boolean)) {
    if (key !== profile || $("sync").disabled) return;
    localStorage.setItem(stamp, Date.now());
    try {
      renderSync(await core(call[0], key, ...call.slice(1)), true);
    } catch { return; } // another import is already running
    await pollSync(key, false, true);
  }
}
document.addEventListener("visibilitychange", () => autoSync().catch(console.error));

// --- Filters and list ------------------------------------------------------

const extras = [...document.querySelectorAll("#filters [data-extra]")];

function filterParams() {
  const params = {};
  for (const [name, value] of new FormData($("filters"))) if (value.trim()) params[name] = value.trim();
  if ($("period").value === "last" && $("period-amount").value) {
    params.last_period = $("period-amount").value + $("period-unit").value;
  }
  return params;
}

// Show a saved set of filters; {} clears them all.
function setFilters(params) {
  const form = $("filters");
  form.reset();
  for (const [name, value] of Object.entries(params)) if (form.elements[name]) form.elements[name].value = value;
  if (params.last_period) {
    $("period-amount").value = params.last_period.slice(0, -1);
    $("period-unit").value = params.last_period.slice(-1);
  }
  $("period").value = params.last_period ? "last" : params.start_date || params.end_date ? "dates" : "";
  for (const extra of extras) extra.hidden = !fields(extra).some((field) => field.name in params);
  updateFilterControls();
  offset = 0;
}

const fields = (parent) => [...parent.querySelectorAll("input, select")];

function updateFilterControls() {
  const period = $("period").value;
  $("period-last").hidden = period !== "last";
  $("period-dates").hidden = period !== "dates";
  if (period !== "dates") for (const field of fields($("period-dates"))) field.value = "";
  $("add-filter").replaceChildren(el("option", { value: "", textContent: "Add…" }),
    ...extras.filter((extra) => extra.hidden).map((extra) => el("option", { textContent: extra.dataset.extra })));
  $("add-filter").disabled = extras.every((extra) => !extra.hidden);
}

function addExtra(name) {
  const extra = extras.find((item) => item.dataset.extra === name);
  extra.hidden = false;
  for (const field of fields(extra)) if (field.dataset.default) field.value = field.dataset.default;
  updateFilterControls();
  fields(extra)[0].focus();
}

function removeExtra(extra) {
  for (const field of fields(extra)) field.value = "";
  extra.hidden = true;
  updateFilterControls();
}

for (const extra of extras) {
  const remove = el("button", { type: "button", className: "remove", textContent: "×", title: "Remove this filter" });
  remove.setAttribute("aria-label", `Remove filter: ${extra.dataset.extra}`);
  remove.addEventListener("click", () => { removeExtra(extra); refilter(); });
  extra.prepend(el("legend", { textContent: extra.dataset.extra }));
  extra.append(remove);
}

// --- Saved filters ---------------------------------------------------------

let saved = [];

function showSaved(filters, selected = "") {
  saved = filters;
  $("saved-filter").replaceChildren(el("option", { value: "", textContent: filters.length ? "Choose…" : "None yet" }),
    ...filters.map((f) => el("option", { value: f.name, textContent: f.name })));
  $("saved-filter").value = selected;
  $("delete-filter").disabled = !selected;
}

async function loadSavedFilters() {
  const key = profile;
  const filters = await core("savedFilters", key);
  if (key === profile) showSaved(filters);
}

function fillSelect(select, values) {
  const current = select.value;
  select.replaceChildren(el("option", { value: "", textContent: "Any" }),
    ...values.map((v) => el("option", { value: v, textContent: v })));
  select.value = values.includes(current) ? current : "";
}

async function loadFacets() {
  const key = profile;
  const data = await core("facets", key);
  if (key !== profile) return;
  facets = data;
  renderEmpty();
  fillSelect($("filters").elements.time_class, data.time_classes);
  fillSelect($("filters").elements.tag, data.tags);
  $("openings").replaceChildren(...data.openings.map((value) => el("option", { value })));
}

// With no games there is one thing to do, so these tabs only ask for them.
const NEEDS_GAMES = ["games", "puzzles", "insights", "trends"];
function renderEmpty() {
  const empty = facets.games === 0 && NEEDS_GAMES.includes(view);
  $("start-card").hidden = !empty;
  $("main").classList.toggle("empty", empty);
}

let listRequest = 0;
async function loadGames() {
  const mine = ++listRequest;
  const params = filterParams();
  const data = await core("games", profile, params, PAGE_SIZE, offset);
  if (mine !== listRequest) return;  // filters changed meanwhile

  const { total, games } = data;
  const active = Object.keys(params).length;
  $("show-filters").textContent = active ? `Filters · ${active}` : "Filters";
  $("show-filters").classList.toggle("filtered", active > 0);
  $("count").textContent = `${total.toLocaleString()} ${total === 1 ? "game" : "games"}`;
  $("download").disabled = total === 0;
  $("games").replaceChildren(...games.map(gameRow));
  if (games.length) refreshGamePlans().catch(showError);
  // These filters only know the games whose positions are indexed.
  const partial = facets.positions_indexed < facets.games && ["position", "endgame", "pieces_max"].some((name) => name in params);
  $("index-note").hidden = !partial;
  $("index-note").textContent = partial ? `Only ${facets.positions_indexed.toLocaleString()} of ${facets.games.toLocaleString()} `
    + "games have their positions indexed, so others are missing here. Sync to index the rest." : "";
  if (!total) {
    const text = Object.keys(params).length ? "No games match these filters." : "No games yet.";
    $("games").append(el("tr", {}, el("td", { className: "hint", textContent: text })));
  }
  $("game-newer").disabled = $("game-older").disabled = !total;
  $("pager").hidden = total <= PAGE_SIZE;
  $("page").textContent = `${offset + 1}–${offset + games.length} of ${total.toLocaleString()}`;
  $("newer").disabled = offset === 0;
  $("older").disabled = offset + games.length >= total;
  await Promise.all([describeBatch(), loadLatest()]);
}

// Only addresses of the two sites become links: they come from downloaded data.
function siteLink(g, text) {
  if (!/^https:\/\/((www\.)?chess\.com|lichess\.org)\//.test(g.url || "")) return "";
  return el("a", { href: g.url, target: "_blank", rel: "noopener noreferrer", textContent: text });
}

let planRequest = 0;
async function refreshGamePlans() {
  const mine = ++planRequest, key = profile, shown = game;
  const rows = [...$("games").rows].filter((row) => row.dataset.id);
  const ids = rows.map((row) => Number(row.dataset.id));
  if (shown?.id && !shown.puzzle) ids.push(shown.id);
  if (!ids.length) return;
  const byId = new Map(await core("gamePlans", key, ids));
  if (mine !== planRequest || key !== profile) return;
  rows.forEach((row, i) => {
    row.querySelector(".plan-flag")?.remove();
    const first = byId.get(ids[i])?.find((d) => !d.prepared);
    if (!first) return;
    const flag = el("button", { className: "plan-flag", textContent: "Off plan · " + first.san, title: "Review your first opening deviation" });
    flag.onclick = guard((event) => { event.stopPropagation(); return openGame(ids[i], first.ply); });
    row.querySelector(".game-tags").append(flag);
  });
  if (shown && game === shown && !shown.puzzle) {
    game.decisions = byId.get(game.id) ?? [];
    renderMoves();
    renderGamePlan();
  }
}

function markRow(row, depth) {
  const mark = row.querySelector(".analyzed");
  mark.hidden = !depth;
  mark.textContent = depth ? "Analyzed" : "";
  mark.title = depth ? `Depth ${depth}` : "";
}

/** Games get their mark while a batch runs, without drawing the list again. */
async function markAnalyzed() {
  const key = profile, mine = listRequest, rows = [...$("games").rows].filter((row) => row.dataset.id);
  const depths = await core("analyzedGames", key, rows.map((row) => Number(row.dataset.id)));
  if (key === profile && mine === listRequest) rows.forEach((row, i) => markRow(row, depths[i]));
}

function gameRow(g) {
  const side = (c) => `${g[c]}${g[`${c}_rating`] ? ` (${g[`${c}_rating`]})` : ""}`;
  const other = g.color === "white" ? "black" : "white";
  const open = el("button", { className: "open", title: `${side("white")} – ${side("black")}`,
    textContent: g.color ? side(other) : `${side("white")} – ${side("black")}` });
  if (g.color) open.prepend(el("span", { className: `side-dot ${g.color}`, title: `You had ${g.color}` }),
    el("span", { className: "sr-only", textContent: `You had ${g.color} against ` }));
  const link = siteLink(g, SITES[g.source]);
  if (link) link.addEventListener("click", (event) => event.stopPropagation());
  const tags = el("span", { className: "game-tags" });
  for (const text of [...(g.rules !== "chess" ? [g.rules] : []), ...g.tags]) tags.append(el("span", { className: "tag", textContent: text }));
  const low = g.has_clk && g.time_class !== "daily" && g.low_clock_moves;
  const facts = [formatDate(g.end_time), `${capital(g.time_class)} ${formatTimeControl(g.time_control)}`, g.result_detail,
    low ? el("span", { title: "Your moves with 60 seconds or less left", textContent: `${low} under 1 min` }) : ""].filter(Boolean);
  const row = el("tr", {}, el("td", {},
    open, el("span", { className: `game-result ${g.result || ""}`, textContent: capital(g.result || "?") }),
    el("div", { className: "game-opening", textContent: [g.eco, g.opening].filter(Boolean).join(" ") }),
    el("div", { className: "game-facts hint" }, el("span", {}, ...facts.flatMap((fact, i) => (i ? [" · ", fact] : [fact])), el("span", { className: "analyzed" })), link), tags));
  row.dataset.id = g.id;
  markRow(row, g.analyzed);
  row.classList.toggle("selected", game?.id === g.id);
  row.addEventListener("click", guard(async () => {
    if (game?.id !== g.id) origin = null;
    await openGame(g.id, g.match_ply);
    if (oneColumn.matches && view === "games" && game?.id === g.id) scrollToGame();
  }));
  return row;
}

// Below this width a game takes the place of the list, with a way back.
const oneColumn = matchMedia("(max-width: 1100px)");
const scrollToGame = () => $(oneColumn.matches && view === "games" ? "game-bar" : "board").scrollIntoView({ block: "start" });

// The game then covers the page, so the back gesture leads out of it.
let uncover = null;
function gameScreen() {
  const shown = Boolean(oneColumn.matches && view === "games" && game);
  if (shown && !uncover) uncover = covers(backFromGame);
  else if (!shown && uncover) { uncover(); uncover = null; }
  if (shown) $("back-games").textContent = `← ${ABOUT[origin?.view ?? "games"][0]}`;
}
oneColumn.addEventListener("change", gameScreen);

async function backFromGame() {
  if (practice()) { $("practice-exit").click(); return false; }
  return backToList();
}

/** Close the game and go back to where it was opened. False if the player would rather stay. */
async function backToList(from = origin) {
  if (!leaveGame()) return false;
  const id = game?.id;
  await study.flush();
  closeGame();
  if (from && from.view !== "games") {
    showView(from.view);
    // The reports are still there as they were left. These others show what the game may have changed.
    if (["openings", "review", "puzzles"].includes(from.view)) await views[from.view]();
    scrollTo(0, from.scroll);
    return;
  }
  [...$("games").rows].find((row) => Number(row.dataset.id) === id)?.scrollIntoView({ block: "center" });
}

// --- Selected game ---------------------------------------------------------

function closeGame() {
  stopLive();
  study.leave(true);
  endPractice();
  game = null;
  annotationsDirty = false;
  gameRequest++;  // drop answers still on their way
  legalRequest++;
  stopPlaying();
  $("game").hidden = true;
  $("no-game").hidden = false;
  gameScreen();
}

const leaveGame = () => !annotationsDirty || confirm("Discard the unsaved notes on this game?");

let gameRequest = 0;
let opening = null; // id of the game on its way, so that pressing j twice goes two games on
async function openGame(id, startPly = 0) {
  if (game?.id !== id && !leaveGame()) return;
  const mine = ++gameRequest;
  opening = id;
  let data;
  try {
    await study.flush();
    if (mine !== gameRequest) return;
    data = await core("studyGame", profile, id);
  } finally {
    if (mine === gameRequest) opening = null;
  }
  if (mine !== gameRequest) return;
  showOnBoard(data);

  const link = siteLink(game, `Open on ${SITES[game.source]}`);
  $("meta").replaceChildren(
    `${formatDate(game.end_time)} · ${capital(game.time_class)} ${formatTimeControl(game.time_control)}`
    + ` · ${capital(game.result || "unknown result")}${game.result_detail ? ` (${game.result_detail})` : ""} `, link);

  const notices = [];
  if (game.warning) notices.push(game.warning);
  if (!game.has_clk) {
    notices.push(game.time_class === "daily"
      ? `No clock times: ${SITES[game.source]} usually leaves them out of daily games.`
      : "No clock times were recorded for this game.");
  } else if (game.time_class === "daily") {
    notices.push("Times shown are the time spent on each move: that is what is recorded for daily games.");
  }
  $("notice").textContent = notices.join(" ");
  $("notice").hidden = !notices.length;

  $("annotations").tags.value = game.tags.join(", ");
  $("annotations").note.value = game.note;
  $("saved").textContent = "";
  $("scrub").max = game.moves.length;
  setUpPlayback();
  renderMoves();
  drawGraph();
  showMoments();
  learnHabit().catch(showError);
  noteSeen(id);
  show(startPly);
  pollAnalysis(id);
}

function showOnBoard(data) {
  study.leave();
  stopLive();
  future = [];
  stopPlaying();
  endPractice();
  showSetup(false);
  game = data;
  $("viewer").scrollTop = 0;
  flipped = game.color === "black";
  line = null;
  annotationsDirty = false;
  for (const row of $("games").rows) row.classList.toggle("selected", Number(row.dataset.id) === game.id);
  $("no-game").hidden = true;
  $("game").hidden = false;
  $("game").classList.toggle("puzzle", Boolean(game.puzzle));
  $("game").classList.remove("practice");
  $("show-book").disabled = game.variant !== "chess" || game.chess960 || !game.fens.length;
  if ($("show-book").disabled || game.puzzle) selectPanel("moves");
  gameScreen();
}

/** What the other games say about this one, when it is analyzed. */
async function learnHabit() {
  const shown = game;
  if (!shown.analysis || shown.puzzle) return;
  const habit = await core("lookBack", profile, shown.id);
  if (game !== shown || shown.habit) return;
  shown.habit = habit;
  addHabit($("game-moments"), habit);
}
function noteSeen(id) {
  const key = profile;
  core("latestGame", key).then((found) => {
    if (found?.id !== id) return;
    localStorage.setItem(`latest-seen:${key}`, id);
    if (key === profile) $("latest").hidden = true;
  }).catch(console.error);
}

const showMoments = () => renderMoments($("game-moments"), game, {
  jump(to) { jump(to); $("board").scrollIntoView({ block: "nearest" }); },
  replay: (tasks) => { stopPlaying(); return daily.replay(tasks, "Your mistakes"); },
  async mark(key, slip) {
    const shown = game;
    await core("markSlip", profile, key, slip);
    shown.slips = [...new Map([...shown.slips, [key, slip]])];
    if (game !== shown) return;
    showMoments();
    addHabit($("game-moments"), shown.habit);
  },
});

const MARKS = { inaccuracy: "?!", mistake: "?", blunder: "??", missed_mate: "✕", missed_win: "✕" };
const moveGrade = (index) => game.analysis?.evals[index]?.tags[0];

// "Blunder, missed win: lost 254 centipawns", or "" for a fine move.
function describeGrade(index) {
  const evaluation = game.analysis?.evals[index];
  if (!evaluation?.tags.length) return "";
  return `${capital(evaluation.tags.join(", ").replaceAll("_", " "))}: lost ${evaluation.cpl} centipawns`;
}

function renderMoves() {
  const rows = [];
  game.moves.forEach((move, index) => {
    let row = rows.at(-1);
    if (!row || move.color === "white") {
      row = el("li", {}, el("span", { className: "number", textContent: `${move.number}.` }));
      if (move.color === "black") row.append(el("span", { textContent: "…" }));  // Black moved first
      rows.push(row);
    }
    const button = el("button", { type: "button", textContent: move.san });
    if (move.clock !== null) {
      button.append(el("small", {
        textContent: formatClock(move.clock), className: isLow(move.clock) ? "low" : "",
      }));
    }
    if (game.index?.novelty_ply === index + 1) {
      button.append(el("small", { className: "new", textContent: "new", title: "First position not in your earlier games" }));
    }
    const mark = MARKS[moveGrade(index + 1)];
    const decision = game.decisions?.find((d) => d.ply === index);
    if (decision) button.append(el("small", { className: decision.prepared ? "new" : "off-plan",
      textContent: decision.prepared ? "✓" : "off plan", title: decision.prepared ? "In your saved plan" : "Outside your plan when this game started" }));
    if (game.studies?.some((s) => s.ply === index + 1)) button.append(el("small", { textContent: "◆", title: "Saved for review" }));
    if (mark) button.append(el("small", { className: "mark", textContent: mark }));
    button.title = [describeGrade(index + 1), move.spent !== null ? `Took ${formatClock(move.spent)}` : ""].filter(Boolean).join(". ");
    button.dataset.ply = index + 1;
    button.addEventListener("click", () => jump(index + 1));
    row.append(button);
  });
  $("moves").replaceChildren(...rows);
  markCurrentMove();
}

// --- Board -----------------------------------------------------------------

const shownFen = () => (line ? line.at(-1).fen : game.fens[ply]);
const shownMove = () => (line ? line.at(-1) : game.moves[ply - 1]);

function show(newPly) {
  line = null;
  future = [];
  ply = Math.max(0, Math.min(game.moves.length, newPly));
  renderPosition();
}

function markCurrentMove() {
  for (const button of $("moves").querySelectorAll("button")) {
    const current = Number(button.dataset.ply) === ply;
    button.classList.toggle("current", current);
    if (current) button.setAttribute("aria-current", "true"); else button.removeAttribute("aria-current");
    // Scroll only the list; scrollIntoView would also move the page.
    if (current) $("moves").scrollTop = button.offsetTop - $("moves").offsetTop - $("moves").clientHeight / 2;
  }
  if (!ply) $("moves").scrollTop = 0;
}

function renderGamePlan() {
  const box = $("game-plan");
  const flags = game.decisions?.filter((d) => !d.prepared) ?? [];
  box.hidden = !flags.length || Boolean(line);
  if (box.hidden) return;
  const current = flags.find((d) => d.ply + 1 === ply) ?? flags.find((d) => d.ply >= ply) ?? flags[0];
  const index = flags.indexOf(current), move = game.moves[current.ply];
  const name = move.number + (move.color === "white" ? ". " : "… ") + move.san;
  const actions = el("div", { className: "bar" },
    el("button", { textContent: "See position", onclick: () => jump(current.ply) }),
    el("button", { textContent: "Train here", onclick: guard(async () => {
      stopPlaying();
      const shown = game;
      const rows = await core("repertoire", profile, game.color);
      if (shown !== game || view !== "games") return;
      const row = rows.find((r) => r.key === current.key);
      if (row) drillDecision(row);
      else box.replaceChildren("This position is no longer in your repertoire.");
    }) }));
  if (flags.length > 1) actions.append(el("button", { textContent: "Next deviation", onclick: () => jump(flags[(index + 1) % flags.length].ply + 1) }));
  box.replaceChildren(el("strong", { textContent: `Off plan · ${name}` + (flags.length > 1 ? ` · ${index + 1}/${flags.length}` : "") }),
    actions, el("details", {}, el("summary", { textContent: "Show plan at game time" }), el("p", { textContent: current.planned.join(" · ") })));
}

function renderPosition() {
  picked = arrow = null;
  legal = [];
  $("promotion").hidden = true;
  $("board").hidden = !game.fens.length;
  renderBoard();
  renderPlayers();
  renderEval();
  renderPositionInfo();
  renderGamePlan();
  offerSave("game", !game.puzzle && !game.chess960 && game.variant === "chess" && game.fens.length && (line?.length || ply)
    ? { root: game.fens[0], color: game.color, prefix: line ? game.moves.slice(0, ply).map((m) => m.uci) : [],
      moves: line ?? game.moves.slice(0, ply), enter: stopPlaying } : null);

  $("scrub").value = ply;
  $("scrub").disabled = !game.moves.length;
  $("first").disabled = $("prev").disabled = ply === 0 && !line;
  $("last").disabled = ply === game.moves.length && !line;
  $("next").disabled = !future.length && (ply === game.moves.length || Boolean(line));
  $("play").disabled = !game.moves.length;
  markCurrentMove();
  if (!game.puzzle) moveCursor();
  $("line").hidden = !line;
  if (line && !game.puzzle && !practice()) {
    const path = [...line, ...future];
    $("line-text").replaceChildren("Variation ", ...path.map((move, i) => {
      const button = el("button", { textContent: move.san });
      button.setAttribute("aria-pressed", String(i === line.length - 1));
      button.addEventListener("click", () => branch(ply, path.slice(0, i + 1), path.slice(i + 1)));
      return button;
    }));
  }
  study.position();
  if (!$("game-book").hidden && !game.puzzle && !practice()) boardBook(shownFen()).catch(showError);
  loadLegal();
}

function renderBoard() {
  if (!game.fens.length) { offerExplore($("board"), null); return; }
  drawBoard($("board"), { fen: shownFen(), move: shownMove(), flipped, picked, moves: legal, arrow, marks: study.marks() });
  const prefix = practice() ? beforePractice?.line ?? [] : [];
  const assisted = Boolean(game.puzzle && !game.recorded && !line);
  offerExplore($("board"), game.variant ? {
    variant: game.variant, color: game.color,
    root: prefix.at(-1)?.fen ?? game.fens[ply], path: line?.slice(prefix.length),
    history: { fen: game.fens[0], ucis: [...game.moves.slice(0, ply), ...prefix].map((m) => m.uci) },
    flipped, chess960: game.chess960, free: Boolean(game.puzzle && game.checked), assisted,
    compare: game.puzzle && game.over ? { profile, puzzle: { gameId: game.puzzle.game_id, ply: game.puzzle.ply, position: game.puzzle.position, guess: game.firstGuess } } : null,
    enter() {
      if (playTimer) { stopPlaying(); loadLegal(); }
      if (assisted) assistPuzzle();
      if (assisted) renderBoard();
    },
  } : null);
}

function renderPlayers() {
  if (practice()) {
    for (const [id, color] of [["top-player", flipped ? "white" : "black"], ["bottom-player", flipped ? "black" : "white"]]) {
      const { side, level } = practice();
      $(id).querySelector(".name").textContent = color === side ? "You" : `Stockfish (${level === "max" ? "Max" : level})`;
      $(id).querySelector(".clock").textContent = "";
    }
    return;
  }
  for (const [id, color] of [["top-player", flipped ? "white" : "black"], ["bottom-player", flipped ? "black" : "white"]]) {
    const rating = game[`${color}_rating`];
    $(id).querySelector(".name").textContent = `${game[color]}${rating ? ` (${rating})` : ""}`;
    const last = game.moves.slice(0, ply).findLast((m) => m.color === color && m.clock !== null);
    const clock = $(id).querySelector(".clock");
    const spent = game.time_class === "daily" ? "spent " : "";
    clock.textContent = last ? spent + formatClock(last.clock) : game.has_clk ? "" : "no clock";
    clock.classList.toggle("low", Boolean(last) && isLow(last.clock));
  }
}

// --- Trying moves ----------------------------------------------------------

let legalRequest = 0;
async function loadLegal() {
  const mine = ++legalRequest;
  if (game.puzzle && (line || game.checked)) return;  // further moves use Explore
  if (practice() && !practice().ownTurn) return;
  if (!game.variant || playTimer) return;
  // A puzzle has no scrubber. Accept the first move as soon as the board opens.
  if (!game.puzzle && !line) await new Promise((resolve) => setTimeout(resolve, 90));
  if (mine !== legalRequest) return;
  const moves = await core("legalMoves", shownFen(), game.variant, game.chess960).catch(() => []);
  if (mine === legalRequest && !game?.checked) legal = moves;
}

function clickSquare(name) {
  const options = legal.filter((m) => m.from === picked && m.to === name);
  if (options.length === 1) return tryMove(options[0]);
  if (options.length > 1) {
    $("promotion").replaceChildren("Promote to: ", ...options.map((option) => {
      const button = el("button", { type: "button", textContent: option.san });
      button.addEventListener("click", () => tryMove(option));
      return button;
    }));
    $("promotion").hidden = false;
    return;
  }
  picked = picked !== name && legal.some((m) => m.from === name) ? name : null;
  $("promotion").hidden = true;
  renderBoard();
}

function tryMove(move) {
  stopPlaying();
  if (practice()) return guard(() => playMove(move))();
  if (game.puzzle && !game.over) return guard(() => guessMove(move))();
  // Playing the move from the game itself simply steps forward.
  if (!line && game.fens[ply + 1] === move.fen) return show(ply + 1);
  future = [];
  line = [...(line || []), move];
  renderPosition();
}

function step(by) {
  if (line && by < 0) {
    future.unshift(line.at(-1));
    line = line.length > 1 ? line.slice(0, -1) : null;
    renderPosition();
  } else if (by > 0 && future.length) {
    line = [...(line ?? []), future.shift()];
    renderPosition();
  } else if (!line) {
    show(ply + by);
  }
}

function branch(anchor, moves, remaining = [], orientation = flipped) {
  stopPlaying();
  if (endPractice()) $("game").classList.remove("practice");
  showSetup(false);
  ply = anchor;
  flipped = orientation;
  line = moves.length ? moves : null;
  future = remaining;
  arrow = null;
  renderPosition();
}

function follow(moves) {
  let anchor = ply;
  const path = [...(line ?? []), ...moves];
  while (path.length && game.moves[anchor]?.uci === path[0].uci) {
    path.shift();
    anchor++;
  }
  branch(anchor, path);
}

/** Go to a ply by hand. */
function jump(to) {
  stopPlaying();
  show(to);
}

// --- Playback --------------------------------------------------------------

const STEP_SECONDS = 0.9;  // pace in Step mode, and for moves without a known duration
const DEFAULT_LIMITS = { min: 0.08, max: 6 };
const settings = $("playback").elements;

const hasDurations = () => game.moves.some((move) => move.spent !== null);

// Seconds to show the position before the given move, which is how long that
// move took. Min and max are seconds on screen, so they apply after the speed.
function moveDelay(move) {
  const speed = Number(settings.speed.value);
  if (settings.mode.value === "step") return STEP_SECONDS / speed;
  const limit = (name) => {
    const value = settings[name].valueAsNumber;
    return value > 0 ? value : DEFAULT_LIMITS[name];  // also covers an empty field
  };
  const min = limit("min");
  return Math.min(Math.max((move.spent ?? STEP_SECONDS) / speed, min), Math.max(min, limit("max")));
}

// There is never more than one timer: each move sets the next one, and every
// manual control goes through stopPlaying first.
function scheduleMove() {
  clearTimeout(playTimer);
  if (ply >= game.moves.length) {
    stopPlaying();
    loadLegal();
    return;
  }
  const due = shownAt + moveDelay(game.moves[ply]) * 1000;
  playTimer = setTimeout(() => {
    // Count from when the move was due, so that small timer delays don't add up.
    // After a long one (a background tab, a sleeping computer) don't race to catch up.
    const now = performance.now();
    shownAt = now - due < 250 ? due : now;
    show(ply + 1);
    scheduleMove();
  }, Math.max(0, due - performance.now()));
}

function stopPlaying() {
  const playing = playTimer;
  clearTimeout(playTimer);
  playTimer = null;
  $("play").textContent = "Play";
  if (playing && game) renderEval();
}

function togglePlay() {
  if (playTimer) { stopPlaying(); loadLegal(); return; }
  shownAt = performance.now();
  show(ply === game.moves.length ? 0 : ply);
  scheduleMove();
  stopLive();
  $("play").textContent = "Pause";
}

// Daily games always open in Step mode. Their times are how long each move took,
// often hours, so that pace is offered under its own name and never as a clock.
function setUpPlayback() {
  const daily = game.time_class === "daily";
  const usable = hasDurations();
  const option = settings.mode.options[1];
  option.textContent = daily ? "Move Duration" : "Real Clock";
  option.disabled = !usable;
  settings.mode.value = usable && !daily ? localStorage.getItem("playback-mode") || "step" : "step";
  let note = "";
  if (!usable) note = "No move times in this game, so playback uses a fixed pace.";
  else if (daily) note = "Daily game: Move Duration follows how long each move took, up to the max cap. It doesn't show a clock running down.";
  $("pace-note").textContent = note;
  $("pace-note").hidden = !note;
  updatePlaybackFields();
}

function updatePlaybackFields() {
  settings.min.disabled = settings.max.disabled = settings.mode.value === "step";
}

function changePlayback(event) {
  const { name, value } = event.target;
  // The choice made on a daily game isn't a preference for live games.
  if (name !== "mode" || game.time_class !== "daily") localStorage.setItem(`playback-${name}`, value);
  updatePlaybackFields();
  if (playTimer) scheduleMove();  // apply to the move being waited for
}

function restorePlayback() {
  for (const name of ["speed", "min", "max"]) {
    const saved = localStorage.getItem(`playback-${name}`);
    if (saved) settings[name].value = saved;
    if (!settings[name].value) settings[name].value = DEFAULT_LIMITS[name] ?? 1;
  }
}

// --- Position index --------------------------------------------------------

const ENDGAMES = {
  "K+P": "Pawn endgame", "R+P": "Rook endgame",
  opposite_colored_bishops: "Opposite-colored bishops", tablebase_le_7: "Tablebase position (7 pieces or fewer)",
};

function moveName(index) {
  const move = game.moves[index - 1];
  return `${move.number}${move.color === "white" ? "." : "..."} ${move.san}`;
}

function renderPositionInfo() {
  const info = $("position-info");
  const data = game.index;
  info.title = "";
  $("find-position").disabled = $("explore-position").disabled = !data || Boolean(data.skipped);
  $("practice-show").disabled = game.variant !== "chess" || !game.fens.length;
  if (!data) info.textContent = "Positions in this game aren't indexed yet. Sync, then select it again.";
  else if (data.skipped) info.textContent = "Positions of this variant aren't indexed.";
  else {
    const parts = [];
    if (!line && ply < data.zobrist.length) {
      const lead = data.material[ply];
      parts.push(lead ? `Material: ${lead > 0 ? "White" : "Black"} +${Math.abs(lead)}` : "Material: even");
      if (ENDGAMES[data.endgame[ply]]) parts.push(ENDGAMES[data.endgame[ply]]);
      info.title = `Zobrist hash ${data.zobrist[ply]}`;
    }
    if (data.novelty_ply) parts.push(`First new position for you: ${moveName(data.novelty_ply)}`);
    info.textContent = parts.join(" · ");
  }
}

// --- Stockfish -------------------------------------------------------------

function renderEval() {
  const evaluation = line || practice() ? null : game.analysis?.evals[ply];
  $("eval-bar").hidden = !evaluation;
  $("eval-bar").classList.toggle("flipped", flipped);
  $("position-eval").textContent = "";
  if (evaluation) {
    $("eval-fill").style.height = `${evaluation.white_pct}%`;
    const grade = ply ? describeGrade(ply) : "";
    const better = grade && game.analysis.evals[ply - 1].best;
    $("position-eval").textContent = `Saved evaluation ${evaluation.text}${evaluation.best ? `, best move ${evaluation.best}` : ""}.`
      + (grade ? ` ${moveName(ply)}: ${grade}. ${better} was better.` : "");
  }
  renderLive(game, ply, line, practice() || game.puzzle || playTimer || $("blind").open || view === "openings");
}

function renderAnalysis({ job, analysis }) {
  const busy = job && (job.state === "queued" || job.state === "running");
  const playable = game.variant === "chess" && game.moves.length > 0;
  const depth = $("analyse-depth").valueAsNumber;
  analysisState = { job, analysis };
  // A saved analysis only stands in the way of one that isn't deeper.
  $("analyse").disabled = Boolean(busy || !playable || analysis?.depth >= depth);
  $("analyse").hidden = !busy && analysis?.depth >= depth;
  $("analyse").textContent = analysis ? "Analyze deeper" : "Analyze game";
  $("analyse").classList.toggle("primary", !analysis); // the thing to do first
  let text = "";
  if (busy) text = job.paused ? "Waiting until you finish practicing…" : job.state === "queued" ? "Waiting in the queue…" : `Analyzing ${job.done}/${job.total || "…"}`;
  else if (job?.state === "failed") text = `Analysis failed. ${job.error}`;
  else if (analysis) {
    text = `${analysis.engine}, depth ${analysis.depth} (saved)`;
    if (analysis.capped) text += `; ${analysis.capped} positions stopped at the time limit`;
    if (analysis.depth >= depth) text += ". To go deeper, raise the depth under Tools.";
  }
  else if (!playable) text = "Only standard and Chess960 games can be analyzed.";
  $("analysis-state").textContent = text;
  if (analysis && analysis.depth !== game.analysis?.depth) {
    game.analysis = analysis;
    renderMoves();
    drawGraph();
    showMoments();
    game.habit = null;
    learnHabit().catch(showError);
    markCurrentMove();
    renderEval();
    study.position();
  }
}

let analysisState = null;  // as last received, to redraw when the depth field changes
let analysisPoll = 0;
async function pollAnalysis(id) {
  const mine = ++analysisPoll;
  while (mine === analysisPoll && game?.id === id) {
    const status = await core("analysisStatus", profile, id).catch(showError);
    if (!status || mine !== analysisPoll || game?.id !== id) return;
    renderAnalysis(status);
    if (!status.job || !["queued", "running"].includes(status.job.state)) {
      if (status.job?.state === "done") markAnalyzed().catch(showError);
      if (view === "puzzles" && status.job?.state === "done" && !batchRunning) await loadPuzzles().catch(showError);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

// --- Tabs ------------------------------------------------------------------

const ABOUT = {
  games: ["Games", "Open a game to replay it and find the mistakes.", "Choose a game", "Pick one from the list to replay and analyze it."],
  openings: ["Openings", "What you play, and the moves you want to remember.", "", ""],
  puzzles: ["Puzzles", "Find the better move in positions from your own games.", "Choose a puzzle", "Pick one from the list, or start a round."],
  review: ["Train", "A few positions a day, chosen from what needs practice.", "Ready when you are", "Press Start for today’s positions, or open one you saved."],
  insights: ["Insights", "What goes well, and what costs you most.", "", ""],
  trends: ["Trends", "How your results change over time.", "", ""],
};
function describeView() {
  for (const [i, id] of ["view-title", "view-about", "no-game-title", "no-game-about"].entries()) $(id).textContent = ABOUT[view][i];
}

let view = "games";
let origin = null; // the view a game was opened from, and how far down it was
function showView(name) {
  if (name !== view) origin = name === "games" ? { view, scroll: scrollY } : null;
  if (name === "games" && view !== name) refreshGamePlans().catch(showError);
  if (view === "openings" && name !== view) stopExplorer();
  view = name;
  $("main").dataset.view = name;
  for (const tab of document.querySelectorAll("[role=tab]")) {
    const selected = tab.dataset.view === name;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    $(tab.getAttribute("aria-controls")).hidden = !selected;
  }
  describeView();
  renderEmpty();
  if (game) renderEval();
  if (name === "review") study.position();
}

const daily = setupDaily({ profile: () => profile, planned: showDue, study, stopPlaying, saveFile, openGame: async (id, ply) => {
  showView("games");
  await openGame(id, ply);
  scrollToGame();
} });
const views = { games: async () => {}, insights: loadInsights, openings: loadOpenings, puzzles: loadPuzzles, trends: loadTrends,
  review: () => Promise.all([study.inbox(), daily.refresh()]) };

// The list is always loaded: its count and download belong to the filter, not to a tab.
const loadView = () => Promise.all([loadGames(), views[view]()]);

for (const tab of document.querySelectorAll("[role=tab]")) {
  tab.addEventListener("click", guard(async () => {
    // Like the back button: the tab of the list leads from an open game to the list.
    if (view === "games" && tab.dataset.view === view && game && oneColumn.matches) return backToList(null);
    const moved = view !== tab.dataset.view;
    showView(tab.dataset.view);
    origin = null;
    gameScreen();
    if (moved && oneColumn.matches) scrollTo(0, 0);
    await views[view]();
  }));
}
document.querySelector("[role=tablist]").addEventListener("keydown", (event) => {
  const tabs = [...document.querySelectorAll("[role=tab]")];
  const by = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (!by) return;
  event.preventDefault();
  event.stopPropagation(); // these keys also step through the game
  const next = tabs[(tabs.indexOf(event.target) + by + tabs.length) % tabs.length];
  next.focus();
  next.click();
});

/** Go to the list with these filters added to the ones that are set. */
const showGames = guard(async (more) => {
  setFilters({ ...filterParams(), ...more });
  showSaved(saved);
  showView("games");
  await loadView();
});

const clockDrill = setupClockDrill({
  profile: () => profile,
  stopPlaying,
  stopLive,
  openGame: async (id, startPly) => {
    showView("games");
    await openGame(id, startPly);
    scrollToGame();
  },
});

const endgameDrill = setupEndgameDrill({
  profile: () => profile,
  stopPlaying,
  stopLive,
  endMainPractice: () => { if (endPractice()) $("game").classList.remove("practice"); },
  openGame: async (id, startPly) => {
    showView("games");
    await openGame(id, startPly);
    scrollToGame();
  },
  analyzeGame: async (id) => {
    const key = profile;
    const { value, defaultValue } = $("batch-form").elements.depth;
    await core("analyze", key, id, value || defaultValue || 12);
    const wait = async () => {
      for (;;) {
        if (key !== profile) return;
        const st = await core("analysisStatus", key, id).catch(() => null);
        if (!st?.job || !["queued", "running"].includes(st.job.state)) {
          if (key === profile && view === "insights") await loadInsights().catch(showError);
          return;
        }
        await new Promise((r) => setTimeout(r, 400));
      }
    };
    wait();
  },
  onSavedReview: () => {
    if (view === "review") views.review().catch(showError);
  },
});

let insightsRequest = 0;
let selectedClockControl = null;
async function loadInsights() {
  const mine = ++insightsRequest;
  const key = profile;
  const params = filterParams();
  const [data, clockData, endgameData, structureData, courseData, adjusted] = await Promise.all([
    core("insights", key, params),
    core("timeManagement", key, params),
    core("endgameReport", key, params),
    core("structureReport", key, params),
    core("courseReport", key, params),
    core("adjustedOpenings", key, params),
  ]);
  if (mine !== insightsRequest || key !== profile) return;
  const recommend = guard(async ({ eco, color }) => {
    const decision = await core("openingDecision", key, params, eco, color);
    if (mine !== insightsRequest || view !== "insights" || key !== profile) return;
    exploreFrom(decision.path, undefined, color, decision.context);
    goExplorer();
  });
  const board = {
    openPosition: async (item) => {
      if (key !== profile) return;
      showView("games");
      await openGame(item.gameId, item.ply);
      scrollToGame();
    },
    practicePosition: async (item) => {
      if (key !== profile) return;
      showView("games");
      await openGame(item.gameId, item.ply);
      if (game?.id === item.gameId && !$("practice-show").disabled) showSetup(true);
    },
    replay: (tasks) => { stopPlaying(); return daily.replay(tasks, "Where it was lost"); },
    mark: (position, slip) => core("markSlip", key, position, slip),
    analyze: guard(async () => {
      const { value, defaultValue } = $("batch-form").elements.depth;
      renderBatch(await core("analyzeBatch", key, params, 500, value || defaultValue || 12, "new"));
      pollBatch(key).catch(showError);
      $("batch").scrollIntoView({ block: "center" });
    }),
  };
  renderInsights(data, showGames, recommend, {
    data: clockData,
    selectedControl: selectedClockControl,
    loadReview: (control, report, through) => core("clockReview", key, params, control, report, through),
    onSelectControl: (control) => { selectedClockControl = control; },
    markSeen: (position) => core("markSeen", key, position),
    openPosition: async (item) => {
      if (key !== profile) return;
      if (item.position) await core("markSeen", key, item.position);
      if (key !== profile) return;
      showView("games");
      await openGame(item.gameId, item.ply);
      scrollToGame();
    },
    startDrill: (items) => clockDrill.open(items),
  }, {
    data: endgameData,
    openPosition: async (item) => {
      if (key !== profile) return;
      const ply = item.slip?.ply ?? item.entryPly;
      const pos = item.slip?.position ?? item.position;
      if (pos) await core("markSeen", key, pos).catch(() => {});
      if (key !== profile) return;
      showView("games");
      await openGame(item.gameId, ply);
      scrollToGame();
    },
    startDrill: (pack) => endgameDrill.open(pack),
    analyzeMissing: async () => {
      const { value, defaultValue } = $("batch-form").elements.depth;
      renderBatch(await core("analyzeBatch", key, params, 500, value || defaultValue || 12, "new"));
      pollBatch(key).catch(showError);
    },
  }, {
    data: structureData, ...board,
  }, { data: courseData, ...board }, adjusted);
}

const goExplorer = guard(async () => {
  stopPlaying();
  showView("openings");
  await loadOpenings();
  if (view === "openings") $("tree").scrollIntoView({ block: "start" });
});
$("start-book").onclick = () => { resetOpenings(); goExplorer(); };

const boardBook = createBook("board-book", follow);
function selectPanel(name) {
  for (const [key, id] of Object.entries({ moves: "moves", book: "game-book", tools: "board-tools" })) {
    $("show-" + key).setAttribute("aria-pressed", String(name === key));
    $(id).hidden = name !== key;
  }
  if (name === "book") boardBook(shownFen()).catch(showError);
  if (name === "moves") markCurrentMove();
}
for (const key of ["moves", "book", "tools"]) $("show-" + key).onclick = () => selectPanel(key);
function disclose(trigger, content, open = $(content).hidden) {
  $(content).hidden = !open;
  $(trigger).setAttribute("aria-expanded", String(open));
}
$("show-filters").onclick = () => disclose("show-filters", "filter-panel");
$("pv-settings").onclick = () => disclose("pv-settings", "pv-options");

let trendsRequest = 0;
async function loadTrends() {
  const mine = ++trendsRequest;
  const key = profile;
  const gap = $("session-gap");
  const gapValue = gap.value && gap.checkValidity() ? gap.value : undefined;
  const params = filterParams();
  const [data, habits] = await Promise.all([
    core("trends", key, params, gapValue),
    core("habitsReport", key, params, gapValue),
  ]);
  if (mine === trendsRequest && key === profile) {
    renderTrends(data, showGames, {
      openOpenings: guard(async () => {
        showView("openings");
        openReport("positions");
        await loadOpenings();
        if (view === "openings") openReport("positions");
      }),
      habits,
      profileKey: key,
      openGame: async (id) => {
        if (key !== profile) return;
        showView("games");
        await openGame(id, 0);
        scrollToGame();
      },
    });
  }
}

$("session-gap").value = localStorage.getItem("session-gap") ?? $("session-gap").value;
$("session-gap").addEventListener("change", guard(async () => {
  if (!$("session-gap").value || !$("session-gap").reportValidity()) return;
  localStorage.setItem("session-gap", $("session-gap").value);
  await loadTrends();
}));

setupLive({ redraw: renderEval, follow, arrow(move) { arrow = move; renderBoard(); } });
initStudy({
  planChanged: () => daily.refresh().catch(showError),
  state: () => ({ game, profile, ply, line, flipped, beforePractice, practice: practice(), view }),
  openGame, branch, filters: filterParams, saveFile, renderBoard, renderEval, renderMoves, stopPlaying,
  review: () => { showView("review"); return views.review(); },
});
$("move-form").addEventListener("submit", guard(async () => {
  const input = $("move-form").elements.move;
  const fen = shownFen();
  const move = typedMove(input.value, await core("legalMoves", fen, game.variant, game.chess960));
  if (game && shownFen() === fen && !game.puzzle && !practice()) {
    tryMove(move);
    input.value = "";
  }
}));

setUpPuzzles({
  profile: () => profile, filters: filterParams, openGame, game: () => game,
  /** Put a puzzle on the board. False if the player wants to go on with unsaved notes. */
  open(puzzle) {
    if (!leaveGame()) return false;
    gameRequest++;  // drop a game that is still loading
    analysisPoll++;
    showOnBoard(puzzle);
    $("scrub").max = game.moves.length;
    $("moves").replaceChildren();
    return true;
  },
  showLast: () => show(game.moves.length),
  tryOut(move) { line = [move]; renderPosition(); },
  tried: () => line?.[0],
  endPuzzle(over) { game.over = over; game.checked = true; legal = []; renderBoard(); },
  batchRunning: () => batchRunning,
  /** Analyze the filtered games that have no analysis at all. The panel above the tabs follows it. */
  async analyseRest() {
    const { value, defaultValue } = $("batch-form").elements.depth;
    renderBatch(await core("analyzeBatch", profile, filterParams(), 500, value || defaultValue, "new"));
    pollBatch(profile).catch(showError);
  },
});

setUpGraph({ game: () => (game?.puzzle ? null : game), ply: () => ply, jump, moveName });

setUpPractice({
  position: () => ({ fen: shownFen(), chess960: Boolean(game.chess960), side: game.color ?? (shownFen().split(" ")[1] === "w" ? "white" : "black") }),
  enter({ side }) {
    stopPlaying();
    beforePractice = { line, flipped };
    flipped = side === "black";
    $("game").classList.add("practice");
    $("board").scrollIntoView({ block: "nearest" }); // on a phone the form is below it
  },
  /** Practice moves follow whatever was being tried on the board. */
  draw(moves, hint = null) {
    if (hint) { arrow = hint; renderBoard(); return; }
    line = [...(beforePractice.line ?? []), ...moves];
    if (!line.length) line = null;
    renderPosition();
  },
  leave() {
    ({ line, flipped } = beforePractice);
    $("game").classList.remove("practice");
    renderPosition();
    drawGraph(); // the window may have a new size
  },
});

setupPlanSaver(() => profile);
setUpOpenings({
  profile: () => profile, filters: filterParams, showGames, saveFile,
  async openGame(id, startPly) {
    showView("games"); // the tree takes the place of the game
    await openGame(id, startPly);
    $("board").scrollIntoView({ block: "nearest" });
  },
  async analyze(color) {
    const key = profile, { value, defaultValue } = $("batch-form").elements.depth;
    renderBatch(await core("analyzeBatch", key, { ...filterParams(), color }, 500, value || defaultValue || 12, "new"));
    pollBatch(key).catch(showError);
  },
});

// --- Batch analysis --------------------------------------------------------

let batchPoll = 0;
async function pollBatch(key) {
  const mine = ++batchPoll;
  let wasRunning = false, known = 0;
  while (mine === batchPoll && key === profile) {
    const status = await core("batchStatus", key).catch((error) => { showError(error); });
    if (!status || mine !== batchPoll) return;
    renderBatch(status);
    const analyzed = status.batch?.done ?? 0;
    if (status.batch?.state !== "running") {
      if (wasRunning) {
        if (game?.id) pollAnalysis(game.id);  // it may have been one of them
        await (filterParams().analyzed ? loadGames() : Promise.all([markAnalyzed(), describeBatch(), loadLatest()])).catch(showError);
        await views[view]().catch(showError);
      }
      return;
    }
    if (wasRunning && analyzed !== known) {
      await markAnalyzed().catch(showError);
      if (view === "puzzles") await loadCoverage().catch(showError);
    }
    known = analyzed;
    wasRunning = true;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

// A phone that locks itself stops the engine, so keep the screen on while it works.
let awake = null, refused = false;
async function keepAwake(on) {
  if (!on) { const lock = awake; awake = null; return lock?.release?.(); }
  if (awake || refused || document.hidden || !navigator.wakeLock) return;
  awake = {}; // on its way
  try {
    const lock = await navigator.wakeLock.request("screen");
    if (!awake) return lock.release();
    awake = lock;
    lock.addEventListener("release", () => { if (awake === lock) awake = null; });
  } catch { awake = null; refused = true; } // low battery, or not allowed: ask again on the next visit
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) { refused = false; keepAwake(batchRunning); } });

let batchRunning = false;
function renderBatch({ batch, default_depth: depth }) {
  for (const input of [$("batch-form").elements.depth, $("analyse-depth")]) {
    if (!input.value) input.value = depth;
  }
  const running = batchRunning = batch?.state === "running";
  keepAwake(running).catch(console.error);
  $("sync-analyze").hidden = running || !fresh;
  $("puzzle-analyse").disabled = running;
  $("puzzle-batch-note").hidden = !running;
  $("show-batch").disabled = running;
  $("batch").hidden = !batch;
  if (!batch) return;
  if (running) togglePanel($("show-batch"), $("batch-form"), false);
  $("batch-cancel").hidden = $("batch-progress").hidden = !running;
  const finished = batch.done + batch.failed;
  const { current, which, running: busy, partial } = batch;
  $("batch-progress").max = batch.total || 1;
  $("batch-progress").value = finished + partial;
  const games = (n) => `${n} ${n === 1 ? "game" : "games"}`;
  let text;
  if (running && batch.paused) {
    text = `Paused while you practice, after ${finished} of ${batch.total} games. It goes on when you exit.`;
  } else if (running) {
    const first = Math.min(finished + 1, batch.total);
    text = `Analyzing ${busy > 1 ? `games ${first}–${Math.min(finished + busy, batch.total)}` : `game ${first}`} of ${batch.total} at depth ${batch.depth}`;
    if (current?.total && busy < 2) text += `: ${current.game}, position ${current.done} of ${current.total}`;
    if (batch.done) {
      const left = (batch.seconds / batch.done) * (batch.total - finished - partial) / Math.max(1, busy);
      text += left < 90 ? `. About ${Math.max(5, Math.round(left / 5) * 5)} s left.` : `. About ${Math.round(left / 60)} min left.`;
    }
  } else if (!batch.total) {
    text = which === "deeper" ? `Nothing to do: no analyzed game here is less deep than ${batch.depth}.`
      : which === "new" && batch.already_analyzed ? `Nothing to do: ${batch.already_analyzed === 1 ? "the game is" : `all ${batch.already_analyzed} games are`} analyzed.`
      : batch.already_analyzed ? `Nothing to do: all ${games(batch.already_analyzed)} already have depth ${batch.depth} or more.`
      : "Nothing to do: no game that Stockfish can analyze matches these filters.";
  } else {
    text = { done: "Finished", cancelled: "Cancelled", failed: "Stopped" }[batch.state] + `: ${games(batch.done)} analyzed`;
    if (batch.failed) text += `, ${batch.failed} failed (${batch.error})`;
    text += ".";
    if (batch.already_analyzed && which !== "deeper") text += which === "new" ? ` ${games(batch.already_analyzed)} ${batch.already_analyzed === 1 ? "was" : "were"} analyzed before.`
      : ` ${games(batch.already_analyzed)} already had depth ${batch.depth} or more.`;
  }
  $("batch-text").textContent = text;
}

/** What pressing Start would do, before it is pressed. */
let batchRequest = 0;
async function describeBatch() {
  const form = $("batch-form"), { which, max_games: most, depth } = form.elements;
  if (form.hidden) return;
  const mine = ++batchRequest, params = filterParams(), deeper = which.value === "deeper";
  const { games, analyzed, waiting, shallower } = await core("analysisCoverage", profile, params, Number(depth.value) || 0);
  if (mine !== batchRequest) return;
  const open = deeper ? shallower : waiting, n = Math.min(open, Number(most.value) || 0), filtered = Object.keys(params).length > 0;
  const next = n === 1 ? "the newest one" : `the newest ${n}`, number = (value) => value.toLocaleString();
  const matching = `${number(games)} ${games === 1 ? "game" : "games"}${filtered ? " that match your filters" : ""}`;
  $("batch-about").replaceChildren(el("strong", { textContent: `${number(analyzed)} of ${matching} analyzed.` }), " " + (
    deeper ? (open ? `${number(open)} of them ${open === 1 ? "is" : "are"} less deep than ${depth.value}. Start takes ${next} again.` : `None is less deep than ${depth.value || "that"}. Choose a higher depth to look deeper.`)
      : open ? `Start takes ${next} of the ${number(open)} left.` : games === analyzed ? "Nothing is left to do." : "The others can’t be analyzed."));
  form.querySelector(".primary").disabled = !open;
}
$("batch-form").addEventListener("input", () => describeBatch().catch(showError));
$("show-batch").addEventListener("click", guard(() => { disclose("show-batch", "batch-form"); return describeBatch(); }));
$("batch-form").addEventListener("submit", guard(async () => {
  const { max_games: games, depth } = $("batch-form").elements;
  renderBatch(await core("analyzeBatch", profile, filterParams(), games.value, depth.value, $("batch-form").elements.which.value));
  togglePanel($("show-batch"), $("batch-form"), false);
  await pollBatch(profile);
}));
$("batch-cancel").addEventListener("click", guard(async () => {
  renderBatch(await core("cancelAnalysis", profile));
  if (game?.id) pollAnalysis(game.id);
}));

// --- Events ----------------------------------------------------------------

describeView();
setupBack();
setupInstall();
setupDue();
const engines = $("batch-form").elements.engines;
engines.append(el("option", { value: "", textContent: `Automatic (${usual})` }),
  ...Array.from({ length: Math.max(1, Math.min(8, cores - 1)) }, (_, i) => el("option", { value: i + 1, textContent: `${i + 1} ${i ? "games" : "game"}` })));
engines.value = localStorage.getItem("engines") ?? "";

const setEngines = () => core("setEngines", Number(engines.value) || usual).catch(showError);
engines.addEventListener("change", () => { localStorage.setItem("engines", engines.value); setEngines(); });
setEngines();
$("auto-sync").checked = localStorage.getItem("auto-sync") !== "off";
$("auto-sync").addEventListener("change", () => localStorage.setItem("auto-sync", $("auto-sync").checked ? "on" : "off"));
$("auto-analyze").checked = localStorage.getItem("auto-analyze") === "on";
$("auto-analyze").addEventListener("change", () => localStorage.setItem("auto-analyze", $("auto-analyze").checked ? "on" : "off"));
$("back-games").addEventListener("click", guard(() => backToList()));
$("game-newer").addEventListener("click", () => goToNeighbor(-1));
$("game-older").addEventListener("click", () => goToNeighbor(1));
$("show-menu").addEventListener("click", () => {
  const open = document.querySelector("header").classList.toggle("menu-open");
  $("show-menu").setAttribute("aria-expanded", String(open));
});
$("start-chesscom").addEventListener("click", () => $("sync").click());
for (const [id, form] of [["start-lichess", "lichess-form"], ["start-pgn", "pgn-form"]]) {
  $(id).addEventListener("click", () => {
    togglePanel($("show-import"), $("import-panel"), true);
    $(form).querySelector("input").focus();
    $(form).scrollIntoView({ block: "center" });
  });
}
$("start-restore").addEventListener("click", () => {
  if ($("backup-form").hidden) $("show-backup").click();
  $("restore-backup").scrollIntoView({ block: "center" });
});

$("show-new").addEventListener("click", () => togglePanel($("show-new"), $("new-form"), $("new-form").hidden));

$("new-form").addEventListener("submit", guard(async () => {
  const form = $("new-form");
  const created = await core("createProfile", form.username.value);
  form.reset();
  togglePanel($("show-new"), form, false);
  // Ask the browser not to delete this site's data when the disk fills up.
  navigator.storage?.persist?.().catch(() => {});
  await loadProfiles(created.key);
}));

$("profile").addEventListener("change", guard(async () => {
  if (!leaveGame()) {
    $("profile").value = profile;
    return;
  }
  annotationsDirty = false;
  await openProfile($("profile").value);
}));
$("sync").addEventListener("click", guard(() => startSync("syncChesscom")));

for (const [name, panel] of [["import", "import-panel"], ["backup", "backup-form"]]) {
  const button = $(`show-${name}`), form = $(panel);
  button.addEventListener("click", () => {
    togglePanel(button, form, form.hidden);
    if (name === "backup" && !form.hidden) refreshSummary().catch(showError);
  });
}

let snapshotRequest = 0;
async function refreshSummary() {
  const key = profile, mine = ++snapshotRequest;
  $("saved-profile").textContent = profileName() + " · This browser";
  $("profile-counts").replaceChildren("Checking saved records…");
  const last = localStorage.getItem("last-export-" + key);
  const full = localStorage.getItem("last-full-" + key);
  const stale = full && Date.now() - Date.parse(full) >= 30 * 86400000;
  $("last-export").classList.toggle("stale", Boolean(stale));
  $("last-export").textContent = (last && last !== full ? "Last export requested " + new Date(last).toLocaleString() + ". " : "")
    + (full ? "Full backup requested " + new Date(full).toLocaleDateString() + "." : "No full backup requested on this device yet.")
    + (stale ? " It’s been at least 30 days. Save a fresh copy." : "");
  $("storage-usage").textContent = $("storage-state").textContent = "";
  $("persist-storage").hidden = true;
  await study.flush();
  const [counts, persistent, space] = await Promise.all([core("profileSummary", key),
    navigator.storage?.persisted?.().catch(() => undefined), navigator.storage?.estimate?.().catch(() => null)]);
  if (mine !== snapshotRequest || profile !== key) return;
  const labels = { games: "Games", analyzed: "Games analyzed", puzzles: "Puzzle attempts",
    positions: "Saved positions", drills: "Rated drills", practice: "Practice attempts", repertoire: "Repertoire positions", sets: "Puzzle sets" };
  $("profile-counts").replaceChildren(...Object.entries(labels).map(([id, name]) =>
    el("div", {}, el("dt", { textContent: name }), el("dd", { textContent: counts[id].toLocaleString() }))));
  $("storage-state").textContent = persistent ? "Persistent storage is enabled. Clearing site data still removes this profile."
    : "Your browser may remove site data if storage runs low. Keep a backup.";
  $("persist-storage").hidden = Boolean(persistent) || !navigator.storage?.persist;
  if (space?.quota && Number.isFinite(space.usage)) {
    const size = (bytes) => bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(1) + " GiB" : (bytes / 1024 ** 2).toFixed(1) + " MiB";
    $("storage-usage").textContent = `Site storage · About ${size(space.usage)} of ${size(space.quota)} used across all profiles.`;
  }
}
$("refresh-profile").addEventListener("click", guard(refreshSummary));
$("persist-storage").addEventListener("click", guard(async () => {
  const allowed = await navigator.storage.persist().catch(() => false);
  await refreshSummary();
  if (!allowed) $("storage-state").textContent = "This browser didn’t grant persistent storage. Keep a full backup.";
}));

// Games of a second player would mix into every statistic, so ask first.
function confirmPlayer(player) {
  const { username, lichess_username: lichess } = profiles.find((p) => p.key === profile);
  const names = [username, lichess].filter(Boolean);
  return names.some((name) => name.toLowerCase() === player.toLowerCase()) || !lichess
    || confirm(`This profile has games of ${names.join(" and ")}. Add games of ${player} as well?`);
}

async function importGames(method, player, ...args) {
  if (!confirmPlayer(player)) return;
  togglePanel($("show-import"), $("import-panel"), false);
  const key = profile;
  await startSync(method, player, ...args);
  profiles = await core("profiles");  // the Lichess name is remembered once it has worked
  if (key === profile) $("pgn-form").elements.file.value = "";
}

$("lichess-form").addEventListener("submit", guard(() =>
  importGames("syncLichess", $("lichess-form").elements.username.value.trim())));
$("pgn-form").addEventListener("submit", guard(() => {
  const { username, file } = $("pgn-form").elements;
  return importGames("importPgn", username.value.trim(), file.files[0]);
}));

function backupTask(status, work) {
  return guard(async () => {
    const key = profile, output = $("backup-result");
    const buttons = [$("export-data"), $("export-archive"), $("restore-backup")];
    if (buttons.some((b) => b.disabled)) return;
    for (const b of buttons) b.disabled = true;
    output.removeAttribute("data-error");
    output.textContent = status;
    try {
      if (annotationsDirty) throw new Error("Save the current game notes before using Backup.");
      await study.flush();
      if (profile === key) await work(key);
    } catch (error) {
      if (profile === key) {
        output.setAttribute("data-error", "");
        output.textContent = error.message;
      }
    } finally {
      for (const b of buttons) b.disabled = false;
    }
  });
}

function downloadBackup(full) {
  return backupTask("Preparing your backup…", async (key) => {
    const data = await core("backupFile", key, full);
    if (key !== profile) return;
    const kind = full ? "full_backup" : "user_data";
    saveFile(data.blob, `${data.username}_${kind}_${today()}.json`);
    localStorage.setItem("last-export-" + key, data.exported_at);
    if (full) { localStorage.setItem("last-full-" + key, data.exported_at); $("backup-reminder").hidden = true; }
    $("backup-result").textContent = (full ? "Full backup" : "Progress export") + " requested. Check your downloads before clearing any data.";
    await refreshSummary();
  });
}
$("export-archive").onclick = downloadBackup(true);
$("export-data").onclick = downloadBackup(false);
$("backup-form").addEventListener("submit", backupTask("Checking and restoring your backup…", async (key) => {
  const file = $("backup-form").elements.file.files[0];
  let n = await core("restoreFile", key, file);
  if (profile !== key) return;
  if (n.confirmProfile) {
    if (!confirm(`This backup is from ${n.confirmProfile}. Merge it into ${profileName()}?`)) {
      $("backup-result").textContent = "Restore canceled.";
      return;
    }
    n = await core("restoreFile", key, file, n.confirmProfile);
    if (profile !== key) return;
  }
  let text = "";
  if (n.games !== undefined) {
    profiles = await core("profiles");
    if (profile !== key) return;
    $("lichess-form").elements.username.value = profiles.find((p) => p.key === key).lichess_username;
    text = `Full backup restored. ${n.games} new ${n.games === 1 ? "game" : "games"}, ${n.existing} already here. `;
    if (n.different) text += `Kept ${n.different} local game versions and skipped analyses of different moves. `;
    if (n.indexPending) text += "Records saved. Position indexing is incomplete. Check available storage and import this file again. ";
  }
  text += `Added ${n.notes} notes, ${n.tags} tags, ${n.saved_filters} saved filters, ${n.puzzle_attempts} puzzle attempts `
    + `and ${n.analyses} analyses.`;
  if (n.kept_newer) text += ` Kept ${n.kept_newer} that you had edited more recently.`;
  if (n.repertoire) text += ` Restored ${n.repertoire} repertoire ${n.repertoire === 1 ? "position" : "positions"}.`;
  if (n.sets || n.labels) text += ` Restored ${n.sets ?? 0} puzzle sets and ${n.labels ?? 0} personal labels.`;
  if (n.studies) {
    text += ` Restored ${n.studies} saved positions.`;
    if (game?.id) {
      const current = game;
      const restored = await core("studyGame", key, current.id);
      if (profile !== key) return;
      current.studies = restored.studies;
      if (game === current) {
        study.position();
        renderBoard();
        renderMoves();
      }
    }
  }
  if (n.unknown_games) text += ` ${n.unknown_games} games aren't in this profile yet: sync them, then import again.`;
  $("backup-result").textContent = text;
  await refreshSummary();
  await Promise.all([loadFacets(), loadSavedFilters(), loadView()]);
}));

$("download").addEventListener("click", guard(async () => {
  saveFile(await core("gamesPgn", profile, filterParams()), `${profileName()}_filtered_${today()}.pgn`);
}));

let typing;
let lastFilters = "";
const refilter = guard(async () => {
  clearTimeout(typing);
  offset = 0;
  lastFilters = JSON.stringify(filterParams());
  await loadView();
});
// Typing is followed by a change event on leaving the field: search only once.
const refilterIfChanged = () => { if (JSON.stringify(filterParams()) !== lastFilters) refilter(); };
const edited = () => { showSaved(saved); updateFilterControls(); };  // no longer the saved filter

$("add-filter").addEventListener("change", (event) => {
  event.stopPropagation();
  addExtra($("add-filter").value);
  showSaved(saved);
  refilterIfChanged();
});
$("filters").addEventListener("change", () => { edited(); refilterIfChanged(); });
$("filters").addEventListener("submit", (event) => { event.preventDefault(); refilter(); });
$("filters").addEventListener("input", (event) => {
  if (event.target.matches("select")) return;
  clearTimeout(typing);
  typing = setTimeout(() => { showSaved(saved); refilterIfChanged(); }, 400);
});
$("clear").addEventListener("click", () => { setFilters({}); showSaved(saved); refilter(); });

$("saved-filter").addEventListener("change", () => {
  const chosen = saved.find((f) => f.name === $("saved-filter").value);
  setFilters(chosen ? chosen.params : {});
  $("delete-filter").disabled = !chosen;
  refilter();
});
let saveName = "";
$("show-save").addEventListener("click", () => {
  const form = $("save-form");
  togglePanel($("show-save"), form, form.hidden);
  form.elements.name.value = $("saved-filter").value || saveName;
});
$("save-form").addEventListener("submit", guard(async () => {
  saveName = $("save-form").elements.name.value.trim();
  showSaved(await core("saveFilter", profile, saveName, filterParams()), saveName);
  togglePanel($("show-save"), $("save-form"), false);
}));
$("delete-filter").addEventListener("click", guard(async () => {
  const name = $("saved-filter").value;
  if (!confirm(`Delete the saved filter "${name}"?`)) return;
  showSaved(await core("deleteFilter", profile, name));
}));
$("newer").addEventListener("click", guard(async () => { offset = Math.max(0, offset - PAGE_SIZE); await loadGames(); }));
$("older").addEventListener("click", guard(async () => { offset += PAGE_SIZE; await loadGames(); }));

enableDragging($("board"), {
  // With a finger only in practice, where the board doesn't scroll the page: see style.css.
  canDrag: (square, event) => !study.drawing() && (event.pointerType === "mouse" || practice()) && legal.some((move) => move.from === square),
  pickUp(square) { picked = square; $("promotion").hidden = true; renderBoard(); },
  drop(square) {
    if (square && legal.some((move) => move.from === picked && move.to === square)) return clickSquare(square);
    picked = null;
    renderBoard();
  },
});
$("board").addEventListener("click", (event) => {
  const square = event.target.closest(".square");
  if (square && !study.tap(square.dataset.square)) clickSquare(square.dataset.square);
});
$("first").addEventListener("click", () => jump(0));
$("prev").addEventListener("click", () => { stopPlaying(); step(-1); });
$("next").addEventListener("click", () => { stopPlaying(); step(1); });
$("last").addEventListener("click", () => jump(game.moves.length));
$("play").addEventListener("click", togglePlay);
$("scrub").addEventListener("input", () => jump(Number($("scrub").value)));
$("end-line").addEventListener("click", () => show(ply));
$("playback").addEventListener("change", changePlayback);
$("playback").addEventListener("submit", (event) => event.preventDefault());
$("find-position").addEventListener("click", guard(async () => {
  setFilters({ position: shownFen() });
  disclose("show-filters", "filter-panel", true);
  showSaved(saved);
  showView("games");
  await loadView();
  $("filters").scrollIntoView({ block: "nearest" });  // the list is below the board on small screens
}));
$("explore-position").addEventListener("click", guard(async () => {
  exploreFrom([...game.moves.slice(0, ply), ...(line ?? []).map((move, i) => {
    const before = i ? line[i - 1].fen : game.fens[ply];
    const [, turn, , , , number] = before.split(" ");
    return { ...move, number: Number(number), color: turn === "w" ? "white" : "black" };
  })].map((move, i) => ({ ...move, fen: move.fen ?? game.fens[i + 1] })), game.fens[0], game.color);
  stopPlaying();
  showView("openings");
  await loadOpenings();
  $("openings-view").scrollIntoView({ block: "start" });
}));
$("flip").addEventListener("click", () => { flipped = !flipped; renderBoard(); renderPlayers(); renderEval(); });

// --- Keyboard shortcuts ----------------------------------------------------

/** Open the next (1) or previous (-1) game of the filtered list, turning its page if needed. */
async function openNeighbor(by) {
  const ids = () => [...$("games").rows].flatMap((row) => row.dataset.id ?? []).map(Number);
  let next = neighbor(ids(), opening ?? game?.id, by, { newer: offset > 0, older: !$("older").disabled });
  if (next?.page) {
    offset = Math.max(0, offset + by * PAGE_SIZE);
    await loadGames();
    next = { index: by > 0 ? 0 : ids().length - 1 };
  }
  const row = next && $("games").rows[next.index];
  if (!row) return;
  row.click();
  // Where the board is above the list, scrolling to the row would hide the board.
  if (view === "games" && matchMedia("(min-width: 1101px)").matches) row.scrollIntoView({ block: "nearest" });
}

let turning = false; // one page at a time
const goToNeighbor = guard(async (by) => {
  if (turning) return;
  turning = true;
  try { await openNeighbor(by); } finally { turning = false; }
});

function toggleHelp() {
  if ($("shortcuts").open) $("shortcuts").close(); else $("shortcuts").showModal();
}
$("show-shortcuts").addEventListener("click", toggleHelp);
$("shortcuts").addEventListener("click", (event) => { if (event.target === $("shortcuts")) toggleHelp(); }); // beside the window

// A button keeps the focus after a click. Space should then still play, not press it again.
let clicked = null;
document.addEventListener("pointerdown", (event) => { clicked = event.target.closest?.("button, a, summary") ?? null; });

document.addEventListener("keydown", (event) => {
  if (document.querySelector("dialog[open]:not(#shortcuts)")) return;
  const action = shortcutFor(event, {
    view, game: Boolean(game), puzzle: Boolean(game?.puzzle), practice: Boolean(practice()), help: $("shortcuts").open,
    clicked: clicked !== null && clicked === document.activeElement,
  });
  if (!action || $("main").hidden) return;
  event.preventDefault();
  if (action === "help") return toggleHelp();
  if (action === "tags") {
    $("game-notes").open = true;
    return $("annotations").elements.tags.focus();
  }
  if (action.startsWith("tree-")) return openingsKey(event.key);
  if (action === "next-game" || action === "previous-game") return goToNeighbor(action === "next-game" ? 1 : -1);
  if (action === "play") document.activeElement.blur(); // or letting go of Space presses the button in Firefox
  $(action).click();
});

$("annotations").addEventListener("input", () => { annotationsDirty = true; $("saved").textContent = "Not saved yet"; });
$("annotations").addEventListener("submit", guard(async () => {
  const form = $("annotations"), id = game.id;
  const tags = await core("saveAnnotations", profile, id, form.note.value, form.tags.value.split(","));
  if (game?.id === id) {
    annotationsDirty = false;
    form.tags.value = tags.join(", ");
    $("saved").textContent = "Saved";
  }
  await Promise.all([loadFacets(), loadGames()]);
}));
window.addEventListener("beforeunload", (event) => { if (annotationsDirty || study.writing()) event.preventDefault(); });

$("analyse").addEventListener("click", guard(async () => {
  const id = game.id;
  const status = await core("analyze", profile, id, $("analyse-depth").value);
  if (game?.id !== id) return;
  renderAnalysis(status);
  pollAnalysis(id);
}));

$("analyse-depth").addEventListener("input", () => { if (analysisState && game?.id) renderAnalysis(analysisState); });

if (SOURCE_REPO_URL) {
  $("source-link").href = SOURCE_REPO_URL;
  $("source").hidden = false;
}
restorePlayback();
started.then(() => loadProfiles()).catch(showError);

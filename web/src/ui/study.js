import { legalMoves } from "../core/legal.js";
import { expandLine } from "../core/studies.js";
import { positionKey } from "../core/position.js";
import { drawBoard, parseFen } from "./board.js";
import { core } from "./core.js";
import { $, el, formatDate, guard, showError } from "./dom.js";
import { setupBlind, startBlind } from "./blind.js";
import { studyPgn } from "./study-pgn.js";
import { offerExplore } from "./explore.js";

let page, active, pinned, inkStart, rightStart;
let drawing = false, inboxRows = [], inboxSerial = 0, pending = 0;
let writes = Promise.resolve();
const fields = () => [...$("study-form").elements].filter((input) => input.name);
const supported = (g) => g?.id && g.variant === "chess" && g.fens.length;
const pathOf = (moves) => (moves ?? []).map((m) => m.uci).join(" ");
const same = (a, b) => a.ply === b.ply && a.path === b.path;
const expand = (s) => expandLine(s.root, s.path, s.chess960);
const finalFen = (s) => expand(s).at(-1)?.fen ?? s.root;
const label = (s) => {
  const [, turn, , , , num] = s.root.split(" ");
  return num + (turn === "w" ? "." : "…") + (s.path ? " " + expand(s).map((m) => m.san).join(" ") : " " + (turn === "w" ? "White" : "Black") + " to move");
};
const button = (name, fn, className = "") => {
  const b = el("button", { type: "button", className, textContent: name });
  b.addEventListener("click", guard(fn));
  return b;
};

function snapshot(game, ply, line, flipped) {
  const path = pathOf(line);
  const saved = game.studies.find((s) => s.ply === ply && s.path === path);
  return saved ?? { revision: game.revision, root: game.fens[ply], chess960: game.chess960,
    ply, path, flipped, marks: [], pinned: false, due: 0, updated: 0, attempts: [], reviews: [] };
}

function selected() {
  const { game, ply, line, flipped, practice, beforePractice } = page.state();
  if (!supported(game)) return null;
  return practice ? snapshot(game, ply, beforePractice.line, beforePractice.flipped) : snapshot(game, ply, line, flipped);
}

// Save immutable copies in edit order, even if the player changes games
// before a transaction finishes. Only the board that initiated a write gets
// its status updated. Failed edits remain in memory for an explicit retry.
function store(study, remove = false) {
  const { game, profile, flipped, practice } = page.state();
  const index = game.studies.findIndex((s) => same(s, study));
  const record = { ...study, flipped: practice ? study.flipped : flipped,
    updated: Math.max(Date.now(), (game.studies[index]?.updated ?? 0) + 1) };
  if (!remove) {
    if (index < 0) game.studies.push(record);
    else game.studies[index] = record;
  }
  if (active && same(active, record)) {
    active = record;
    $("study-status").textContent = "Saving…";
  }
  pending++;
  const task = writes.then(() => core(remove ? "deleteStudy" : "saveStudy", profile, game.id, record));
  writes = task.catch(() => {});
  return task.then(() => {
    if (remove) game.studies = game.studies.filter((s) => !same(s, record));
    if (page.state().game !== game) return;
    if (active === record) {
      $("study-status").textContent = "Saved on this device";
      $("review-delete").hidden = false;
      $("study-save").textContent = "Open review";
      if (!remove && page.state().view === "review" && pending === 1) renderDetails();
    }
    if (index < 0 || remove) {
      page.renderMoves();
      if (page.state().view === "review") page.planChanged();
    }
    if (remove) { active = null; position(); page.renderBoard(); }
    if (page.state().view === "review" && pending === 1) return inbox();
  }, (error) => {
    if (active === record) $("study-status").textContent = "Not saved · try again";
    throw error;
  }).finally(() => { pending--; });
}

async function inbox() {
  const mine = ++inboxSerial;
  const { profile } = page.state();
  const rows = await core("reviewInbox", profile, page.filters());
  if (mine !== inboxSerial || page.state().profile !== profile) return;
  inboxRows = rows;
  renderInbox();
}

function visibleRows() {
  const needle = $("review-search").value.trim().toLowerCase(), scope = $("review-scope").value;
  return inboxRows.filter((s) => {
    if (scope === "game" && s.game_id !== page.state().game?.id) return false;
    if (scope === "due" && (s.stale || s.due > Date.now())) return false;
    if (scope === "pinned" && !s.pinned) return false;
    return !needle || [s.players, ...fields().map((f) => s[f.name]), label(s)].join(" ").toLowerCase().includes(needle);
  });
}

const dueRows = () => visibleRows().filter((s) => !s.stale && s.due <= Date.now()).sort((a, b) => (a.due || Infinity) - (b.due || Infinity));

function renderInbox() {
  const rows = visibleRows(), due = dueRows().length;
  $("review-count").textContent = rows.length ? `${rows.length} saved · ${due} due or new · Game filters apply`
    : "No matching positions. Open a game and choose Save for review, or broaden your filters.";
  $("review-due").disabled = !due;
  $("review-list").replaceChildren(...rows.map((s) => {
    const heading = el("strong", { textContent: (s.pinned ? "★ " : "") + (s.title || label(s)) });
    const info = el("span", { className: "hint", textContent: [s.players, formatDate(s.end), s.theme,
      s.stale ? "Game changed" : s.due > Date.now() ? "Next " + formatDate(s.due / 1000) : s.due ? "Due" : "New"].filter(Boolean).join(" · ") });
    const open = button("", () => visit(s), "study-open");
    open.append(heading, info);
    const action = button(s.stale ? "Reattach" : "Test", () => visit(s, !s.stale));
    return el("div", { className: "bar" }, open, action);
  }));
}

async function visit(s, blind = false) {
  const { game, profile } = page.state();
  if (game?.id !== s.game_id) await page.openGame(s.game_id, s.ply);
  const current = page.state().game;
  if (current?.id !== s.game_id || page.state().profile !== profile) return;
  if (s.revision !== current.revision) {
    const matches = current.fens.flatMap((f, i) => positionKey(f) === positionKey(s.root) ? [i] : []);
    if (!matches.length) throw new Error("The original board no longer appears in this game. The saved record remains in your backup.");
    const answer = prompt("The game changed. Copy this review to one matching half-move number? Matches: " + matches.join(", "), String(matches[0]));
    if (answer === null) return;
    const ply = Number(answer);
    if (!answer.trim() || !matches.includes(ply)) throw new Error("Choose one of the matching positions.");
    const copy = { ...s, revision: current.revision, root: current.fens[ply], ply };
    if (current.studies.some((other) => same(other, copy))) throw new Error("A review is already saved at that position.");
    await store(copy);
    s = copy;
  }
  if (page.state().game !== current) return;
  page.branch(s.ply, expand(s), [], s.flipped);
  if (blind) startBlind();
  else $("board").scrollIntoView({ block: "nearest" });
}

function position() {
  const { game, practice, line, ply, view } = page.state();
  const ready = supported(game) && !practice;
  $("review-editor").hidden = !ready;
  $("study-save").disabled = $("study-blind").disabled = !ready;
  $("study-continuations").replaceChildren();
  if (!ready) { active = null; return; }
  const s = selected();
  const saved = Boolean(s.updated);
  if (!active || !same(active, s) || active.updated !== s.updated) {
    inkStart = rightStart = null;
    active = s;
    for (const input of fields()) input.value = s[input.name] ?? "";
    $("study-status").textContent = saved ? "Saved on this device" : "Edits save automatically";
  }
  $("study-save").textContent = saved ? "Open review" : "Save for review";
  $("review-position").textContent = label(s);
  $("review-delete").hidden = !saved;
  $("review-star").setAttribute("aria-pressed", String(s.pinned));
  $("review-star").textContent = s.pinned ? "★ Pinned" : "☆ Pin";
  $("clear-marks").disabled = !s.marks.length;
  const alternatives = new Map();
  for (const other of game.studies) {
    if (other.ply !== ply || !other.path || (s.path && !other.path.startsWith(s.path + " "))) continue;
    const next = expand(other)[line?.length ?? 0];
    if (next) alternatives.set(next.uci, next);
  }
  if (alternatives.size) $("study-continuations").append("Saved replies",
    ...Array.from(alternatives.values(), (m) => button(m.san, () => page.branch(ply, [...(line ?? []), m]))));
  if (view === "review") {
    renderDetails();
    renderInbox();
  }
}

function renderDetails() {
  if (!active) return;
  const { game } = page.state(), s = active;
  const moments = [];
  const grades = game.analysis?.evals ?? [];
  for (const side of ["white", "black"]) {
    const ranked = grades.map((e, i) => ({ e, i })).filter(({ e, i }) => e.cpl > 0 && game.moves[i - 1]?.color === side)
      .sort((a, b) => b.e.cpl - a.e.cpl);
    if (ranked.length) {
      const { i, e } = ranked[0];
      moments.push(button(`${side === "white" ? "White" : "Black"} · before ${game.moves[i - 1].san} (−${e.cpl} cp)`, () => page.branch(i - 1, [])));
    }
  }
  const mate = grades.findIndex((e) => e.tags.includes("missed_mate"));
  if (mate > 0) moments.push(button("First missed mate", () => page.branch(mate - 1, [])));
  const longest = game.moves.reduce((best, m, i) => m.spent > (game.moves[best]?.spent ?? 0) ? i : best, -1);
  if (longest >= 0) moments.push(button(`Longest think · ${Math.round(game.moves[longest].spent)}s`, () => page.branch(longest, [])));
  $("review-events").replaceChildren(...moments, ...(grades.length ? [] : ["Analyze this game for turning points."]));
  $("review-path").replaceChildren(...game.studies.filter((item) => item.ply === s.ply)
    .map((item) => button(item.title || label(item), () => page.branch(item.ply, expand(item), [], item.flipped))));
  const related = game.studies.filter((item) => !same(item, s) && positionKey(finalFen(item)) === positionKey(finalFen(s)));
  for (const item of related) $("review-path").append(button("Same board · " + label(item), () => page.branch(item.ply, expand(item))));
  $("review-attempts").replaceChildren(...s.reviews.slice(-3).map((r) => {
    const moves = expandLine(finalFen(s), r.path, s.chess960);
    const textContent = [formatDate(r.at / 1000), moves.map((m) => m.san).join(" "), r.grade, r.rating].filter(Boolean).join(" · ");
    const row = el("p", { className: "hint", textContent });
    if (moves.length) row.append(" ", button("Replay drill", () => page.branch(s.ply, expand(s), moves.slice(), s.flipped)));
    return row;
  }));
  s.attempts.forEach((attempt, i) => {
    const prefix = expand(s), moves = expandLine(finalFen(s), attempt.path, s.chess960);
    const play = (at) => page.branch(s.ply, [...prefix, ...moves.slice(0, at)], moves.slice(at), s.flipped);
    const number = Math.ceil((moves.length - Number(finalFen(s).split(" ")[1] !== attempt.side[0])) / 2);
    const text = [`Attempt ${i + 1} · ${attempt.side} vs ${attempt.level}`, attempt.result,
      attempt.prediction && "Expected " + attempt.prediction, `${number} moves` + (attempt.target ? " / target " + attempt.target : ""),
      `${attempt.hints} hints · ${attempt.undos} undos`].filter(Boolean).join(" · ");
    $("review-attempts").append(el("p", { textContent: text }), el("div", { className: "bar" },
      button("Replay", () => play(0)), ...moves.map((m, j) => button(m.san, () => play(j + 1)))));
  });
  renderCompare();
}

function renderCompare() {
  $("compare").hidden = !pinned;
  if (!pinned || !active) return;
  const { frames, index } = pinned, frame = frames[index];
  const here = parseFen(finalFen(active)), there = parseFen(frame.fen);
  const changes = [...new Set([...Object.keys(here), ...Object.keys(there)])].filter((sq) => here[sq] !== there[sq]);
  $("compare-title").textContent = frame.san ? `After ${frame.san}` : "Initial position";
  drawBoard($("compare-board"), { fen: frame.fen, flipped: page.state().flipped, moves: [],
    marks: changes.map((from) => ({ from, to: from, color: "gold" })) });
  $("compare-diff").textContent = changes.length ? "Changed squares · " + changes.join(", ") : "Same piece placement";
  $("compare-prev").disabled = index === 0;
  $("compare-next").disabled = index === frames.length - 1;
  pinned.legal = legalMoves(frame.fen, "chess", active.chess960);
  offerExplore($("compare-board"), { root: frame.fen, flipped: page.state().flipped, chess960: active.chess960, free: true });
  $("compare-move").replaceChildren(new Option("Move…", ""), ...pinned.legal.map((m) => new Option(m.san, m.uci)));
}

function edit(patch) {
  const task = store({ ...active, ...patch });
  return task;
}

function mark(from, to) {
  const color = $("mark-color").value;
  const old = active.marks.find((m) => m.from === from && m.to === to);
  const marks = active.marks.filter((m) => m !== old);
  if (old?.color !== color) marks.push({ from, to, color });
  if (marks.length > 128) return;
  edit({ marks }).catch(showError);
  $("clear-marks").disabled = !marks.length;
  page.renderBoard();
}

function toggleDraw(on) {
  drawing = on;
  inkStart = null;
  $("mark-mode").setAttribute("aria-pressed", String(on));
  $("mark-tip").textContent = on ? "Tap the start and end. Tap the same square twice to mark it." : "Right-drag an arrow or right-click a square. On touch, choose Draw and tap twice.";
}

export const study = {
  position, inbox, visit, flush: () => writes, writing: () => pending > 0,
  leave(reset = false) {
    if (!page) return;
    pinned = active = rightStart = null;
    toggleDraw(false);
    $("review-editor").hidden = true;
    if (reset) {
      inboxSerial++;
      inboxRows = [];
      $("review-search").value = "";
      $("review-scope").value = "all";
    }
  },
  marks: () => !page.state().practice && supported(page.state().game) ? selected()?.marks ?? [] : [],
  drawing: () => drawing && page.state().view === "review" && Boolean(active),
  tap(square) {
    if (!this.drawing()) return false;
    if (inkStart) {
      mark(inkStart, square);
      toggleDraw(false);
    } else {
      inkStart = square;
      $("mark-tip").textContent = `From ${square} · tap the destination.`;
    }
    return true;
  },
};

export function initStudy(parts) {
  page = parts;
  setupBlind(page, selected, store);
  const click = (id, fn) => $(id).addEventListener("click", guard(fn));
  click("study-save", async () => {
    page.stopPlaying();
    await store(selected());
    await page.review();
    $("study-form").elements.namedItem("title").focus();
  });
  click("review-save", () => store(selected()));
  click("review-star", async () => { await edit({ pinned: !active.pinned }); position(); });
  click("review-delete", () => { if (confirm("Delete this position, its notes and attempts? Other branches stay saved.")) return store(active, true); });
  click("review-blind", startBlind);
  click("study-blind", startBlind);
  click("puzzle-drill", async () => {
    const p = page.state().game.puzzle;
    await page.openGame(p.game_id, p.ply - 1);
    if (page.state().game?.id === p.game_id) startBlind();
  });
  click("review-due", () => { const first = dueRows()[0]; if (first) return visit(first, true); });
  click("review-print", () => window.print());
  click("review-export", () => {
    const { game } = page.state();
    page.saveFile(new Blob([studyPgn(game, active)], { type: "application/x-chess-pgn" }), `review-${game.id}.pgn`);
  });
  click("review-pin", () => {
    const { game, ply, line } = page.state();
    const frames = game.fens.map((fen, i) => ({ fen, san: game.moves[i - 1]?.san }));
    pinned = { frames: line ? [...frames.slice(0, ply + 1), ...line] : frames, index: ply + (line?.length ?? 0) };
    renderCompare();
  });
  click("compare-close", () => { pinned = null; renderCompare(); });
  click("compare-prev", () => { pinned.index--; renderCompare(); });
  click("compare-next", () => { pinned.index++; renderCompare(); });
  $("compare-move").addEventListener("change", () => {
    const m = pinned.legal.find((m) => m.uci === $("compare-move").value);
    if (m) { pinned.frames.splice(++pinned.index, Infinity, m); renderCompare(); }
  });
  $("review-search").addEventListener("input", renderInbox);
  $("review-scope").addEventListener("change", renderInbox);
  $("study-form").addEventListener("submit", guard(() => store(active)));
  $("study-form").addEventListener("input", guard(({ target }) => edit({ [target.name]: target.value })));
  click("mark-mode", () => toggleDraw(!drawing));
  $("drawing-tools").addEventListener("toggle", () => { if (!$("drawing-tools").open) toggleDraw(false); });
  click("clear-marks", async () => { await edit({ marks: [] }); page.renderBoard(); position(); });
  const board = $("board");
  board.addEventListener("contextmenu", (event) => { if (active) event.preventDefault(); });
  board.addEventListener("pointerdown", (event) => {
    if (active && event.button === 2) {
      event.preventDefault();
      rightStart = event.target.closest(".square")?.dataset.square;
      board.setPointerCapture(event.pointerId);
    }
  });
  board.addEventListener("pointerup", (event) => {
    if (!active || !rightStart || event.button !== 2) return;
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest(".square");
    if (target && board.contains(target)) mark(rightStart, target.dataset.square);
    rightStart = null;
  });
  board.addEventListener("pointercancel", () => { rightStart = null; });
  click("practice-save", async () => {
    const { practice: p } = page.state(), s = selected();
    const { side, level, prediction, target, hints, undos, at } = p;
    const result = !p.over ? "In progress" : !p.over.winner ? "Draw" : p.over.winner === side ? "Win" : "Loss";
    const attempt = { at, side, level, prediction, target, result, hints, undos, path: pathOf(p.moves) };
    await store({ ...s, attempts: [...s.attempts.filter((a) => a.at !== at), attempt] });
    if (page.state().practice === p) $("practice-saved").textContent = "Saved for review. Exit practice to replay your moves.";
  });
}

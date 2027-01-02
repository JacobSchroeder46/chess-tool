import { legalMoves } from "../core/legal.js";
import { positionKey } from "../core/position.js";
import { replyPlan } from "../core/repertoire.js";
import { expandLine } from "../core/studies.js";
import { core } from "./core.js";
import { $, capital, el, foldList, guard, hint, percent } from "./dom.js";

const button = (textContent, action, className = "") =>
  el("button", { type: "button", className, textContent, onclick: guard(action) });
const uci = (m) => m.uci ?? m.from + m.to;
const replyName = (m) => (m.color === "black" ? "…" : "") + m.san;
const label = (textContent) => el("strong", { textContent });

function coverage({ covered, total }) {
  if (!total) return hint("No replies recorded here with these filters.");
  const pct = percent(100 * covered / total);
  return el("div", { className: "build-coverage" },
    el("progress", { value: covered, max: total, ariaLabel: "Recorded replies covered" }),
    hint(`${pct} covered · ${covered} of ${total} replies`));
}

function replyButton({ move, games, rank, saved }, total, play) {
  const b = button("", () => play(move), "build-reply");
  const parts = [];
  if (games) parts.push(`${percent(100 * games / total)} · ${games}×`);
  if (rank) parts.push("Engine #" + rank);
  let answer = "No plan";
  if (saved.length) {
    const main = legalMoves(move.fen).find((m) => m.uci === saved[0].uci);
    answer = "✓ " + main.san + (saved.length > 1 ? " +" + (saved.length - 1) : "");
    b.classList.add("prepared");
  }
  b.append(label(replyName(move)), hint(parts.join(" · ")), el("span", { textContent: answer }));
  return b;
}

// Both sides of the decision use the same reply list. Rebuild it from the
// parent when arriving directly from a report, a bookmark or a transposition.
export async function renderBuilder(s, filters, goTo, current, changed = () => {}) {
  const { profile, color, root, path, tree, choices } = s;
  const panel = $("tree-build");
  const own = tree.own_turn, last = path.at(-1);
  const parent = own ? path.slice(0, -1) : path;
  const fen = parent.at(-1)?.fen ?? root;
  const siblings = own && Boolean(last);
  const play = (move) => goTo([...path, move], root);
  const load = () => core("repertoire", profile, color);
  const search = (moves) => core("liveEvaluation", { fen: root, ucis: moves.map(uci), depth: 12, count: 3 });
  panel.replaceChildren(hint("Loading your repertoire…"));
  const [rows, previous] = await Promise.all([load(), siblings ? core("openingTree", profile, filters, color, fen) : tree]);
  if (!current()) return;
  let records = new Map(rows.map((row) => [row.key, row]));
  const replies = siblings ? legalMoves(fen).map((m) => ({ ...m, number: last.number, color: last.color })) : choices;
  const heading = el("div", { className: "bar" }, el("h2", { textContent: own
    ? `What will you play as ${capital(color)}?` : `Prepare against ${color === "white" ? "Black" : "White"}` }));
  const resume = !path.length && rows.filter((r) => r.path).sort((a, b) => b.updated - a.updated)[0];
  if (resume) heading.append(button("Resume last position", () => goTo(expandLine(resume.root, resume.path, false), resume.root)));
  const body = el("div"), status = hint("Checking candidates with Stockfish…");
  const footer = el("div", { className: "bar" }, button("Edit plans & train", () => $("browse-repertoire").click()));
  panel.replaceChildren(heading, body, status, footer);
  if (!choices.length) {
    body.append(hint("No legal moves. Go back to choose a different line."));
    status.remove();
    return;
  }

  const fold = { open: false };
  let advice, engine = [], extra = [], saving = false;
  const plan = () => replyPlan(replies, previous.moves, engine, records);
  const savedHere = () => records.get(positionKey(tree.fen))?.choices ?? [];
  const custom = el("select", { ariaLabel: "Other legal move" }, new Option("Other legal move…", ""),
    ...choices.slice().sort((a, b) => a.san.localeCompare(b.san)).map((m) => new Option(m.san, m.uci)));
  // Keep the native move menu mounted while engine results arrive.
  if (own) panel.insertBefore(custom, status);
  custom.onchange = draw;

  async function save(move, kind) {
    if (!current() || saving) return;
    saving = true;
    body.inert = true;
    try {
      await core("editRepertoire", profile, { root, path: path.map(uci).join(" "), color, uci: move.uci, kind });
      changed();
      const updated = await load();
      if (!current()) return;
      records = new Map(updated.map((r) => [r.key, r]));
      custom.value = "";
      $("rep-message").textContent = move.san + (kind === "main" ? " saved as your main move." : " saved as an alternative.");
      draw();
    } finally {
      saving = false;
      body.inert = false;
    }
  }

  function candidate(move, saved) {
    const index = saved.findIndex((c) => c.uci === move.uci);
    const pick = advice?.picks.find((p) => p.moves[0].uci === move.uci);
    const personal = tree.moves.find((m) => m.san === move.san);
    const tags = [];
    if (advice?.best === move.san || extra[0] === move.uci) tags.push("Engine pick");
    else if (extra.includes(move.uci)) tags.push("Engine #" + (extra.indexOf(move.uci) + 1));
    if (pick?.fit) tags.push("Style match");
    if (pick) tags.push(pick.loss + " cp loss");
    if (personal) tags.push(`Played ${personal.games}×` + (tree.judged_by_score && personal.score !== null ? " · " + percent(personal.score) + " score" : ""));
    if (personal?.cpl != null) tags.push(`Avg. loss ${Math.round(personal.cpl)} cp in ${personal.analyzed} analyzed`);
    const row = el("div", { className: "build-choice" });
    const info = el("div", {}, button(move.san + " →", () => play(move), "rep-play"), hint(tags.join(" · ")));
    row.append(info);
    if (index === 0) row.append(label("✓ Main"));
    else if (index >= 0 || saved.length < 3) {
      const main = button("Main", () => save(move, "main"));
      main.ariaLabel = "Make " + move.san + " main";
      row.append(main);
      if (index > 0) row.append(label("✓ Also"));
      else if (saved.length) {
        const also = button("Also", () => save(move, "also"));
        also.ariaLabel = "Also save " + move.san;
        row.append(also);
      }
    }
    if (saved[index]?.plan || pick?.reason) row.append(hint(saved[index]?.plan || pick.reason));
    return row;
  }

  function draw() {
    if (!current()) return;
    const list = own && !siblings ? null : plan();
    if (!own) {
      body.replaceChildren(coverage(list));
      if (last) {
        const before = records.get(positionKey(path.at(-2)?.fen ?? root));
        if (!before?.choices.some((c) => c.uci === uci(last))) body.append(hint(`${last.san} is unsaved. Use Save line above to keep your moves along this path.`));
      }
      const replies = el("div");
      body.append(hint("Choose a reply to prepare, or play one on the board."), replies,
        foldList(replies, list.replies.map((r) => replyButton(r, list.total, play)), 5, "replies", fold));
      return;
    }
    const saved = savedHere();
    const main = choices.find((m) => m.uci === saved[0]?.uci);
    const actions = el("div", { className: "bar" });
    if (main) actions.append(button("Continue " + main.san + " →", () => play(main), "primary"));
    if (siblings) {
      const start = list.replies.findIndex((r) => r.move.uci === uci(last)) + 1;
      const next = [...list.replies.slice(start), ...list.replies.slice(0, start)]
        .find((r) => r.move.uci !== uci(last) && !r.saved.length);
      if (next) actions.append(button("Next reply · " + replyName(next.move), () => goTo([...parent, next.move], root)));
      actions.append(button("All replies", () => goTo(parent, root)));
    }
    body.replaceChildren();
    if (siblings && list.total) body.append(coverage(list));
    body.append(actions, hint(saved.length >= 3 ? "To replace a choice, edit your saved moves in Repertoire."
      : main ? "Add alternatives with Also. Tap a move to explore." : "Choose Main to save your first choice. Tap a move to explore."));
    const best = choices.find((m) => m.san === advice?.best);
    const picks = [best?.uci, ...(advice?.picks ?? []).map((p) => p.moves[0].uci), ...extra].filter(Boolean);
    const usual = choices.find((m) => m.san === tree.moves[0]?.san);
    const ids = new Set([...saved.map((c) => c.uci), ...[...new Set(picks)].slice(0, 3), usual?.uci, custom.value]);
    for (const id of ids) {
      const move = choices.find((m) => m.uci === id);
      if (move) body.append(candidate(move, saved));
    }
    custom.hidden = saved.length >= 3;
  }

  draw();
  try {
    await Promise.all([
      (!own || siblings) && search(parent).then((lines) => {
        engine = lines?.map((l) => l.best).filter(Boolean) ?? [];
        draw();
      }),
      own && core("suggestions", profile, color, tree.fen).then((result) => {
        if (!current()) return;
        advice = result;
        if (advice?.title) heading.append(hint(advice.title));
        draw();
      }),
    ]);
    if (!current()) return;
    if (own && !advice?.best) {
      extra = (await search(path))?.map((l) => l.best).filter(Boolean) ?? [];
      draw();
    }
    status.textContent = !own ? "Stockfish · up to three replies at depth 12. Frequencies use matching games."
      : !advice?.best ? "Stockfish · depth 12. No book suggestions here."
      : "Stockfish · depth 13. " + (advice.sample >= 5 ? `Style checked against ${advice.sample} recent games.` : "Style matching needs five recent games.") +
        " Personal results use matching games.";
  } catch (error) {
    if (current()) {
      status.textContent = "Engine suggestions unavailable. You can still choose any legal move.";
      console.warn(error);
    }
  }
}

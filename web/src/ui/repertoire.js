import { positionKey } from "../core/position.js";
import { chooseReply, repertoirePgn } from "../core/repertoire.js";
import { moveIdeas } from "../core/ideas.js";
import { acceptable } from "../core/lesson.js";
import { expandLine } from "../core/studies.js";
import { legalMoves, typedMove } from "../core/legal.js";
import { drawBoard, enableDragging } from "./board.js";
import { offerExplore } from "./explore.js";
import { core } from "./core.js";
import { setupContinuation } from "./continuation.js";
import { renderProgress } from "./practice-progress.js";
import { $, capital, el, foldList, formatDate, guard, hint, showError } from "./dom.js";

const pathOf = (path) => path.map((m) => m.uci ?? m.from + m.to).join(" ");
const movesOf = (r) => expandLine(r.root, r.path, false);
const textLine = (path) => path.map((m, i) =>
  (m.color === "white" ? m.number + "." : i === 0 ? m.number + "…" : "") + m.san).join(" ") || "Starting position";
const btn = (textContent, handler, className = "") =>
  el("button", { type: "button", textContent, className, onclick: guard(handler) });
const SET = 10; // positions before the drill suggests a break
const SURPRISES = 5;
// Answers that may be fading come before the ones never tried.
const readyRows = (rows) => rows.filter((r) => r.due <= Date.now()).sort((a, b) => Number(!a.attempts.length) - Number(!b.attempts.length));
const when = (r) => !r.due ? "New" : r.due <= Date.now() ? "Due" : new Date(r.due).toLocaleDateString();

export function setupRepertoire({ snapshot, saveFile, goTo, open, filters, openGame, refreshBuilder, changed }) {
  let version = 0, rows = [], here, session, pendingChoice = null, reportRequest = 0;
  const route = (s) => ({ root: s.root, path: pathOf(s.path), color: s.color });
  const edit = async (s, action) => {
    const result = await core("editRepertoire", s.profile, { ...route(s), ...action });
    changed();
    return result;
  };
  const fold = { open: false };
  const tell = (text) => { $("rep-message").textContent = text; };
  const continuation = setupContinuation({ snapshot, filters, openGame, goTo, draw, nextAction, textLine, btn });

  function leave() {
    version++;
    rows = [];
    here = null;
    tell("");
    $("rep-list").parentElement.replaceChildren($("rep-list"));
    $("rep-list").replaceChildren();
    $("rep-choices").replaceChildren();
    $("rep-departures").replaceChildren();
    $("rep-historical").replaceChildren();
    $("rep-summary").textContent = "Opening deviations";
    continuation.clearHistory();
    $("rep-form").reset();
    $("rep-progress-content").replaceChildren();
  }

  function position() {
    leave();
    const { path, color } = snapshot();
    $("save-route").hidden = !path.some((m) => m.color === color);
    $("save-route").title = "Save all " + capital(color) + " moves in this line";
  }

  function saveButton(move) {
    const s = snapshot(), mine = version;
    const button = btn("+ Save", async () => {
      if (mine !== version) return;
      if (button.dataset.saved) return open();
      button.disabled = true;
      try {
        const { added } = await edit(s, { kind: "save", uci: move.uci });
        if (mine !== version) return;
        button.dataset.saved = "true";
        button.textContent = "Saved · Edit";
        tell(move.san + (added ? " saved to your repertoire." : " is already in your repertoire."));
      } finally { button.disabled = false; }
    }, "rep-quick");
    button.title = "Save " + move.san + " to your repertoire";
    button.dataset.uci = move.uci;
    return button;
  }

  async function markSaved() {
    const s = snapshot(), mine = version;
    const data = await core("repertoire", s.profile, s.color);
    if (mine !== version) return;
    const record = data.find((r) => r.key === positionKey(s.tree.fen));
    for (const b of $("tree-style").querySelectorAll(".rep-quick")) {
      if (record?.choices.some((c) => c.uci === b.dataset.uci)) {
        b.dataset.saved = "true";
        b.textContent = "Saved · Edit";
      }
    }
  }

  $("save-route").onclick = guard(async () => {
    const s = snapshot(), mine = version;
    const { added } = await edit(s, { kind: "line" });
    if (mine !== version) return;
    const message = added ? `Saved ${added} new ${capital(s.color)} ${added === 1 ? "move" : "moves"} in Repertoire.` : "All your moves in this line are already saved.";
    if (!$("tree-build").hidden) {
      refreshBuilder().catch(showError);
      tell(message);
      return;
    }
    if (!$("tree-repertoire").hidden) await render();
    if (mine === version) tell(message);
  });

  function selectMove(uci) {
    const choice = here?.choices.find((c) => c.uci === uci);
    $("rep-move").value = uci;
    $("rep-plan").value = choice?.plan ?? "";
    $("rep-remove").hidden = !choice;
  }
  async function compare(past = false) {
    const s = snapshot(), mine = version, request = reportRequest;
    const panel = $(past ? "rep-historical" : "rep-departures");
    panel.replaceChildren(hint("Comparing positions…"));
    const report = await core("repertoireReport", s.profile, s.color, filters(), past);
    if (mine !== version || request !== reportRequest) return;
    const { reached, outside, examples } = report;
    const records = new Map(rows.map((r) => [r.key, r]));
    if (!past) $("rep-summary").textContent = `Opening deviations · ${outside} of ${reached} games`;
    panel.replaceChildren(hint(past
      ? `${outside} of ${reached} games differ from today's choices. Includes older games and counts only the first difference in each.`
      : reached ? `${outside} of ${reached} games with prior preparation went outside your plan. Each position counts once per game. A deviation can still be a good move.`
        : "No matching games started after a plan was saved for a position you played. Games without a known start are skipped."));
    const queue = [...new Set(examples.filter((e) => !e.acceptedNow).map((e) => records.get(e.key)))].filter(Boolean);
    if (!past && queue.length) panel.append(btn(`Train deviations (${queue.length})`, () => start(queue[0], queue), "primary"));
    for (const example of examples) {
      const row = records.get(example.key);
      if (!row) continue;
      const path = movesOf(row);
      const review = () => {
        pendingChoice = { profile: s.profile, key: row.key, uci: example.uci };
        return goTo(path, row.root);
      };
      const cp = example.cpl === null ? "ungraded" : example.cpl + " cp loss";
      const info = el("div", {},
        el("strong", { textContent: textLine(path) + " → " + example.san + " · " + example.count + "×" }),
        hint(`Latest vs ${example.opponent} · ${formatDate(example.date)} · ${cp}`));
      const actions = el("div", { className: "bar" });
      if (example.acceptedNow) actions.append(hint("Now in your plan"));
      else if (!past) actions.append(btn("Train here", () => start(row, [row])));
      actions.append(btn("Review", review), btn("Open game", () => openGame(example.gameId, example.ply)));
      panel.append(el("section", { className: "rep-choice" }, info,
        el("details", {}, el("summary", { textContent: past ? "Current choices" : "Show plan at game time" }),
          hint(example.planned.join(" · "))), actions));
    }
  }
  $("rep-past").ontoggle = () => { if ($("rep-past").open) compare(true).catch(showError); };
  $("rep-move").onchange = () => selectMove($("rep-move").value);
  async function update(kind) {
    const s = snapshot(), mine = version, uci = $("rep-move").value;
    if (!uci) return;
    if (kind === "remove" && !confirm(here.choices.length === 1
      ? "Remove the last move and this position’s plan, deviation and training history?" : "Remove this prepared move and its plan?")) return;
    await edit(s, { kind, uci, plan: $("rep-plan").value.trim() });
    if (mine !== version) return;
    await render();
    if (mine === version) tell(kind === "save" ? "Move and plan saved." : "Move removed.");
  }
  $("rep-form").onsubmit = guard(() => update("save"));
  $("rep-remove").onclick = guard(() => update("remove"));

  function editor(s) {
    const { tree, choices, path, root } = s;
    $("rep-here").hidden = !here;
    $("rep-turn").textContent = tree.own_turn ? "Your choices here" : "Choose an opponent reply";
    $("rep-edit").hidden = !tree.own_turn || !choices.length;
    $("rep-edit").open = !here;
    const list = $("rep-choices");
    list.replaceChildren();
    const play = (move) => goTo([...path, move], root);
    if (!tree.own_turn) {
      $("rep-played").textContent = tree.moves.length ? "Replies in your matching games" : "Play a reply on the board or choose one in Book.";
      for (const m of tree.moves.slice(0, 6)) {
        const move = choices.find((c) => c.san === m.san);
        if (move) list.append(btn(`${m.san} · ${m.games}×`, () => play(move)));
      }
      return;
    }
    const played = tree.moves.map((m) => {
      const uci = choices.find((c) => c.san === m.san)?.uci;
      return { ...m, prepared: here?.choices.some((c) => c.uci === uci) };
    });
    const other = played.filter((m) => !m.prepared);
    $("rep-played").textContent = !choices.length ? "No legal moves here." : !played.length ? "No move recorded here in your matching games."
      : other.length ? "Played outside your current choices · " + other.slice(0, 5).map((m) => m.san + " × " + m.games).join(", ")
        : "All your recorded moves here are covered.";
    for (const c of here?.choices ?? []) {
      const m = choices.find((m) => m.uci === c.uci);
      const times = played.find((p) => p.san === m.san)?.games ?? 0;
      const editPlan = () => {
        $("rep-edit").open = true;
        selectMove(c.uci);
        $("rep-plan").focus();
      };
      list.append(el("div", { className: "bar rep-choice" }, btn(m.san, () => play(m), "rep-play"),
        el("span", { className: "spacer", textContent: (c === here.choices[0] ? "Main · " : "") + (c.plan || moveIdeas(here.key, c.uci, 2).join(" ") || "No plan yet") }), hint(times + "×"), btn("Edit", editPlan)));
    }
    $("rep-move").replaceChildren(new Option("Choose a move", ""),
      ...choices.slice().sort((a, b) => a.san.localeCompare(b.san)).map((m) => new Option(m.san, m.uci)));
    selectMove("");
  }

  async function render() {
    const mine = version, s = snapshot();
    $("tree-repertoire").inert = true;
    let data;
    try { data = await core("repertoire", s.profile, s.color); }
    finally { if (mine === version) $("tree-repertoire").inert = false; }
    if (mine !== version) return;
    rows = data;
    here = rows.find((r) => r.key === positionKey(s.tree.fen));
    const attempts = rows.flatMap((r) => r.attempts);
    const due = rows.filter((r) => r.due <= Date.now()).length;
    $("rep-heading").textContent = capital(s.color) + " repertoire";
    $("rep-stats").textContent = rows.length ? `${rows.length} prepared · ${due} due or new · ` +
      (attempts.length ? `${attempts.filter((a) => a.hit).length}/${attempts.length} recalled` : "No attempts yet")
      : "Save a recommendation in For you or play a line and choose Save line.";
    $("rep-train").disabled = $("rep-export").disabled = !rows.length;
    $("rep-train").textContent = due ? `Train (${Math.min(due, SET)})` : "Practice";
    $("rep-surprise").hidden = !rows.length;
    $("rep-progress").hidden = !attempts.length;
    if (attempts.length && $("rep-progress").open) progress().catch(showError);
    editor(s);
    continuation.history(rows);
    if (pendingChoice?.key === here?.key && pendingChoice?.profile === s.profile) {
      $("rep-edit").open = true;
      selectMove(pendingChoice.uci);
      $("rep-plan").focus();
    }
    pendingChoice = null;
    $("rep-coverage").hidden = !rows.length;
    reportRequest++;
    if (rows.length) compare().catch(showError);
    if (rows.length && $("rep-past").open) compare(true).catch(showError);
    const items = rows.map((r) => {
      const path = movesOf(r);
      const button = btn("", () => goTo(path, r.root), "rep-item");
      button.append(el("span", { textContent: textLine(path) }), hint(when(r)));
      if (here === r) button.setAttribute("aria-current", "true");
      return button;
    });
    // Keep the position on the board in sight when the list is folded.
    const at = rows.indexOf(here);
    if (at > 3) items.unshift(...items.splice(at, 1));
    $("rep-list").parentElement.replaceChildren($("rep-list"), foldList($("rep-list"), items, 4, "positions", fold));
  }

  function progress() {
    const mine = version, { profile, color } = snapshot();
    return renderProgress($("rep-progress-content"), { profile, color, filters: filters(), current: () => mine === version });
  }
  $("rep-progress").ontoggle = () => { if ($("rep-progress").open) progress().catch(showError); };

  $("rep-export").onclick = guard(() => {
    const { color } = snapshot();
    saveFile(new Blob([repertoirePgn(rows, color)], { type: "application/x-chess-pgn" }), color + "-repertoire.pgn");
  });

  // The dialog covers the explorer and all plans until the first answer.
  function draw() {
    const { fen, color, legal, picked, move } = session;
    drawBoard($("recall-board"), { fen, flipped: color === "black", picked, moves: legal, move });
    const d = session;
    offerExplore($("recall-board"), {
      root: d.startFen, path: d.played, history: { fen: d.root, ucis: d.path.map((m) => m.uci) },
      flipped: color === "black", free: d.answered && !continuation.active(),
      assisted: !d.busy && !d.answered && !d.assisted, busy: d.busy && !d.answered,
      enter() {
        if (d.answered || d.assisted) return;
        d.assisted = true;
        $("recall-status").textContent = "Unscored practice · Your review schedule will stay unchanged.";
        draw();
      },
    });
  }
  function ask(row, root = row.root, path = movesOf(row), prompt = "") {
    continuation.reset();
    $("recall-plan").hidden = true;
    const fen = path.at(-1)?.fen ?? root;
    Object.assign(session, { row, root, path, fen, move: path.at(-1), legal: legalMoves(fen), picked: null, busy: false,
      startFen: fen, played: [], assisted: false, answered: false, attempt: null, saved: undefined });
    $("recall-turn").textContent = capital(row.color) + " to move · " + textLine(path);
    $("recall-form").hidden = false;
    $("recall-input").value = "";
    $("recall-actions").replaceChildren();
    $("recall-status").textContent = prompt || "Play any move you prepared for this board.";
    draw();
  }
  // `known` is the whole repertoire. Other views have no rows here and pass their own.
  // `focus` holds the moves from a game to play on with after recalling a position.
  function start(first, queue = null, known = rows, focus = new Map()) {
    const { profile } = snapshot();
    session = { profile, color: first.color, queue, known, focus, records: new Map(known.map((r) => [r.key, r])), visited: new Set(), scored: 0, hits: 0 };
    $("recall-count").textContent = "";
    $("recall").showModal();
    ask(first);
  }
  $("rep-train").onclick = () => start(readyRows(rows)[0] ?? rows[0]);

  // A reply without a saved answer, from your games or the opening book. The
  // answer is checked by Stockfish and can be kept. Recall scores stay as they are.
  const faced = new Set();
  $("rep-surprise").onclick = guard(async () => {
    const s = snapshot(), mine = version, button = $("rep-surprise");
    button.disabled = true;
    try {
      const found = await core("surprises", s.profile, filters(), s.color);
      if (mine !== version) return;
      const fresh = found.filter((item) => !faced.has(item.path)), items = (fresh.length ? fresh : found).slice(0, SURPRISES);
      if (!items.length) { tell("You have an answer to every reply in your games and the opening book. Extend a line to find more."); return; }
      session = { profile: s.profile, color: s.color, surprises: items, index: 0, scored: 0, hits: 0 };
      $("recall-count").textContent = "";
      $("recall").showModal();
      surprise();
    } finally { button.disabled = false; }
  });
  function surprise() {
    const d = session, item = d.surprises[d.index], path = expandLine(item.root, item.path, false);
    faced.add(item.path);
    ask({ root: item.root, path: item.path, color: d.color }, item.root, path, item.games
      ? `Your opponents played ${item.san} here in ${item.games} ${item.games === 1 ? "game" : "games"}, and you have no answer saved. What would you play?`
      : `${item.san} is a known reply${item.name ? ` (${item.name})` : ""} without a saved answer. What would you play?`);
    $("recall-title").textContent = `Surprise ${d.index + 1} of ${d.surprises.length}`;
  }
  async function answerSurprise(d, uci) {
    d.busy = true;
    draw();
    const { root, path, fen } = d, tried = d.legal.find((m) => m.uci === uci), legal = d.legal;
    $("recall-form").hidden = true;
    $("recall-status").textContent = "Stockfish is checking…";
    try {
      const request = { fen: root, ucis: path.map((m) => m.uci), depth: 14, guess: uci };
      const found = await core("liveEvaluation", request);
      if (session !== d) return;
      if (!found) throw new Error("Stockfish stopped. Try again.");
      const best = legal.find((m) => m.uci === (uci ? found.before : found[0]).best), loss = uci ? found.grade.cpl : null;
      const good = Boolean(uci) && acceptable(found.grade);
      if (!d.assisted) {
        d.scored++;
        d.hits += Number(good);
        $("recall-count").textContent = `${d.hits} of ${d.scored} good answers · Your recall scores stay unchanged.`;
      }
      const shown = good ? tried : best;
      $("recall-status").textContent = [
        !tried ? `Stockfish plays ${best.san}.` : tried === best ? `${tried.san} is Stockfish’s choice too.`
          : good ? `${tried.san} is a good answer. Stockfish prefers ${best.san}, by ${loss} cp.` : `${tried.san} loses ${loss} cp. Stockfish prefers ${best.san}.`,
        moveIdeas(fen, shown.uci).join(" "),
      ].filter(Boolean).join("\n");
      d.answered = true;
      d.picked = null;
      d.legal = [];
      const onBoard = tried ?? best;
      d.fen = onBoard.fen;
      d.move = onBoard;
      d.played = [onBoard];
      draw();
      for (const m of new Set([shown, best])) {
        const save = btn(`Save ${m.san}`, async () => {
          save.disabled = true;
          try { await core("editRepertoire", d.profile, { kind: "save", root, path: d.row.path, color: d.color, uci: m.uci }); }
          catch (error) { save.disabled = false; throw error; }
          save.textContent = `Saved ${m.san}`;
          changed();
        }, m === shown ? "primary" : "");
        $("recall-actions").append(save);
      }
      if (d.index + 1 < d.surprises.length) action("Next surprise", () => { d.index++; surprise(); });
      else action("Finish", () => $("recall").close());
    } catch (error) {
      if (session !== d) return;
      d.busy = false;
      $("recall-form").hidden = false;
      $("recall-status").textContent = error.message;
      draw();
    }
  }
  $("rep-here").onclick = () => start(here);
  $("recall-close").onclick = () => $("recall").close();
  $("recall").onclose = () => {
    continuation.reset();
    if (session?.surprises && !session.answered) core("stopLive").catch(showError);
    session = null;
    if (!$("openings-view").hidden && !$("tree-repertoire").hidden && snapshot().tree) render().catch(showError);
  };

  const action = (text, fn, primary = false) => $("recall-actions").append(btn(text, fn, primary ? "primary" : ""));
  async function continueLine(d, move) {
    if (session !== d || d.loading) return;
    d.loading = true;
    $("recall-plan").hidden = true;
    const path = [...d.path, move];
    const explore = () => { $("recall").close(); return goTo(path, d.root); };
    try {
      const line = d.focus.get(d.row.key);
      const met = line?.own === move.uci && legalMoves(move.fen).find((m) => m.uci === line.reply);
      const history = met ? null : await core("openingTree", d.profile, {}, d.color, move.fen);
      if (session !== d) return;
      const reply = met ? { move: met } : chooseReply(legalMoves(move.fen), d.records, history.moves, d.visited);
      if (reply) {
        const [, turn, , , , number] = move.fen.split(" ");
        path.push({ ...reply.move, color: turn === "w" ? "white" : "black", number: Number(number) });
        if (reply.prepared) {
          ask(d.records.get(reply.key), d.root, path, reply.games
            ? `${reply.move.san} appeared in ${reply.games} of your games here. Find your follow-up.`
            : "A prepared continuation. Find your follow-up.");
          return;
        }
      }
      d.fen = path.at(-1).fen;
      d.move = path.at(-1);
      d.played = path.slice(d.path.length);
      draw();
      $("recall-status").textContent = met ? `${met.san} came next in your game, and a costly move followed. Play it out against Stockfish.`
        : reply ? `Your opponents played ${reply.move.san} here. Prepare a response to extend your line.`
        : "End of your prepared line.";
      $("recall-actions").replaceChildren();
      continuation.offer(d, path);
      action("Extend line", explore);
      nextAction(d);
    } finally { d.loading = false; }
  }

  function nextAction(d) {
    const left = (d.queue ?? readyRows(d.known)).filter((r) => !d.visited.has(r.key)), pause = !d.queue && d.scored > 0 && d.scored % SET === 0;
    if (left.length) action(pause ? `Keep going (${left.length} left)` : "Next position", () => { if (!d.loading) ask(left[0]); });
    if (!left.length || pause) action("Finish", () => $("recall").close());
  }

  async function answer(uci) {
    const d = session;
    if (!d || d.busy) return;
    if (continuation.active()) return continuation.move(d, uci);
    if (d.surprises) return answerSurprise(d, uci);
    d.busy = true;
    draw();
    const { row } = d;
    try {
      if (!d.assisted) {
        const { result } = await core("editRepertoire", d.profile, { kind: "answer", color: d.color,
          root: row.root, path: row.path, updated: row.updated, uci });
        if (session !== d) return;
        d.attempt = result.at;
        d.hits += Number(result.hit);
        d.scored++;
        $("recall-count").textContent = `${d.hits} of ${d.scored} recalled on the first try`;
      }
      d.answered = true;
      d.visited.add(row.key);
      const saved = row.choices.map((choice) => {
        const m = d.legal.find((m) => m.uci === choice.uci);
        return { ...m, color: row.color, number: Number(d.fen.split(" ")[5]), plan: choice.plan };
      });
      const chosen = saved.find((m) => m.uci === uci);
      const tried = d.legal.find((m) => m.uci === uci);
      const feedback = chosen ? "Recalled · " + chosen.san : tried ? tried.san + " is outside your repertoire." : "Revealed";
      const targets = chosen ? [chosen] : saved;
      $("recall-status").textContent = [feedback, ...targets.map((m) => [!chosen && m.san, m.plan].filter(Boolean).join(" · "))].filter(Boolean).join("  ");
      const ideas = targets[0] && moveIdeas(d.fen, targets[0].uci).join(" ");
      if (ideas) $("recall-status").textContent += "\n" + ideas;
      offerPlan(d, targets[0]);
      $("recall-form").hidden = true;
      d.picked = null;
      d.legal = [];
      if (d.assisted) $("recall-status").textContent += " · Unscored practice";
      if (tried) { d.fen = tried.fen; d.move = tried; d.played = [tried]; }
      draw();
      if (!d.queue || d.focus.has(row.key)) for (const m of targets) action(chosen ? "Play the reply" : "Continue with " + m.san, () => continueLine(d, m), true);
      nextAction(d);
    } catch (error) {
      if (session === d) { d.busy = false; draw(); $("recall-status").textContent = error.message; }
    }
  }

  // Saying why, right after the move, is what makes the next one easier to find.
  function offerPlan(d, move) {
    const box = $("recall-plan"), form = box.querySelector("form"), text = form.querySelector("textarea");
    box.hidden = !move;
    if (!move) return;
    box.open = false;
    box.querySelector("summary").textContent = `${move.plan ? "Edit" : "Write"} your plan for ${move.san}`;
    text.value = move.plan;
    form.onsubmit = guard(async (event) => {
      event.preventDefault();
      const { row } = d;
      const { saved } = await core("editRepertoire", d.profile, { kind: "save", root: row.root, path: row.path, color: d.color, uci: move.uci, plan: text.value.trim() });
      changed();
      if (session !== d || d.row !== row) return;
      d.saved = saved;
      move.plan = text.value.trim();
      box.open = false;
      box.querySelector("summary").textContent = "Plan saved · Edit";
    });
  }

  $("recall-form").onsubmit = (e) => {
    e.preventDefault();
    try { answer(typedMove($("recall-input").value, session.legal).uci); }
    catch (error) { $("recall-status").textContent = error.message; }
  };
  $("recall-reveal").onclick = () => answer(null);
  function tap(square) {
    const d = session;
    if (!d || d.busy) return;
    const options = d.legal.filter((m) => m.from === d.picked && m.to === square);
    if (options.length === 1) return answer(options[0].uci);
    if (options.length > 1) {
      $("recall-input").value = options[0].san;
      $("recall-status").textContent = "Choose the promotion in the move field, then press Play.";
    }
    d.picked = d.picked !== square && d.legal.some((m) => m.from === square) ? square : null;
    draw();
  }
  enableDragging($("recall-board"), {
    canDrag: (sq) => session && !session.busy && session.legal.some((m) => m.from === sq),
    pickUp: (sq) => { session.picked = sq; draw(); }, drop: tap,
  });
  $("recall-board").onclick = (e) => tap(e.target.closest(".square")?.dataset.square);
  return { leave, position, render, saveButton, markSaved, drill: (row) => start(row, [row]),
    train: (first, known) => start(first, null, known), practice: start };
}

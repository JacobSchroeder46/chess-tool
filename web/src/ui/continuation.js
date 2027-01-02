import { PLAY_DECISIONS, playHistory } from "../core/repertoire.js";
import { LEVELS } from "../core/practice-session.js";
import { expandLine } from "../core/studies.js";
import { legalMoves } from "../core/legal.js";
import { core } from "./core.js";
import { practiceInProgress } from "./practice.js";
import { $, capital, el, formatDate, hint, showError } from "./dom.js";

const mean = (items) => Math.round(items.reduce((sum, item) => sum + item.loss, 0) / items.length);
const strength = (s) => s === "max" ? "Max" : s;
const codes = (moves) => moves.map((m) => m.uci);

// Reuse the recall board and move input. Practice owns the opponent and queue
// pause, while a separate unrestricted search grades just the player's turns.
export function setupContinuation({ snapshot, filters, openGame, goTo, draw, nextAction, textLine, btn }) {
  let round, sessions = [], historyRequest = 0;
  const level = $("recall-level"), status = $("recall-status"), actions = $("recall-actions");
  level.replaceChildren(...LEVELS.map((v) => new Option(strength(v), v)));
  const preferred = localStorage.getItem("practice-level");
  level.value = LEVELS.includes(preferred) ? preferred : "1600";

  function stop() {
    if (!round) return;
    round = null;
    core("practiceStop").catch(showError);
    core("stopLive").catch(showError);
  }
  function reset() {
    stop();
    $("recall-title").textContent = "Opening recall";
    $("recall-reveal").hidden = false;
    $("recall-play").hidden = true;
    $("recall-begin").onclick = null;
    $("recall-checks").replaceChildren();
  }

  function offer(d, path) {
    $("recall-turn").textContent = textLine(path);
    const canPlay = legalMoves(d.fen).length > 0;
    if (!canPlay) status.textContent = "Game over. There are no legal moves here.";
    $("recall-play").hidden = !canPlay;
    $("recall-begin").onclick = () => start(d, path);
  }

  function request(r) {
    return { fen: r.d.root, ucis: codes(r.path), level: r.level };
  }

  function advance(r, move) {
    const { d } = r;
    const [, side, , , , number] = d.fen.split(" ");
    r.path.push({ ...move, color: side === "w" ? "white" : "black", number: Number(number) });
    d.fen = move.fen;
    d.played = r.path.slice(d.path.length);
    d.move = move;
    d.picked = null;
    d.legal = [];
    draw();
    $("recall-turn").textContent = textLine(r.path);
    $("recall-turn").scrollTop = $("recall-turn").scrollHeight;
  }

  function turn(r) {
    const { d } = r;
    d.legal = legalMoves(d.fen);
    d.busy = false;
    $("recall-form").hidden = false;
    $("recall-input").value = "";
    status.textContent = `${capital(d.color)} to move · ${r.grades.length + 1} of ${PLAY_DECISIONS} against Stockfish ${strength(r.level)}`;
    draw();
  }

  async function start(d, path) {
    if (round) return;
    if (practiceInProgress()) {
      status.textContent = "Exit Play From Here in Games before starting another Stockfish opponent.";
      return;
    }
    const r = round = { d, path: path.slice(), level: level.value, grades: [] };
    draw();
    actions.replaceChildren();
    $("recall-play").hidden = $("recall-reveal").hidden = true;
    $("recall-title").textContent = "Beyond the repertoire";
    $("recall-turn").textContent = textLine(path);
    status.textContent = "Starting Stockfish…";
    try {
      const result = await core("practiceStart", request(r));
      if (r !== round) return;
      if (result.over) return finish(r, result.over.text);
      // No observed opponent reply at this position. Let Stockfish move first.
      if (path.length === d.path.length + 1) {
        const reply = await core("practiceMove", request(r));
        if (r !== round) return;
        if (!reply) throw new Error("Stockfish stopped.");
        if (reply.move) advance(r, reply.move);
        if (reply.over) return finish(r, reply.over.text);
      }
      turn(r);
    } catch (error) { fail(r, error); }
  }

  async function move(d, uci) {
    const r = round;
    const played = d.legal.find((m) => m.uci === uci);
    if (!r || d.busy || !played) return;
    d.busy = true;
    $("recall-form").hidden = true;
    status.textContent = "Stockfish is thinking…";
    const before = request(r);
    advance(r, played);
    try {
      const [reply, check] = await Promise.all([
        core("practiceMove", request(r)),
        core("liveEvaluation", { ...before, guess: uci, depth: 13 }),
      ]);
      if (r !== round) return;
      if (!reply || !check) throw new Error("Stockfish stopped.");
      r.grades.push({ best: check.before.best, loss: check.grade.cpl,
        depth: Math.min(check.before.depth, check.after.depth ?? check.before.depth) });
      if (reply.move) advance(r, reply.move);
      if (reply.over || r.grades.length === PLAY_DECISIONS) return finish(r, reply.over?.text);
      turn(r);
    } catch (error) { fail(r, error); }
  }

  function fail(r, error) {
    if (round !== r) return;
    stop();
    draw();
    status.textContent = error.message + " Practice wasn’t saved. Recall is unchanged.";
    nextAction(r.d);
  }

  // Each move opens at its exact branch, ready to explore or save as a plan.
  function checks(area, path, root, base, grades, explore) {
    grades.forEach(({ best, loss, depth }, i) => {
      const index = base + 2 * i, played = path[index];
      const prefix = path.slice(0, index);
      const alt = expandLine(prefix.at(-1).fen, best, false)[0];
      const line = el("div", { className: "bar" }, btn(textLine([played]), () => explore([...prefix, played], root)),
        hint(loss + " cp loss · depth " + depth));
      if (played.uci === best) line.append(hint("Engine choice"));
      else line.append(btn("Try " + alt.san, () => explore([...prefix, alt], root)));
      area.append(line);
    });
  }

  async function finish(r, end) {
    const { d, path, level, grades } = r;
    const { row } = d;
    // Stop searches immediately, even if the write fails or the dialog closes.
    core("practiceStop").catch(showError);
    core("stopLive").catch(showError);
    try {
      if (grades.length && !d.assisted) {
        status.textContent = "Saving practice…";
        const play = { level, grades, path: codes(path.slice(d.path.length)).join(" "),
          root: d.root, prefix: codes(d.path).join(" ") };
        await core("editRepertoire", d.profile, { kind: "play", root: row.root, path: row.path,
          color: d.color, updated: d.attempt, saved: d.saved, play });
      }
      if (r !== round) return;
      const label = d.assisted ? "Unscored practice" : "Saved";
      status.textContent = [end, grades.length && `${label} · ${mean(grades)} cp average loss. Pick a move to explore it.`].filter(Boolean).join(" ");
      const explore = (moves, root) => { $("recall").close(); return goTo(moves, root); };
      checks($("recall-checks"), path, d.root, d.path.length + 2, grades, explore);
      actions.append(btn("Explore full line", () => explore(path, d.root)));
      round = null;
      draw();
      nextAction(d);
    } catch (error) { fail(r, error); }
  }

  function clearHistory() {
    historyRequest++;
    sessions = [];
    $("rep-rounds").replaceChildren();
    $("rep-later").replaceChildren();
    $("rep-follow").hidden = true;
  }
  // Keep a long practice history out of the explorer until it is requested.
  function pages(area, items, render) {
    let index = 0;
    const more = btn("Show more", append);
    function append() {
      more.remove();
      const end = Math.min(index + 10, items.length);
      while (index < end) render(items[index++]);
      if (index < items.length) area.append(more);
    }
    append();
  }
  async function later() {
    const mine = ++historyRequest, { profile, color } = snapshot();
    const area = $("rep-later");
    area.replaceChildren(hint("Checking later games…"));
    const decisions = await core("laterDecisions", profile, color, filters());
    if (mine !== historyRequest) return;
    const graded = decisions.filter((p) => p.loss !== null);
    area.replaceChildren(el("p", { textContent: decisions.length
      ? `${decisions.length} matching ${decisions.length === 1 ? "decision" : "decisions"} in later games · ${graded.length} analyzed`
      : "No later games in these filters reached a position you practiced against Stockfish." }));
    if (!decisions.length) return;
    if (graded.length) area.append(hint(`Average loss for these analyzed decisions · ${mean(graded.map((p) => p.prior))} cp in practice, ${mean(graded)} cp in games. Search depths may differ.`));
    area.append(hint("Compared with your latest practice before each game started. Repetitions count once per game."));
    pages(area, decisions, (item) => {
      const score = item.loss === null ? "ungraded" : item.loss + " cp loss";
      area.append(el("div", { className: "bar rep-choice" },
        el("div", { className: "spacer" }, el("strong", { textContent: formatDate(item.date) + " vs " + item.opponent }),
          hint(`Practice ${item.prior.played} · ${item.prior.loss} cp loss · Game ${item.san} · ${score}`)),
        btn("Open game", () => openGame(item.gameId, item.ply))));
    });
  }
  $("rep-follow").ontoggle = () => {
    if ($("rep-follow").open && sessions.length) showHistory();
  };
  function history(rows) {
    clearHistory();
    sessions = playHistory(rows);
    if (!sessions.length) return;
    const grades = sessions.flatMap((s) => s.grades);
    $("rep-follow").hidden = false;
    $("rep-follow-title").textContent = `Beyond the repertoire · ${grades.length} ${grades.length === 1 ? "move" : "moves"} · ${mean(grades)} cp average loss`;
    if ($("rep-follow").open) showHistory();
  }
  function showHistory() {
    later().catch(showError);
    const area = $("rep-rounds");
    area.replaceChildren(hint("Stockfish practice · Lower centipawn loss is better. Choose a move to open it on the board."));
    pages(area, sessions, ({ root, prefix, at, path, grades, level }) => {
      const moves = expandLine(root, [prefix, path].filter(Boolean).join(" "), false);
      const block = el("details", {}, el("summary", { textContent:
        `${formatDate(at / 1000)} · Stockfish ${strength(level)} · ${textLine(moves)}` }));
      block.ontoggle = () => {
        if (!block.open || block.children.length > 1) return;
        checks(block, moves, root, moves.length - path.split(" ").length + 2, grades, goTo);
      };
      area.append(block);
    });
  }
  return { active: () => Boolean(round), move, offer, reset, history, clearHistory };
}

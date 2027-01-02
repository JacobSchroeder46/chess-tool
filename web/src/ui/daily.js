import { legalMoves, typedMove } from "../core/legal.js";
import { drawBoard, enableDragging } from "./board.js";
import { $, capital, el, formatDate, guard, hint, showError } from "./dom.js";
import { core } from "./core.js";
import { noteDailyAttempt } from "./puzzles.js";
import { setupWeekly } from "./weekly.js";
import { offerExplore } from "./explore.js";
import { lineText } from "./opening-depth.js";
import { moveIdeas } from "../core/ideas.js";
import { renderProgress } from "./practice-progress.js";

const names = { test: "Delayed test", review: "Saved review", retry: "Puzzle review", opening: "Opening recall", repair: "Opening repair", puzzle: "New puzzle" };
const ratio = (n, total) => total ? n + "/" + total : "—";
const setting = (profile) => "daily-goal:" + profile;
const IDLE = 180_000; // the most one exercise counts, so that a phone left lying around does not train
const minutes = (ms) => Math.floor(ms / 60_000);

/** Time trained today, kept in this browser. It counts while an exercise is open. */
function stopwatch() {
  let since = null, owner = null;
  const name = () => "daily-time:" + owner, today = () => new Date().toDateString();
  function read(profile) {
    owner = profile;
    try {
      const { day, ms } = JSON.parse(localStorage.getItem(name()));
      return day === today() && ms >= 0 ? ms : 0;
    } catch { return 0; }
  }
  function stop() {
    if (since === null) return;
    const ms = read(owner) + Math.min(IDLE, performance.now() - since);
    since = null;
    localStorage.setItem(name(), JSON.stringify({ day: today(), ms: Math.round(ms) }));
  }
  return { read, stop, start(profile) { stop(); owner = profile; since = performance.now(); } };
}

export function setupDaily({ profile, study, planned = () => {}, openGame, stopPlaying, saveFile }) {
  const dialog = $("daily-dialog"), goal = $("daily-goal"), start = $("daily-start");
  const input = $("daily-form").querySelector("input"), feedback = $("daily-feedback");
  const watch = stopwatch();
  let plan, drill, owner, timer, refreshId = 0, openingId = 0, reportId = 0;
  const weekly = setupWeekly({ profile, openGame, saveFile, replay: (tasks) => begin({ tasks, index: 0, hits: 0 }) });

  const choice = () => (goal.value.endsWith("m") ? { minutes: parseInt(goal.value, 10), used: watch.read(profile()) } : Number(goal.value));

  async function report() {
    const mine = ++reportId, key = profile(), area = $("daily-report");
    renderProgress($("daily-openings"), { profile: key, current: () => mine === reportId && key === profile() }).catch(showError);
    area.replaceChildren(hint("Checking your later games…"));
    const skills = await core("skillReport", key);
    if (mine !== reportId || key !== profile()) return;
    if (!skills.length) {
      area.replaceChildren(hint("Try puzzles with a tactical theme such as a fork, pin or mate. Your first scored attempt starts tracking that theme."));
      return;
    }
    const row = (...values) => el("div", { className: "daily-row" },
      ...values.map((textContent, i) => el(i ? "span" : "strong", { textContent })));
    area.replaceChildren(row("Theme", "Practice", "Tests", "Games"));
    for (const skill of skills) {
      area.append(row(skill.theme, ratio(skill.solved, skill.practice), ratio(skill.passed, skill.tests), ratio(skill.good, skill.games.length)));
      if (!skill.games.length && !skill.repeats) continue;
      const list = el("details", {}, el("summary", { textContent: skill.theme + " in later games" }));
      if (skill.repeats) list.append(hint(`${skill.repeats} previously practiced ${skill.repeats === 1 ? "decision" : "decisions"} excluded.`));
      list.ontoggle = () => {
        if (!list.open || list.querySelector("button")) return;
        for (const g of skill.games) {
          const textContent = `${formatDate(g.date)} vs ${g.opponent} · ${g.good ? "Good" : "Miss"} · ${g.loss} cp loss`;
          list.append(el("button", { textContent, onclick: guard(async () => {
            if (key !== profile()) return;
            await core("markSeen", key, g.position);
            if (key === profile()) return openGame(g.gameId, g.ply);
          }) }));
        }
      };
      area.append(list);
    }
    area.append(hint("Practice and tests show solves per attempt. Games show good moves when Stockfish suggested the theme in a later analyzed game. A good alternative counts. Each position counts once per game. Search depth and sample size affect these estimates."));
  }

  async function refresh() {
    const key = profile(), mine = ++refreshId;
    if (!key) return;
    if (owner !== key) {
      owner = key;
      weekly.reset();
      $("daily-details").open = false;
      $("daily-report").replaceChildren();
      $("daily-openings").replaceChildren();
      $("daily-count").textContent = $("daily-mix").textContent = "";
      $("daily-progress").value = 0;
      const stored = localStorage.getItem(setting(key));
      goal.value = [...goal.options].some((o) => o.value === stored) ? stored : "10";
    }
    start.disabled = true;
    const wanted = choice(), data = await core("dailyPlan", key, wanted);
    if (mine !== refreshId || key !== profile()) return;
    plan = data;
    planned(data.waiting);
    clearTimeout(timer);
    const midnight = new Date().setHours(24, 0, 0, 0);
    const change = Math.min(midnight, data.unlock ?? Infinity);
    timer = setTimeout(() => {
      if (!$("review").hidden && !dialog.open) refresh().catch(showError);
    }, Math.max(1000, change - Date.now() + 100));
    const timed = wanted.minutes, full = timed ? wanted.used >= timed * 60_000 : data.done >= data.goal;
    const tally = timed ? `${Math.min(minutes(wanted.used), timed)} of ${timed} minutes today · ${data.done} ${data.done === 1 ? "position" : "positions"}`
      : `${data.done} of ${data.goal} positions today`;
    $("daily-progress").max = timed ? timed * 60_000 : data.goal;
    $("daily-progress").value = timed ? Math.min(wanted.used, timed * 60_000) : Math.min(data.done, data.goal);
    $("daily-count").textContent = $("daily-tally").textContent = tally;
    const mix = Object.entries(data.remaining).map(([type, n]) => n + " " + names[type].toLowerCase() + (n === 1 ? "" : "s"));
    const size = Object.values(data.remaining).reduce((sum, n) => sum + n, 0), sessions = Math.ceil(data.waiting / Math.max(1, size));
    $("daily-catchup").hidden = !data.catchUp || !size;
    $("daily-catchup").textContent = `${data.away ? `Welcome back after ${data.away} days. ` : ""}${data.waiting} reviews are waiting, and you don’t need to do them at once. `
      + `This session takes the ones that matter most. New positions wait until you have caught up, in about ${sessions} ${sessions === 1 ? "session" : "sessions"}.`;
    $("daily-mix").textContent = mix.length ? (timed ? "Likely to fit · " : "Up next · ") + mix.join(" · ")
      : full ? (timed ? `That’s your ${timed} minutes for today. Choose a longer time to go on.` : "Daily goal reached. Come back tomorrow for the next plan.")
        : data.unlock ? "Next delayed test available " + new Date(data.unlock).toLocaleString() + "."
        : "No more positions ready. Analyze games, save positions or add an opening to your repertoire.";
    start.hidden = !data.next;
    start.disabled = false;
    start.textContent = data.done ? "Continue" : "Start";
    if ($("daily-details").open && !dialog.open) report().catch(showError);
    if (!dialog.open) weekly.refresh();
  }

  function draw(d) {
    drawBoard($("daily-board"), { fen: d.fen, flipped: d.color === "black", picked: d.picked, move: d.move, moves: d.legal });
    offerExplore($("daily-board"), {
      root: d.root, path: d.move ? [d.move] : [], flipped: d.color === "black", chess960: d.chess960,
      compare: d.lesson && { profile: d.profile, puzzle: d.lesson },
      history: d.opening && { fen: d.opening.root, ucis: d.opening.path.map((m) => m.uci) },
      free: d.answered, busy: d.busy && !d.answered, assisted: !d.busy && !d.round && !d.assisted,
      enter() {
        if (d.busy || d.round || d.assisted) return;
        d.assisted = true;
        $("daily-prompt").textContent += " · Unscored practice";
        draw(d);
      },
    });
  }
  async function begin(round = null) {
    const key = profile(), mine = ++openingId;
    start.disabled = $("daily-next").disabled = true;
    try {
      const task = await core("beginDaily", key, choice(), round?.tasks[round.index]);
      if (mine !== openingId || key !== profile() || (!round && $("review").hidden)) return;
      if (!task || task.study) {
        if (dialog.open) dialog.close();
        if (task) {
          watch.start(key); // until the saved review closes
          await study.visit(task.study, true);
        }
        else await refresh();
        return;
      }
      stopPlaying();
      const color = task.fen.split(" ")[1] === "w" ? "white" : "black";
      drill = { ...task, root: task.fen, round, color, profile: key, legal: legalMoves(task.fen, "chess", task.chess960), at: performance.now() };
      $("daily-heading").textContent = round ? `${round.title ?? "Replay"} · ${round.index + 1} of ${round.tasks.length}` : names[task.type];
      if (round) $("daily-tally").textContent = "Practice only · Your scores and review schedule stay unchanged.";
      $("daily-prompt").textContent = capital(color) + " to move · " +
        (task.type === "opening" ? "Play a prepared move." : "Find the best move.") +
        (task.line?.length ? `\nAfter ${lineText(task.line, 8)}` : "") +
        (task.games ? `\nYour first costly move came here in ${task.games} of ${task.reached} games.` : "");
      $("daily-actions").hidden = true;
      $("daily-form").hidden = false;
      feedback.textContent = input.value = "";
      feedback.removeAttribute("data-correct");
      draw(drill);
      if (!dialog.open) dialog.showModal();
      dialog.scrollTop = 0;
      if (round) watch.stop();
      else watch.start(key);
    } finally {
      if (mine === openingId) start.disabled = $("daily-next").disabled = false;
    }
  }

  async function answer(move) {
    const d = drill;
    if (!d || d.busy) return;
    d.busy = true;
    draw(d);
    $("daily-form").hidden = true;
    feedback.textContent = "Checking…";
    let result;
    try {
      result = await core("answerDaily", d.profile, d.id, move?.uci ?? null, Math.round(performance.now() - d.at), d.assisted);
    } catch (error) {
      if (drill === d) {
        d.busy = false;
        draw(d);
        feedback.textContent = error.message;
        $("daily-form").hidden = false;
      }
      return;
    }
    if (d.profile !== profile()) return;
    if (result.state) noteDailyAttempt(d.profile, result.lesson.position, result.state.due_at);
    if (drill !== d) { await refresh(); return; }
    const chosen = move?.san;
    const text = [!chosen ? "Answer revealed" : (result.correct ? "Correct · " : "You tried ") + chosen];
    if (result.choices) {
      for (const c of result.choices) {
        const san = d.legal.find((m) => m.uci === c.uci).san;
        text.push(["Prepared " + san, c.plan].filter(Boolean).join(" · "));
      }
      const shown = result.choices.find((c) => c.uci === move?.uci) ?? result.choices[0];
      text.push(moveIdeas(d.root, shown.uci).join(" "));
    } else {
      if (result.test) text.push("Delayed test · " + result.test);
      if (chosen !== result.best) text.push("Stockfish prefers " + result.best + ".");
      if (result.themes?.length) text.push(result.themes[0].why);
    }
    d.opening = result.opening; // save what is best there, not what was tried
    d.move = (d.opening && !result.correct ? null : move) ?? d.legal.find((m) => m.san === result.best || m.uci === result.choices?.[0].uci);
    d.fen = d.move?.fen ?? d.fen;
    d.picked = null;
    d.legal = [];
    d.answered = true;
    d.lesson = result.lesson;
    draw(d);
    feedback.dataset.correct = String(result.correct);
    feedback.textContent = text.filter(Boolean).join("\n");
    $("daily-prepare").hidden = !result.opening;
    $("daily-prepare").onclick = () => $("explore-save-plan").click();
    $("daily-actions").hidden = false;
    if (d.round) {
      const r = d.round;
      r.hits += Number(result.correct);
      r.index++;
      $("daily-tally").textContent = `${r.hits} of ${r.index} correct in this replay · Unscored`;
      $("daily-next").textContent = r.index < r.tasks.length ? "Next" : "Finish";
      $("daily-next").disabled = false;
      return;
    }
    $("daily-next").disabled = true;
    watch.start(d.profile); // bank the answer, then count reading the explanation
    await refresh();
    if (drill !== d) return;
    $("daily-next").textContent = plan.next && !d.assisted ? "Next" : "Finish";
    $("daily-next").disabled = false;
  }

  function tap(square) {
    const d = drill;
    if (!d || d.busy) return;
    const options = d.legal.filter((m) => m.from === d.picked && m.to === square);
    if (options.length === 1) return answer(options[0]).catch(showError);
    if (options.length) {
      input.value = options[0].san;
      feedback.textContent = "Choose your promotion in the move field, then press Play.";
    }
    d.picked = d.picked !== square && d.legal.some((m) => m.from === square) ? square : null;
    draw(d);
  }
  enableDragging($("daily-board"), {
    canDrag: (sq) => drill && !drill.busy && drill.legal.some((m) => m.from === sq),
    pickUp: (sq) => { drill.picked = sq; draw(drill); }, drop: tap,
  });
  $("daily-board").onclick = (event) => tap(event.target.closest(".square")?.dataset.square);
  $("daily-form").onsubmit = (event) => {
    event.preventDefault();
    try { answer(typedMove(input.value, drill.legal)).catch(showError); }
    catch (error) { feedback.textContent = error.message; }
  };
  $("daily-reveal").onclick = guard(() => answer(null));
  $("daily-close").onclick = () => dialog.close();
  dialog.onclose = () => {
    drill?.round?.closed?.();
    drill = null;
    watch.stop();
    openingId++;
    refresh().catch(showError);
  };
  $("daily-details").ontoggle = () => { if ($("daily-details").open) report().catch(showError); };
  $("daily-next").onclick = guard(() => {
    const r = drill?.round;
    return (r ? r.index < r.tasks.length : plan.next && !drill.assisted) ? begin(r) : dialog.close();
  });
  start.onclick = guard(() => begin());
  goal.onchange = guard(() => { localStorage.setItem(setting(profile()), goal.value); return refresh(); });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) watch.stop();
    else if (dialog.open && drill && !drill.round) watch.start(drill.profile);
  });
  $("blind").addEventListener("close", () => { watch.stop(); if (!$("review").hidden) refresh().catch(showError); });
  window.addEventListener("focus", () => { if (!$("review").hidden && !dialog.open) refresh().catch(showError); });
  /** Practice these decisions from games one after the other, without a score. */
  const replay = (tasks, title, closed) => begin({ tasks, title, closed, index: 0, hits: 0 });
  return { refresh, replay };
}

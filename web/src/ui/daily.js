import { legalMoves, typedMove } from "../core/legal.js";
import { drawBoard, enableDragging } from "./board.js";
import { $, capital, el, formatDate, guard, hint, showError } from "./dom.js";
import { core } from "./core.js";
import { noteDailyAttempt } from "./puzzles.js";
import { openLesson } from "./lesson.js";
import { setupWeekly } from "./weekly.js";
import { offerExplore } from "./explore.js";
import { lineText } from "./opening-depth.js";

const names = { test: "Delayed test", review: "Saved review", retry: "Puzzle review", opening: "Opening recall", repair: "Opening repair", puzzle: "New puzzle" };
const ratio = (n, total) => total ? n + "/" + total : "—";
const setting = (profile) => "daily-goal:" + profile;

export function setupDaily({ profile, study, openGame, openOpening, stopPlaying, saveFile }) {
  const dialog = $("daily-dialog"), goal = $("daily-goal"), start = $("daily-start");
  const input = $("daily-form").querySelector("input"), feedback = $("daily-feedback");
  let plan, drill, owner, timer, refreshId = 0, openingId = 0, reportId = 0;
  const weekly = setupWeekly({ profile, openGame, saveFile, replay: (tasks) => begin({ tasks, index: 0, hits: 0 }) });

  async function report() {
    const mine = ++reportId, key = profile(), area = $("daily-report");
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
      $("daily-count").textContent = $("daily-mix").textContent = "";
      $("daily-progress").value = 0;
      const stored = localStorage.getItem(setting(key));
      goal.value = ["5", "10", "20"].includes(stored) ? stored : "10";
    }
    start.disabled = true;
    const data = await core("dailyPlan", key, Number(goal.value));
    if (mine !== refreshId || key !== profile()) return;
    plan = data;
    clearTimeout(timer);
    const midnight = new Date().setHours(24, 0, 0, 0);
    const change = Math.min(midnight, data.unlock ?? Infinity);
    timer = setTimeout(() => {
      if (!$("review").hidden && !dialog.open) refresh().catch(showError);
    }, Math.max(1000, change - Date.now() + 100));
    const tally = `${data.done} of ${data.goal} positions today`;
    $("daily-progress").max = data.goal;
    $("daily-progress").value = Math.min(data.done, data.goal);
    $("daily-count").textContent = $("daily-tally").textContent = tally;
    const mix = Object.entries(data.remaining).map(([type, n]) => n + " " + names[type].toLowerCase() + (n === 1 ? "" : "s"));
    $("daily-mix").textContent = mix.length ? "Up next · " + mix.join(" · ")
      : data.done >= data.goal ? "Daily goal reached. Come back tomorrow for the next plan."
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
      const task = await core("beginDaily", key, Number(goal.value), round?.tasks[round.index]);
      if (mine !== openingId || key !== profile() || $("review").hidden) return;
      if (!task || task.study) {
        if (dialog.open) dialog.close();
        if (task) await study.visit(task.study, true);
        else await refresh();
        return;
      }
      stopPlaying();
      const color = task.fen.split(" ")[1] === "w" ? "white" : "black";
      drill = { ...task, root: task.fen, round, color, profile: key, legal: legalMoves(task.fen, "chess", task.chess960), at: performance.now() };
      $("daily-heading").textContent = round ? `Replay · ${round.index + 1} of ${round.tasks.length}` : names[task.type];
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
    } else {
      if (result.test) text.push("Delayed test · " + result.test);
      if (chosen !== result.best) text.push("Stockfish prefers " + result.best + ".");
      if (result.themes?.length) text.push(result.themes[0].why);
    }
    d.move = move ?? d.legal.find((m) => m.san === result.best || m.uci === result.choices?.[0].uci);
    d.fen = d.move?.fen ?? d.fen;
    d.picked = null;
    d.legal = [];
    d.answered = true;
    draw(d);
    feedback.dataset.correct = String(result.correct);
    feedback.textContent = text.join("\n");
    $("daily-compare").hidden = !result.lesson;
    $("daily-compare").onclick = () => openLesson(d.profile, d.color, result.lesson);
    $("daily-prepare").hidden = !result.opening;
    $("daily-prepare").onclick = guard(() => { dialog.close(); return openOpening(result.opening, d.color); });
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
    drill = null;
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
  $("blind").addEventListener("close", () => { if (!$("review").hidden) refresh().catch(showError); });
  window.addEventListener("focus", () => { if (!$("review").hidden && !dialog.open) refresh().catch(showError); });
  return { refresh };
}

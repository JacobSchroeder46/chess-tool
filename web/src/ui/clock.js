// Time-management section under Insights and the clock-pressure drill dialog.

import { legalMoves, typedMove } from "../core/legal.js";
import { drawBoard, enableDragging } from "./board.js";
import { offerExplore } from "./explore.js";
import { clockReports } from "./clock-review.js";
import { clockChart } from "./clock-chart.js";
import { core } from "./core.js";
import { $, capital, cells, el, focus, formatClock, formatDate, guard, heading, hint, percent, rateBar, showError, table, tiles } from "./dom.js";
import { openLesson } from "./lesson.js";

const number = (value) => (value === null || value === undefined ? "–" : String(Math.round(value)));
const secondsText = (value) => (value === null || value === undefined ? "–" : value < 60 ? `${value.toFixed(1)}s` : formatClock(value));
const plural = (n, word) => `${n.toLocaleString()} ${n === 1 ? word : word + "s"}`;

function gradeLabel(item) {
  const parts = [];
  if (item.missed) parts.push(capital(item.missed.replaceAll("_", " ")));
  if (item.severity) parts.push(capital(item.severity));
  if (item.cpl !== null && item.cpl !== undefined) parts.push(`${item.cpl} cp loss`);
  return parts.join(" · ");
}

function clockExample(item, openPosition, startDrill, label) {
  const meta = label ?? `${formatDate(item.date)} vs ${item.opponent} · Move ${item.number} (${capital(item.color)})`;
  const timing = [
    item.opponentClock != null ? `You ${formatClock(item.before)} · Opponent ${formatClock(item.opponentClock)}` : `${formatClock(item.before)} left`,
    `took ${secondsText(item.spent)}`, gradeLabel(item),
  ].filter(Boolean).join(" · ");
  const actions = el("div", { className: "clock-example-actions" },
    el("button", { type: "button", textContent: "Open", title: "Open the exact pre-move position",
      onclick: guard(() => openPosition(item)) }),
  );
  if (item.playable) {
    actions.append(el("button", {
      type: "button", className: "primary", textContent: `Retry (${item.budget}s)`,
      title: "Retry this pre-move position against a countdown",
      onclick: guard(() => startDrill([item])),
    }));
  }
  return el("div", { className: "clock-example" },
    el("div", { className: "clock-example-info" }, el("strong", { textContent: meta }), el("span", { className: "hint", textContent: timing })),
    actions);
}

function exampleList(pattern, openPosition, startDrill) {
  const body = el("div", { className: "clock-examples" },
    hint(`Criteria: ${pattern.criteria}. Major mistake means a Stockfish mistake, blunder, missed win or missed mate.`));
  if (!pattern.examples.length) {
    body.append(hint(pattern.total ? "No major mistakes matched these criteria in the filtered games."
      : "No graded moves matched these timing criteria."));
  }
  for (const item of pattern.examples) body.append(clockExample(item, openPosition, startDrill));
  return body;
}

function patternDetails(title, pattern, openPosition, startDrill) {
  const summaryText = pattern.total
    ? `${title} · ${pattern.count}/${pattern.total} (${Math.round(pattern.rate)}%)`
    : `${title} · 0 graded moves`;
  return el("details", { className: "clock-pattern" },
    el("summary", { textContent: summaryText }),
    exampleList(pattern, openPosition, startDrill));
}

function bucketTable(firstHeader, thirdHeader, buckets, thirdValue) {
  const max = Math.max(0, ...buckets.map((b) => b.errorRate ?? 0));
  return table([firstHeader, "Moves", thirdHeader, "CPL", "Mistakes & blunders"], buckets.map((b) => el("tr", {},
    ...cells(
      el("div", {}, el("strong", { textContent: b.label }), el("div", { className: "hint", textContent: b.criteria })),
      b.graded && b.graded !== b.decisions ? `${b.graded}/${b.decisions}` : String(b.decisions),
      thirdValue(b),
      number(b.avgCpl),
      b.graded ? rateBar(b.errorRate, max, `${b.errors}/${b.graded} (${percent(b.errorRate)})`) : "–",
    ))));
}

function timingViews(chosen, options, example) {
  const bar = el("div", { className: "switcher timing-views", role: "group", ariaLabel: "Timing breakdown" });
  const chart = el("div");
  const views = [
    ["Time left", bucketTable("Clock left", "Avg think", chosen.byRemaining, (b) => secondsText(b.avgSpent))],
    ["Think time", bucketTable("Think time", "Avg left", chosen.byThinkTime, (b) => formatClock(b.avgBefore) || "–")],
  ];
  if (chosen.gradedDecisions) views.push(["Move chart", chart]);
  async function loadChart() {
    chart.replaceChildren(hint("Preparing graded moves…"));
    try {
      const points = await options.loadReview(chosen.control, "chart");
      chart.replaceChildren(clockChart(points, example, options.markSeen));
    } catch (error) {
      chart.replaceChildren(hint(error.message), el("button", { type: "button", textContent: "Try again", onclick: loadChart }));
    }
  }
  function show(name) {
    views.forEach(([title, content], i) => {
      bar.children[i].setAttribute("aria-pressed", String(title === name));
      content.hidden = title !== name;
    });
    if (name === "Move chart" && !chart.childElementCount) loadChart();
  }
  for (const [name] of views) {
    bar.append(el("button", { type: "button", textContent: name, onclick: () => {
      options.timingView = name;
      show(name);
    } }));
  }
  const initial = views.some(([title]) => title === options.timingView) ? options.timingView : views[0][0];
  show(initial);
  return [bar, ...views.map(([, content]) => content)];
}

/** Render just the clock section again when switching speeds so open reports
 * elsewhere in Insights stay put. */
export function renderTimeManagement(data, options) {
  const { openPosition, startDrill, selectedControl, onSelectControl, loadReview } = options;
  const section = el("section", { id: "time-management", "aria-labelledby": "time-management-title" });
  const title = heading("Time management");
  title.id = "time-management-title";
  section.append(title);

  if (!data || !data.coverage.matchingGames) return section;
  const { coverage, controls } = data;

  if (!coverage.liveGames) {
    if (coverage.dailyGames) {
      section.append(hint(`${plural(coverage.dailyGames, "daily game")} match these filters. Daily clock tags record time spent per move rather than remaining clock, so live time-pressure metrics are not shown.`));
    }
    return section;
  }

  const coverageNotes = [
    `${plural(coverage.clockDecisions, "decision")} with clocks · ${coverage.gamesUsable.toLocaleString()} games analyzed with clocks.`,
  ];
  if (coverage.missingClockGames) coverageNotes.push(`${plural(coverage.missingClockGames, "live game")} without usable clocks.`);
  if (coverage.dailyGames) coverageNotes.push(`${plural(coverage.dailyGames, "daily game")} excluded (daily tags record time spent).`);
  if (coverage.skippedMoves) coverageNotes.push(`${plural(coverage.skippedMoves, "move")} skipped due to missing tags or added time.`);
  section.append(el("details", { className: "clock-coverage" },
    el("summary", { textContent: `${coverage.gamesWithClocks.toLocaleString()} of ${plural(coverage.liveGames, "live game")} have usable clocks · ${plural(coverage.gradedDecisions, "graded move")}` }),
    hint(coverageNotes.join(" "))));

  if (!coverage.gamesWithClocks) {
    section.append(hint("No matching live games have usable clock tags and a recognized time control."));
    return section;
  }

  const withClocks = controls.filter((c) => c.gamesWithClocks > 0);
  const chosen = withClocks.find((c) => c.control === selectedControl)
    ?? [...withClocks].sort((a, b) => b.gradedDecisions - a.gradedDecisions || b.clockDecisions - a.clockDecisions)[0];

  if (withClocks.length > 1) {
    const switcher = el("div", { className: "switcher clock-controls", role: "group", "aria-label": "Time control" },
      ...withClocks.map((c) => {
        const button = el("button", { type: "button", textContent: `${c.label} (${c.gamesWithClocks})` });
        button.setAttribute("aria-pressed", String(c.control === chosen.control));
        button.dataset.control = c.control;
        button.onclick = () => {
          if (chosen.control === c.control) return;
          onSelectControl(c.control);
          const next = renderTimeManagement(data, { ...options, selectedControl: c.control });
          section.replaceWith(next);
          next.querySelector('[data-control="' + c.control + '"]').focus({ preventScroll: true });
        };
        return button;
      }));
    section.append(switcher);
  } else {
    section.append(el("h3", { textContent: `${chosen.label} (${plural(chosen.gamesWithClocks, "game")} with clocks)` }));
  }

  section.append(tiles({
    "Games with clocks": `${chosen.gamesWithClocks}/${chosen.games}`,
    "Graded moves": chosen.gradedDecisions.toLocaleString(),
    "Avg think": secondsText(chosen.avgSpent),
    "Avg CPL": number(chosen.avgCpl),
  }));

  if (chosen.takeaways.length) section.append(...chosen.takeaways.map(focus));

  if (chosen.drillPool.length) {
    section.append(el("div", { className: "bar clock-drill-bar" },
      el("button", {
        type: "button", id: "clock-drill-start", className: "primary",
        textContent: `Clock-pressure drill (${chosen.drillPool.length})`,
        onclick: guard(() => startDrill(chosen.drillPool)),
      }),
      el("span", { className: "hint", textContent: "Timed practice is separate from first-try puzzle and recall scores." })));
  } else if (!chosen.gradedDecisions) {
    section.append(hint(`Analyze matching ${chosen.label.toLowerCase()} games to compare timing with Stockfish grades and unlock clock-pressure drills.`));
  }

  const example = (item, label) => clockExample(item, openPosition, startDrill, label);
  section.append(...timingViews(chosen, options, example));

  if (chosen.gradedDecisions) {
    section.append(
      patternDetails("Quick mistakes with plenty of time", chosen.patterns.quickWithTime, openPosition, startDrill),
      patternDetails("Costly long thinks", chosen.patterns.costlyLongThink, openPosition, startDrill),
      patternDetails("Low-clock mistakes", chosen.patterns.lowClockErrors, openPosition, startDrill),
    );
  }

  section.append(...clockReports(chosen, loadReview, example));
  section.append(el("details", { className: "clock-method" },
    el("summary", { textContent: "How time management is measured" }),
    hint("Think time uses before − after + increment from each live game's time control and clock tags. Missing clock tags exclude that move and the next move by the same side. Clock jumps (added time) are excluded."),
    hint("Daily games are excluded because their clock tags store time spent per move rather than remaining clock. Quality averages count only moves with both usable clocks and Stockfish grades."),
    hint("Timing and error rates are observational and do not prove causation. Complex positions often take longer and carry higher error rates; quick moves can include premoves or familiar lines.")));

  return section;
}

// --- Clock-pressure drill dialog -------------------------------------------

export function setupClockDrill({ profile, openGame, stopPlaying, stopLive }) {
  const dialog = $("clock-drill");
  const titleEl = $("clock-drill-title");
  const budgetSelect = $("clock-drill-budget");
  const promptEl = $("clock-drill-prompt");
  const timerEl = $("clock-drill-timer");
  const barEl = $("clock-drill-bar");
  const boardEl = $("clock-drill-board");
  const promoEl = $("clock-drill-promo");
  const formEl = $("clock-drill-form");
  const inputEl = $("clock-drill-input");
  const feedbackEl = $("clock-drill-feedback");
  const actionsEl = $("clock-drill-actions");
  const tallyEl = $("clock-drill-tally");

  let session = null;
  let active = null;
  let tickTimer = null;
  let requestId = 0;

  function stopTimer() {
    clearInterval(tickTimer);
    tickTimer = null;
  }

  function chosenBudget(recommended) {
    const val = budgetSelect.value;
    if (val === "auto") return recommended;
    const n = Number(val);
    return Number.isFinite(n) && n > 0 ? n : recommended;
  }

  function draw() {
    if (!active) return;
    drawBoard(boardEl, {
      fen: active.fen,
      flipped: active.color === "black",
      picked: active.picked,
      move: active.move,
      moves: active.done || active.busy ? [] : active.legal,
    });
    const d = active;
    offerExplore(boardEl, {
      root: d.task.fen, path: d.done && d.bestView ? [d.move] : [], flipped: d.color === "black",
      chess960: d.task.chess960, free: d.done, busy: d.busy, assisted: !d.done && !d.retried,
      enter() {
        if (d.done || d.busy) return;
        stopTimer();
        const paused = performance.now();
        d.retried = true;
        feedbackEl.textContent = "Unscored practice";
        draw();
        return () => {
          if (active !== d || d.done || d.busy) return;
          const delay = performance.now() - paused;
          d.startedAt += delay;
          d.deadline += delay;
          tickTimer = setInterval(updateCountdown, 100);
        };
      },
    });
  }

  function updateTally() {
    if (!session) { tallyEl.textContent = ""; return; }
    const count = session.items.length > 1 ? `${session.hits} of ${session.done} good in this session · ` : "";
    tallyEl.textContent = `${count}Timed practice only · Separate from puzzle and recall scores.`;
  }

  function updateCountdown() {
    const d = active;
    if (!d || d.done || d.busy) return;
    const remaining = Math.max(0, (d.deadline - performance.now()) / 1000);
    barEl.value = Math.round(remaining * 10);
    timerEl.textContent = `${remaining.toFixed(1)}s`;
    timerEl.classList.toggle("low", remaining <= 5);
    barEl.classList.toggle("low", remaining <= 5);
    if (remaining <= 0) {
      stopTimer();
      submit(null, true).catch(showError);
    }
  }

  function startCountdown() {
    stopTimer();
    const d = active;
    if (!d || d.done || d.busy) return;
    const seconds = chosenBudget(d.task.recommendedBudget);
    d.budgetSeconds = seconds;
    d.startedAt = performance.now();
    d.deadline = d.startedAt + seconds * 1000;
    barEl.max = Math.round(seconds * 10);
    barEl.value = barEl.max;
    timerEl.textContent = `${seconds.toFixed(1)}s`;
    timerEl.classList.toggle("low", seconds <= 5);
    barEl.classList.toggle("low", seconds <= 5);
    tickTimer = setInterval(updateCountdown, 100);
  }

  function renderFeedback(result, triedMove, elapsedSec) {
    const d = active;
    const lines = [];
    if (result.timedOut) {
      lines.push(`Time’s up (${d.budgetSeconds}s).`);
    } else if (!triedMove) {
      lines.push("Answer revealed.");
    } else if (result.verdict === "best") {
      lines.push(`Best move · ${triedMove.san} (${elapsedSec.toFixed(1)}s).`);
    } else if (result.verdict === "good") {
      lines.push(`Good alternative · ${triedMove.san} (${elapsedSec.toFixed(1)}s · ${result.cpl} cp loss).`);
    } else if (result.verdict === "played") {
      lines.push(`Same move as the game · ${triedMove.san} (${elapsedSec.toFixed(1)}s).`);
    } else {
      const extra = result.misses_mate ? "misses mate" : result.cpl !== null ? `${result.cpl} cp loss` : "";
      lines.push(`You tried ${triedMove.san} (${elapsedSec.toFixed(1)}s${extra ? " · " + extra : ""}).`);
    }

    const p = result.played;
    const gameMeta = [
      p.spent !== null ? `took ${secondsText(p.spent)}` : null,
      p.beforeClock !== null ? `with ${formatClock(p.beforeClock)} left` : null,
      gradeLabel(p),
    ].filter(Boolean).join(" · ");
    lines.push(`In the game: ${p.san}${gameMeta ? ` (${gameMeta})` : ""}.`);

    const b = result.best;
    if (b.san) {
      const lineText = b.line ? ` · ${b.line}` : "";
      lines.push(`Stockfish prefers ${b.san} (${b.text})${lineText}`);
    }
    if (result.themes?.length) lines.push(result.themes[0].why);

    feedbackEl.dataset.correct = String(Boolean(result.correct));
    feedbackEl.textContent = lines.join("\n");
  }

  async function submit(move, timedOut = false) {
    const d = active;
    if (!d || d.busy || d.done) return;
    stopTimer();
    const mine = d.req;
    const elapsedSec = Math.max(0, (performance.now() - d.startedAt) / 1000);
    d.busy = true;
    draw();
    promoEl.hidden = true;
    formEl.hidden = true;
    feedbackEl.removeAttribute("data-correct");
    feedbackEl.textContent = timedOut ? "Time’s up. Loading comparison…" : "Checking…";
    let result;
    try {
      result = await core("answerClockDrill", d.profile, {
        gameId: d.task.gameId,
        ply: d.task.ply,
        position: d.task.position,
        guess: move?.uci ?? null,
        timedOut,
      });
    } catch (error) {
      if (active === d && mine === requestId) {
        d.busy = false;
        draw();
        feedbackEl.textContent = error.message;
        formEl.hidden = false;
      }
      return;
    }
    if (active !== d || mine !== requestId || d.profile !== profile()) return;
    d.busy = false;
    d.done = true;
    d.result = result;
    d.picked = null;

    const bestMove = d.legal.find((m) => m.uci === result.best.uci);
    const displayMove = result.correct && move ? move : bestMove ?? move;
    d.bestView = displayMove;
    d.gameView = d.legal.find((m) => m.uci === result.played.uci) ?? null;
    d.showingGame = false;
    if (displayMove) {
      d.move = displayMove;
      d.fen = displayMove.fen;
    }
    draw();
    renderFeedback(result, move, elapsedSec);

    if (!d.retried) {
      session.done++;
      if (result.correct) session.hits++;
    }
    updateTally();

    const toggleBtn = $("clock-drill-toggle");
    toggleBtn.hidden = !d.gameView || !d.bestView || d.gameView.uci === d.bestView.uci;
    toggleBtn.textContent = "Show game move";
    toggleBtn.onclick = () => {
      if (!active || active !== d) return;
      d.showingGame = !d.showingGame;
      const target = d.showingGame ? d.gameView : d.bestView;
      d.move = target;
      d.fen = target.fen;
      toggleBtn.textContent = d.showingGame ? "Show best move" : "Show game move";
      draw();
    };

    $("clock-drill-compare").onclick = () => openLesson(d.profile, d.color, result.lesson);
    $("clock-drill-open").onclick = guard(async () => {
      const { gameId, ply } = d.task;
      close();
      await openGame(gameId, ply);
    });
    const hasMore = session.index + 1 < session.items.length;
    $("clock-drill-next").hidden = !hasMore;
    $("clock-drill-next").textContent = "Next";
    actionsEl.hidden = false;
  }

  async function loadCurrent(retried = false) {
    stopTimer();
    const mine = ++requestId;
    const key = profile();
    if (!session || session.profile !== key) return;
    const item = session.items[session.index];
    if (!item) { close(); return; }
    active = null;
    offerExplore(boardEl, null);
    promoEl.hidden = true;
    actionsEl.hidden = true;
    formEl.hidden = true;
    inputEl.value = "";
    feedbackEl.removeAttribute("data-correct");
    feedbackEl.textContent = "Loading position…";
    timerEl.textContent = "–";
    timerEl.classList.remove("low");
    barEl.classList.remove("low");
    barEl.value = 0;

    titleEl.textContent = session.items.length > 1
      ? `Clock-pressure drill · ${session.index + 1} of ${session.items.length}`
      : "Clock-pressure drill";
    updateTally();

    let task;
    try {
      task = await core("beginClockDrill", key, { gameId: item.gameId, ply: item.ply, position: item.position });
    } catch (error) {
      if (mine === requestId) feedbackEl.textContent = error.message;
      return;
    }
    if (mine !== requestId || key !== profile() || !dialog.open) return;

    const autoOpt = budgetSelect.querySelector('option[value="auto"]');
    if (autoOpt) autoOpt.textContent = `Auto (${task.recommendedBudget}s)`;

    const legal = legalMoves(task.fen, "chess", task.chess960);
    active = {
      req: mine,
      profile: key,
      task,
      color: task.color,
      fen: task.fen,
      move: task.lastMove,
      picked: null,
      legal,
      busy: false,
      done: false,
      retried,
      result: null,
      startedAt: 0,
      deadline: 0,
      budgetSeconds: task.recommendedBudget,
    };

    const clockNote = task.beforeClock !== null ? ` · ${formatClock(task.beforeClock)} left in game` : "";
    promptEl.textContent = `${capital(task.timeClass)} · Move ${task.number} · ${capital(task.color)} to move${clockNote}`;
    feedbackEl.textContent = "";
    formEl.hidden = false;
    draw();
    startCountdown();
  }

  function tap(square) {
    const d = active;
    if (!d || d.busy || d.done || !square) return;
    const options = d.legal.filter((m) => m.from === d.picked && m.to === square);
    if (options.length === 1) return submit(options[0], false).catch(showError);
    if (options.length > 1) {
      promoEl.replaceChildren("Promote to: ", ...options.map((opt) =>
        el("button", { type: "button", textContent: opt.san, onclick: guard(() => submit(opt, false)) })));
      promoEl.hidden = false;
      return;
    }
    promoEl.hidden = true;
    d.picked = d.picked !== square && d.legal.some((m) => m.from === square) ? square : null;
    draw();
  }

  enableDragging(boardEl, {
    canDrag: (sq) => Boolean(active && !active.busy && !active.done && active.legal.some((m) => m.from === sq)),
    pickUp: (sq) => { promoEl.hidden = true; active.picked = sq; draw(); },
    drop: (sq) => {
      if (sq && active?.legal.some((m) => m.from === active.picked && m.to === sq)) return tap(sq);
      if (active) { active.picked = null; draw(); }
    },
  });
  boardEl.onclick = (event) => tap(event.target.closest(".square")?.dataset.square);

  formEl.onsubmit = (event) => {
    event.preventDefault();
    if (!active || active.busy || active.done) return;
    try {
      submit(typedMove(inputEl.value, active.legal), false).catch(showError);
    } catch (error) {
      feedbackEl.textContent = error.message;
    }
  };
  $("clock-drill-reveal").onclick = guard(() => submit(null, false));
  $("clock-drill-retry").onclick = guard(() => loadCurrent(true));
  $("clock-drill-next").onclick = guard(() => {
    if (!session) return;
    if (session.index + 1 < session.items.length) {
      session.index++;
      return loadCurrent(false);
    }
    close();
  });
  budgetSelect.onchange = () => {
    if (active && !active.busy && !active.done) startCountdown();
  };

  function close() {
    stopTimer();
    requestId++;
    active = null;
    session = null;
    if (dialog.open) dialog.close();
  }

  $("clock-drill-close").onclick = close;
  dialog.onclose = () => {
    stopTimer();
    requestId++;
    active = null;
    session = null;
  };

  async function open(items, startIndex = 0) {
    const playable = (items ?? []).filter((item) => item.playable !== false);
    if (!playable.length) return;
    stopPlaying();
    stopLive();
    session = { profile: profile(), items: playable, index: startIndex, hits: 0, done: 0 };
    budgetSelect.value = "auto";
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    await loadCurrent(false);
  }

  return { open, close };
}

// Endgame conversion drill packs under Insights and the sparring/explanation dialog.

import { legalMoves, typedMove } from "../core/legal.js";
import { LEVELS } from "../core/practice-session.js";
import { drawBoard, enableDragging } from "./board.js";
import { offerExplore } from "./explore.js";
import { core } from "./core.js";
import { $, capital, el, formatDate, guard, hint, showError } from "./dom.js";

const POINT_LABELS = {
  slip: "Advantage slipped",
  entry: "Endgame entry",
  transition: "Before transition",
};

const plural = (n, word) => `${n.toLocaleString()} ${n === 1 ? word : word + "s"}`;
const levelLabel = (level) => (level === "max" ? "Max" : level);

function exclusionSummary(cls) {
  const parts = [];
  const ex = cls.exclusions;
  const skipped = [];
  if (ex.finished) skipped.push(`${ex.finished} already finished at entry`);
  if (ex.duplicateBoard) skipped.push(`${plural(ex.duplicateBoard, "duplicate board")}`);
  if (ex.variant) skipped.push(`${plural(ex.variant, "unsupported variant")}`);

  if (cls.winning) {
    if (cls.pack.length) {
      let line = cls.fromAhead
        ? `Drill set includes ${cls.pack.length} of ${plural(cls.winning, "game")} entered ahead`
        : `No game entered ahead is playable; showing ${plural(cls.pack.length, "reached position")} to practice`;
      if (cls.fromAhead && cls.eligibleTotal > cls.pack.length) {
        line += ` (${cls.eligibleTotal} distinct playable; prioritizing missed conversions and a won example when available)`;
      }
      if (skipped.length) line += ` · skipped ${skipped.join(", ")}`;
      parts.push(line + ".");
    } else {
      parts.push(`No playable drill position in this class${skipped.length ? ` (${skipped.join(", ")})` : ""}.`);
    }
  } else if (cls.pack.length) {
    parts.push(`None of these games entered clearly ahead (+2.00 or +2 pawns); showing ${plural(cls.pack.length, "reached position")} to practice${skipped.length ? ` (skipped ${skipped.join(", ")})` : ""}.`);
  } else {
    parts.push(`No playable drill position in this class${skipped.length ? ` (${skipped.join(", ")})` : ""}.`);
  }

  if (cls.endgame === "tablebase_le_7") {
    parts.push("Seven-piece classification uses piece count only and does not verify an exact tablebase result.");
  }
  return parts.join(" ");
}

function gameEvidenceText(item) {
  const entry = item.entryPly === 0
    ? "Start position (ply 0)"
    : `Move ${item.entryNumber} (${capital(item.entryTurn)} to move)`;
  const source = item.evidence === "engine"
    ? `Stockfish ${item.evalText} (depth ${item.depth})`
    : `Material ${item.material >= 0 ? "+" : ""}${item.material} (unanalyzed)`;
  const status = item.ahead ? "Ahead" : "Not ahead";
  return `${entry} · ${source} · ${status}`;
}

/**
 * Render expandable endgame conversion packs and source game lists below the
 * Insights Endgames table.
 */
export function renderEndgamePacks(report, { openPosition, startDrill, analyzeMissing }) {
  const wrap = el("div", { id: "endgame-packs" });
  if (!report?.classes?.length) return wrap;
  const reached = report.classes.filter((cls) => cls.games > 0);
  if (!reached.length) return wrap;

  for (const cls of reached) {
    const drillCount = cls.pack.length;
    const summaryText = `${cls.label} · ${plural(cls.games, "game")} (${cls.winning} ahead, ${cls.converted} won) · ${plural(drillCount, "drill")}`;
    const body = el("div", { className: "endgame-pack-body" });

    const bar = el("div", { className: "bar endgame-pack-actions" });
    if (drillCount) {
      bar.append(
        el("button", {
          type: "button", className: "primary",
          textContent: `Practice conversion (${drillCount})`,
          onclick: guard(() => startDrill({ label: cls.label, endgameClass: cls.endgame, items: cls.pack, role: "convert" })),
        }),
        el("button", {
          type: "button",
          textContent: `Defend other side (${drillCount})`,
          onclick: guard(() => startDrill({ label: cls.label, endgameClass: cls.endgame, items: cls.pack, role: "defend" })),
        }),
      );
    }
    if (cls.unanalyzed && analyzeMissing) {
      bar.append(el("button", {
        type: "button",
        textContent: `Analyze unanalyzed (${cls.unanalyzed})`,
        onclick: guard(() => analyzeMissing()),
      }));
    }
    if (bar.childElementCount) body.append(bar);

    body.append(hint(exclusionSummary(cls)));

    const list = el("div", { className: "endgame-games" });
    for (const item of cls.items) {
      const title = `${formatDate(item.date)} vs ${item.opponent} · ${capital(item.color)} · ${capital(item.result)}${item.resultDetail ? ` (${item.resultDetail})` : ""}`;
      const info = el("div", { className: "endgame-game-info" },
        el("strong", { textContent: title }),
        el("span", { className: "hint", textContent: gameEvidenceText(item) }));
      if (item.slip) {
        const rec = item.slip.recovered ? `, later recovered on move ${item.slip.recoveredNumber}` : "";
        info.append(el("span", {
          className: "hint",
          textContent: `Advantage crossed below +2.00 on move ${item.slip.number} (${item.slip.beforeText} → ${item.slip.afterText})${rec}.`,
        }));
      }

      const actions = el("div", { className: "endgame-game-actions" },
        el("button", {
          type: "button", textContent: "Open",
          title: "Open this position in the game viewer",
          onclick: guard(() => openPosition(item)),
        }));
      if (item.drillable) {
        actions.append(
          el("button", {
            type: "button", className: "primary", textContent: "Win it",
            title: "Play your side against Stockfish",
            onclick: guard(() => startDrill({ label: cls.label, endgameClass: cls.endgame, items: [item], role: "convert" })),
          }),
          el("button", {
            type: "button", textContent: "Hold it",
            title: "Defend the other side against Stockfish",
            onclick: guard(() => startDrill({ label: cls.label, endgameClass: cls.endgame, items: [item], role: "defend" })),
          }),
        );
      } else {
        actions.append(el("span", {
          className: "hint",
          textContent: item.skipReason === "variant" ? "Unsupported variant" : "Finished at entry",
        }));
      }
      list.append(el("div", { className: "endgame-game" }, info, actions));
    }
    body.append(list);

    const details = el("details", { className: "endgame-pack" }, el("summary", { textContent: summaryText }), body);
    details.dataset.endgame = cls.endgame;
    wrap.append(details);
  }
  return wrap;
}

// --- Endgame Conversion Drill Dialog ---------------------------------------

export function setupEndgameDrill({ profile, openGame, analyzeGame, stopPlaying, stopLive, endMainPractice, onSavedReview }) {
  const dialog = $("endgame-drill");
  const titleEl = $("endgame-drill-title");
  const pointSelect = $("endgame-point");
  const sideSelect = $("endgame-side");
  const levelSelect = $("endgame-level");
  const statusEl = $("endgame-status");
  const pausedNote = $("endgame-paused-note");
  const boardEl = $("endgame-board");
  const promoEl = $("endgame-promo");
  const formEl = $("endgame-form");
  const inputEl = $("endgame-input");
  const movesEl = $("endgame-moves");
  const playBar = $("endgame-play-actions");
  const reviewEl = $("endgame-review");
  const outcomeEl = $("endgame-outcome");
  const gameSummaryEl = $("endgame-game-summary");
  const stepBar = $("endgame-step-controls");
  const branchesEl = $("endgame-branches");
  const stepWhyEl = $("endgame-step-why");
  const stepMaterialEl = $("endgame-step-material");
  const saveFeedbackEl = $("endgame-save-feedback");

  levelSelect.replaceChildren(...LEVELS.map((v) => el("option", { value: v, textContent: levelLabel(v) })));
  levelSelect.value = LEVELS.includes(localStorage.getItem("practice-level")) ? localStorage.getItem("practice-level") : "1600";

  let session = null;
  let active = null;
  let review = null;
  let starting = false;
  let engineHeld = false;
  let requestId = 0;

  function releaseEngine() {
    if (engineHeld || starting) {
      engineHeld = false;
      starting = false;
      core("practiceStop").catch(() => {});
    }
    core("cancelEndgameReview").catch(() => {});
  }

  function currentFen() {
    return active?.moves.at(-1)?.fen ?? active?.task.startFen;
  }

  function isOwnTurn() {
    if (!active || active.over || active.reviewing) return false;
    return (currentFen().split(" ")[1] === "w") === (active.playerSide === "white");
  }

  function isOwnMoveIndex(index) {
    const startWhite = active.task.startFen.split(" ")[1] === "w";
    const ownStarts = startWhite === (active.playerSide === "white");
    return ownStarts ? index % 2 === 0 : index % 2 === 1;
  }

  function formatPracticeMoves() {
    if (!active?.moves.length) return "";
    const [, turn, , , , first] = active.task.startFen.split(" ");
    let num = Number(first) || 1, white = turn === "w";
    return active.moves.map(({ san }, i) => {
      const text = white ? `${num}. ${san}` : i ? san : `${num}… ${san}`;
      if (!white) num++;
      white = !white;
      return text;
    }).join(" ");
  }

  function offerAnalysis(path, free = false) {
    const { task, playerSide } = active;
    offerExplore(boardEl, {
      root: task.startFen, path, history: { fen: task.rootFen, ucis: task.prefixUcis },
      flipped: playerSide === "black", chess960: task.chess960, free,
    });
  }

  function drawPlayBoard() {
    if (!active) return;
    offerAnalysis(active.moves);
    const fen = currentFen();
    const move = active.moves.at(-1) ?? active.task.lastMove;
    const canMove = isOwnTurn() && !active.thinking;
    drawBoard(boardEl, {
      fen,
      flipped: active.playerSide === "black",
      picked: canMove ? active.picked : null,
      move,
      moves: canMove ? active.legal : [],
    });
  }

  function updatePlayControls() {
    if (!active) return;
    const canPlay = isOwnTurn() && !active.thinking && !active.reviewing;
    formEl.hidden = !canPlay;
    playBar.hidden = active.reviewing;
    $("endgame-undo").disabled = active.thinking || !active.moves.some((_, i) => isOwnMoveIndex(i));
    $("endgame-finish").disabled = active.thinking;
    $("endgame-reveal").disabled = active.thinking;
    $("endgame-switch-live").disabled = active.thinking;
    movesEl.textContent = formatPracticeMoves();
    movesEl.hidden = !active.moves.length || active.reviewing;
    pausedNote.hidden = !active.task.paused || active.reviewing;
    if (!active.reviewing) {
      if (active.thinking) {
        statusEl.textContent = active.moves.length ? "Stockfish is thinking…" : "Opponent to move first · Stockfish is thinking…";
      } else {
        const goal = active.task.aheadSide
          ? (active.playerSide === active.task.aheadSide ? "Play to convert" : "Play to hold")
          : `Playing ${capital(active.playerSide)}`;
        statusEl.textContent = `Move ${active.task.number} · ${capital(active.playerSide)} to move · ${goal}`;
      }
    }
  }

  async function requestEngineReply() {
    const d = active;
    if (!d || d.reviewing) return;
    const mine = d.req;
    d.thinking = true;
    d.picked = null;
    promoEl.hidden = true;
    drawPlayBoard();
    updatePlayControls();

    let result;
    try {
      result = await core("practiceMove", {
        fen: d.task.rootFen,
        ucis: [...d.task.prefixUcis, ...d.moves.map((m) => m.uci)],
        chess960: d.task.chess960,
        level: d.level,
      });
    } catch (error) {
      if (active === d && mine === requestId) {
        d.thinking = false;
        statusEl.textContent = `Stockfish error: ${error.message}`;
        updatePlayControls();
      }
      return;
    }
    if (active !== d || mine !== requestId || d.profile !== profile()) return;
    d.thinking = false;
    if (!result) return;
    if (result.move) d.moves.push(result.move);
    d.over = result.over;

    if (d.over) {
      drawPlayBoard();
      await finishReview({ stopped: false, fresh: false });
      return;
    }
    d.legal = legalMoves(currentFen(), "chess", d.task.chess960);
    drawPlayBoard();
    updatePlayControls();
  }

  async function playPlayerMove(move) {
    const d = active;
    if (!d || !isOwnTurn() || d.thinking || d.reviewing) return;
    d.moves.push(move);
    d.picked = null;
    inputEl.value = "";
    promoEl.hidden = true;
    await requestEngineReply();
  }

  function showReviewStep(branchIndex, stepIndex) {
    if (!review) return;
    const branch = review.data.branches[branchIndex];
    if (!branch) {
      offerAnalysis([], true);
      drawBoard(boardEl, { fen: review.data.root, flipped: active.playerSide === "black", moves: [] });
      stepBar.hidden = true;
      return;
    }
    review.branch = branchIndex;
    review.step = Math.max(0, Math.min(stepIndex, branch.steps.length));
    const step = branch.steps[review.step - 1] ?? null;
    offerAnalysis(branch.steps.slice(0, review.step), true);
    drawBoard(boardEl, {
      fen: step?.fen ?? review.data.root,
      move: step ?? active.task.lastMove,
      flipped: active.playerSide === "black",
      moves: [],
    });
    stepBar.hidden = false;
    $("endgame-step-at").textContent = `${review.step} / ${branch.steps.length}`;
    $("endgame-step-start").disabled = $("endgame-step-prev").disabled = !step;
    $("endgame-step-next").disabled = review.step === branch.steps.length;

    for (const [i, sec] of [...branchesEl.children].entries()) {
      sec.classList.toggle("active", i === branchIndex);
      for (const [j, btn] of [...sec.querySelectorAll("button")].entries()) {
        btn.setAttribute("aria-pressed", String(i === branchIndex && review.step === j + 1));
      }
    }

    if (!step) {
      stepWhyEl.textContent = "Starting position. Select any move or step forward to compare lines.";
      stepMaterialEl.textContent = "";
      return;
    }
    stepWhyEl.replaceChildren(
      el("strong", { textContent: `${capital(step.color)} played ${step.san}` }),
      ...step.tags.map((t) => el("p", { textContent: t.why })),
    );
    stepMaterialEl.textContent = step.material
      ? `Material change since start · ${step.material > 0 ? "+" : ""}${step.material}`
      : "Material balance unchanged from the starting board.";
  }

  function renderReview(data) {
    const d = active;
    review = { data, branch: 0, step: 0 };
    const { attempt } = data;
    if (attempt.status === "completed" && attempt.over) {
      const winner = attempt.over.winner;
      const who = winner ? (winner === d.playerSide ? " You won!" : " Stockfish won.") : " Draw.";
      outcomeEl.textContent = `Completed result · ${attempt.over.text}.${who}`;
      outcomeEl.dataset.state = winner === d.playerSide ? "good" : winner ? "bad" : "neutral";
    } else if (attempt.status === "cutoff") {
      const est = attempt.cutoffEval
        ? `Stockfish estimates ${attempt.cutoffEval.text} (depth ${attempt.cutoffEval.depth}, White's view)`
        : "Result unknown";
      outcomeEl.textContent = `Practice cutoff (${plural(attempt.moves, "half-move")}) · ${est}. Not a completed game result.`;
      outcomeEl.dataset.state = "neutral";
    } else {
      outcomeEl.textContent = "Stopped before a result · Showing the game and available continuations.";
      outcomeEl.dataset.state = "neutral";
    }

    const summaryLines = [
      `Original game: you played ${capital(data.ownColor)} · ${capital(data.gameResult)}${data.resultDetail ? ` (${data.resultDetail})` : ""}.`,
      data.analyzed
        ? `Evaluation source: saved Stockfish analysis (depth ${data.depth}).`
        : `Evaluation source: material estimate only (${data.material >= 0 ? "+" : ""}${data.material} pawns; no saved Stockfish analysis).`,
    ];
    if (data.slip) {
      const rec = data.slip.recovered ? `, then recovered on move ${data.slip.recoveredNumber}` : "";
      summaryLines.push(`Advantage crossed below +2.00 on move ${data.slip.number} (${data.slip.beforeText} → ${data.slip.afterText})${rec}.`);
    }
    if (data.tablebaseCaveat) summaryLines.push(data.tablebaseCaveat);
    gameSummaryEl.textContent = summaryLines.join("\n");

    branchesEl.replaceChildren(...data.branches.map((branch, i) => {
      const moves = el("div", { className: "book-path" });
      branch.steps.forEach((step, j) => {
        const prefix = step.color === "white" ? `${step.number}.` : j === 0 ? `${step.number}…` : "";
        const btn = el("button", { type: "button", textContent: `${prefix}${step.san}` });
        btn.onclick = () => showReviewStep(i, j + 1);
        moves.append(btn);
      });
      const meta = [branch.text, branch.note].filter(Boolean).join(" · ");
      return el("section", {}, el("strong", { textContent: branch.name }), hint(meta), moves);
    }));

    $("endgame-check-sf").hidden = data.analyzed || data.fresh;
    $("endgame-analyze-game").hidden = data.analyzed;
    $("endgame-save-review").disabled = false;
    $("endgame-next").hidden = !session || session.index + 1 >= session.items.length;
    reviewEl.hidden = false;

    if (data.branches.length) showReviewStep(0, Math.min(1, data.branches[0].steps.length));
    else showReviewStep(-1, 0);
  }

  async function finishReview({ stopped = false, fresh = false }) {
    const d = active;
    if (!d) return;
    const mine = ++requestId;
    d.req = mine;
    d.reviewing = true;
    d.thinking = false;
    promoEl.hidden = true;
    formEl.hidden = true;
    playBar.hidden = true;
    movesEl.hidden = true;
    pausedNote.hidden = true;
    saveFeedbackEl.textContent = "";
    releaseEngine(); // releases sparring engine and resumes any paused queue
    statusEl.textContent = fresh ? "Running Stockfish check on starting position…" : "Preparing explanation…";

    let data;
    try {
      data = await core("reviewEndgameDrill", d.profile, {
        gameId: d.task.gameId,
        endgameClass: d.task.endgameClass,
        point: d.task.point,
        ply: d.task.ply,
        position: d.task.position,
        playerSide: d.playerSide,
        drillUcis: d.moves.map((m) => m.uci),
        over: d.over,
        stopped,
        fresh,
      });
    } catch (error) {
      if (active === d && mine === requestId) statusEl.textContent = error.message;
      return;
    }
    if (active !== d || mine !== requestId || d.profile !== profile() || !data) return;
    statusEl.textContent = "Review the decision and compare continuations.";
    renderReview(data);
  }

  async function saveToReview() {
    const d = active;
    if (!d || !review) return;
    const key = d.profile;
    $("endgame-save-review").disabled = true;
    saveFeedbackEl.textContent = "Saving…";
    try {
      const gameData = await core("studyGame", key, d.task.gameId);
      if (key !== profile() || active !== d) return;
      const existing = gameData.studies.find((s) => s.ply === d.task.ply && s.path === "");
      const attempt = {
        at: Date.now(),
        side: d.playerSide,
        level: d.level,
        prediction: "",
        target: 0,
        result: review.data.attempt.over?.text
          ?? (review.data.attempt.cutoffEval ? `Cutoff ${review.data.attempt.cutoffEval.text}` : "Stopped"),
        hints: 0,
        undos: d.undos,
        path: d.moves.map((m) => m.uci).join(" "),
      };
      const base = existing ?? {
        revision: gameData.revision,
        ply: d.task.ply,
        root: gameData.fens[d.task.ply],
        path: "",
        flipped: d.playerSide === "black",
        chess960: gameData.chess960,
        title: `${d.task.endgameLabel} · ${POINT_LABELS[d.task.point] ?? "Endgame"}`,
        note: "",
        theme: d.task.endgameLabel,
        marks: [],
        pinned: false,
        due: 0,
        updated: 0,
        attempts: [],
        reviews: [],
      };
      const record = {
        ...base,
        theme: base.theme || d.task.endgameLabel,
        updated: Math.max(Date.now(), (base.updated ?? 0) + 1),
        attempts: [...base.attempts, attempt],
      };
      await core("saveStudy", key, d.task.gameId, record);
      if (key === profile() && active === d) {
        saveFeedbackEl.textContent = "Saved for review, under Train.";
        onSavedReview?.();
      }
    } catch (error) {
      if (active === d) {
        saveFeedbackEl.textContent = error.message;
        $("endgame-save-review").disabled = false;
      }
    }
  }

  async function loadCurrent({ point = null, side = null, level = null } = {}) {
    releaseEngine();
    const mine = ++requestId;
    const key = profile();
    if (!session || session.profile !== key) return;
    const item = session.items[session.index];
    if (!item) { close(); return; }

    active = null;
    offerExplore(boardEl, null);
    review = null;
    promoEl.hidden = true;
    formEl.hidden = true;
    playBar.hidden = true;
    reviewEl.hidden = true;
    movesEl.hidden = true;
    pausedNote.hidden = true;
    saveFeedbackEl.textContent = "";
    statusEl.textContent = "Loading endgame position…";

    titleEl.textContent = session.items.length > 1
      ? `${session.label} · ${session.index + 1} of ${session.items.length}`
      : session.label;

    const chosenLevel = level ?? levelSelect.value;
    const chosenSide = side ?? (session.role === "defend" ? "opponent" : "own");

    starting = true;
    let task;
    try {
      task = await core("beginEndgameDrill", key, {
        gameId: item.gameId,
        endgameClass: session.endgameClass,
        point: point ?? item.defaultPoint,
        side: chosenSide,
        level: chosenLevel,
      });
    } catch (error) {
      if (mine === requestId) {
        starting = false;
        statusEl.textContent = error.message;
      }
      return;
    }

    if (mine !== requestId || key !== profile() || !dialog.open) {
      // Closed or switched while Stockfish was starting up: always release engine & resume queue.
      starting = false;
      core("practiceStop").catch(() => {});
      return;
    }
    starting = false;
    engineHeld = true;

    pointSelect.replaceChildren(...task.availablePoints.map((p) =>
      el("option", { value: p, textContent: POINT_LABELS[p] ?? p })));
    pointSelect.value = task.point;
    pointSelect.disabled = task.availablePoints.length <= 1;

    const sideName = (c) => {
      if (!task.aheadSide) return capital(c);
      return `${capital(c)} (${c === task.aheadSide ? "Convert" : "Defend"})`;
    };
    sideSelect.replaceChildren(
      el("option", { value: "white", textContent: sideName("white") }),
      el("option", { value: "black", textContent: sideName("black") }),
    );
    sideSelect.value = task.playerSide;

    active = {
      req: mine,
      profile: key,
      task,
      playerSide: task.playerSide,
      level: chosenLevel,
      moves: [],
      over: null,
      thinking: false,
      reviewing: false,
      picked: null,
      undos: 0,
      legal: legalMoves(task.startFen, "chess", task.chess960),
    };

    drawPlayBoard();
    updatePlayControls();

    if (!isOwnTurn()) {
      await requestEngineReply();
    }
  }

  function tap(square) {
    const d = active;
    if (!d || !isOwnTurn() || d.thinking || d.reviewing || !square) return;
    const options = d.legal.filter((m) => m.from === d.picked && m.to === square);
    if (options.length === 1) return playPlayerMove(options[0]).catch(showError);
    if (options.length > 1) {
      promoEl.replaceChildren("Promote to: ", ...options.map((opt) =>
        el("button", { type: "button", textContent: opt.san, onclick: guard(() => playPlayerMove(opt)) })));
      promoEl.hidden = false;
      return;
    }
    promoEl.hidden = true;
    d.picked = d.picked !== square && d.legal.some((m) => m.from === square) ? square : null;
    drawPlayBoard();
  }

  enableDragging(boardEl, {
    canDrag: (sq) => Boolean(active && isOwnTurn() && !active.thinking && !active.reviewing && active.legal.some((m) => m.from === sq)),
    pickUp: (sq) => { promoEl.hidden = true; active.picked = sq; drawPlayBoard(); },
    drop: (sq) => {
      if (sq && active?.legal.some((m) => m.from === active.picked && m.to === sq)) return tap(sq);
      if (active) { active.picked = null; drawPlayBoard(); }
    },
  });
  boardEl.onclick = (event) => tap(event.target.closest(".square")?.dataset.square);

  formEl.onsubmit = (event) => {
    event.preventDefault();
    if (!active || !isOwnTurn() || active.thinking || active.reviewing) return;
    try {
      playPlayerMove(typedMove(inputEl.value, active.legal)).catch(showError);
    } catch (error) {
      statusEl.textContent = error.message;
    }
  };

  pointSelect.onchange = guard(() => loadCurrent({ point: pointSelect.value, side: sideSelect.value }));
  sideSelect.onchange = guard(() => loadCurrent({ point: pointSelect.value, side: sideSelect.value }));
  levelSelect.onchange = guard(() => {
    localStorage.setItem("practice-level", levelSelect.value);
    return loadCurrent({ point: pointSelect.value, side: sideSelect.value, level: levelSelect.value });
  });

  $("endgame-undo").onclick = guard(async () => {
    const d = active;
    if (!d || d.thinking || d.reviewing) return;
    const lastOwn = d.moves.findLastIndex((_, i) => isOwnMoveIndex(i));
    if (lastOwn < 0) return;
    d.moves.length = lastOwn;
    d.over = null;
    d.undos++;
    d.picked = null;
    d.legal = legalMoves(currentFen(), "chess", d.task.chess960);
    drawPlayBoard();
    updatePlayControls();
  });

  const switchOpposite = () => {
    if (!active) return;
    const nextSide = active.playerSide === "white" ? "black" : "white";
    return loadCurrent({ point: active.task.point, side: nextSide });
  };
  $("endgame-switch-live").onclick = guard(switchOpposite);
  $("endgame-switch-review").onclick = guard(switchOpposite);

  $("endgame-finish").onclick = guard(() => finishReview({ stopped: active?.moves.length === 0, fresh: false }));
  $("endgame-reveal").onclick = guard(() => finishReview({ stopped: true, fresh: false }));
  $("endgame-check-sf").onclick = guard(() => finishReview({ stopped: review?.data.attempt.status === "unfinished", fresh: true }));
  $("endgame-save-review").onclick = guard(saveToReview);
  $("endgame-retry").onclick = guard(() => loadCurrent({ point: active?.task.point, side: active?.playerSide }));
  $("endgame-open-game").onclick = guard(async () => {
    if (!active) return;
    const { gameId, ply } = active.task;
    close();
    await openGame(gameId, ply);
  });
  $("endgame-analyze-game").onclick = guard(async () => {
    if (!active) return;
    const { gameId } = active.task;
    $("endgame-analyze-game").disabled = true;
    saveFeedbackEl.textContent = "Queued game for Stockfish analysis.";
    await analyzeGame(gameId);
  });
  $("endgame-next").onclick = guard(() => {
    if (!session) return;
    if (session.index + 1 < session.items.length) {
      session.index++;
      return loadCurrent();
    }
    close();
  });

  $("endgame-step-start").onclick = () => showReviewStep(review.branch, 0);
  $("endgame-step-prev").onclick = () => showReviewStep(review.branch, review.step - 1);
  $("endgame-step-next").onclick = () => showReviewStep(review.branch, review.step + 1);

  dialog.onkeydown = (event) => {
    if (!review || !["ArrowLeft", "ArrowRight", "Home"].includes(event.key)) return;
    if (event.target?.closest?.("input, select, textarea")) return;
    event.preventDefault();
    showReviewStep(review.branch, event.key === "Home" ? 0 : review.step + (event.key === "ArrowLeft" ? -1 : 1));
  };

  function close() {
    requestId++;
    releaseEngine();
    active = null;
    review = null;
    session = null;
    if (dialog.open) dialog.close();
  }

  $("endgame-drill-close").onclick = close;
  dialog.onclose = () => {
    requestId++;
    releaseEngine();
    active = null;
    review = null;
    session = null;
  };

  async function open({ label, endgameClass, items, role = "convert" }) {
    const list = (items ?? []).filter((item) => item.drillable !== false);
    if (!list.length) return;
    stopPlaying();
    stopLive();
    endMainPractice();
    session = { profile: profile(), label, endgameClass, items: list, index: 0, role };
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    await loadCurrent();
  }

  return { open, close };
}

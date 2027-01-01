// Schedule heatmap, game-by-game session fatigue curve, and break-rule
// simulator rendered inside the Trends tab.

import { capital, cells, el, focus, formatDate, guard, hint, percent, rateBar, resultBar, table } from "./dom.js";

const number = (v) => (v === null || v === undefined ? "–" : String(Math.round(v)));
const scoreWithMargin = (r) => {
  if (!r.games) return "–";
  return r.margin !== null ? `${Math.round(r.score)}% (±${r.margin}%)` : `${Math.round(r.score)}%`;
};
const ratingText = (r) => {
  if (r.ratingNet === null) return "–";
  const sign = r.ratingNet > 0 ? "+" : r.ratingNet < 0 ? "−" : "";
  return `${sign}${Math.abs(r.ratingNet)} (${r.ratedGames} rated)`;
};
const ruleKey = (profileKey) => `break-rule:${profileKey}`;

function heatTone(cell, mode) {
  if (!cell.games) return "empty";
  if (mode === "cpl") {
    if (cell.cpl === null) return "empty";
    if (cell.analyzed < 3) return "small";
    return cell.cpl <= 45 ? "good" : cell.cpl >= 85 ? "bad" : "mid";
  }
  if (cell.games < 3) return "small";
  return cell.score >= 58 ? "good" : cell.score <= 42 ? "bad" : "mid";
}

/**
 * Collapsible Break-rule simulator + finer losing-streak table and
 * Game-by-game session fatigue table (with consistent time-control selector).
 */
export function renderSessionDepth(habits, profileKey) {
  const wrap = el("div", { id: "habits-session-depth" });
  if (!habits || !habits.coverage.liveGames) return wrap;

  // 1) Break-rule simulator & finer losing streaks
  const savedRule = localStorage.getItem(ruleKey(profileKey));
  let chosenThreshold = ["1", "2", "3"].includes(savedRule) ? Number(savedRule) : 2;

  const ruleSelect = el("select", { id: "break-threshold", "aria-label": "Stop after consecutive losses" },
    ...[1, 2, 3].map((k) => el("option", { value: String(k), textContent: `${k} ${k === 1 ? "loss" : "losses"} in a row` })));
  ruleSelect.value = String(chosenThreshold);
  const ruleSummary = el("div", { className: "habits-rule-card" });

  function renderRule() {
    const rule = habits.breakRules.find((r) => r.threshold === chosenThreshold) ?? habits.breakRules[1];
    const { after, otherwise } = rule;
    if (!after.games) {
      ruleSummary.replaceChildren(hint(`No filtered live games were played after ${chosenThreshold}+ consecutive losses in a session.`));
      return;
    }
    const lines = [];
    if (habits.judgedByScore) {
      lines.push(`After ${chosenThreshold}+ consecutive losses: ${after.games} games · ${scoreWithMargin(after)} score vs ${scoreWithMargin(otherwise)} otherwise (${otherwise.games} games).`);
    } else {
      lines.push(`After ${chosenThreshold}+ consecutive losses: ${after.games} filtered games vs ${otherwise.games} otherwise (result filter active).`);
    }
    if (after.ratedGames) {
      lines.push(`Net rating change in those ${after.ratedGames} rated games: ${ratingText(after)}.`);
    }
    if (after.analyzed) {
      const otherCpl = otherwise.cpl !== null ? ` vs ${Math.round(otherwise.cpl)} CPL otherwise (${otherwise.analyzed} analyzed)` : "";
      lines.push(`Analyzed quality: ${Math.round(after.cpl)} CPL and ${after.errorRate.toFixed(1)}% mistakes/blunders (${after.analyzed} analyzed)${otherCpl}.`);
    }
    ruleSummary.replaceChildren(
      ...lines.map((textContent) => el("p", { textContent })),
      hint("Historical comparison only: shows how games after a losing streak went in your archive and does not prove stopping would have prevented later losses."),
    );
  }
  ruleSelect.onchange = () => {
    chosenThreshold = Number(ruleSelect.value);
    localStorage.setItem(ruleKey(profileKey), String(chosenThreshold));
    renderRule();
  };
  renderRule();

  const maxStreakErr = Math.max(0, ...habits.streaks.map((s) => s.errorRate ?? 0));
  const streakTable = table(
    ["Prior losses", "Games", "Score (±)", "Analyzed", "CPL", "Mistakes & blunders"],
    habits.streaks.map((s) => el("tr", {}, ...cells(
      s.label,
      s.games,
      scoreWithMargin(s),
      s.analyzed,
      number(s.cpl),
      s.analyzed ? rateBar(s.errorRate, maxStreakErr, `${s.errorRate.toFixed(1)}%`) : "–",
    ))),
  );

  wrap.append(el("details", { id: "habits-break", className: "habits-details" },
    el("summary", { textContent: "Break-rule check & finer losing streaks" }),
    el("div", { className: "habits-panel" },
      el("label", { className: "inline" }, "Explore stopping after ", ruleSelect),
      ruleSummary,
      streakTable,
      hint("± shows a rough two-standard-error margin (100/√n percentage points) for 5 or more games. Small samples swing widely."))));

  // 2) Game-by-game session fatigue curve (with consistent time-control selector)
  let selectedControl = "all";
  const fatigueArea = el("div", { className: "habits-panel" });

  function renderFatigue() {
    const curve = habits.fatigueByControl[selectedControl] ?? habits.fatigueByControl.all;
    const maxErr = Math.max(0, ...curve.rows.map((r) => r.errorRate ?? 0));
    const parts = [];
    if (habits.timeClasses.length > 1) {
      const switcher = el("div", { className: "switcher habits-control-switcher", role: "group", "aria-label": "Fatigue time control" },
        el("button", {
          type: "button", textContent: `All live (${habits.coverage.liveGames})`,
          onclick: () => { selectedControl = "all"; renderFatigue(); },
        }),
        ...habits.timeClasses.map((tc) => el("button", {
          type: "button", textContent: `${capital(tc.name)} (${tc.games})`,
          onclick: () => { selectedControl = tc.name; renderFatigue(); },
        })));
      [...switcher.children].forEach((btn, i) => {
        const key = i === 0 ? "all" : habits.timeClasses[i - 1].name;
        btn.setAttribute("aria-pressed", String(key === selectedControl));
        btn.dataset.control = key;
      });
      parts.push(switcher);
    }
    if (curve.note) parts.push(focus(curve.note));
    parts.push(table(
      ["Session game", "Games", "Win / draw / loss %", "Analyzed", "CPL", "Mistakes & blunders"],
      curve.rows.map((r) => el("tr", {}, ...cells(
        r.label,
        r.games,
        r.games ? resultBar(r) : "–",
        r.analyzed,
        number(r.cpl),
        r.analyzed ? rateBar(r.errorRate, maxErr, `${r.errorRate.toFixed(1)}%`) : "–",
      ))),
    ));
    parts.push(hint(
      selectedControl === "all"
        ? "Game position uses all live sessions with the chosen break gap. Select a single time control to isolate session fatigue without mixing speeds."
        : `Sessions recomputed within ${selectedControl} games only so game order reflects a consistent time control.`,
    ));
    fatigueArea.replaceChildren(...parts);
  }
  renderFatigue();

  wrap.append(el("details", { id: "habits-fatigue", className: "habits-details" },
    el("summary", { textContent: "Game-by-game session fatigue & quality" }),
    fatigueArea));

  return wrap;
}

/**
 * Joint 7x6 Day-of-Week x Time-of-Day performance heatmap with sample counts,
 * local timezone, optional CPL view, and clickable cell inspection.
 */
export function renderHeatmap(habits, openGame) {
  const section = el("div", { id: "habits-heatmap" });
  if (!habits || !habits.coverage.liveGames) return section;

  const { heatmap, coverage } = habits;
  let mode = "score";
  let selected = null;
  // Pick the busiest cell as initial selection if any exists.
  for (const row of heatmap.cells) {
    for (const cell of row) {
      if (cell.games && (!selected || cell.games > selected.games)) selected = cell;
    }
  }

  const gridWrap = el("div", { className: "heatmap-wrap" });
  const detail = el("div", { id: "heatmap-detail", className: "heatmap-detail" });

  function renderDetail() {
    if (!selected || !selected.games) {
      detail.replaceChildren(hint("Select any populated cell to inspect its score, quality and recent games."));
      return;
    }
    const c = selected;
    const stats = [
      `${c.dayLabel} ${c.hourLabel}`,
      `${c.games} ${c.games === 1 ? "game" : "games"}`,
      habits.judgedByScore ? `${scoreWithMargin(c)} score` : null,
      c.analyzed ? `${c.analyzed} analyzed · ${Math.round(c.cpl)} CPL · ${c.errorRate.toFixed(1)}% mistakes/blunders` : "No analyzed games in this slot",
    ].filter(Boolean).join(" · ");
    const games = el("div", { className: "heatmap-games" },
      ...c.examples.map((g) => el("button", {
        type: "button",
        textContent: `${formatDate(g.date)} vs ${g.opponent} · ${capital(g.result)}${g.cpl !== null ? ` · ${Math.round(g.cpl)} CPL` : ""}`,
        onclick: guard(() => openGame(g.gameId)),
      })));
    detail.replaceChildren(el("strong", { textContent: stats }), games);
  }

  function renderGrid() {
    const grid = el("div", { className: "heatmap-grid", role: "grid", "aria-label": "Day of week by time of day heatmap" });
    grid.append(el("span", { className: "heatmap-corner", textContent: "" }));
    for (const block of heatmap.blocks) grid.append(el("span", { className: "heatmap-col", textContent: block }));

    for (const row of heatmap.cells) {
      grid.append(el("span", { className: "heatmap-row", textContent: row[0].shortDay }));
      for (const cell of row) {
        const tone = heatTone(cell, mode);
        const mainText = !cell.games ? "–"
          : mode === "cpl" ? (cell.cpl !== null ? String(Math.round(cell.cpl)) : "–")
            : `${Math.round(cell.score)}%`;
        const subText = cell.games ? `n=${mode === "cpl" ? cell.analyzed : cell.games}` : "";
        const btn = el("button", {
          type: "button",
          className: `heatmap-cell ${tone}`,
          disabled: !cell.games,
          title: cell.games
            ? `${cell.dayLabel} ${cell.hourLabel} · ${cell.games} games · ${percent(cell.score)}${cell.cpl !== null ? ` · ${Math.round(cell.cpl)} CPL` : ""}`
            : `${cell.dayLabel} ${cell.hourLabel} · No games`,
        }, el("b", { textContent: mainText }), el("small", { textContent: subText }));
        btn.setAttribute("aria-pressed", String(Boolean(selected && selected.day === cell.day && selected.block === cell.block)));
        btn.dataset.day = String(cell.day);
        btn.dataset.block = String(cell.block);
        btn.onclick = () => { selected = cell; renderGrid(); renderDetail(); };
        grid.append(btn);
      }
    }
    gridWrap.replaceChildren(grid);
  }

  const bar = el("div", { className: "bar heatmap-bar" },
    el("span", { className: "hint", textContent: `Local timezone: ${heatmap.timezone} · ${coverage.analyzedGames}/${coverage.liveGames} analyzed` }),
    el("span", { className: "spacer" }),
  );
  const modeGroup = el("div", { className: "choices", role: "group", "aria-label": "Heatmap metric" });
  const scoreBtn = el("button", { type: "button", textContent: "Score" });
  const cplBtn = el("button", { type: "button", textContent: "CPL", disabled: !coverage.analyzedGames });
  const syncMode = () => {
    scoreBtn.setAttribute("aria-pressed", String(mode === "score"));
    cplBtn.setAttribute("aria-pressed", String(mode === "cpl"));
    renderGrid();
  };
  scoreBtn.onclick = () => { mode = "score"; syncMode(); };
  cplBtn.onclick = () => { mode = "cpl"; syncMode(); };
  modeGroup.append(scoreBtn, cplBtn);
  bar.append(modeGroup);

  syncMode();
  renderDetail();

  section.append(
    bar,
    gridWrap,
    hint("Shading applies once a cell has at least 3 games (or 3 analyzed games in CPL view). Click a cell to inspect its games."),
    detail,
  );
  return section;
}

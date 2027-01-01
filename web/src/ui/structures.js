// Pawn-structure win-rate matrix and cross-opening library under Insights.

import { $, capital, cells, el, focus, formatDate, guard, heading, hint, percent, resultBar, table } from "./dom.js";

const number = (value) => (value === null || value === undefined ? "–" : String(Math.round(value)));
const plural = (n, word) => `${n.toLocaleString()} ${n === 1 ? word : word + "s"}`;

/**
 * Render the compact Pawn structures section inside #insights.
 */
export function renderStructures(data, { openPosition, practicePosition }) {
  const section = el("section", { id: "pawn-structures", "aria-labelledby": "pawn-structures-title" });
  const title = heading("Pawn structures");
  title.id = "pawn-structures-title";
  section.append(title);

  if (!data || !data.coverage.finishedGames) return section;
  const { coverage, structures } = data;

  if (!coverage.indexedGames) {
    section.append(hint("No matching games have indexed positions yet. Sync or import to classify pawn structures."));
    return section;
  }
  if (!structures.length) {
    section.append(hint(`None of the ${plural(coverage.indexedGames, "indexed game")} matched one of the 8 named middlegame pawn structures.`));
    return section;
  }

  section.append(hint(
    `Matched ${coverage.matchedGames.toLocaleString()} of ${plural(coverage.indexedGames, "indexed game")} across ${plural(structures.length, "named middlegame structure")}. `
    + "A game can count in more than one row as the pawn structure changes.",
  ));
  if (!coverage.judgedByScore) {
    section.append(hint("You’re filtering by result, so compare structure CPL and plans rather than win rate."));
  }

  section.append(table(
    ["Structure", "Games", "Win / draw / loss %", "Score", "CPL"],
    structures.map((s) => el("tr", {}, ...cells(
      el("div", {},
        el("strong", { textContent: s.label }),
        el("div", { className: "hint", textContent: plural(s.openingCount, "opening") })),
      s.games,
      resultBar(s),
      percent(s.score),
      number(s.cpl),
    ))),
  ));

  for (const s of structures) {
    const summaryText = `${s.label} · ${plural(s.games, "game")} (${percent(s.score)}) · ${plural(s.openingCount, "opening")}`;
    const body = el("div", { className: "structure-body" }, hint(`Pattern: ${s.criteria}`));

    if (s.note) body.append(focus(s.note));

    if (s.openings.length) {
      const origin = s.openings.map((o) => `${o.name} (${o.games})`).join(" · ");
      body.append(hint(`Reached across openings: ${origin}`));
    }

    const activeRoles = s.roles.filter((r) => r.games > 0);
    if (activeRoles.length) {
      body.append(table(
        ["Role & plan", "Games", "Win / draw / loss %", "CPL"],
        activeRoles.map((r) => {
          const colors = r.byColor.length > 1
            ? " · " + r.byColor.map((c) => `${capital(c.color)} ${c.games}`).join(", ")
            : r.byColor.length === 1 ? ` · as ${capital(r.byColor[0].color)}` : "";
          return el("tr", {}, ...cells(
            el("div", {},
              el("strong", { textContent: r.label + colors }),
              el("div", { className: "hint", textContent: r.plan })),
            r.games,
            resultBar(r),
            number(r.cpl),
          ));
        }),
      ));
    }

    if (s.examples.length) {
      const list = el("div", { className: "structure-examples" });
      for (const ex of s.examples) {
        const opening = [ex.eco, ex.opening].filter(Boolean).join(" ");
        const top = `${formatDate(ex.date)} vs ${ex.opponent} · ${capital(ex.color)} · ${capital(ex.result)}`;
        const meta = [
          ex.roleLabel,
          `Move ${ex.number}`,
          opening || null,
          ex.avgCpl !== null ? `${Math.round(ex.avgCpl)} CPL` : "Unanalyzed",
        ].filter(Boolean).join(" · ");
        const actions = el("div", { className: "structure-example-actions" },
          el("button", {
            type: "button", textContent: "Open",
            title: "Open the position where this pawn structure formed",
            onclick: guard(() => openPosition(ex)),
          }),
          el("button", {
            type: "button", className: "primary", textContent: "Practice",
            title: "Open this position and set up Play From Here against Stockfish",
            onclick: guard(() => practicePosition(ex)),
          }),
        );
        list.append(el("div", { className: "structure-example" },
          el("div", { className: "structure-example-info" },
            el("strong", { textContent: top }),
            el("span", { className: "hint", textContent: meta })),
          actions));
      }
      body.append(list);
    }

    const details = el("details", { className: "structure-card" }, el("summary", { textContent: summaryText }), body);
    details.dataset.structure = s.id;
    section.append(details);
  }

  section.append(el("details", { className: "structure-method" },
    el("summary", { textContent: "How pawn structures are classified" }),
    hint("Structures are matched purely from pawn placement through move 20 while both sides still have at least two non-pawn pieces, including color-reversed mirror orientations."),
    hint("Different openings that transpose into the same pawn skeleton are grouped together. Structure CPL covers only analyzed middlegame moves played after entering the structure.")));

  return section;
}

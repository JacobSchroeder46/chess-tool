// Folded reports beneath the existing clock patterns. Load only on demand.
import { capital, cells, el, formatClock, formatDate, hint, percent, table } from "./dom.js";

const seconds = (n) => `${n.toFixed(1)}s`;
const bold = (textContent) => el("strong", { textContent });
const countText = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;

function exclusions(...reasons) {
  const notes = reasons.filter(([count]) => count).map(([count, reason]) => `${count} ${reason}`);
  return notes.length ? ` Excluded ${notes.join(", ")}.` : "";
}

function browse(items, render) {
  const list = el("div", { className: "clock-examples" });
  const more = el("button", { type: "button" });
  let count = 0;
  function append() {
    const next = items.slice(count, count + 5);
    list.append(...next.map(render));
    count += next.length;
    more.hidden = count === items.length;
    more.textContent = `Show more (${count} of ${items.length})`;
  }
  more.onclick = append;
  append();
  return el("div", { className: "clock-list" }, list, more);
}

function troubleReport({ traces, custom, startedLow, gaps }, cfg, example) {
  return [
    hint(`Your clock fell to ${formatClock(cfg.low)} or less in ${countText(traces.length, "game")}.`
      + exclusions([gaps, "with gaps before a confirmed crossing"], [startedLow, "starting low"], [custom, "with nonstandard starts"])),
    hint(traces.length ? `Review up to three of your longest earlier thinks. Long means at least ${cfg.long}s. Which decisions needed that time?`
      : "Try another time control or widen your filters to find games that reached low time."),
    browse(traces, ({ crossing: d, earlier, net, credit, elapsed, longThinks, error }) => {
      const card = el("details", { className: "clock-card" },
        el("summary", {}, bold(`${formatDate(d.date)} vs ${d.opponent} · ${capital(d.color)} · ${d.timeControl}`),
          el("div", { className: "hint", textContent: `Move ${d.number} · ${formatClock(d.before)} → ${formatClock(d.after)} · ${countText(longThinks, "earlier long think")}` })),
        hint(`Through move ${d.number} you used ${seconds(elapsed)} in total and gained ${seconds(credit)} in increments, spending ${seconds(net)} of your starting clock.`));
      const steps = el("div", { className: "clock-examples" });
      const peak = earlier[0];
      for (const move of [...earlier].sort((a, b) => a.ply - b.ply)) {
        steps.append(example(move, `Move ${move.number} · ${move === peak ? "Longest earlier think" : "Earlier think"}`));
      }
      steps.append(example(d, `Move ${d.number} · Entered time trouble`));
      if (error) steps.append(example(error, `Move ${error.number} · First recorded major error on low time`));
      card.append(steps);
      return card;
    }),
  ];
}

function bothReport({ rows, skipped, showResults }, cfg, example) {
  const body = el("div", { className: "clock-examples" });
  const headers = ["Before your move", "Moves", "Major errors", "CPL", "Games"];
  if (showResults) headers.push("Win", "Score");
  const buttons = [];
  function select(row) {
    buttons.forEach((button, i) => button.setAttribute("aria-pressed", String(rows[i] === row)));
    body.replaceChildren(bold(`${row.label} · ${countText(row.examples.length, "example")}`), ...row.examples.map((d) => example(d)));
  }
  const grid = table(headers, rows.map((row) => {
    const { label, moves, graded, errors, avgCpl, outcomes } = row;
    const button = el("button", { type: "button", textContent: label, disabled: !moves, onclick: () => select(row) });
    buttons.push(button);
    const rates = outcomes ? [percent(outcomes.win), `${percent(outcomes.score)} (${outcomes.games})`] : [];
    return el("tr", {}, ...cells(button, moves, graded ? `${errors}/${graded} (${percent(100 * errors / graded)})` : "–",
      avgCpl ?? "–", row.games, ...rates));
  }));
  const first = rows.find((row) => row.moves && row.label === "Only opponent low") ?? rows.find((row) => row.moves);
  if (first) select(first);
  return [
    hint(`Low means ${formatClock(cfg.low)} or less before your move. Major errors count graded moves only.`
      + exclusions([skipped, "with an unavailable opponent clock"])),
    grid,
    hint(showResults ? "Wins and score (draws count half) use finished games, once per row. A game can reach several rows. These groups can differ in position quality."
      : "Remove the result or scramble filter to compare game outcomes."),
    first ? hint("Select a row for up to six games, prioritizing major errors.") : hint("No decisions with both clocks available."),
    body,
  ];
}

function openingReport({ eligible, flagged, short, gaps, custom, rows, through }, cfg, example) {
  return [
    hint((eligible ? `${flagged} of ${countText(eligible, "game")} used over 30% of your starting clock through move ${through}.`
      : `No complete clock records through move ${through}. Try an earlier move.`)
      + exclusions([short, "that ended earlier"], [gaps, "with clock gaps"], [custom, "without a standard start or positive base"])),
    ...(eligible ? [hint("Ranked by average share spent after increments. A negative cost means you gained time. Expand an opening for up to three games with the longest individual thinks.")] : []),
    browse(rows, (row) => {
      const bar = el("span", { className: "clock-share" }, el("span"));
      bar.firstChild.style.width = `${Math.max(0, row.share)}%`;
      bar.setAttribute("aria-hidden", "true");
      const card = el("details", { className: "clock-card" },
        el("summary", {}, bold(`${row.opening} · ${capital(row.color)} · ${row.control}`),
          el("div", { className: "hint" },
            bar,
            el("strong", { textContent: `${row.share}% · ${seconds(row.avgNet)} net` }),
            ` on average · ${row.flagged}/${row.games} over 30%`)));
      card.append(el("div", { className: "clock-examples" }, ...row.examples.map((d) =>
        example(d, `${formatDate(d.date)} vs ${d.opponent} · Peak on move ${d.number} · ${seconds(d.net)} net through ${through}`))));
      return card;
    }),
  ];
}

export function clockReports(chosen, loadReview, example) {
  function panel(id, title, render) {
    const details = el("details", { id: `clock-${id}`, className: "clock-report" }, el("summary", { textContent: title }));
    const content = el("div");
    let request = 0, through = 10;
    async function refresh() {
      const mine = ++request;
      content.replaceChildren(hint("Reading clock history…"));
      try {
        const report = await loadReview(chosen.control, id, through);
        if (mine === request) content.replaceChildren(...render(report, chosen.thresholds, example));
      } catch (error) {
        if (mine !== request) return;
        content.replaceChildren(hint(error.message), el("button", { type: "button", textContent: "Try again", onclick: refresh }));
      }
    }
    if (id === "opening") {
      const select = el("select", {}, ...Array.from({ length: 30 }, (_, i) => new Option(String(i + 1))));
      select.value = String(through);
      select.onchange = () => { through = Number(select.value); refresh(); };
      details.append(el("label", { className: "bar" }, "Through your move", select));
    }
    details.append(content);
    details.ontoggle = () => { if (details.open && !request) refresh(); };
    return details;
  }
  return [
    panel("trouble", "Where time trouble started", troubleReport),
    panel("both", "Your clock vs. your opponent’s", bothReport),
    panel("opening", "Opening clock costs", openingReport),
  ];
}

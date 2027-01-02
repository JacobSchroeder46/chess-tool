// One suggestion under the opening board, with a button that does it.
import { positionKey } from "../core/position.js";
import { nextSteps } from "../core/opening-next.js";
import { core } from "./core.js";
import { $, capital, el, guard, hint } from "./dom.js";

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** act: train(first, all saved positions), prepare(item), build(), analyze(). snapshot: as for the repertoire. */
export function setupNext({ snapshot, lineText, act }) {
  const box = $("opening-next");
  let report = null, gap = null, request = 0, skipped = 0, shown = "";

  const describe = (step, color, rows) => ({
    review: () => [`${plural(step.rows.length, "saved position")} due for review.`, "Train", () => act.train(step.rows[0], rows)],
    repair: () => {
      const { item } = step, move = item.responses[0];
      return [`${item.path.length ? `After ${lineText(item.path)}, your` : "Your"} first costly move came in ${item.games} of ${plural(item.reached, "game")}${move ? `, most often ${move.san}` : ""}.`,
        "Prepare", () => act.prepare(item)];
    },
    cover: () => [`After ${lineText(step.item.path)} you have no saved answer. It came up in ${plural(step.item.count, "game")}.`,
      "Prepare", () => act.prepare(step.item)],
    learn: () => [`${plural(step.rows.length, "saved position")} you haven’t practiced yet.`, "Train", () => act.train(step.rows[0], rows)],
    start: () => [color === "white" ? "Choose your first move as White." : "Choose your answers as Black.", "Build", act.build],
    analyze: () => ["Analyze your games to find your first costly moves.", "Analyze", act.analyze],
    extend: () => [`You’re up to date.${step.next ? ` Next review ${new Date(step.next).toLocaleDateString()}.` : ""} Prepare another reply?`, "Build", act.build],
  })[step.kind]();

  async function refresh() {
    const mine = ++request, { profile, color, tree } = snapshot();
    if (!report || !tree) return;
    const rows = await core("repertoire", profile, color);
    if (mine !== request) return;
    // The builder is already open in its own mode, so a button for it would do nothing.
    const building = !$("tree-build").hidden;
    const steps = nextSteps(rows, report, positionKey(tree.fen), gap).filter(({ kind }) => !building || (kind !== "start" && kind !== "extend"));
    box.hidden = !steps.length;
    if (!steps.length) return;
    const names = steps.map(({ kind }) => kind).join();
    if (names !== shown) skipped = 0; // something was done, so start from the top again
    shown = names;
    const [text, action, run] = describe(steps[skipped % steps.length], color, rows);
    const more = el("button", { type: "button", className: "next-other", textContent: "›", title: "Another suggestion", hidden: steps.length < 2,
      onclick: guard(async () => { skipped++; await refresh(); box.querySelector(".next-other").focus({ preventScroll: true }); }) });
    more.setAttribute("aria-label", "Another suggestion");
    box.replaceChildren(el("p", { textContent: text }), el("button", { type: "button", className: "primary", textContent: action, onclick: guard(run) }), more);
  }

  return {
    refresh,
    /** The most frequent reply without a saved answer, or null. */
    cover(found) { gap = found; },
    /** The report for the color on show. Until it is here the card keeps its place. */
    update(found) { report = found; return refresh(); },
    clear() {
      request++;
      report = gap = null;
      skipped = 0;
      const { color } = snapshot();
      box.hidden = false;
      box.replaceChildren(hint(`Checking your openings as ${capital(color)}…`));
    },
    hide() { request++; box.hidden = true; },
  };
}

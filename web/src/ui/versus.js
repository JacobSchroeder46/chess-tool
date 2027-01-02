// A score next to what the ratings predict, for the opening tables.
import { el } from "./dom.js";

/** "+8" with the expected score, and a word when the difference is unlikely to be chance. */
export function versusRatings(rated, opponents = null) {
  if (!rated) return "–";
  const diff = Math.round(rated.diff), clear = { above: "Clearly better", below: "Clearly worse" }[rated.verdict];
  const cell = el("div", { className: "versus", title: `${rated.games} rated games. Give or take ${Math.round(rated.margin)} points.` },
    el("strong", { textContent: `${diff > 0 ? "+" : diff < 0 ? "−" : "±"}${Math.abs(diff)}` }),
    el("small", { textContent: clear ?? `expected ${Math.round(rated.expected)}%` }));
  if (opponents) cell.append(el("small", { className: "versus-opponents", textContent: `vs ${opponents}` }));
  if (rated.verdict) cell.dataset.verdict = rated.verdict;
  return cell;
}

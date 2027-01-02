// Under an analyzed game: how it went in a sentence, the moves that mattered, and a way to try them again.
import { describeMoment, gameMoments } from "../core/moments.js";
import { el, foldList, guard } from "./dom.js";

const SHOWN = 4;
const plural = (n, word) => `${n} ${n === 1 ? word : word + "s"}`;

/** act: jump(ply) shows a position, replay(tasks) practices them one by one. */
export function renderMoments(box, game, { jump, replay }) {
  const found = game.puzzle ? null : gameMoments(game);
  box.hidden = !found?.moves;
  if (box.hidden) return box.replaceChildren();
  const { moves, fine, moments, turn } = found;
  const title = el("h2", { id: "moments-title", textContent: moments.length ? plural(moments.length, "moment") + " to learn from" : "No big mistakes" });
  const parts = [title, el("p", { className: "hint", textContent: `${fine} of your ${plural(moves, "move")} ${fine === 1 ? "was" : "were"} fine.` })];
  const ready = moments.filter((moment) => moment.playable);
  if (ready.length) {
    parts.push(el("button", { id: "moments-replay", className: "primary", textContent: ready.length === 1 ? "Find the better move" : "Find the better moves",
      title: "See each position again and try another move. This isn’t scored.",
      onclick: guard(() => replay(ready.map(({ key, ply }) => ({ gameId: game.id, revision: game.revision, key, ply })))) }));
  }
  if (moments.length) {
    const list = el("div", { className: "moment-list" });
    const rows = moments.map((moment) => {
      const button = el("button", { type: "button", title: "Show the board before this move" },
        el("strong", { textContent: `${moment.number}${game.color === "white" ? "." : "…"} ${moment.san}` }), el("span", { textContent: describeMoment(moment) }));
      if (moment.ply === turn) button.append(el("span", { className: "turn", textContent: "The game turned here" }));
      button.addEventListener("click", () => jump(moment.ply));
      return button;
    });
    parts.push(list, foldList(list, rows, SHOWN, "moments", { open: false }));
  }
  box.replaceChildren(...parts);
}

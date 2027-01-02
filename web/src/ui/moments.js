// Under an analyzed game: how it went in a sentence, the moves that mattered, and a way to try them again.
import { describeMoment, gameMoments } from "../core/moments.js";
import { el, foldList, guard } from "./dom.js";

const SHOWN = 4;
const plural = (n, word) => `${n} ${n === 1 ? word : word + "s"}`;

const PLACES = { opening: "in the opening", middlegame: "in the middlegame", endgame: "in the endgame", clock: "on the clock" };

/** In a sentence, what other games say about this one. found: from lookBack. */
export function describeHabit({ repeats, place }) {
  const most = Math.max(0, ...repeats.map((item) => item.games));
  return [most && `You went wrong in a position that also cost you in ${plural(most, "other game")}.`,
    place && `You lost it ${PLACES[place.where]}, like ${place.games} of your ${place.of} other latest analyzed losses.`].filter(Boolean).join(" ");
}

/** Add what lookBack found to a card that is there already, without drawing it again under someone's finger. */
export function addHabit(box, habit) {
  if (!habit || box.hidden) return;
  if (habit.place) (box.querySelector("#moments-replay") ?? box.querySelector(".hint"))?.after(el("p", { className: "habit", textContent: describeHabit({ repeats: [], place: habit.place }) }));
  const again = new Map(habit.repeats.map((item) => [item.key, item.games]));
  for (const button of box.querySelectorAll("button[data-key]")) {
    const games = again.get(button.dataset.key);
    if (games) button.append(el("span", { className: "habit", textContent: `Also went wrong in ${plural(games, "other game")}` }));
  }
}

/** act: jump(ply) shows a position, replay(tasks) practices them one by one, mark(key, slip) says whether a move was a slip. */
export function renderMoments(box, game, { jump, replay, mark }) {
  const found = game.puzzle ? null : gameMoments(game);
  box.hidden = !found?.moves;
  if (box.hidden) return box.replaceChildren();
  const { moves, fine, moments, slips, turn } = found;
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
      button.dataset.key = moment.key;
      button.addEventListener("click", () => jump(moment.ply));
      if (!moment.near || moment.slip !== null) return button;
      return el("div", {}, button, el("div", { className: "slip-question" }, el("span", { textContent: `Right next to ${moment.best}, the best move. Did your finger slip?` }),
        el("button", { type: "button", textContent: "Yes", title: "Keep this position out of your puzzles and training", onclick: guard(() => mark(moment.key, true)) }),
        el("button", { type: "button", textContent: "No", onclick: guard(() => mark(moment.key, false)) })));
    });
    parts.push(list, foldList(list, rows, SHOWN, "moments", { open: false }));
  }
  for (const { san, number, key } of slips) {
    parts.push(el("div", { className: "slip-question" }, el("span", { textContent: `${number}${game.color === "white" ? "." : "…"} ${san} was a slip, so it stays out of your puzzles and training.` }),
      el("button", { type: "button", textContent: "Undo", onclick: guard(() => mark(key, null)) })));
  }
  box.replaceChildren(...parts);
}

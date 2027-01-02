import { core } from "./core.js";
import { $, el, foldList, guard, hint } from "./dom.js";

// Shared by the game sidebar and the standalone opening explorer.
// `limit` folds the rest of the moves until the player asks for them. A search shows all it finds.
export function createBook(id, play, limit = Infinity) {
  const area = $(id), title = el("strong"), list = el("div", { className: "book-list" });
  const input = el("input", { type: "search", placeholder: "Find a continuation by name or ECO" });
  input.disabled = true;
  input.setAttribute("aria-label", "Search opening continuations from this position");
  const note = hint("");
  const more = el("div");
  area.append(title, input, list, more, note);
  const fold = { open: false };
  let current, serial = 0;
  async function refresh() {
    const mine = ++serial, fen = current, query = input.value.trim();
    list.replaceChildren();
    more.replaceChildren();
    note.textContent = "Looking up openings…";
    const result = await core("openingBook", fen, query);
    if (mine !== serial) return;
    title.textContent = result.title || (result.total ? "Opening continuations" : "Opening book");
    note.textContent = !result.total
      ? query ? "No matching continuation here. Go back a move or clear the search." : "No further named lines here. Try a legal move or follow Stockfish."
      : query ? `Showing ${result.choices.length} of ${result.total} matching lines. Pick a move to play through it.`
      : "Sorted by number of named lines in the Lichess book. Counts measure book coverage.";
    const rows = result.choices.map(({ eco, name, count, moves }) => {
      const row = el("div", { className: "book-row" });
      const next = el("button", { className: "book-next", title: "Play " + moves[0].san },
        el("strong", { textContent: moves[0].san }), el("span", { textContent: name }),
        el("small", { textContent: count > 1 ? count.toLocaleString() + " lines" : eco }));
      next.addEventListener("click", guard(() => play([moves[0]])));
      row.append(next);
      if (moves.length > 1) {
        const line = el("div", { className: "book-path" });
        moves.forEach((m, i) => {
          const prefix = m.color === "white" ? m.number + "." : !i ? m.number + "…" : "";
          const button = el("button", { textContent: prefix + m.san, title: "Play through " + m.san });
          button.addEventListener("click", guard(() => play(moves.slice(0, i + 1))));
          line.append(button);
        });
        row.append(line);
      }
      return row;
    });
    more.replaceChildren(foldList(list, rows, query ? Infinity : limit, "moves", fold));
  }
  input.addEventListener("input", guard(refresh));
  return (fen) => {
    if (current !== fen) input.value = "";
    current = fen;
    input.disabled = !fen;
    serial++;
    title.textContent = "";
    if (fen) return refresh();
    list.replaceChildren();
    more.replaceChildren();
    input.value = "";
  };
}

import { drawBoard } from "./board.js";
import { offerExplore } from "./explore.js";
import { core } from "./core.js";
import { $, capital, el, hint } from "./dom.js";

// Keep the puzzle board untouched while comparing alternative continuations.
export let openLesson;
export function setupLesson(board) {
  let current, request = 0;
  const dialog = $("lesson");
  function show(branch, index) {
    const d = current;
    const line = d.data.branches[branch], steps = line.steps;
    d.branch = branch;
    d.index = Math.max(0, Math.min(index, steps.length));
    const move = steps[d.index - 1];
    drawBoard($("lesson-board"), { fen: move?.fen ?? d.data.root, move, flipped: d.flipped, moves: [] });
    offerExplore($("lesson-board"), { root: d.data.root, path: steps.slice(0, d.index),
      chess960: d.data.chess960, flipped: d.flipped, free: true });
    $("lesson-at").textContent = `${d.index} / ${steps.length}`;
    $("lesson-prev").disabled = $("lesson-start").disabled = !move;
    $("lesson-next").disabled = d.index === steps.length;
    for (const [i, group] of [...$("lesson-branches").children].entries()) {
      group.classList.toggle("active", i === branch);
      for (const [j, button] of [...group.querySelectorAll("button")].entries()) {
        button.setAttribute("aria-pressed", String(i === branch && d.index === j + 1));
      }
    }
    const why = $("lesson-why");
    if (!move) {
      why.textContent = "Starting position. Select a move from either line or step forward.";
      $("lesson-material").textContent = "";
      return;
    }
    why.replaceChildren(el("strong", { textContent: capital(move.color) + " played " + move.san }),
      ...move.tags.map((t) => el("p", { textContent: t.why })));
    const material = move.material;
    $("lesson-material").textContent = material
      ? `Material change for ${capital(d.color)} since the start · ${material > 0 ? "+" : ""}${material}`
      : "Material balance is unchanged from the start.";
  }
  function render(data) {
    current.data = data;
    const best = data.branches[0].steps[0];
    const game = data.branches.find((b) => b.name.includes("In the game"));
    const reply = game?.steps[1];
    const explanation = game && game !== data.branches[0] && reply
      ? `After ${game.steps[0].san}, ${capital(reply.color)} can play ${reply.san}. Compare that with ${best.san}.`
      : `Follow ${best.san} and compare your alternatives.`;
    $("lesson-summary").textContent = explanation + " Evaluations are from White’s perspective at the decision.";
    $("lesson-branches").replaceChildren(...data.branches.map((b, i) => {
      const moves = el("div", { className: "book-path" });
      b.steps.forEach((move, j) => {
        const prefix = move.color === "white" ? move.number + "." : j === 0 ? move.number + "…" : "";
        const button = el("button", { textContent: prefix + move.san });
        button.onclick = () => show(i, j + 1);
        moves.append(button);
      });
      const verdict = i && data.fresh ? b.good ? "Within tolerance" : "Outside tolerance" : "";
      const info = [b.text ?? "Recheck for a reply", b.depth && "depth " + b.depth,
        i && b.loss !== null ? b.loss + " cp loss" : "", verdict].filter(Boolean).join(" · ");
      return el("section", {}, el("strong", { textContent: b.name }), hint(info), moves);
    }));
    $("lesson-body").hidden = false;
    $("lesson-deep").hidden = data.fresh;
    $("lesson-status").textContent = data.fresh
      ? (data.changed ? "Stockfish now prefers a different move. " : "Stockfish still prefers the saved move. ")
        + "Target depth " + data.requested + ". Time limits may stop a search early. Your score and history are unchanged."
      : "A fresh search compares the game move and your first try without changing your score.";
    show(0, 1);
  }
  async function load(fresh) {
    const mine = ++request;
    $("lesson-deep").disabled = true;
    const status = fresh ? $("lesson-status") : $("lesson-summary");
    status.textContent = fresh ? "Checking each continuation with Stockfish…" : "Reading saved analysis…";
    try {
      const data = await core("puzzleLesson", current.profile, current.puzzle, fresh);
      if (mine === request && data) render(data);
    } catch (error) {
      if (mine === request) status.textContent = error.message;
    } finally { if (mine === request) $("lesson-deep").disabled = false; }
  }
  $("puzzle-compare").onclick = () => {
    const game = board.game();
    if (!game?.over) return;
    const { game_id, ply, position, color } = game.puzzle;
    openLesson(board.profile(), color, { gameId: game_id, ply, position, guess: game.firstGuess });
  };
  openLesson = (profile, color, puzzle) => {
    current = { profile, color, flipped: color === "black", puzzle };
    $("lesson-body").hidden = true;
    dialog.showModal();
    load(false);
  };
  $("lesson-close").onclick = () => dialog.close();
  dialog.onclose = () => { request++; current = null; core("cancelLesson").catch(() => {}); };
  $("lesson-deep").onclick = () => load(true);
  $("lesson-start").onclick = () => show(current.branch, 0);
  $("lesson-prev").onclick = () => show(current.branch, current.index - 1);
  $("lesson-next").onclick = () => show(current.branch, current.index + 1);
  $("lesson-flip").onclick = () => { current.flipped = !current.flipped; show(current.branch, current.index); };
  dialog.onkeydown = (e) => {
    if (!current?.data || !["ArrowLeft", "ArrowRight", "Home"].includes(e.key)) return;
    e.preventDefault();
    show(current.branch, e.key === "Home" ? 0 : current.index + (e.key === "ArrowLeft" ? -1 : 1));
  };
}

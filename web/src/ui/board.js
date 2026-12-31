// Drawing a chess board, for the open game and for the opening tree.

import { el } from "./dom.js";

export function parseFen(fen) {
  const squares = {};
  // Crazyhouse adds pockets in [brackets] and marks promoted pieces with "~".
  const ranks = fen.split(" ")[0].replace(/\[.*\]/, "").replace(/~/g, "").split("/");
  ranks.slice(0, 8).forEach((rank, r) => {
    let file = 0;
    for (const char of rank) {
      if (/\d/.test(char)) { file += Number(char); continue; }
      const color = char === char.toUpperCase() ? "w" : "b";
      squares["abcdefgh"[file++] + (8 - r)] = color + char.toUpperCase();
    }
  });
  return squares;
}

const SVG = "http://www.w3.org/2000/svg";

/** An arrow from square to square, over the whole board. */
function arrowPicture({ from, to, color }, flipped) {
  const place = (name) => {
    const x = name.charCodeAt(0) - 97 + 0.5, y = 8.5 - Number(name[1]);
    return flipped ? [8 - x, 8 - y] : [x, y];
  };
  const [x1, y1] = place(from), [x2, y2] = place(to), length = Math.hypot(x2 - x1, y2 - y1);
  const [dx, dy] = [(x2 - x1) / length, (y2 - y1) / length];
  const base = [x2 - dx * 0.42, y2 - dy * 0.42]; // of the arrowhead
  const picture = document.createElementNS(SVG, "svg"), shaft = document.createElementNS(SVG, "line"), head = document.createElementNS(SVG, "polygon");
  picture.setAttribute("viewBox", "0 0 8 8");
  picture.setAttribute("class", "arrow");
  if (color) picture.setAttribute("data-ink", color);
  for (const [name, value] of Object.entries({ x1, y1, x2: base[0], y2: base[1] })) shaft.setAttribute(name, value);
  head.setAttribute("points", [[x2, y2], [base[0] - dy * 0.24, base[1] + dx * 0.24], [base[0] + dy * 0.24, base[1] - dx * 0.24]].join(" "));
  picture.append(shaft, head);
  return picture;
}

/**
 * Let pieces be dragged. canDrag(square, event) tells whether one may be picked up there,
 * pickUp(square) shows it as picked, and drop(square) ends it, with null if it was let
 * go off the board or not moved. Presses without moving stay ordinary clicks.
 */
export function enableDragging(board, { canDrag, pickUp, drop }) {
  let drag = null, dragged = false;
  const end = (event, square) => {
    if (drag?.id !== event.pointerId) return;
    const { active, from } = drag;
    drag = null;
    if (!active) return;
    drop(square === from ? null : square);
    setTimeout(() => { dragged = false; }, 50); // the click comes at once, if at all
  };
  board.addEventListener("pointerdown", (event) => {
    dragged = false;
    const square = event.target.closest(".square")?.dataset.square;
    if (event.button === 0 && !drag && square && canDrag(square, event)) drag = { id: event.pointerId, from: square, x: event.clientX, y: event.clientY, active: false };
  });
  board.addEventListener("pointermove", (event) => {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.active) {
      if (Math.hypot(dx, dy) < 5) return;
      if (!canDrag(drag.from, event)) { drag = null; return; } // the position has changed since
      drag.active = dragged = true;
      board.setPointerCapture(event.pointerId);
      pickUp(drag.from);
    }
    const piece = board.querySelector(`[data-square="${drag.from}"] img`);
    piece?.classList.add("dragged");
    if (piece) piece.style.transform = `translate(${dx}px, ${dy}px)`;
  });
  board.addEventListener("pointerup", (event) =>
    end(event, document.elementFromPoint(event.clientX, event.clientY)?.closest(".square")?.dataset.square ?? null));
  board.addEventListener("pointercancel", (event) => end(event, null));
  // The click that may follow a drag isn't one.
  board.addEventListener("click", (event) => { if (dragged) event.stopImmediatePropagation(); }, true);
}

/**
 * Draw a position into a .board element. `move` {san, from, to} is the one that led
 * there, or null; `picked` the square picked up, and `moves` what can be played.
 * `arrow` {from, to} points out a move.
 */
export function drawBoard(board, { fen, move, flipped, picked, moves, arrow = null, marks = [] }) {
  const pieces = parseFen(fen);
  const targets = new Set(moves.filter((m) => m.from === picked).map((m) => m.to));
  const files = flipped ? "hgfedcba" : "abcdefgh";
  const ranks = flipped ? "12345678" : "87654321";
  const squares = [];
  for (const rank of ranks) {
    for (const file of files) {
      const name = file + rank;
      const dark = ("abcdefgh".indexOf(file) + Number(rank)) % 2 === 1;
      const square = el("div", { className: `square ${dark ? "dark" : "light"}` });
      square.classList.toggle("moved", Boolean(move) && (move.from === name || move.to === name));
      square.classList.toggle("picked", picked === name);
      square.classList.toggle("target", targets.has(name));
      const highlight = marks.find((m) => m.from === name && m.to === name);
      if (highlight) square.dataset.ink = highlight.color;
      if (pieces[name]) square.append(el("img", { src: `./piece/${pieces[name]}.svg`, alt: "", draggable: false }));
      if (file === files[0]) square.append(el("span", { className: "coord rank", textContent: rank }));
      if (rank === ranks[7]) square.append(el("span", { className: "coord file", textContent: file }));
      square.dataset.square = name;
      squares.push(square);
    }
  }
  const arrows = marks.filter((m) => m.from !== m.to);
  if (arrow) arrows.push(arrow);
  board.replaceChildren(...squares, ...arrows.map((m) => arrowPicture(m, flipped)));
  const names = { K: "king", Q: "queen", R: "rook", B: "bishop", N: "knight", P: "pawn" };
  const description = Object.entries(pieces).map(([sq, code]) => `${code[0] === "w" ? "White" : "Black"} ${names[code[1]]} ${sq}`);
  const turn = fen.split(" ")[1] === "w" ? "White" : "Black";
  board.setAttribute("aria-label", `${move ? "After " + move.san + ". " : ""}${turn} to move. ${description.join(", ")}`);
}

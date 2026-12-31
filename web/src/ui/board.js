// Drawing a chess board, for the open game and for the opening tree.

import { el } from "./dom.js";

function parseFen(fen) {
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

/**
 * Draw a position into a .board element. `move` {san, from, to} is the one that led
 * there, or null; `picked` the square picked up, and `moves` what can be played.
 */
export function drawBoard(board, { fen, move, flipped, picked, moves }) {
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
      if (pieces[name]) square.append(el("img", { src: `./piece/${pieces[name]}.svg`, alt: "", draggable: false }));
      if (file === files[0]) square.append(el("span", { className: "coord rank", textContent: rank }));
      if (rank === ranks[7]) square.append(el("span", { className: "coord file", textContent: file }));
      square.dataset.square = name;
      squares.push(square);
    }
  }
  board.replaceChildren(...squares);
  board.setAttribute("aria-label", move ? `Position after ${move.san}` : "Starting position");
}

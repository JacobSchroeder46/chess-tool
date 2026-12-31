import { ChildNode, defaultGame, extend, makePgn } from "chessops/pgn";
import { expandLine } from "../core/studies.js";

// Build a separate annotated study. The recorded game stays the main line.
export function studyPgn(game, current) {
  const out = defaultGame();
  for (const [key, value] of Object.entries({ Event: "Personal study", White: game.white, Black: game.black,
    FEN: game.fens[0], SetUp: "1", Result: "*" })) out.headers.set(key, String(value).replace(/[\r\n]/g, " "));
  if (game.chess960) out.headers.set("Variant", "Chess960");
  extend(out.moves, game.moves.map(({ san }) => ({ san })));
  const main = [out.moves, ...out.moves.mainlineNodes()];
  function add(parent, line) {
    for (const { san } of line) {
      let node = parent.children.find((c) => c.data.san === san);
      if (!node) {
        node = new ChildNode({ san });
        parent.children.push(node);
      }
      parent = node;
    }
    return parent.data ?? out;
  }
  const studies = [...game.studies];
  if (current && !current.updated) studies.push(current);
  for (const s of studies) {
    const moves = expandLine(s.root, s.path, s.chess960);
    const target = add(main[s.ply], moves);
    const notes = [s.title, s.note, s.question, s.lesson];
    for (const field of ["theme", "candidates", "plan", "reply", "estimate", "pressure", "confidence", "cause"]) {
      if (s[field]) notes.push(field + ": " + s[field]);
    }
    for (const code of ["cal", "csl"]) {
      const tags = s.marks.filter((m) => (m.from !== m.to) === (code === "cal")).map((m) =>
        (m.color === "gold" ? "Y" : m.color[0].toUpperCase()) + m.from + (code === "cal" ? m.to : ""));
      if (tags.length) notes.push(`[%${code} ${tags.join(",")}]`);
    }
    target.comments = [...(target.comments ?? []), ...notes.filter(Boolean)];
    for (const a of s.attempts) {
      const attempt = expandLine(moves.at(-1)?.fen ?? s.root, a.path, s.chess960);
      const last = add(main[s.ply], [...moves, ...attempt]);
      (last.comments ??= []).push(`Practice vs ${a.level}, ${a.result}`);
    }
  }
  return makePgn(out);
}

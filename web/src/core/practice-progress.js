// Did practicing an opening show in later games? The same saved positions are
// compared in games that started before and after their first practice. Nothing
// here proves that practice was the reason.
import { isCostly, loadLines } from "./openings.js";
import { orderBy } from "./coaching.js";
import { parsePosition } from "./position.js";
import { planMatcher, repertoireList } from "./repertoire.js";
import { expandLine } from "./studies.js";

export const ENOUGH = 8; // decisions on each side before the two are compared

const empty = () => ({ decisions: 0, prepared: 0, graded: 0, costly: 0 });

/** How sure a change in a share is: better, worse, unclear, or few when there is too little to say. */
export function change(part, total, laterPart, laterTotal, higherIsBetter = true) {
  if (total < ENOUGH || laterTotal < ENOUGH) return "few";
  const a = part / total, b = laterPart / laterTotal, both = (part + laterPart) / (total + laterTotal);
  const error = Math.sqrt(both * (1 - both) * (1 / total + 1 / laterTotal));
  if (!error || Math.abs(b - a) < 1.645 * error) return "unclear";
  return (b > a) === higherIsBetter ? "better" : "worse";
}

/** The family of the last named opening on the way to a saved position. */
function family({ root, path }, names) {
  const fens = [root, ...expandLine(root, path, false).map((move) => move.fen)];
  for (const fen of fens.reverse()) {
    const name = names.get(parsePosition(fen));
    if (name) return name.split(":")[0];
  }
  return "First moves";
}

export async function practiceProgress(archive, profile, params, color, names) {
  const groups = new Map(), total = { before: empty(), after: empty() };
  let practiced = 0, undated = 0;
  for (const side of color ? [color] : ["white", "black"]) {
    const rows = (await repertoireList(archive, profile, side)).filter((row) => row.attempts.length);
    practiced += rows.length;
    if (!rows.length) continue;
    const first = new Map(rows.map((row) => [row.key, row.attempts[0].at])), group = new Map();
    for (const row of rows) {
      const name = family(row, names), id = `${side} ${name}`;
      if (!groups.has(id)) groups.set(id, { name, color: side, positions: 0, before: empty(), after: empty() });
      groups.get(id).positions++;
      group.set(row.key, groups.get(id));
    }
    const match = planMatcher(rows);
    for (const line of await loadLines(archive, profile, params, side)) {
      const decisions = [...match(line.game, line, true)];
      if (decisions.length && !line.game.start_time) { undated++; continue; }
      for (const { key, ply, prepared } of decisions) {
        const when = line.game.start_time * 1000 > first.get(key) ? "after" : "before";
        for (const tally of [total[when], group.get(key)[when]]) {
          tally.decisions++;
          if (prepared) tally.prepared++;
          if (typeof line.cpl?.[ply + 1] !== "number") continue;
          tally.graded++;
          if (isCostly(line, ply)) tally.costly++;
        }
      }
    }
  }
  const judge = (item) => ({ ...item,
    followed: change(item.before.prepared, item.before.decisions, item.after.prepared, item.after.decisions),
    mistakes: change(item.before.costly, item.before.graded, item.after.costly, item.after.graded, false) });
  return { practiced, undated, total: judge(total), openings: [...groups.values()].filter(({ after }) => after.decisions)
    .map(judge).sort(orderBy(({ before, after }) => [-Math.min(before.decisions, after.decisions), -after.decisions])) };
}

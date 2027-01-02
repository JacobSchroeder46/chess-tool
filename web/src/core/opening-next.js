// What to do next in Openings, most useful first. Uses the saved choices and the
// report that the page has already loaded, so it costs no extra searching.
import { positionKey } from "./position.js";

/**
 * rows: repertoireList of one color. report: openingReport of the same color.
 * here: position key of the board on show, which needs no suggestion to go there.
 */
export function nextSteps(rows, report, here = null, now = Date.now()) {
  const steps = [];
  const due = rows.filter((row) => row.attempts.length && row.due <= now);
  const fresh = rows.filter((row) => !row.attempts.length);
  const saved = new Set(rows.map((row) => row.key));
  if (due.length) steps.push({ kind: "review", rows: due });
  for (const item of report.weaknesses) {
    const key = positionKey(item.path.at(-1)?.fen ?? item.root);
    // With an answer saved, the next step is to learn it, which is a step of its own.
    if (item.kind !== "mistake" || saved.has(key) || key === here) continue;
    steps.push({ kind: "repair", item });
    break;
  }
  if (fresh.length) steps.push({ kind: "learn", rows: fresh });
  if (!rows.length) steps.push({ kind: "start" });
  if (report.games && !report.analyzed) steps.push({ kind: "analyze", games: report.games });
  if (rows.length && !due.length) {
    const later = rows.filter((row) => row.due > now).map((row) => row.due);
    steps.push({ kind: "extend", next: later.length ? Math.min(...later) : null });
  }
  return steps;
}

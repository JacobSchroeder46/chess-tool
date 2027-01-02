// Positions after moves 5, 10 and 15 with synthetic games. Use --live for the site.
import { openMenu } from "./menu.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium, webkit } from "playwright-core";
import { preview } from "vite";

const live = process.argv.includes("--live");
const server = live ? null : await preview({ preview: { host: "127.0.0.1", port: 45192 } });
const OPENINGS = {
  italian: ["e4 e5 Nf3 Nc6 Bc4 Nf6", "Ng1 Ng8 Nf3 Nf6"],
  giuoco: ["e4 e5 Nf3 Nc6 Bc4 Bc5", "Ng1 Nb8 Nf3 Nc6"],
  sicilian: ["e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 Nf6", "Nb3 Ng8 Nd4 Nf6"],
};
// White's score from a ply on. The first is a quiet slip, the second a costly move.
const QUIET = [[11, -40], [13, -100], [17, -125]], COSTLY = [[15, -180]], GOOD = [[6, 30]];
const games = [
  ["italian", "2025.10.04", QUIET], ["italian", "2025.10.09", GOOD], ["giuoco", "2025.11.02", GOOD], ["sicilian", "2025.11.20", COSTLY],
  ...["03", "05", "09", "12", "15", "21"].map((day, i) => [i > 3 ? "italian" : "sicilian", `2026.01.${day}`, i === 2 ? COSTLY : GOOD]),
  ["italian", "2026.01.25", null],
];
const analyses = [];
const pgns = games.map(([name, date, changes], i) => {
  const url = "https://www.chess.com/game/live/970" + (10 + i), [opening, shuffle] = OPENINGS[name];
  const sans = [...opening.split(" "), ...Array(10).fill(shuffle.split(" ")).flat()].slice(0, 30);
  const pgn = ['[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', `[Black "Rival${i}"]`, '[Result "1-0"]',
    `[UTCDate "${date}"]`, '[UTCTime "13:16:25"]', '[TimeControl "180"]', `[Link "${url}"]`, "",
    sans.map((san, ply) => (ply % 2 ? san : `${1 + ply / 2}. ${san}`)).join(" ") + " 1-0"].join("\n");
  if (changes) analyses.push({ url, pgn_sha256: createHash("sha256").update(pgn).digest("hex"), engine: "fixture", depth: 10, created_at: new Date().toISOString(), capped: 0,
    scores: Array.from({ length: 31 }, (_, ply) => [changes.findLast(([from]) => from <= ply)?.[1] ?? 0, null, null, null]) });
  return pgn;
});
const backup = { format: "chess-archive-user-data", version: 1, games: [], saved_filters: [], puzzle_attempts: [], analyses };

let browser, page;
const errors = [];
try {
  browser = process.argv.includes("--webkit") ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
  page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: "dark" });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const get = (s) => page.locator(s);
  const tap = async (s) => { await openMenu(page, s); await get(s).tap(); };
  const wait = (s, hasText) => get(s).filter({ hasText }).first().waitFor();
  const fits = async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "scrolls sideways");
  const shot = async (name) => {
    if (process.env.STUDY_SCREENSHOTS && !live) await get("#positions").screenshot({ path: `node_modules/positions-${name}.png` });
  };
  const tile = (move) => `#positions [data-move="${move}"]`;
  await page.goto(live ? "https://chess-tool.jl04schroeder.workers.dev/" : server.resolvedUrls.local[0]);
  await page.fill("#new-form input", "Tester");
  await tap("#new-form button");
  await tap("#tab-puzzles");
  await tap("#show-import");
  await page.setInputFiles("#pgn-form input[type=file]", { name: "games.pgn", mimeType: "text/plain", buffer: Buffer.from(pgns.join("\n\n")) });
  await tap("#pgn-form button");
  await wait("#coverage-text", "0 of 11");
  await tap("#show-backup");
  await page.setInputFiles("#backup-form input[type=file]", { name: "backup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)) });
  await tap("#backup-form button:not([type=button])");
  await wait("#coverage-text", "10 of 11");
  await tap("#show-backup");

  // From Trends straight to the report.
  await tap("#tab-trends");
  await tap("#trends-openings");
  await wait(tile(5), "10 of 10 games");
  await wait(tile(10), "7 of 10 games");
  await wait("#positions-content", "1 game is waiting for analysis");
  await wait(".position-readout", "Jan 2026 · 83% playable in 6 games");
  assert.equal(await get(".position-bars button").count(), 4);
  assert.equal(await get(".position-bars button:disabled").count(), 1); // December
  await wait("#positions-content", "3 games slipped");
  await fits();
  await shot("phone");

  await tap('.position-bars button[aria-label^="Oct 2025"]');
  await wait("#positions-content", "Oct 2025: 1 game slipped");
  await wait("#positions .depth-card", "3 small losses add up to 125 cp");
  assert.equal(await get("#positions .depth-card").count(), 1);
  await tap('#positions button:has-text("All dates")');
  await wait("#positions-content", "3 games slipped");
  await tap(".position-quiet");
  await wait(".position-quiet[aria-pressed=true]", "Quiet slips (1)");
  await wait("#positions .depth-card", "The largest was 7. ");
  assert.equal(await get("#positions .depth-card").count(), 1);

  // Open the decision and come back to the same card.
  await tap("#positions [data-slip]");
  await wait("#meta", "2025-10-04");
  await page.waitForFunction(() => document.getElementById("scrub").value === "12");
  await tap("#tab-openings");
  await page.waitForFunction(() => {
    const button = document.activeElement, { top, bottom } = button.getBoundingClientRect();
    return button.dataset.slip && top >= 0 && bottom <= innerHeight;
  });
  await tap(".position-quiet");
  await wait(".position-quiet[aria-pressed=false]", "Quiet");

  // By line, and back to all of them.
  await tap('.position-lines button:has-text("Italian Game")');
  await wait(".position-crumbs", "Italian Game");
  await wait(tile(10), "4 of 5 games");
  await wait(".position-lines", "Two Knights Defense");
  await tap('.position-lines button:has-text("Two Knights")');
  await wait(tile(10), "3 of 4 games");
  await tap('.position-crumbs button:has-text("All lines")');
  await wait(tile(10), "7 of 10 games");
  await get(".position-lines select").selectOption("share");
  await wait(".position-lines tbody tr:first-child", "Sicilian Defense");
  await tap(tile(15));
  await wait("#positions-content", "already below it");

  await get(tile(10)).tap();
  await get("#positions .depth-prepare").first().tap();
  await wait("#tree-build", "What will you play");
  for (const scheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await fits();
      await shot(`${scheme}-${width}`);
    }
  }
  // A mouse previews a bar without choosing it.
  await get('.position-bars button[aria-label^="Nov 2025"]').hover();
  await page.mouse.move(0, 0);
  await wait(".position-readout", "Jan 2026");
  const bar = await get('.position-bars button[aria-label^="Nov 2025"]').boundingBox();
  await page.mouse.move(bar.x + 5, bar.y + 40);
  await page.mouse.move(bar.x + 15, bar.y + 50, { steps: 4 });
  await wait(".position-readout", "Nov 2025");
  await tap("#as-black");
  await wait(tile(10), "No games to check");
  assert.deepEqual(errors, []);
  console.log("Checkpoints, lines, periods, quiet slips and narrow layouts passed.");
} catch (e) {
  console.error(errors, await page?.locator("#message").textContent().catch(() => ""));
  if (!live) await page?.screenshot({ path: "node_modules/positions-failed.png", fullPage: true }).catch(() => {});
  throw e;
} finally {
  await browser?.close();
  await server?.close();
}

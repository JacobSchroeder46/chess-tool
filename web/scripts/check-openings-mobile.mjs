// The Openings page on a phone: next step in sight, long lists folded. Use --live for the site.
import { openMenu } from "./menu.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { INITIAL_FEN } from "chessops/fen";
import { chromium, webkit } from "playwright-core";
import { preview } from "vite";

const live = process.argv.includes("--live");
const server = live ? null : await preview({ preview: { host: "127.0.0.1", port: 45193 } });
const REPLIES = { e5: "e7e5", e6: "e7e6", c6: "c7c6", d5: "d7d5", d6: "d7d6", Nf6: "g8f6", g6: "g7g6", b6: "b7b6", Nc6: "b8c6" };
const names = Object.keys(REPLIES);
const analyses = [];
// Half the games meet the Sicilian, which has no saved answer and a costly third ply.
const pgns = Array.from({ length: 20 }, (_, i) => {
  const url = "https://www.chess.com/game/live/980" + (10 + i), sicilian = i % 2 === 0;
  const pgn = ['[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', `[Black "Rival${i}"]`, '[Result "1-0"]',
    `[UTCDate "2026.03.${String(1 + i).padStart(2, "0")}"]`, '[UTCTime "13:16:25"]', '[TimeControl "180"]', `[Link "${url}"]`, "",
    `1. e4 ${sicilian ? "c5" : names[(i >> 1) % names.length]} 2. ${sicilian ? "a3" : "Nf3"} 1-0`].join("\n");
  analyses.push({ url, pgn_sha256: createHash("sha256").update(pgn).digest("hex"), engine: "fixture", depth: 10, created_at: new Date().toISOString(), capped: 0,
    scores: [[0, null, null, null], [0, null, null, null], [0, null, "g1f3", "Nf3"], [sicilian ? -130 : 0, null, null, null]] });
  return pgn;
});
const saved = (path, uci, attempts = []) => ({ root: INITIAL_FEN, path, updated: Date.UTC(2026, 2, 3), attempts, choices: [{ uci, plan: "My plan" }] });
const repertoire = [saved("", "e2e4", [{ at: Date.UTC(2026, 2, 3), answer: "e2e4", hit: true }]), ...Object.values(REPLIES).map((uci) => saved("e2e4 " + uci, uci === "d7d5" ? "e4d5" : "g1f3"))];
const backup = { format: "chess-archive-user-data", version: 1, games: [], saved_filters: [], puzzle_attempts: [], repertoire, analyses };

let browser, page;
const errors = [];
try {
  browser = process.argv.includes("--webkit") ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
  page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: "dark" });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const get = (s) => page.locator(s);
  const tap = async (s) => { await openMenu(page, s); await get(s).first().tap(); };
  const wait = (s, hasText) => get(s).filter({ hasText }).first().waitFor();
  const count = async (s, n) => { await get(s).nth(n - 1).waitFor(); assert.equal(await get(s).count(), n, s); };
  const fits = async (at) => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "scrolls sideways: " + at);
  const shot = async (name) => { if (process.env.STUDY_SCREENSHOTS && !live) await page.screenshot({ path: `node_modules/mobile-${name}.png`, fullPage: true }); };
  const next = (text) => wait("#opening-next p", text);
  const suggest = async (text) => { // step through the suggestions to the one wanted
    for (let i = 0; i < 4 && !(await get("#opening-next p").innerText()).includes(text); i++) await tap(".next-other");
    await next(text);
  };

  await page.goto(live ? "https://chess-tool.jl04schroeder.workers.dev/" : server.resolvedUrls.local[0]);
  await page.fill("#new-form input", "Tester");
  await tap("#new-form button");
  await tap("#tab-openings");
  await next("Choose your first move as White.");
  await tap("#opening-next .primary");
  await wait("#tree-build h2", "What will you play as White?");
  await tap("#browse-book");
  await tap("#tab-puzzles");
  await tap("#show-import");
  await page.setInputFiles("#pgn-form input[type=file]", { name: "g.pgn", mimeType: "text/plain", buffer: Buffer.from(pgns.join("\n\n")) });
  await tap("#pgn-form button");
  await wait("#coverage-text", "of 20");
  await tap("#show-backup");
  await page.setInputFiles("#backup-form input[type=file]", { name: "b.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)) });
  await tap("#backup-form button:not([type=button])");
  await wait("#coverage-text", "20 of 20");
  await tap("#show-backup");
  await page.reload();
  await tap("#tab-openings");

  // Board and next step share the first screen.
  await next("1 saved position due for review.");
  const box = await get("#opening-next").boundingBox();
  assert(box.y + box.height <= (await get("[role=tablist]").boundingBox()).y, "next step is below the first screen");

  const oneRow = async (at) => {
    for (const [name, selector] of [["header", "header button:not([hidden]):not(#show-shortcuts)"], ["views", "[role=tab]"], ["board", "#tree .controls button"], ["top", "#openings-bar button"]]) {
      if (name === "header" && at < 360) continue; // four buttons need smaller text than is readable
      const tops = await get(selector).evaluateAll((nodes) => nodes.filter((n) => n.offsetParent).map((n) => n.getBoundingClientRect()).map((r) => r.top + r.height / 2));
      assert(Math.max(...tops) - Math.min(...tops) < 12, `the ${name} buttons wrap at ${at}`);
    }
  };
  await oneRow(390);

  // Book moves are folded, and a search shows everything it finds.
  await count("#tree-book .book-row", 4);
  await tap("#tree-book .show-all");
  await count("#tree-book .book-row", 20);
  await tap("#tree-book .show-all");
  await count("#tree-book .book-row", 4);
  await shot("book");

  // Training from here follows the saved lines, as it does from Repertoire.
  await tap("#opening-next .primary");
  await get("#recall-input").fill("e4");
  await tap("#recall-form button.primary");
  await wait("#recall-status", "Recalled · e4");
  await get("#recall-actions button").filter({ hasText: "Play the reply" }).tap();
  await wait("#recall-status, #recall-turn, #recall-count", "Find your follow-up");
  await tap("#recall-close");
  await next("first costly move came in 10 of 10 games, most often a3");

  // The suggested repair opens on its position.
  await tap("#opening-next .primary");
  await wait("#tree-path", "c5");
  await wait("#tree-build h2", "What will you play as White?");
  await tap("#tree-reset");

  // Saved positions: folded, with the one on the board kept in sight.
  await tap("#browse-repertoire");
  await count("#rep-list .rep-item", 4);
  await tap("#tree-repertoire .show-all");
  await count("#rep-list .rep-item", 10);
  await tap("#rep-list .rep-item:last-child");
  await get("#rep-list [aria-current]").waitFor();
  await tap("#tree-repertoire .show-all");
  await count("#rep-list .rep-item", 4);
  await get("#rep-list [aria-current]").waitFor();
  await shot("repertoire");

  // Opponent replies in the builder.
  await tap("#tree-reset");
  await tap("#browse-build");
  await tap("#tree-build .bar .primary");
  await wait("#tree-build h2", "Prepare against Black");
  await count("#tree-build .build-reply", 5);
  await tap("#tree-build .show-all");
  assert(await get("#tree-build .build-reply").count() >= 10);
  await shot("build");

  // Results by move, then the reports.
  await tap("#browse-games");
  await count("#tree-moves tbody tr", 5);
  await tap("#tree-moves .show-all");
  await count("#tree-moves tbody tr", 10);
  await tap("#show-reports");
  await page.waitForFunction(() => document.activeElement?.parentElement?.id === "health");

  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      for (const mode of ["book", "games", "repertoire", "build"]) { await tap("#browse-" + mode); await fits(`${mode} ${width}`); }
      await oneRow(width);
      await tap("#browse-book");
      await wait("#tree-book .book-row", "");
      await shot(`${colorScheme}-${width}`);
    }
  }
  // Black has nothing saved, and every board keeps Explore and Reset.
  await tap("#as-black");
  await next("Choose your answers as Black.");
  await get("#tree-board-explore").waitFor();
  await get("#tree-reset").waitFor();
  assert.deepEqual(errors, []);
  console.log("Next step, training, folded lists and narrow layouts passed.");
} catch (error) {
  console.error(errors, await page?.locator("#opening-next").innerText().catch(() => ""));
  await page?.screenshot({ path: "node_modules/mobile-failed.png", fullPage: true }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await server?.close();
}

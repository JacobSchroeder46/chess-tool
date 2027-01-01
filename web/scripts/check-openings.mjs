// Synthetic games in a disposable mobile context. Run after building or use --live.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium, webkit } from "playwright-core";
import { preview } from "vite";

const live = process.argv.includes("--live");
const server = live ? null : await preview({ preview: { host: "127.0.0.1", port: 45189 } });
const analyses = [];
const pgns = ["c5", "c5", "e5", "e6"].map((move, i) => {
  const url = "https://www.chess.com/game/live/" + (9900 + i);
  const pgn = [
    '[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', `[Black "Rival${i}"]`, '[Result "1-0"]',
    '[UTCDate "2026.03.04"]', '[UTCTime "13:16:25"]', '[TimeControl "180"]', `[Link "${url}"]`, "",
    `1. e4 ${move} 2. f3 1-0`,
  ].join("\n");
  analyses.push({
    url, pgn_sha256: createHash("sha256").update(pgn).digest("hex"), engine: "fixture", depth: 10,
    created_at: new Date().toISOString(), capped: 0,
    scores: [[0, null, null, null], [0, null, null, null], [0, null, "g1f3", "Nf3"], [i < 2 ? -130 : 0, null, null, null]],
  });
  return pgn;
});
const backup = { format: "chess-archive-user-data", version: 1, games: [], saved_filters: [], puzzle_attempts: [], analyses };

let browser, page;
const errors = [];
try {
  browser = process.argv.includes("--webkit") ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
  page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: "dark" });
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const get = (s) => page.locator(s);
  const tap = (s) => get(s).tap();
  const wait = (s, hasText) => get(s).filter({ hasText }).waitFor();
  const fits = async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.goto(live ? "https://chess-tool.jl04schroeder.workers.dev/" : server.resolvedUrls.local[0]);
  await page.fill("#new-form input", "Tester");
  await tap("#new-form button");
  await tap("#tab-puzzles");
  await tap("#show-import");
  await page.setInputFiles("#pgn-form input[type=file]", { name: "games.pgn", mimeType: "text/plain", buffer: Buffer.from(pgns.join("\n\n")) });
  await tap("#pgn-form button");
  await wait("#coverage-text", "0 of 4");
  await tap("#show-backup");
  await page.setInputFiles("#backup-form input[type=file]", { name: "backup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)) });
  await tap("#backup-form button:not([type=button])");
  await wait("#coverage-text", "4 of 4");
  await tap("#show-backup");
  await tap("#tab-openings");
  await wait("#gaps-count", "1");
  await tap("summary:has(#gaps-count)");
  await wait("#gaps-content", "Median first mistake on move 2");
  await wait(".gap", "2 of 2 analyzed games");
  await wait(".gap td:first-child", "f3");
  await fits();
  await tap(".gap .suggest");
  await wait("#tree-path", "c5");
  assert.equal(await get("#tree-path button").last().textContent(), "c5");
  await fits();
  assert.deepEqual(errors, []);
  console.log("Mobile opening report and preparation passed.");
} catch (e) {
  console.error(errors, await page?.locator("#message").textContent().catch(() => ""));
  throw e;
} finally {
  await browser?.close();
  await server?.close();
}

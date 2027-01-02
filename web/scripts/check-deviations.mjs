// Imported games straddle a saved plan. No real accounts or profile data.
import { openMenu } from "./menu.mjs";
import assert from "node:assert/strict";
import { INITIAL_FEN } from "chessops/fen";
import { chromium, webkit } from "playwright-core";
import { preview } from "vite";

const live = process.argv.includes("--live");
const server = live ? null : await preview({ preview: { host: "127.0.0.1", port: 45190 } });
const pgns = ["01", "03"].map((day) => [
  '[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', `[Black "Rival${day}"]`, '[Result "1-0"]',
  `[UTCDate "2026.03.${day}"]`, '[UTCTime "13:16:25"]', '[TimeControl "180"]',
  `[Link "https://www.chess.com/game/live/980${day}"]`, "", "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 1-0",
].join("\n"));
const updated = Date.UTC(2026, 2, 2);
const repertoire = [["", "d2d4"], ["e2e4 e7e5", "f1c4"]].map(([path, uci]) => ({
  root: INITIAL_FEN, path, updated, attempts: [], choices: [{ uci, plan: "My plan" }],
}));
const backup = { format: "chess-archive-user-data", version: 1, games: [], saved_filters: [], puzzle_attempts: [], repertoire };

let browser, page;
const errors = [];
try {
  browser = process.argv.includes("--webkit") ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
  page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: "dark" });
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const get = (s) => page.locator(s);
  const tap = async (s) => { await openMenu(page, s); await get(s).tap(); };
  const wait = (s, hasText) => get(s).filter({ hasText }).waitFor();
  const fits = async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.goto(live ? "https://chess-tool.jl04schroeder.workers.dev/" : server.resolvedUrls.local[0]);
  await page.fill("#new-form input", "Tester");
  await tap("#new-form button");
  await tap("#tab-puzzles");
  await tap("#show-import");
  await page.setInputFiles("#pgn-form input[type=file]", { name: "games.pgn", mimeType: "text/plain", buffer: Buffer.from(pgns.join("\n\n")) });
  await tap("#pgn-form button");
  await wait("#coverage-text", "0 of 2");
  await tap("#show-backup");
  await page.setInputFiles("#backup-form input[type=file]", { name: "backup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)) });
  await tap("#backup-form button:not([type=button])");
  await wait("#backup-result", "2 repertoire");
  await tap("#show-backup");
  await tap("#tab-games");
  await wait("#games .plan-flag", "Off plan · e4");
  assert.equal(await get("#games .plan-flag").count(), 1);
  await tap("#games .plan-flag");
  await wait("#game-plan", "Off plan · 1. e4");
  await tap("#tab-openings");

  await tap("#browse-repertoire");
  await wait("#rep-summary", "1 of 1 games");
  await tap("#rep-summary");
  await wait("#rep-departures", "Train deviations (2)");
  await tap("#rep-departures > button");
  await wait("#recall-turn", "Starting position");
  await get("#recall-input").fill("d4");
  await tap("#recall-form button.primary");
  await wait("#recall-status", "Recalled");
  await tap('#recall-actions button:has-text("Next position")');
  await wait("#recall-turn", "e5");
  await tap("#recall-reveal");
  await wait("#recall-status", "Bc4");
  await tap("#recall-close");
  await wait("#rep-summary", "1 of 1 games");
  await get("#rep-departures button").filter({ hasText: "Open game" }).last().tap();
  await wait("#game-plan", "Nf3");
  assert.equal(await get("#moves .off-plan").count(), 2);
  await fits();
  await tap("#game-plan summary");
  await wait("#game-plan p", "Bc4");
  await tap('#game-plan button:has-text("Train here")');
  await wait("#recall-turn", "e5");
  await tap("#recall-close");
  assert.equal(await get("#scrub").inputValue(), "2");
  await tap("#board-explore");
  for (const san of ["Bc4", "Nc6", "d3"]) {
    await get("#explore-input").fill(san);
    await tap("#explore-form button:not([type=button])");
  }
  await tap("#explore-save-plan");
  await wait("#plan-preview", "3. d3");
  assert(!(await get("#plan-preview").innerText()).includes("e4"));
  await get("#plan-side").selectOption("black");
  await wait("#plan-single", "Nc6");
  await get("#plan-side").selectOption("white");
  await tap("#plan-line");
  await wait("#explore-plan-result", "Saved 1 White move");
  await tap("#explore-close");
  assert.equal(await get("#scrub").inputValue(), "2");
  await tap("#game-save-plan");
  await wait("#plan-single", "e4");
  await tap("#plan-single");
  await wait("#game-plan-result", "Saved 1 White move");
  await tap("#tab-games"); // the list, rather than where the game was opened
  await tap("#games tr:last-child");
  await wait("#meta", "2026");
  await get("#game-plan").waitFor({ state: "hidden" });
  assert.equal(await get("#moves .off-plan").count(), 0);
  await tap("#tab-openings");
  await tap("#browse-repertoire");
  await wait("#rep-departures", "Train deviations (1)");
  await wait("#rep-departures", "Now in your plan");
  await fits();
  assert.deepEqual(errors, []);
  console.log("Dated deviations, targeted recall, game and Explore saves passed.");
} catch (e) {
  console.error(errors, await page?.locator("#message").textContent().catch(() => ""));
  throw e;
} finally {
  await browser?.close();
  await server?.close();
}

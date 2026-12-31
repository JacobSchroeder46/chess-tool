// Run against a production build, in temporary Chrome contexts with synthetic games.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { preview } from "vite";

const server = await preview({ preview: { host: "127.0.0.1", port: 45180 } });
const errors = [];
let browser, page;
const get = (selector) => page.locator(selector);
const click = (selector) => get(selector).click();
const wait = (selector, hasText) => get(selector).filter({ hasText }).waitFor();
const capture = async (name) => {
  if (process.env.STUDY_SCREENSHOTS) await page.screenshot({ path: "node_modules/study-" + name + ".png" });
};
async function create() {
  page = await browser.newPage({ viewport: { width: 1360, height: 920 } });
  page.setDefaultTimeout(10000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(server.resolvedUrls.local[0]);
  await page.fill("#new-form input", "Tester");
  await click("#new-form button");
  await get("#main").waitFor();
}
async function download(selector) {
  const [file] = await Promise.all([page.waitForEvent("download"), click(selector)]);
  return file.path();
}

try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  await create();
  const pgn = [
    '[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', '[Black "Rival"]',
    '[Result "1-0"]', '[ECO "B50"]', '[UTCDate "2026.04.05"]', '[UTCTime "10:30:00"]', '[TimeControl "180"]',
    '[Link "https://www.chess.com/game/live/23400"]', "", "1. e4 c5 2. Nf3 d6 3. d4 1-0",
  ].join("\n");
  await click("#show-import");
  await page.setInputFiles("#pgn-form input[type=file]", { name: "book.pgn", mimeType: "text/plain", buffer: Buffer.from(pgn) });
  await click("#pgn-form button");
  await wait("#count", "1 game");
  await click("#tab-openings");
  await get("#tree-book input").fill("Najdorf");
  await wait("#tree-book .book-row:first-child", "Najdorf");
  await click("#tree-book .book-row:first-child .book-path button:nth-child(3)");
  await wait("#tree-path", "Nf3");
  await click("#save-route");
  await wait("#rep-message", "2 new White moves");
  await click("#tree-reset");
  await click("#browse-repertoire");
  await wait("#rep-stats", "2 prepared");
  await click("#rep-edit summary");
  await get("#rep-move").selectOption("d2d4");
  await get("#rep-plan").fill("Build a pawn center");
  await click("#rep-form button.primary");
  await wait("#rep-choices", "Build a pawn center");
  await click("#rep-coverage summary");
  await wait("#rep-departures", "0 of 1");
  await click("#rep-coverage summary");
  await capture("repertoire");
  await click("#rep-here");
  await get("#recall-input").fill("d4");
  await click("#recall-form button.primary");
  await wait("#recall-status", "Recalled · d4");
  await wait("#recall-status", "Build a pawn center");
  await click("#recall-close");
  await wait("#rep-stats", "1/1 recalled");
  await page.reload();
  await click("#tab-openings");
  await click("#browse-repertoire");
  await wait("#rep-stats", "1/1 recalled");
  await click("#rep-here");
  await click("#recall-board [data-square=e2]");
  await click("#recall-board [data-square=e4]");
  await wait("#recall-status", "Recalled · e4");
  await click("#recall-actions .primary");
  await wait("#recall-status", "c5 appeared in 1");
  await get("#recall-input").fill("Bc4");
  await click("#recall-form button.primary");
  await wait("#recall-status", "outside your repertoire");
  await wait("#recall-count", "1 of 2");
  await click("#recall-actions .primary");
  await wait("#recall-status", "d6");
  await get("#recall-actions button").filter({ hasText: "Extend line" }).click();
  await wait("#tree-path", "d6");
  await wait("#rep-stats", "2/3 recalled");
  await click("#browse-style");
  await click("#tree-style .advice:first-of-type .rep-quick");
  await wait("#rep-message", "saved to your repertoire");
  await click("#browse-repertoire");
  await wait("#rep-stats", "3 prepared");
  await download("#rep-export");
  await click("#show-backup");
  await get("#profile-counts dd").last().filter({ hasText: "3" }).waitFor();
  const backup = await download("#export-data");
  await create();
  await click("#show-backup");
  await page.setInputFiles("#backup-form input", backup);
  await click("#backup-form button:not([type=button])");
  await wait("#backup-result", "Restored 3 repertoire positions");
  await click("#show-backup");
  await click("#tab-openings");
  await click("#browse-repertoire");
  await wait("#rep-stats", "2/3 recalled");
  await wait("#rep-choices", "Build a pawn center");
  await click("#as-black");
  await wait("#rep-heading", "Black");
  assert(await get("#rep-train").isDisabled());
  await click("#tree-board [data-square=e2]");
  await click("#tree-board [data-square=e4]");
  await wait("#rep-turn", "Your choices here");
  await get("#rep-move").selectOption("c7c5");
  await click("#rep-form button.primary");
  await wait("#rep-stats", "1 prepared");
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ colorScheme: "dark" });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await click("#rep-train");
  assert.equal(await get("#recall-board .square").first().getAttribute("data-square"), "h1");
  await click("#recall-reveal");
  await wait("#recall-status", "c5");
  await capture("recall");
  await click("#recall-close");
  await wait("#rep-stats", "0/1 recalled");
  assert.deepEqual(errors, []);
  console.log("Repertoire browser checks passed.");
} catch (error) {
  console.error(errors, await get("#message").textContent());
  await capture("rep-error");
  throw error;
} finally {
  await browser?.close();
  await server.close();
}

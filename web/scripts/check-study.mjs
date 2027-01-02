// Run after npm run build with local Chrome and playwright-core available.
import { openMenu } from "./menu.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { preview } from "vite";

const pgn = [
  '[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', '[Black "Rival"]',
  '[Result "1-0"]', '[ECO "C60"]', '[UTCDate "2026.03.04"]', '[UTCTime "13:16:25"]', '[TimeControl "180"]',
  '[Link "https://www.chess.com/game/live/20000"]', "",
  "1. e4 {[%clk 0:02:50]} e5 {[%clk 0:02:58]} 2. Nf3 {[%clk 0:02:45]} Nc6 3. Bb5 a6 1-0",
].join("\n");

const server = await preview({ preview: { host: "127.0.0.1", port: 45179 } });
let browser, page;
const errors = [];
const get = (id) => page.locator(id);
const click = async (id) => { await openMenu(page, id); await get(id).click(); };
const wait = (id, hasText) => get(id).filter({ hasText }).waitFor();
async function fresh() {
  page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  page.setDefaultTimeout(10000);
  page.on("pageerror", (e) => { errors.push(e.message); console.error(e); });
  page.on("console", (m) => { if (m.type() === "error") { errors.push(m.text()); console.error(m.text()); } });
  await page.goto(server.resolvedUrls.local[0]);
  await page.fill("#new-form input", "Tester");
  await click("#new-form button");
  await click("#show-import");
  await page.setInputFiles("#pgn-form input[type=file]", { name: "study.pgn", mimeType: "text/plain", buffer: Buffer.from(pgn) });
  await click("#pgn-form button");
  await wait("#count", "1 game");
}
async function typeMove(value) {
  await get("#move-form input").fill(value);
  await get("#move-form input").press("Enter");
}
async function saveDownload(id) {
  const [download] = await Promise.all([page.waitForEvent("download"), click(id)]);
  return download.path();
}

try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  await fresh();
  await click("#tab-insights");
  await click("#insights .suggest");
  await wait("#tree-style", "C60 · You played");
  await wait("#tree-style", "Stockfish prefers");
  await click("#tab-games");
  await click("#games tr:first-child");
  await get("#pv-list .pv-row:nth-child(3)").waitFor();
  assert.equal(await get("#pv-list .pv-row").count(), 3);
  if (process.env.STUDY_SCREENSHOTS) await page.screenshot({ path: "node_modules/study-game.png" });
  await click("#pv-settings");
  await get("#pv-count").selectOption("5");
  await wait("#pv-note", "White");
  assert.equal(await get("#pv-list .pv-row").count(), 5);
  await click("#pv-wrap");
  await get("#pv-list.expanded").waitFor();
  await click("#pv-wrap");
  await click("#pv-list .pv-row:nth-child(4) button:nth-child(2)");
  await wait("#live-score", "Variation ·");
  assert(await get("#eval-bar").isVisible());
  await click("#first");
  await click("#show-book");
  await get("#board-book input").fill("Najdorf");
  await wait("#board-book .book-row:first-child", "Najdorf");
  await click("#board-book .book-row:first-child .book-path button:nth-child(2)");
  await wait("#line-text", "c5");
  await click("#explore-position");
  await wait("#tree-book", "Sicilian");
  await click("#browse-style");
  await wait("#tree-style", "Stockfish prefers");
  await click("#tree-style .advice:first-of-type .pick");
  await wait("#tree-style", "opponent reply");
  await click("#browse-engine");
  await get("#tree-engine .engine-line").first().waitFor();
  await click("#tree-engine .engine-line:first-of-type button:first-child");
  await click("#tab-games");
  await click("#first");
  await click("#show-tools");
  await typeMove("d4");
  await wait("#line-text", "d4");
  await typeMove("g8f6");
  await wait("#line-text", "Nf6");
  await wait("#live-score", "Variation ·");
  assert(await get("#eval-bar").isVisible());
  await click("#prev");
  await click("#next");
  await click("#study-save"); // stays in the game, and only the second press leaves it
  await wait("#study-save", "Saved · Open");
  await click("#study-save");
  await wait("#review-position", "d4 Nf6");
  await get("#study-form [name=title]").fill("Check my development");
  await get("#study-form [name=note]").fill("Test note");
  await click("#study-form summary");
  await get("#study-form [name=lesson]").fill("Look at the centre.");
  await click("#drawing-tools summary");
  await click("#mark-mode");
  await click("#board [data-square=e2]");
  await click("#board [data-square=e4]");
  await get("#board .arrow").waitFor();
  await get("#board [data-square=c4]").click({ button: "right" });
  await get("#board [data-square=c4][data-ink]").waitFor();
  await wait("#study-status", "Saved on this device");
  await click("#review-pin");
  await click("#compare-prev");
  await wait("#compare-diff", "Changed");
  await click("#compare-board-explore");
  await wait("#explore-at", "0 / 0");
  await click("#explore-close");
  await click("#compare-close");
  await click("#flip");
  await click("#review-save");
  await wait("#study-status", "Saved on this device");
  if (process.env.STUDY_SCREENSHOTS) {
    await get("#game").evaluate((game) => game.scrollIntoView({ block: "start" }));
    await page.screenshot({ path: "node_modules/study.png" });
  }
  await page.reload();
  await click("#tab-review");
  await wait("#daily-mix", "1 saved review");
  await click("#daily-start");
  await wait("#blind-prompt", "White to move");
  await click("#blind-close");
  await click("#review-list .study-open");
  await wait("#review-position", "d4 Nf6");
  await get("#board .arrow").waitFor();
  assert.equal(await get("#board .square").first().getAttribute("data-square"), "h1");
  assert.equal(await get("#study-form [name=note]").inputValue(), "Test note");
  await click("#review-blind");
  await get("#blind").waitFor();
  assert(!await get("#top-lines").isVisible());
  await click("#blind-hint");
  await wait("#blind-feedback", "Look at");
  await get("#blind-form input").fill("c4");
  await click("#blind-form .primary");
  await wait("#blind-feedback", "Best reply");
  await get("#explore-board [data-square=b8]").dragTo(get("#explore-board [data-square=c6]"));
  await wait("#explore-at", "2 / 2");
  await get("#explore-lines .pv-row").first().waitFor();
  await click("#explore-save-plan");
  assert.equal(await get("#plan-side").inputValue(), "white");
  await wait("#plan-preview", "c4");
  await click("#save-plan-close");
  await click("#blind-continue");
  await wait("#blind-feedback", "follow-up");
  await click("#blind-reveal");
  await wait("#blind-feedback", "Revealed");
  await click("#blind-grade [data-rating=good]");
  await get("#blind").waitFor({ state: "hidden" });
  await wait("#review-list", "Next");
  await wait("#daily-count", "1 of 10");
  await wait("#review-attempts", "Replay drill");
  await click("#review-attempts button");
  await click("#next");
  await wait("#line-text", "c4");
  await click("#next");
  await click("#prev");
  await click("#prev");
  await click("#practice-show");
  await click("#practice-setup button");
  await get("#practice").waitFor();
  assert(!await get("#top-lines").isVisible());
  await click("#practice-save");
  await wait("#practice-saved", "Saved for review");
  await click("#practice-exit");
  await wait("#review-attempts", "Attempt 1");
  await click("#end-line");
  assert.equal(await get("#scrub").inputValue(), "0");
  await wait("#live-score", "Live ·");
  await click("#show-backup");
  await get("#profile-counts dd").first().waitFor();
  assert.deepEqual(await get("#profile-counts dd").allTextContents(), ["1", "0", "0", "1", "1", "1", "0", "0"]);
  const backup = await saveDownload("#export-data");
  await wait("#last-export", "Last export requested");
  await fresh();
  await click("#show-backup");
  await page.setInputFiles("#backup-form input", backup);
  await click("#backup-form button:not([type=button])");
  await wait("#backup-result", "Restored 1 saved");
  await get("#profile-counts dd").nth(5).filter({ hasText: "1" }).waitFor();
  assert.deepEqual(await get("#profile-counts dd").allTextContents(), ["1", "0", "0", "1", "1", "1", "0", "0"]);
  await click("#tab-review");
  await click("#review-list .study-open");
  await wait("#review-position", "d4 Nf6");
  await wait("#review-attempts", "Attempt 1");
  await saveDownload("#review-export");
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ colorScheme: "dark" });
  await wait("#live-score", "Variation ·");
  await get("#pv-list .pv-row").first().waitFor();
  await get("#board").evaluate((board) => board.scrollIntoView({ block: "start" }));
  const board = await get("#board").boundingBox(), bar = await get("#eval-bar").boundingBox();
  assert(Math.abs(board.height - bar.height) < 2);
  assert(Math.abs(board.height - board.width) < 2);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.STUDY_SCREENSHOTS) await page.screenshot({ path: "node_modules/study-mobile.png" });
  await page.setViewportSize({ width: 1440, height: 920 });
  await click("#show-backup");
  await click("#show-import");
  const more = Array.from({ length: 7 }, (_, i) => pgn.replace("20000", String(20001 + i)));
  await page.setInputFiles("#pgn-form input[type=file]", { name: "openings.pgn", mimeType: "text/plain",
    buffer: Buffer.from(more.join("\n\n")) });
  await click("#pgn-form button");
  await wait("#count", "8 games");
  await click("#tab-openings");
  await click("#browse-style");
  await wait("#tree-style", "Recommended for your style");
  await wait("#tree-style", "8 of 8");
  if (process.env.STUDY_SCREENSHOTS) await page.screenshot({ path: "node_modules/study-opening.png" });
  await page.setViewportSize({ width: 360, height: 800 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  console.log("Study and live analysis browser checks passed.");
} catch (error) {
  console.error(await page?.locator("#message").textContent());
  if (process.env.STUDY_SCREENSHOTS) await page?.screenshot({ path: "node_modules/study-error.png" });
  throw error;
} finally {
  await browser?.close();
  await server.close();
}

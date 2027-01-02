// Disposable browser profiles, synthetic game. Never open the player's real archive.
import { openMenu } from "./menu.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium, webkit } from "playwright-core";
import { preview } from "vite";

const live = process.argv.includes("--live"), safari = process.argv.includes("--webkit");
const server = live ? null : await preview({ preview: { host: "127.0.0.1", port: 45188 } });
const url = live ? "https://chess-tool.jl04schroeder.workers.dev/" : server.resolvedUrls.local[0];
const pgn = [
  '[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', '[Black "Rival"]', '[Result "1-0"]',
  '[UTCDate "2026.03.04"]', '[UTCTime "13:16:25"]', '[TimeControl "180"]',
  '[Link "https://www.chess.com/game/live/41000"]', "", "1. e4 e5 2. Nf3 Nc6 1-0",
].join("\n");
let browser, page;
const errors = [];
const get = (id) => page.locator(id);
const click = async (id) => { await openMenu(page, id); await get(id).click(); };
const wait = (id, hasText) => get(id).filter({ hasText }).waitFor();
const upload = (data) => page.setInputFiles("#backup-form input", {
  name: "profile.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)),
});

async function fresh() {
  page = await browser.newPage({ viewport: { width: 360, height: 800 }, colorScheme: "dark", hasTouch: true });
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(url);
  console.log(browser.browserType().name(), url, await get("script[type=module]").first().getAttribute("src"));
  await page.fill("#new-form input", "Tester");
  await click("#new-form button");
  await get("#main").waitFor();
}

try {
  browser = safari ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
  await fresh();
  await click("#show-import");
  await page.setInputFiles("#pgn-form input[type=file]", { name: "test.pgn", mimeType: "text/plain", buffer: Buffer.from(pgn) });
  await click("#pgn-form button");
  await wait("#count", "1 game");
  await click("#games tr:first-child");
  await click("#game-notes summary");
  const note = 'Review ♞ <b>central control</b>';
  await get("#annotations textarea").fill(note);
  await get("#annotations input").fill("opening");
  await click("#annotations button");
  await wait("#saved", "Saved");
  await click("#show-backup");
  await wait("#last-export", "No full backup");
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  // Playwright's WebKit element capture injects a style blocked by our CSP.
  if (!safari && process.env.STUDY_SCREENSHOTS) await get("#backup-form").screenshot({ path: "node_modules/backup-panel.png" });
  const [download] = await Promise.all([page.waitForEvent("download"), click("#export-archive")]);
  assert.match(download.suggestedFilename(), /^Tester_full_backup_.*\.json$/);
  const data = JSON.parse(await readFile(await download.path(), "utf8"));
  assert.equal(data.library[0].pgn, pgn);
  assert.equal(data.games[0].note, note);
  await wait("#last-export", "Full backup requested");
  await page.context().close();

  await fresh();
  await click("#show-backup");
  await get("#profile-counts dd").first().filter({ hasText: "0" }).waitFor();
  await page.context().setOffline(true);
  await upload({ ...data, library: [{ ...data.library[0], pgn: pgn + "x" }] });
  await click("#restore-backup");
  await wait("#backup-result", "checksum");
  await upload(data);
  await click("#restore-backup");
  await wait("#backup-result", "1 new game");
  await wait("#count", "1 game");
  await click("#restore-backup");
  await wait("#backup-result", "0 new games, 1 already here");
  assert.equal(await get("#games tr").count(), 1);
  await page.context().setOffline(false);
  await page.reload();
  await click("#games tr:first-child");
  await click("#game-notes summary");
  assert.equal(await get("#annotations textarea").inputValue(), note);
  assert.equal(await get("#annotations input").inputValue(), "opening");
  assert.deepEqual(errors, []);
  console.log("Full backup, damaged file rejection, offline restore, repeat restore and reload passed.");
} catch (error) {
  console.error(await page?.locator("#message, #backup-result").allTextContents());
  throw error;
} finally {
  await browser?.close();
  await server?.close();
}

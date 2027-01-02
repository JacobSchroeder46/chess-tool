// Optional browser regression test for the built site. See web/README.md.
// Uses a fresh browser context, synthetic PGNs and a matching backup, no accounts.
import { openMenu } from "./menu.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { chromium, webkit } from "playwright-core";
import { preview } from "vite";

function fixtures() {
  const files = [], analyses = [];
  for (let i = 0; i < 64; i++) {
    // 61 positions, two repeats and one ordinary game left for real Stockfish.
    const j = i % 61;
    const first = i === 63 ? "e4" : ["a3", "a4", "b3", "b4", "c3"][j % 5];
    const reply = i === 63 ? "e5" : "abcdefgh"[Math.floor(j / 10)] + (j % 10 < 5 ? "6" : "5");
    const url = `https://www.chess.com/game/live/${10000 + i}`;
    const pgn = [
      '[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', `[Black "Rival${i}"]`, '[Result "1-0"]',
      '[UTCDate "2026.03.04"]', '[UTCTime "13:16:25"]', '[TimeControl "180"]', `[Link "${url}"]`, "",
      `1. ${first} {[%clk 0:02:50]} ${reply} {[%clk 0:02:58]} 2. Nf3 {[%clk 0:02:45]} 1-0`,
    ].join("\n");
    files.push(pgn);
    if (i < 63) analyses.push({
      url, pgn_sha256: createHash("sha256").update(pgn).digest("hex"), engine: "fixture", depth: 10,
      created_at: new Date().toISOString(), capped: 0,
      scores: [[0, null, null, null], [0, null, null, null], [0, null, "d2d4", "d4"], [-600, null, null, null]],
    });
  }
  const backup = { format: "chess-archive-user-data", version: 1, games: [], saved_filters: [], puzzle_attempts: [], analyses };
  return {
    games: { name: "games.pgn", mimeType: "text/plain", buffer: Buffer.from(files.join("\n\n")) },
    backup: { name: "backup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)) },
  };
}

function dailyFixtures() {
  const analyses = [];
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10).replaceAll("-", ".");
  const files = ["Nc6", "a6", "b6"].map((move, i) => {
    const url = "https://www.chess.com/game/live/" + (9870 + i);
    const pgn = [
      '[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tactics"]', '[Black "Rival"]', '[Result "1-0"]',
      `[UTCDate "${yesterday}"]`, '[UTCTime "13:16:25"]', '[TimeControl "180"]', `[Link "${url}"]`, "",
      `1. e4 e5 2. Bc4 ${move} 3. Qh5 Nf6 4. ${i === 2 ? "Qxf7#" : "Nc3"} 1-0`,
    ].join("\n");
    const scores = Array.from({ length: 8 }, () => [0, null, null, null]);
    scores[6] = [null, 1, "h5f7", "Qxf7#"];
    analyses.push({ url, pgn_sha256: createHash("sha256").update(pgn).digest("hex"), engine: "fixture",
      depth: 12, created_at: new Date().toISOString(), capped: 0, scores });
    return pgn;
  });
  const position = "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq -";
  const backup = { format: "chess-archive-user-data", version: 1, games: [], saved_filters: [], analyses,
    puzzle_attempts: [{ position, attempted_at: Date.now() / 1000 - 9 * 86400, result: "failed", time_taken_ms: 2000 }] };
  return {
    games: { name: "mate.pgn", mimeType: "text/plain", buffer: Buffer.from(files.join("\n\n")) },
    backup: { name: "mate.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)) },
  };
}

async function check(page) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  const get = (selector) => page.locator(selector);
  const click = async (selector) => { await openMenu(page, selector); await get(selector).click(); };
  const wait = (selector, hasText) => get(selector).filter({ hasText }).waitFor();
  const create = async (name) => {
    await page.fill("#new-form input", name);
    await click("#new-form button");
    await get("#main").waitFor();
  };
  const inputs = fixtures();
  await create("Tester");
  await click("#tab-puzzles");
  await wait("#start-card", "Where are your games?");
  await click("#show-import");
  await page.setInputFiles("#pgn-form input[type=file]", inputs.games);
  await click("#pgn-form button");
  await wait("#coverage-text", "0 of 64");
  await click("#show-backup");
  await page.setInputFiles("#backup-form input[type=file]", inputs.backup);
  await click("#backup-form button:not([type=button])");
  await wait("#puzzle-range", "1–30 of 61");
  await click("#show-backup");
  await click("#puzzle-breakdown summary");
  assert.deepEqual(await get("#puzzle-counts dd").allTextContents(), ["64", "63", "1", "0", "63", "2", "61", "61"]);
  await page.selectOption("#puzzle-theme", "Quiet move");
  await wait("#puzzle-counts", "Quiet move");
  await page.selectOption("#puzzle-theme", "");
  await wait("#puzzle-range", "1–30 of 61");

  await click("#puzzle-list li:nth-child(30) button");
  await click("#puzzle-show");
  await wait("#puzzle-progress", "1 first try");
  await wait("#puzzle-result", "best move");
  await click("#puzzle-next");
  await wait("#puzzle-range", "31–60 of 61");
  await get("#puzzle-list li:first-child [aria-current]").waitFor();
  const label = await get("#puzzle-about").innerText();
  await click("#puzzle-analyse");
  await wait("#batch-text", "Finished");
  await wait("#coverage-text", "64 of 64");
  assert.equal(await get("#puzzle-about").innerText(), label);
  await wait("#puzzle-range", "31–60 of 61");

  // A miss, retry, reveal and revisit still count as only one additional attempt.
  await click("#board [data-square=g1]");
  await click("#board [data-square=f3]");
  await get("#puzzle-retry").waitFor();
  // Directly continue the missed move. The original answer and retry must survive.
  await click("#board [data-square=g8]");
  await get("#board .target").first().click();
  await wait("#explore-at", "2 / 2");
  await get("#explore-lines .pv-row").nth(1).waitFor();
  await get("#explore-lines .pv-moves button").nth(1).click();
  await wait("#explore-at", "4 / 4");
  await click("#explore-prev");
  await wait("#explore-at", "3 / 4");
  await click("#explore-next");
  await click("#explore-reset");
  await wait("#explore-turn", "White to move · 2");
  await click("#explore-live");
  await wait("#explore-note", "Live lines off");
  await get("#explore-input").fill("d4");
  await get("#explore-input").press("Enter");
  await wait("#explore-at", "1 / 1");
  await click("#explore-save-plan");
  await wait("#plan-preview", "2. d4");
  await click("#save-plan-close");
  await click("#explore-flip");
  assert.equal(await get("#explore-board .square").first().getAttribute("data-square"), "h1");
  await page.keyboard.press("Escape");
  assert.match(await get("#board").getAttribute("aria-label"), /After Nf3/);
  await click("#puzzle-retry");
  await click("#puzzle-show");
  await wait("#puzzle-progress", "2 first tries");
  await click("#puzzle-prev-page");
  await wait("#puzzle-range", "1–30");
  await click("#puzzle-list li:nth-child(30) button");
  await click("#puzzle-show");
  await wait("#puzzle-result", "best move");
  assert.match(await get("#puzzle-progress").innerText(), /2 first tries/);
  await click("#puzzle-next-page");
  await wait("#puzzle-range", "31–60");
  await click("#puzzle-next-page");
  await wait("#puzzle-range", "61–61");
  await click("#puzzle-list button");
  assert(await get("#puzzle-next").isDisabled());
  await click("#board [data-square=d2]");
  await click("#board [data-square=d4]");
  await wait("#puzzle-progress", "3 first tries");
  await click("#puzzle-refresh");
  await wait("#puzzle-range", "1–30 of 60");
  await page.selectOption("#puzzle-status", "solved");
  await wait("#puzzles-text", "1 puzzle");
  await click("#puzzle-list button");
  await wait("#puzzle-about", "Practice only");
  await click("#puzzle-show");
  await wait("#puzzle-result", "best move");
  assert.match(await get("#puzzle-progress").innerText(), /3 first tries/);
  await page.selectOption("#puzzle-status", "all");
  await wait("#puzzle-range", "1–30 of 61");
  await click("#show-filters");
  await page.selectOption("#filters [name=color]", "black");
  await wait("#puzzles-text", "No games match");
  await click("#puzzle-action");
  await wait("#puzzle-range", "1–30 of 61");

  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 360, height: 760 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await click("#puzzle-next-page");
  await wait("#puzzle-range", "31–60");
  await click("#puzzle-list li:first-child button");
  await click("#puzzle-game");
  await get("#graph-plot").click({ position: { x: 28, y: 20 } });
  assert.equal(await get("#scrub").inputValue(), "0");
  await get("#filters [name=opening]").focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await get("#scrub").inputValue(), "0");

  // Practice should pause the batch and restore the same position on exit.
  await click("#show-batch");
  await page.fill("#batch-form [name=depth]", "20");
  await click("#batch-form button");
  await click("#practice-show");
  await click("#practice-setup button");
  await wait("#batch-text", "Paused");
  await click("#practice-exit");
  await get("#graph").waitFor();
  await wait("#batch-text", "Analyzing");
  await click("#batch-cancel");
  assert.equal(await get("#scrub").inputValue(), "0");
  await click("#show-new");
  await create("Empty");
  await wait("#start-card", "Where are your games?");
  assert.equal(await get("#puzzle-list li").count(), 0);
  assert.equal(await get("#puzzle-progress").innerText(), "");
  await page.selectOption("#profile", "tester");
  await get("#puzzle-list li").first().waitFor();
  assert.match(await get("#puzzle-range").innerText(), /^1–30/);
  await click("#puzzle-list li:first-child button");
  assert(!await get("#puzzle-drill").isVisible());
  await click("#puzzle-show");
  await wait("#puzzle-result", "Quiet move");
  await click("#puzzle-drill");
  await wait("#blind-prompt", "White to move");
  await click("#blind-board-explore");
  await wait("#explore-note", "Live lines off");
  await click("#explore-live");
  await click("#explore-close");
  await wait("#blind-feedback", "Analysis used");
  assert.equal(await get("#scrub").inputValue(), "2");
  await click("#blind-close");
  await page.waitForFunction(() => !history.state?.covers); // the page takes its step back first
  await page.reload();
  await click("#show-backup");
  await get("#profile-counts dd").first().waitFor();
  assert.deepEqual(await get("#profile-counts dd").allTextContents(), ["64", "64", "4", "0", "0", "0", "0", "0"]);
  await click("#show-backup");
  await click("#tab-puzzles");
  await page.selectOption("#puzzle-status", "all");
  await wait("#puzzle-range", "1–30 of 61");
  await click("#training-options summary");
  await get("#set-name").fill("Quiet test");
  await click("#set-create");
  await wait("#set-feedback", "61 positions");
  await page.selectOption("#puzzle-mode", "guided");
  await click("#puzzle-list li:first-child button");
  await wait("#puzzle-about", "pawn on d2");
  await click("#puzzle-show");
  await wait("#puzzle-result", "Quiet move");
  await wait("#puzzle-progress", "4 first tries");
  await click("#puzzle-compare");
  await wait("#lesson-branches", "Saved best");
  await click("#lesson-branches section:nth-child(2) button:first-of-type");
  await wait("#lesson-why", "Nf3");
  await page.keyboard.press("ArrowLeft");
  await wait("#lesson-at", "0 /");
  await click("#lesson-next");
  await click("#lesson-board-explore");
  await wait("#explore-path", "Nf3");
  await get("#explore-lines .pv-row").nth(1).waitFor();
  assert(await get("#explore").evaluate((el) => el.scrollWidth <= el.clientWidth));
  if (process.env.STUDY_SCREENSHOTS) await page.screenshot({ path: "node_modules/study-explore.png" });
  await click("#explore-reset");
  await click("#explore-close");
  await wait("#lesson-at", "1 /");
  assert(await page.evaluate(() => document.querySelector("#lesson").scrollWidth <= document.querySelector("#lesson").clientWidth));
  if (process.env.STUDY_SCREENSHOTS) await page.screenshot({ path: "node_modules/study-puzzle.png" });
  await click("#lesson-deep");
  await get("#lesson-status").filter({ hasText: "Target depth" }).waitFor({ timeout: 35000 });
  await click("#lesson-close");
  await click("#puzzle-organize summary");
  await get("#set-membership button").first().waitFor();
  await get("#my-themes").fill("My tag");
  await get("#my-level").selectOption("Hard");
  await click("#label-form button");
  await wait("#organize-feedback", "labels saved");
  await page.selectOption("#puzzle-theme", "My tag");
  await wait("#puzzles-text", "1 puzzle");
  await wait("#puzzle-list", "Hard");
  await get("#single-name").fill("Single position");
  await click("#single-set button");
  await wait("#set-membership", "✓ Single position");
  await click("#set-membership button:last-child");
  await wait("#set-membership", "+ Single position");
  await page.selectOption("#puzzle-theme", "");
  await wait("#puzzle-range", "1–30 of 61");
  await page.selectOption("#puzzle-mode", "blind");
  await click("#puzzle-list li:nth-child(5) button");
  await wait("#board-explore", "Explore unscored");
  await click("#board-explore");
  await click("#explore-close");
  await wait("#puzzle-about", "Explored");
  await click("#puzzle-show");
  await wait("#puzzle-result", "best move");
  await click("#puzzle-mix");
  await wait("#puzzles-text", "Shuffled");
  assert.doesNotMatch(await get("#puzzle-about").innerText(), /You played/);
  await wait("#puzzle-progress", "4 first tries");
  await click("#tab-review");
  await wait("#daily-mix", "new puzzles");
  await page.selectOption("#daily-goal", "5");
  await wait("#daily-count", "of 5 positions");
  await click("#daily-start");
  await wait("#daily-prompt", "White to move");
  await click("#daily-board [data-square=d2]");
  await click("#daily-board [data-square=d4]");
  await wait("#daily-feedback", "Correct");
  await click("#daily-board [data-square=g8]");
  await get("#daily-board .target").first().click();
  await wait("#explore-at", "2 / 2");
  await click("#explore-reset");
  await wait("#explore-at", "0 / 2");
  await click("#explore-board [data-square=d2]");
  await click("#explore-board [data-square=d4]");
  await wait("#explore-at", "1 / 1");
  await click("#explore-close");
  await wait("#daily-feedback", "Correct");
  await click("#daily-compare");
  await wait("#lesson-branches", "Saved best");
  await click("#lesson-close");
  await get("#daily-next:enabled").waitFor();
  if (process.env.STUDY_SCREENSHOTS) await page.screenshot({ path: "node_modules/study-daily.png" });
  while (await get("#daily-next").innerText() === "Next") {
    await click("#daily-next");
    await click("#daily-reveal");
    await wait("#daily-feedback", "Answer revealed");
    await get("#daily-next:enabled").waitFor();
  }
  await click("#daily-next");
  await wait("#daily-mix", "Daily goal reached");
  await page.waitForFunction(() => !history.state?.covers);
  await page.reload();
  await click("#tab-review");
  await wait("#daily-count", "5 of 5 positions");
  await click("#daily-details summary");
  await wait("#daily-report", "tactical theme");
  await click("#weekly > summary");
  await wait("#weekly-body", "Other puzzles");
  await wait("#weekly-body", "3 misses");
  await click("#weekly-body .primary");
  for (let i = 1; i <= 3; i++) {
    await wait("#daily-heading", i + " of 3");
    await click("#daily-reveal");
    await wait("#daily-tally", "0 of " + i);
    await click("#daily-next");
  }
  await wait("#daily-count", "5 of 5");
  if (process.env.STUDY_SCREENSHOTS) await page.screenshot({ path: "node_modules/study-today.png" });
  await click("#show-new");
  await create("Tactics");
  await wait("#daily-count", "0 of 10");
  assert.equal(await get("#weekly").evaluate((node) => node.open), false);
  const daily = dailyFixtures();
  await click("#show-import");
  await page.setInputFiles("#pgn-form input[type=file]", daily.games);
  await click("#pgn-form button");
  await wait("#count", "3 games");
  await click("#show-backup");
  await page.setInputFiles("#backup-form input[type=file]", daily.backup);
  await click("#backup-form button:not([type=button])");
  await wait("#daily-mix", "delayed test");
  await click("#show-backup");
  await click("#daily-start");
  await wait("#daily-heading", "Delayed test");
  assert.doesNotMatch(await get("#daily-dialog").innerText(), /Mate|Qxf7/);
  await get("#daily-form input").fill("Qxf7#");
  await click("#daily-form button.primary");
  await wait("#daily-feedback", "Delayed test · Mate");
  await wait("#daily-tally", "1 of 10");
  await click("#daily-board-explore");
  await wait("#explore-note", "Game over");
  await click("#explore-reset");
  await wait("#explore-turn", "White to move · 4");
  await click("#explore-close");
  await click("#daily-close");
  await click("#weekly > summary");
  await wait("#weekly-body .week-focus", "Small sample");
  await wait("#weekly-body .week-focus", "1/2");
  assert.equal(await get(".week-activity > span").count(), 7);
  await get("#weekly").evaluate((el) => el.scrollIntoView());
  if (process.env.STUDY_SCREENSHOTS) await page.screenshot({ path: "node_modules/study-weekly.png" });
  const [download] = await Promise.all([page.waitForEvent("download"), click("#weekly-save")]);
  assert.match(download.suggestedFilename(), /7d\.md$/);
  const report = await readFile(await download.path(), "utf8");
  assert.match(report, /Game decisions \| 1\/2/);
  assert.match(report, /Positions to replay/);
  assert.match(report, /https:\/\/www.chess.com\/game\/live\/9871/);
  await click("#weekly-back");
  await wait("#weekly-body .week-focus", "Puzzle practice");
  await click("#weekly-forward");
  await wait("#weekly-body .week-focus", "Game decisions");
  await page.selectOption("#weekly-days", "30");
  await wait("#weekly-body", "30");
  await get(".week-activity > span:nth-child(30)").waitFor();
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await click("#weekly-body .primary");
  await wait("#daily-heading", "Replay");
  await get("#daily-form input").fill("Qxf7#");
  await click("#daily-form button.primary");
  await wait("#daily-tally", "1 of 1 correct");
  await click("#daily-compare");
  await wait("#lesson-branches", "Qxf7#");
  await click("#lesson-close");
  await click("#daily-close");
  await wait("#daily-count", "1 of 10");
  await get("#weekly-body summary").filter({ hasText: "Mate · Game decisions" }).click();
  await get("#weekly-body .week-events button").first().click();
  await get("#scrub").waitFor();
  assert.equal(await get("#scrub").inputValue(), "6");
  await click("#tab-review");
  await click("#weekly > summary");
  await click("#daily-details summary");
  await wait("#daily-report", "1/1");
  await wait("#daily-report", "1/2");
  await click("#daily-report summary");
  await wait("#daily-report", "previously practiced");
  if (process.env.STUDY_SCREENSHOTS) await page.screenshot({ path: "node_modules/study-skills.png" });
  await get("#daily-report button").first().click();
  await get("#scrub").waitFor();
  assert.equal(await get("#scrub").inputValue(), "6");
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
}

const live = process.argv.includes("--live");
const server = live ? null : await preview({ preview: { host: "127.0.0.1", port: 45178 } });
let browser;
try {
  browser = process.argv.includes("--webkit") ? await webkit.launch() : await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1420, height: 900 } });
  page.setDefaultTimeout(15000);
  await page.goto(live ? "https://chess-tool.jl04schroeder.workers.dev/" : server.resolvedUrls.local[0]);
  try { await check(page); }
  catch (error) {
    console.error(await page.locator("#message, #explore-note, #daily-feedback, #daily-mix, #daily-report, #lesson-status, #set-feedback, #organize-feedback").allTextContents());
    throw error;
  }
  console.log("Puzzle browser checks passed.");
} finally {
  await browser?.close();
  await server?.close();
}

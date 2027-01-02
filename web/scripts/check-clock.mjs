// Run after npm run build with local Chrome and playwright-core available.
import { openMenu } from "./menu.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { preview } from "vite";

// Synthetic games covering:
// 1) Blitz 180+2 (White): quick blunder with plenty of time + long-think blunder + low-clock blunder
// 2) Bullet 60+0 (Black to move): low-clock blunder
// 3) Rapid 600 (White): unanalyzed initially, then analyzed; includes missing tag + added time
// 4) Daily 1/86400 (White): excluded from live time-pressure metrics
// 5) Blitz 180 (White): no clock tags
const pgns = [
  [
    '[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', '[Black "BlitzOpp"]',
    '[Result "0-1"]', '[ECO "C20"]', '[UTCDate "2026.03.10"]', '[UTCTime "12:00:00"]', '[TimeControl "180+2"]',
    '[Link "https://www.chess.com/game/live/91001"]', "",
    // Move 1: 180 -> 179.5 (spent 2.5s)
    // Move 2: Qh5? 179.5 -> 179.5 (spent 2s, quick with plenty of time)
    // Move 3: Qxh5? no, let's play real blunders Stockfish immediately flags!
    // 1. f3 (quick) e5 2. g4?? (long think 20s -> mate in 1!) Qh4#
    // Wait: let's make a slightly longer game with a quick blunder, long-think blunder, and low-clock blunder!
    "1. e4 {[%clk 0:03:00]} e5 {[%clk 0:02:58]} 2. Qh5 {[%clk 0:02:59.5]} Nc6 {[%clk 0:02:55]} 3. Qxe5+ {[%clk 0:03:00.5]} Nxe5 {[%clk 0:02:50]} 4. d4 {[%clk 0:02:42]} Nc6 {[%clk 0:02:45]} 5. d5 {[%clk 0:00:25]} Nb4 {[%clk 0:02:40]} 6. Kd2 {[%clk 0:00:20]} Nxd5 {[%clk 0:02:35]} 0-1",
  ].join("\n"),
  [
    '[Event "Live Chess"]', '[Site "Chess.com"]', '[White "BulletOpp"]', '[Black "Tester"]',
    '[Result "1-0"]', '[ECO "C40"]', '[UTCDate "2026.03.11"]', '[UTCTime "12:00:00"]', '[TimeControl "60"]',
    '[Link "https://www.chess.com/game/live/91002"]', "",
    // Black to move: 1... e5 (spent 48s -> 12s left), 2... f6?? (with 12s left -> low-clock blunder!)
    "1. e4 {[%clk 0:00:59]} e5 {[%clk 0:00:12]} 2. Nf3 {[%clk 0:00:58]} f6 {[%clk 0:00:08]} 3. Nxe5 {[%clk 0:00:56]} fxe5 {[%clk 0:00:05]} 4. Qh5+ {[%clk 0:00:54]} g6 {[%clk 0:00:03]} 5. Qxe5+ {[%clk 0:00:52]} 1-0",
  ].join("\n"),
  [
    '[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', '[Black "RapidOpp"]',
    '[Result "1-0"]', '[ECO "C50"]', '[UTCDate "2026.03.12"]', '[UTCTime "12:00:00"]', '[TimeControl "600"]',
    '[Link "https://www.chess.com/game/live/91003"]', "",
    // Includes a missing clock tag on White move 2 and added time on White move 4
    "1. e4 {[%clk 0:09:50]} e5 {[%clk 0:09:55]} 2. Nf3 Nc6 {[%clk 0:09:40]} 3. Bc4 {[%clk 0:09:20]} Bc5 {[%clk 0:09:30]} 4. d3 {[%clk 0:09:45]} Nf6 {[%clk 0:09:20]} 5. O-O {[%clk 0:09:35]} d6 {[%clk 0:09:10]} 1-0",
  ].join("\n"),
  [
    '[Event "Daily Chess"]', '[Site "Chess.com"]', '[White "Tester"]', '[Black "DailyOpp"]',
    '[Result "1-0"]', '[ECO "C44"]', '[UTCDate "2026.03.13"]', '[UTCTime "12:00:00"]', '[TimeControl "1/86400"]',
    '[Link "https://www.chess.com/game/daily/91004"]', "",
    "1. e4 {[%clk 0:20:00]} e5 {[%clk 0:15:00]} 2. Nf3 {[%clk 0:10:00]} Nc6 {[%clk 0:05:00]} 1-0",
  ].join("\n"),
  [
    '[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', '[Black "NoClockOpp"]',
    '[Result "1-0"]', '[ECO "C44"]', '[UTCDate "2026.03.14"]', '[UTCTime "12:00:00"]', '[TimeControl "180"]',
    '[Link "https://www.chess.com/game/live/91005"]', "",
    "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 1-0",
  ].join("\n"),
].join("\n\n");

const live = process.argv.includes("--live");
const server = live ? null : await preview({ preview: { host: "127.0.0.1", port: 45181 } });
let browser, page;
const errors = [];
const get = (id) => page.locator(id);
const click = async (id) => { await openMenu(page, id); await get(id).click(); };
const wait = (id, hasText) => get(id).filter({ hasText }).waitFor();

try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 920 }, hasTouch: true });
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => { errors.push(e.message); console.error(e); });
  page.on("console", (m) => { if (m.type() === "error") { errors.push(m.text()); console.error(m.text()); } });

  await page.goto(live ? "https://chess-tool.jl04schroeder.workers.dev/" : server.resolvedUrls.local[0]);
  console.log("Testing", page.url(), await get("script[type=module]").first().getAttribute("src"));
  await page.fill("#new-form input", "Tester");
  await click("#new-form button");
  await click("#show-import");
  await page.setInputFiles("#pgn-form input[type=file]", { name: "clock.pgn", mimeType: "text/plain", buffer: Buffer.from(pgns) });
  await click("#pgn-form button");
  await wait("#count", "5 games");

  // 1) Check Insights BEFORE any Stockfish analysis
  await click("#tab-insights");
  await wait("#time-management", "3 of 4 live games have usable clocks");
  await wait("#time-management", "1 daily game excluded");
  await wait("#time-management", "1 live game without usable clocks");
  await wait("#time-management", "Analyze matching");
  assert.equal(await get("#clock-drill-start").count(), 0);
  assert.equal(await get(".timing-views button").count(), 2);
  await get(".insights-links button").filter({ hasText: /^Time$/ }).click();
  assert.equal(await page.evaluate(() => document.activeElement.id), "time-management-title");

  // Switch between Bullet, Blitz, Rapid controls
  await click('#time-management .clock-controls button[data-control="rapid"]');
  await wait("#time-management", "Analyze matching rapid games");
  await click("#clock-opening > summary");
  await get("#clock-opening select").selectOption("5");
  await wait("#clock-opening", "1 with clock gaps");
  assert.equal(await get("#clock-opening .clock-card").count(), 0);
  await click('#time-management .clock-controls button[data-control="bullet"]');
  await wait("#time-management", "Analyze matching bullet games");
  await click("#clock-both > summary");
  await get("#clock-both button").filter({ hasText: "Only you low" }).click();
  await wait("#clock-both", "You 0:12.0 · Opponent 0:58");
  assert.equal(await get("#clock-both .primary").count(), 0);

  // 2) Run real Stockfish analysis on all games (depth 8 for speed)
  await click("#show-batch");
  await get("#batch-form [name=max_games]").fill("5");
  await get("#batch-form [name=depth]").fill("8");
  await click("#batch-form button");
  await wait("#batch-text", "Finished: 5 games analyzed");

  // 3) Verify Time management updates automatically with graded moves and patterns
  await click('#time-management .clock-controls button[data-control="blitz"]');
  await wait("#time-management", "Clock-pressure drill");
  const breakdown = (name) => get(".timing-views button").filter({ hasText: name }).click();
  await breakdown("Think time");
  await wait("#time-management .table-wrap:visible", "Avg left");
  await breakdown("Move chart");
  await wait("#clock-chart", "6 moves in 1 game");
  assert.equal(await get(".chart-preview .board").count(), 0);
  await get(".chart-filters select").first().selectOption("endgame");
  await wait("#clock-chart", "No matching graded moves");
  await get("#clock-chart button").filter({ hasText: "Clear chart filters" }).click();
  await get(".chart-filters select").last().selectOption("some");
  await get(".move-scatter svg").waitFor();
  await get(".chart-filters select").last().selectOption("");
  await get(".chart-filters input").check();
  await get(".move-scatter svg").waitFor();
  await click(".move-scatter");
  await wait(".chart-preview", "BlitzOpp");
  assert.equal(await get(".chart-preview .square").count(), 64);
  assert(!(await get(".chart-preview").textContent()).includes("Qxe5+"));
  await get(".chart-filters input").uncheck();
  await get(".chart-filters select").last().selectOption("");
  await click(".chart-nav button:last-child");
  await get(".chart-nav button:last-child").press("End");
  await wait(".chart-preview", "Move 5 (White)");
  await wait(".chart-value", "139s");
  await get(".chart-preview button").filter({ hasText: "Explore" }).click();
  await wait("#explore-turn", "White to move · 5");
  await click("#explore-close");
  await click(".chart-preview .primary");
  await wait("#clock-drill-prompt", "Move 5 · White to move");
  assert.equal(await get("#clock-drill-feedback").textContent(), "");
  await click("#clock-drill-close");
  await click(".chart-preview .clock-example-actions button:first-child");
  await wait("#top-player", "BlitzOpp");
  assert.equal(await get("#scrub").inputValue(), "8");
  await click("#tab-insights");
  await wait("#time-management", "Clock-pressure drill");
  await click("#clock-trouble > summary");
  await click("#clock-trouble .clock-card > summary");
  await wait("#clock-trouble", "165.0s in total");
  await wait("#clock-trouble", "Move 4 · Longest earlier think");
  await wait("#clock-trouble", "Move 5 · Entered time trouble");
  await get("#clock-trouble .clock-example").filter({ hasText: "Longest earlier think" }).locator(".primary").click();
  await wait("#clock-drill-prompt", "Move 4 · White to move");
  assert.equal(await get("#clock-drill-feedback").textContent(), "");
  await click("#clock-drill-close");
  await click("#clock-opening > summary");
  await wait("#clock-opening", "1 that ended earlier");
  await get("#clock-opening select").selectOption("5");
  await wait("#clock-opening", "1 of 1 game used over 30%");
  await click("#clock-opening .clock-card > summary");
  await wait("#clock-opening", "Peak on move 5");
  await wait("#clock-opening", "86.1% · 155.0s net");
  await click("#clock-opening .clock-example-actions button:first-child");
  await wait("#top-player", "BlitzOpp");
  assert.equal(await get("#scrub").inputValue(), "8");
  await click("#tab-insights");
  await wait("#time-management", "Clock-pressure drill");
  await get("#time-management .clock-pattern summary").first().click();
  await wait("#time-management", "BlitzOpp");
  // Verify played move SAN ("Qxe5+") is NOT spoiled in the pattern list
  const tmText = await get("#time-management").textContent();
  assert(!tmText.includes("Qxe5+"), "Played move SAN should not be spoiled in example list");

  // 4) Open exact pre-move position from an example
  await get("#time-management .clock-example-actions button").first().click();
  await get("#game").waitFor();
  await wait("#top-player", "BlitzOpp");
  assert(Number(await get("#scrub").inputValue()) > 0, "Should open at exact pre-move ply");

  // 5) Test Bullet (Black to move) drill: hidden move, timeout, Compare lines, retry, exit
  await click("#tab-insights");
  await click('#time-management .clock-controls button[data-control="bullet"]');
  await wait("#clock-drill-start", "Clock-pressure drill");
  await click("#clock-drill-start");
  await get("#clock-drill").waitFor();
  await wait("#clock-drill-prompt", "Black to move");
  // Board should be flipped for Black (top-left square is h1)
  assert.equal(await get("#clock-drill-board .square").first().getAttribute("data-square"), "h1");
  // Ensure played move and engine best move are hidden before answer/timeout
  assert.equal(await get("#clock-drill-feedback").textContent(), "");
  assert(await get("#clock-drill-actions").isHidden());

  // Switch budget to 5s and let it time out!
  await get("#clock-drill-budget").selectOption("5");
  await click("#clock-drill-board-explore");
  const paused = await get("#clock-drill-timer").textContent();
  await get("#explore-lines .pv-row").nth(1).waitFor();
  assert.equal(await get("#clock-drill-timer").textContent(), paused);
  assert.equal(await get("#explore-board .square").first().getAttribute("data-square"), "h1");
  await get("#explore-board [data-square=b8]").tap();
  await get("#explore-board [data-square=c6]").tap();
  await wait("#explore-path", "Nc6");
  await click("#explore-close");
  await wait("#clock-drill-feedback", "Time’s up");
  await wait("#clock-drill-feedback", "In the game:");
  await wait("#clock-drill-feedback", "Stockfish prefers");

  // Open Compare lines from inside the drill dialog and close it
  await click("#clock-drill-compare");
  await get("#lesson-body").waitFor();
  await click("#lesson-close");
  await get("#lesson").waitFor({ state: "hidden" });

  // Toggle between game move and best move if shown
  if (await get("#clock-drill-toggle").isVisible()) {
    await click("#clock-drill-toggle");
    await wait("#clock-drill-toggle", "Show best move");
  }

  // Test Try again (replay): restarts countdown and accepts a legal typed move
  await click("#clock-drill-retry");
  await get("#clock-drill-form").waitFor();
  await get("#clock-drill-budget").selectOption("15");
  await get("#clock-drill-input").fill("Nc6");
  await click("#clock-drill-form .primary");
  await wait("#clock-drill-feedback", "In the game:");

  // Test Exit while a countdown is running
  await click("#clock-drill-retry");
  await get("#clock-drill-form").waitFor();
  await click("#clock-drill-close");
  await get("#clock-drill").waitFor({ state: "hidden" });

  // 6) Verify timed practice did NOT mutate puzzle or recall scores
  await click("#show-backup");
  await get("#profile-counts dd").first().waitFor();
  const counts = await get("#profile-counts dd").allTextContents();
  assert.equal(counts[2], "0", "Puzzle attempts must remain 0 after timed drills");
  assert.equal(counts[6], "0", "Repertoire positions must remain 0");
  await click("#show-backup");

  // 7) Test mobile 360px layout + dark mode + light mode
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ colorScheme: "dark" });
  await click("#tab-insights");
  await wait("#time-management", "Time management");
  const openingList = get("#insights > details").first();
  await openingList.evaluate((node) => { node.open = true; });
  await breakdown("Move chart");
  await get(".move-scatter").tap();
  await wait(".chart-preview", "BulletOpp");
  assert.equal(await get(".chart-preview .square").first().getAttribute("data-square"), "h1");
  await click('#time-management .clock-controls button[data-control="rapid"]');
  await wait("#clock-chart", "2 moves in 1 game");
  assert(await openingList.evaluate((node) => node.open), "Changing speed should preserve the open list");
  await click(".chart-nav button:last-child");
  await wait(".chart-preview", "RapidOpp");
  await click('#time-management .clock-controls button[data-control="bullet"]');
  await click(".chart-nav button:last-child");
  await wait(".chart-preview", "BulletOpp");
  await click("#clock-both > summary");
  await wait("#clock-both", "BulletOpp");
  await click("#clock-trouble > summary");
  await click("#clock-trouble .clock-card > summary");
  await click("#clock-opening > summary");
  await get("#clock-opening select").selectOption("2");
  await click("#clock-opening .clock-card > summary");
  await wait("#clock-opening", "Peak on move 1");
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "No horizontal overflow in Insights dark mobile");

  await click("#clock-drill-start");
  await get("#clock-drill").waitFor();
  await wait("#clock-drill-prompt", "to move");
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "No horizontal overflow in drill dark mobile");

  await page.emulateMedia({ colorScheme: "light" });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "No horizontal overflow in drill light mobile");
  await click("#clock-drill-close");

  // 8) Test profile switching resets Insights cleanly and closes any drill
  await page.setViewportSize({ width: 1440, height: 920 });
  await click("#show-new");
  await page.fill("#new-form input", "SecondPlayer");
  await click("#new-form button");
  await wait("#count", "0 games");
  await click("#tab-insights");
  await get("#insights").filter({ hasText: "No finished games match these filters." }).waitFor({ state: "attached" });
  await wait("#start-card", "Where are your games?");
  assert.equal(await get(".clock-report").count(), 0);

  assert.deepEqual(errors, []);
  console.log("Clock management and pressure drill browser checks passed.");
} catch (error) {
  console.error("Message bar:", await page?.locator("#message").textContent().catch(() => ""));
  throw error;
} finally {
  await browser?.close();
  await server?.close();
}

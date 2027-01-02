// Run after npm run build with local Chrome and playwright-core available.
import { openMenu } from "./menu.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { preview } from "vite";

function livePgn(id, time, result, tc = "180") {
  return [
    '[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', `[Black "Opp${id}"]`,
    `[Result "${result}"]`, '[UTCDate "2026.03.10"]', `[UTCTime "${time}"]`, `[TimeControl "${tc}"]`,
    `[Link "https://www.chess.com/game/live/75${id}"]`, "",
    `1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 ${result}`,
  ].join("\n");
}

const pgns = [
  livePgn("01", "12:00:00", "0-1", "180"),
  livePgn("02", "12:05:00", "0-1", "180"),
  livePgn("03", "12:10:00", "0-1", "180"),
  livePgn("04", "12:15:00", "1-0", "180"),
  livePgn("05", "16:00:00", "1-0", "600"),
].join("\n\n");

const server = await preview({ preview: { host: "127.0.0.1", port: 45184 } });
let browser, page;
const errors = [];
const get = (id) => page.locator(id);
const click = async (id) => { await openMenu(page, id); await get(id).click(); };
const wait = (id, hasText) => get(id).filter({ hasText }).waitFor();

try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => { errors.push(e.message); console.error(e); });
  page.on("console", (m) => { if (m.type() === "error") { errors.push(m.text()); console.error(m.text()); } });

  await page.goto(server.resolvedUrls.local[0]);
  await page.fill("#new-form input", "Tester");
  await click("#new-form button");
  await click("#show-import");
  await page.setInputFiles("#pgn-form input[type=file]", { name: "habits.pgn", mimeType: "text/plain", buffer: Buffer.from(pgns) });
  await click("#pgn-form button");
  await wait("#count", "5 games");

  // 1) Open Trends and verify heatmap, break-rule check and fatigue curve
  await click("#tab-trends");
  await get("#habits-heatmap .heatmap-grid").waitFor();
  await wait("#habits-heatmap", "Local timezone:");
  await wait("#heatmap-detail", "games");

  // Click a populated heatmap cell and open a game from its detail list
  const populated = get("#habits-heatmap .heatmap-cell:not(:disabled)");
  assert((await populated.count()) >= 1);
  await populated.first().click();
  await get("#heatmap-detail .heatmap-games button").first().click();
  await get("#game").waitFor();

  // 2) Return to Trends, test Break-rule selector & finer streaks
  await click("#tab-trends");
  await click("#habits-break summary");
  await wait("#habits-break", "After 2+ consecutive losses");
  await get("#break-threshold").selectOption("1");
  await wait("#habits-break", "After 1+ consecutive losses");

  // 3) Test Game-by-game session fatigue with consistent time control switcher
  await click("#habits-fatigue summary");
  await wait("#habits-fatigue", "Game 1");
  await click('#habits-fatigue button[data-control="rapid"]');
  await wait("#habits-fatigue", "rapid games only");

  // 4) Analyze 2 games and verify CPL heatmap toggle becomes enabled!
  await click("#show-batch");
  await get("#batch-form [name=max_games]").fill("2");
  await get("#batch-form [name=depth]").fill("8");
  await click("#batch-form button");
  await wait("#batch-text", "Finished: 2 games analyzed");
  await wait("#habits-heatmap", "2/5 analyzed");
  const cplBtn = page.locator("#habits-heatmap .choices button", { hasText: "CPL" });
  await cplBtn.click();
  assert.equal(await cplBtn.getAttribute("aria-pressed"), "true");

  // 5) Mobile 360px layout in dark and light themes
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "No horizontal overflow in Trends dark mobile");
  await page.emulateMedia({ colorScheme: "light" });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "No horizontal overflow in Trends light mobile");

  // 6) Profile isolation
  await page.setViewportSize({ width: 1440, height: 920 });
  await click("#show-new");
  await page.fill("#new-form input", "HabitsOther");
  await click("#new-form button");
  await wait("#count", "0 games");
  await click("#tab-trends");
  await get("#trends-content").filter({ hasText: "No live games match these filters." }).waitFor({ state: "attached" });
  await wait("#start-card", "Where are your games?");

  assert.deepEqual(errors, []);
  console.log("Trends heatmap, fatigue and break-rule browser checks passed.");
} catch (error) {
  console.error("Message bar:", await page?.locator("#message").textContent().catch(() => ""));
  throw error;
} finally {
  await browser?.close();
  await server.close();
}

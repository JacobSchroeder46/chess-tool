// Run after npm run build. Use --webkit for Playwright WebKit or --live
// to check the deployed site in a disposable browser profile.
import { openMenu } from "./menu.mjs";
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright-core";
import { preview } from "vite";

const live = process.argv.includes("--live");
const useWebkit = process.argv.includes("--webkit");
const server = live ? null : await preview({ preview: { host: "127.0.0.1", port: 45185 } });
const pgn = Array.from({ length: 101 }, (_, i) => {
  const result = i % 2 ? "1-0" : "0-1";
  const time = new Date(Date.UTC(2026, 2, 10, 0, 6 * i)).toISOString().slice(11, 19);
  return [
    '[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', `[Black "Opponent${i}"]`,
    `[Result "${result}"]`, '[UTCDate "2026.03.10"]', `[UTCTime "${time}"]`, '[TimeControl "180"]',
    `[Link "https://www.chess.com/game/live/531${i}"]`, "", `1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 ${result}`,
  ].join("\n");
}).join("\n\n");

let browser, page;
const errors = [];
try {
  browser = useWebkit ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
  page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: "dark" });
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  const tap = async (selector) => { await openMenu(page, selector); await page.locator(selector).tap(); };
  const waitCount = (n) => page.locator("#count").filter({ hasText: `${n} games` }).waitFor();
  const checkTrends = async (n) => {
    const count = page.locator("#trends-content .tile strong").first();
    await count.filter({ hasText: String(n) }).or(page.locator("#message:visible")).first().waitFor();
    assert(await page.locator("#message").isHidden(), await page.locator("#message").textContent());
    assert.equal(await count.textContent(), String(n));
    await page.locator("#habits-heatmap .heatmap-cell:enabled").first().waitFor();
  };
  // Give the worker entry its own URL locally. If a lazy chunk imports that
  // entry again, the browser evaluates it twice and loses the active service.
  // Leave the deployed application untouched for the live smoke test.
  if (!live) {
    await page.addInitScript(() => {
      window.Worker = class extends Worker {
        constructor(url, options) {
          super(options?.type === "module" ? url + "?navigation-test" : url, options);
        }
      };
    });
  }
  await page.goto(live ? "https://chess-tool.jl04schroeder.workers.dev/" : server.resolvedUrls.local[0]);
  console.log(browser.browserType().name(), page.url(), await page.locator("script[type=module]").first().getAttribute("src"));
  await page.fill("#new-form input", "Tester");
  await tap("#new-form button");
  await tap("#show-import");
  await page.setInputFiles("#pgn-form input[type=file]", { name: "navigation.pgn", mimeType: "text/plain", buffer: Buffer.from(pgn) });
  await tap("#pgn-form button");
  await waitCount(101);
  await tap("#tab-trends");
  await checkTrends(101);
  await tap("#tab-games");
  await tap("#show-filters");
  await page.fill("#filters [name=last_games]", "100");
  await tap("#show-filters");
  await waitCount(100);

  // A previous Trends report can remain visible even if the worker has
  // stopped answering. Require the filtered count after loading the book.
  await tap("#tab-openings");
  await page.locator("#tree-book .book-next").first().waitFor();
  await tap("#tab-trends");
  await checkTrends(100);
  await tap("#tab-openings");
  await page.locator("#tree-book .book-next").first().tap();
  await page.locator("#tree-back:enabled").waitFor();
  await tap("#tab-trends");
  await checkTrends(100);
  await tap("#show-filters");
  await page.fill("#filters [name=last_games]", "25");
  await tap("#show-filters");
  await checkTrends(25);
  await tap("#tab-openings");
  await tap("#tab-trends");
  await checkTrends(25);
  await tap("#habits-break summary");
  await page.locator("#break-threshold").waitFor();
  assert.deepEqual(errors, []);
  console.log("Filtered Openings to Trends navigation passed.");
} catch (error) {
  console.error(errors, await page?.locator("#message").textContent().catch(() => ""));
  throw error;
} finally {
  await browser?.close();
  await server?.close();
}

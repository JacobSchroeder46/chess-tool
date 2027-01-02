// Run after npm run build with local Chrome and playwright-core available.
import { openMenu } from "./menu.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { preview } from "vite";

const pgns = [
  // IQP from Caro-Kann Panov (White)
  [
    '[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', '[Black "PanovOpp"]',
    '[Result "1-0"]', '[UTCDate "2026.03.10"]', '[UTCTime "12:00:00"]', '[TimeControl "600"]',
    '[ECO "B14"]', '[ECOUrl "https://www.chess.com/openings/Caro-Kann-Defense-Panov-Attack"]',
    '[Link "https://www.chess.com/game/live/71001"]', "",
    "1. e4 c6 2. d4 d5 3. exd5 cxd5 4. c4 Nf6 5. Nc3 e6 6. Nf3 dxc4 7. Bxc4 Nc6 8. O-O Be7 1-0",
  ].join("\n"),
  // IQP from Tarrasch Defense (White playing against Black's IQP)
  [
    '[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', '[Black "TarraschOpp"]',
    '[Result "0-1"]', '[UTCDate "2026.03.11"]', '[UTCTime "12:00:00"]', '[TimeControl "600"]',
    '[ECO "D32"]', '[ECOUrl "https://www.chess.com/openings/Tarrasch-Defense"]',
    '[Link "https://www.chess.com/game/live/71002"]', "",
    "1. d4 d5 2. c4 e6 3. Nc3 c5 4. cxd5 exd5 5. Nf3 Nc6 6. e3 Nf6 7. dxc5 Bxc5 0-1",
  ].join("\n"),
  // Open Sicilian (White)
  [
    '[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', '[Black "SicilianOpp"]',
    '[Result "1/2-1/2"]', '[UTCDate "2026.03.12"]', '[UTCTime "12:00:00"]', '[TimeControl "600"]',
    '[ECO "B50"]', '[ECOUrl "https://www.chess.com/openings/Sicilian-Defense"]',
    '[Link "https://www.chess.com/game/live/71003"]', "",
    "1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 1/2-1/2",
  ].join("\n"),
].join("\n\n");

const server = await preview({ preview: { host: "127.0.0.1", port: 45183 } });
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
  await page.setInputFiles("#pgn-form input[type=file]", { name: "structures.pgn", mimeType: "text/plain", buffer: Buffer.from(pgns) });
  await click("#pgn-form button");
  await wait("#count", "3 games");

  // 1) Inspect Pawn structures section under Insights
  await click("#tab-insights");
  await wait("#pawn-structures", "Matched 3 of 3 indexed games");
  await wait("#pawn-structures", "Isolated Queen’s Pawn");
  await wait("#pawn-structures", "Open Sicilian");

  // 2) Expand IQP card: verify cross-opening grouping (2 openings) and both roles + plans
  await click('#pawn-structures details[data-structure="iqp"] summary');
  await wait('#pawn-structures details[data-structure="iqp"]', "Reached across openings:");
  await wait('#pawn-structures details[data-structure="iqp"]', "With IQP");
  await wait('#pawn-structures details[data-structure="iqp"]', "Against IQP");

  // 3) Click Practice on an IQP example -> opens exact formation ply and opens Play From Here setup
  await get('#pawn-structures details[data-structure="iqp"] .structure-example-actions button.primary').first().click();
  await get("#game").waitFor();
  await get("#practice-setup").waitFor();
  assert(Number(await get("#scrub").inputValue()) >= 10, "Should open at exact middlegame formation ply");

  // 4) Click Open on Open Sicilian example -> jumps to exact formation ply without opening practice setup
  await click("#tab-insights");
  await click('#pawn-structures details[data-structure="sicilian_open"] summary');
  await get('#pawn-structures details[data-structure="sicilian_open"] .structure-example-actions button', { hasText: "Open" }).first().click();
  await wait("#top-player", "SicilianOpp");
  assert(await get("#practice-setup").isHidden(), "Open button should not open practice setup");

  // 5) Mobile 360px layout in dark and light themes
  await click("#tab-insights");
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "No horizontal overflow in dark mobile");
  await page.emulateMedia({ colorScheme: "light" });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "No horizontal overflow in light mobile");

  // 6) Profile isolation
  await page.setViewportSize({ width: 1440, height: 920 });
  await click("#show-new");
  await page.fill("#new-form input", "StructOther");
  await click("#new-form button");
  await wait("#count", "0 games");
  await click("#tab-insights");
  await get("#insights").filter({ hasText: "No finished games match these filters." }).waitFor({ state: "attached" });
  await wait("#start-card", "Where are your games?");

  assert.deepEqual(errors, []);
  console.log("Pawn-structure insights browser checks passed.");
} catch (error) {
  console.error("Message bar:", await page?.locator("#message").textContent().catch(() => ""));
  throw error;
} finally {
  await browser?.close();
  await server.close();
}

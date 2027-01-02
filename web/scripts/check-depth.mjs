// Depth and execution with synthetic games. Run after building or use --live.
import { openMenu } from "./menu.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { INITIAL_FEN } from "chessops/fen";
import { chromium, webkit } from "playwright-core";
import { preview } from "vite";

const live = process.argv.includes("--live");
const server = live ? null : await preview({ preview: { host: "127.0.0.1", port: 45191 } });
const tag = (left) => `{[%clk 0:0${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}]}`;
// Own clocks after each move, and White's score after every ply when analyzed.
const games = [
  { day: "01", clocks: [179, 178, 177, 176], scores: [0, 0, 0, 0, 0, 0, 0, 0, 0] }, // before the plan
  { day: "03", clocks: [179, 178, 158, 157], scores: [0, 0, 0, 0, 0, 0, 0, -180, -180] },
  { day: "04", clocks: [179, 178, 148, 147], scores: [0, 0, 0, 0, 0, -130, -130, -130, -130] },
  { day: "05", clocks: [179, null, 170, 169] },
  { day: "06", clocks: [179, 178, 177, 176], second: "Nc3" },
];
const analyses = [];
const pgns = games.map(({ day, clocks, scores, second = "Nf3" }) => {
  const url = "https://www.chess.com/game/live/990" + day;
  const own = ["e4", second, "Bc4", "O-O"], replies = ["e5", "Nc6", "Bc5", "Nf6"];
  if (second === "Nc3") own[3] = "Nf3";
  const moves = own.map((san, i) => `${i + 1}. ${san} ${clocks[i] === null ? "" : tag(clocks[i])} ${i + 1}... ${replies[i]} ${tag(179 - i)}`).join(" ");
  const pgn = ['[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', `[Black "Rival${day}"]`, '[Result "1-0"]',
    `[UTCDate "2026.03.${day}"]`, '[UTCTime "13:16:25"]', '[TimeControl "180"]', `[Link "${url}"]`, "", `${moves} 1-0`].join("\n");
  if (scores) analyses.push({ url, pgn_sha256: createHash("sha256").update(pgn).digest("hex"), engine: "fixture", depth: 10,
    created_at: new Date().toISOString(), capped: 0, scores: scores.map((cp) => [cp, null, null, null]) });
  return pgn;
});
const repertoire = [["", "e2e4"], ["e2e4 e7e5", "g1f3"]].map(([path, uci]) => ({
  root: INITIAL_FEN, path, updated: Date.UTC(2026, 2, 2), attempts: [], choices: [{ uci, plan: "" }],
}));
const backup = { format: "chess-archive-user-data", version: 1, games: [], saved_filters: [], puzzle_attempts: [], repertoire, analyses };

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
  const wait = (s, hasText) => get(s).filter({ hasText }).first().waitFor();
  const fits = async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "scrolls sideways");
  const shot = async (name, s = "#depth") => {
    if (process.env.STUDY_SCREENSHOTS && !live) await get(s).screenshot({ path: `node_modules/depth-${name}.png` });
  };
  const event = (key) => `.depth-event[data-event=${key}]`;
  await page.goto(live ? "https://chess-tool.jl04schroeder.workers.dev/" : server.resolvedUrls.local[0]);
  await page.fill("#new-form input", "Tester");
  await tap("#new-form button");
  await tap("#tab-puzzles");
  await tap("#show-import");
  await page.setInputFiles("#pgn-form input[type=file]", { name: "games.pgn", mimeType: "text/plain", buffer: Buffer.from(pgns.join("\n\n")) });
  await tap("#pgn-form button");
  await wait("#coverage-text", "0 of 5");

  // No plan or analysis yet: clocks still work and each gap has a next step.
  await tap("#tab-openings");
  await tap("#show-reports");
  await tap("#depth > summary");
  await wait(event("slow"), "2 of 4 games");
  await wait(event("costly"), "No games to check");
  await tap(event("costly"));
  await get(".depth-detail button").filter({ hasText: "Analyze 5 games" }).waitFor();
  await tap(event("ended"));
  await get(".depth-detail button").filter({ hasText: "Build repertoire" }).waitFor();
  await fits();

  await tap("#show-backup");
  await page.setInputFiles("#backup-form input[type=file]", { name: "backup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)) });
  await tap("#backup-form button:not([type=button])");
  await wait("#backup-result", "2 repertoire");
  await tap("#show-backup");
  await tap("#tab-games");
  await tap("#tab-openings");
  await wait(event("ended"), "3 of 4 games");
  await wait(event("ended"), "Move 3");
  await wait(event("departed"), "1 of 4 games");
  await wait(event("costly"), "2 of 3 games");
  await wait(event("costly"), "Move 3.5");
  await tap(event("slow"));
  await wait(".depth-detail", "1 with missing clock times");
  await tap(event("ended"));
  await wait(".depth-detail", "1 left the plan first");
  await wait(".depth-card", "Same position in 3 games");
  assert.equal(await get(".depth-card").count(), 1);
  await shot("ended");
  await get(".depth-controls select").last().selectOption("1");
  await wait(event("ended"), "4 of 5 games");
  await wait(".depth-detail", "today’s plan");
  await get(".depth-controls select").last().selectOption("");
  await wait(event("ended"), "3 of 4 games");

  await tap(event("departed"));
  await wait(".depth-card", "You played 2. Nc3. Your plan was Nf3.");
  await tap(event("slow"));
  await wait(".depth-detail", "on that same decision in 2");
  await wait(".depth-card", "30s on 3. Bc4, with 2:58 on your clock");
  await tap(event("costly"));
  await wait(".depth-card", "3. Bc4 lost 130 cp");
  assert.equal(await get(".depth-card").count(), 2);
  await tap(".depth-ranges button:first-child");
  await wait(".depth-ranges button[aria-pressed=true]", "Moves 1–5");
  await wait(".depth-card", "4. O-O lost 180 cp");
  await shot("costly");
  await fits();

  // A chip opens that exact decision. Coming back keeps the report as it was.
  await get(".depth-card").filter({ hasText: "180 cp" }).locator(".depth-chip.current").tap();
  await wait("#meta", "2026-03-03");
  await page.waitForFunction(() => document.getElementById("scrub").value === "6");
  await tap("#tab-openings");
  await wait(".depth-event[aria-pressed=true]", "First costly move");
  await wait(".depth-ranges button[aria-pressed=true]", "Moves 1–5");
  await page.waitForFunction(() => {
    const chip = document.activeElement, { top, bottom } = chip.getBoundingClientRect();
    return chip.matches(".depth-chip.current") && top >= 0 && bottom <= innerHeight;
  });
  await get(".depth-card").filter({ hasText: "180 cp" }).locator(".depth-chip[data-event=slow]").tap();
  await wait("#meta", "2026-03-03");
  await page.waitForFunction(() => document.getElementById("scrub").value === "4");

  // Show the board in the explorer, play on freely and go back to the decision.
  await tap("#tab-openings");
  await get(".depth-card").filter({ hasText: "130 cp" }).locator(".open").tap();
  await wait("#tree-path", "Nc6");
  await tap("#tree-board-explore");
  await get("#explore-input").fill("d4");
  await tap("#explore-form button:not([type=button])");
  await tap("#explore-close");
  assert.equal(await get("#tree-path button[aria-current]").textContent(), "Nc6");
  await get(".depth-card").filter({ hasText: "130 cp" }).locator(".depth-prepare").tap();
  await wait("#tree-build", "What will you play");
  await get(".depth-controls select").first().selectOption("15");
  await wait(".depth-ranges", "Moves 11–15");
  await tap("#as-black");
  await wait(event("costly"), "No games to check");
  for (const scheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await tap(width === 320 ? "#as-white" : "#as-black");
      await wait(event("slow"), width === 320 ? "2 of 4 games" : "No games");
      await fits();
    }
  }
  await tap("#as-white");
  await wait(event("slow"), "2 of 4 games");
  await shot("wide");
  assert.deepEqual(errors, []);
  console.log("Opening depth, exclusions, dated plans, exact decisions and narrow layouts passed.");
} catch (e) {
  console.error(errors, await page?.locator("#message").textContent().catch(() => ""));
  if (!live) await page?.screenshot({ path: "node_modules/depth-failed.png", fullPage: true }).catch(() => {});
  throw e;
} finally {
  await browser?.close();
  await server?.close();
}

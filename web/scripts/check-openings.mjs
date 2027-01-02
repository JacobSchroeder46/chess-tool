// Synthetic games in a disposable mobile context. Run after building or use --live.
import { openMenu } from "./menu.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium, webkit } from "playwright-core";
import { preview } from "vite";

const live = process.argv.includes("--live");
const server = live ? null : await preview({ preview: { host: "127.0.0.1", port: 45189 } });
const analyses = [];
const pgns = ["c5", "c5", "e5", "e6"].map((move, i) => {
  const url = "https://www.chess.com/game/live/" + (9900 + i);
  const pgn = [
    '[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', `[Black "Rival${i}"]`, '[Result "1-0"]',
    '[UTCDate "2026.03.04"]', '[UTCTime "13:16:25"]', '[TimeControl "180"]', `[Link "${url}"]`, "",
    `1. e4 ${move} 2. f3 1-0`,
  ].join("\n");
  analyses.push({
    url, pgn_sha256: createHash("sha256").update(pgn).digest("hex"), engine: "fixture", depth: 10,
    created_at: new Date().toISOString(), capped: 0,
    scores: [[0, null, null, null], [0, null, null, null], [0, null, "g1f3", "Nf3"], [i < 2 ? -130 : 0, null, null, null]],
  });
  return pgn;
});
const backup = { format: "chess-archive-user-data", version: 1, games: [], saved_filters: [], puzzle_attempts: [], analyses };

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
  await wait("#coverage-text", "0 of 4");
  await tap("#show-backup");
  await page.setInputFiles("#backup-form input[type=file]", { name: "backup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)) });
  await tap("#backup-form button:not([type=button])");
  await wait("#coverage-text", "4 of 4");
  await tap("#show-backup");
  await tap("#tab-openings");
  await wait("#gaps-count", "1");
  await tap("summary:has(#gaps-count)");
  await wait("#gaps-content", "Median first mistake on move 2");
  await wait(".gap", "2 of 2 analyzed games");
  await wait(".gap td:first-child", "f3");
  await fits();
  await tap(".gap .suggest");
  await wait("#tree-path", "c5");
  assert.equal(await get("#tree-path button").last().textContent(), "c5");
  const capture = async (name) => {
    if (process.env.STUDY_SCREENSHOTS && !live) await get("#tree").screenshot({ path: "node_modules/build-" + name + ".png" });
  };
  const build = "#tree-build";
  const choose = async (move, action) => {
    await get("#tree-build select").selectOption(move);
    await get(".build-choice").filter({ hasText: action.san }).getByRole("button", { name: action.name }).tap();
    await wait("#rep-message", action.san);
  };
  await wait(build, "Engine pick");
  await wait(build, "Avg. loss 130 cp in 2 analyzed");
  await capture("choice");
  await choose("g1f3", { san: "Nf3", name: "Make Nf3 main" });
  await wait(build, "50% covered");
  await choose("c2c3", { san: "c3", name: "Also save c3" });
  await wait(build, "✓ Also");
  await tap('#tree-build button:has-text("Next reply")');
  await wait("#tree-path", "e5");
  await tap('#tree-build button:has-text("All replies")');
  await wait(build, "Engine #1");
  await wait(".build-reply.prepared", "✓ Nf3 +1");
  await wait(build, "2 of 4 replies");
  await tap("#save-route");
  await wait("#rep-message", "Saved 1 new White move");
  await wait(build, "Engine #1");
  await capture("replies");
  await fits();
  await tap("#tree-reset");
  await wait(build, "Engine pick");
  await wait(build, "✓ Main");
  await tap('#tree-build button:has-text("Continue e4")');
  await tap(".build-reply.prepared");
  await tap('#tree-build button:has-text("Continue Nf3")');
  await wait("#tree-path", "Nf3");
  await wait(build, "Engine #1");
  await wait(build, "No replies recorded");
  await fits();
  await page.reload();
  await tap("#tab-openings");
  await tap("#browse-build");
  await tap('#tree-build button:has-text("Resume last position")');
  await wait(build, "✓ Also");
  await tap("#tree-reset");
  await tap("#as-black");
  await wait(build, "Prepare against White");
  await wait(build, "Engine #1");
  await tap(".build-reply:first-of-type");
  await wait(build, "What will you play as Black?");
  await wait(build, "Engine pick");
  await get("#tree-build .build-choice button[aria-label^='Make']").first().tap();
  await wait("#rep-message", "saved as your main move");
  await fits();
  await tap("#tab-trends");
  await fits();
  assert.deepEqual(errors, []);
  console.log("Mobile opening report, builder, coverage and resume passed.");
} catch (e) {
  console.error(errors, await page?.locator("#message").textContent().catch(() => ""));
  throw e;
} finally {
  await browser?.close();
  await server?.close();
}

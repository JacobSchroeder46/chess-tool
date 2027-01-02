// Openings → Repertoire health and focused practice with synthetic games. Use --live for the site.
import { openMenu } from "./menu.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { INITIAL_FEN } from "chessops/fen";
import { chromium, webkit } from "playwright-core";
import { preview } from "vite";

const live = process.argv.includes("--live");
const server = live ? null : await preview({ preview: { host: "127.0.0.1", port: 45194 } });
const SPANISH = "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7", day = 86_400_000;
// [moves, ply of a costly move, analyzed]
const games = [["e4 c5 Nf3 d6"], ["e4 c5 Nc3 d6"], ["e4 c5 Nf3 e6"], [SPANISH, 6], [SPANISH, 6], [SPANISH], ["e4 e6 d4 d5 Nc3 Nf6 Bg5 Be7"], [SPANISH, null, false]];
const analyses = [];
const pgns = games.map(([moves, slip, analyzed = true], i) => {
  const url = "https://www.chess.com/game/live/990" + (10 + i), sans = moves.split(" ");
  const pgn = ['[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', `[Black "Rival${i}"]`, '[Result "1-0"]',
    `[UTCDate "2026.03.${String(1 + i).padStart(2, "0")}"]`, '[UTCTime "13:16:25"]', '[TimeControl "180"]', `[Link "${url}"]`, "",
    sans.map((san, ply) => (ply % 2 ? san : `${1 + ply / 2}. ${san}`)).join(" ") + " 1-0"].join("\n");
  if (analyzed) analyses.push({ url, pgn_sha256: createHash("sha256").update(pgn).digest("hex"), engine: "fixture", depth: 10, created_at: new Date().toISOString(), capped: 0,
    scores: Array.from({ length: sans.length + 1 }, (_, ply) => [slip && ply > slip ? -180 : 0, null, null, null]) });
  return pgn;
});
const now = Date.now();
const saved = (path, uci, attempts = []) => ({ root: INITIAL_FEN, path, updated: now - day, attempts, choices: [{ uci, plan: "My plan" }] });
const repertoire = [saved("", "e2e4", [{ at: now - 1.5 * day, answer: "e2e4", hit: true }]),
  saved("e2e4 e7e5", "g1f3", [{ at: now - 2 * day, answer: "f1c4", hit: false }]), saved("e2e4 e7e6", "d2d4"), saved("e2e4 c7c6", "d2d4")];
const backup = { format: "chess-archive-user-data", version: 1, games: [], saved_filters: [], puzzle_attempts: [], repertoire, analyses };

let browser, page;
const errors = [];
try {
  browser = process.argv.includes("--webkit") ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
  page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: "dark" });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const get = (s) => page.locator(s);
  const tap = async (s) => { await openMenu(page, s); await get(s).first().tap(); };
  const wait = (s, hasText) => get(s).filter({ hasText }).first().waitFor();
  const act = (text) => get("#recall-actions button").filter({ hasText: text }).first().tap();
  const answer = async (san) => { await get("#recall-input").fill(san); await tap("#recall-form button.primary"); };
  const tile = (key) => `#health [data-health=${key}]`;
  const shot = async (name) => { if (process.env.STUDY_SCREENSHOTS && !live) await get("#openings-view").screenshot({ path: `node_modules/health-${name}.png` }); };

  await page.goto(live ? "https://chess-tool.jl04schroeder.workers.dev/" : server.resolvedUrls.local[0]);
  await page.fill("#new-form input", "Tester");
  await tap("#new-form button");
  await tap("#tab-openings");
  await tap("#show-reports");
  await tap("#health > summary");
  await wait("#health-content", "Save your opening choices");
  await tap("#tab-puzzles");
  await tap("#show-import");
  await page.setInputFiles("#pgn-form input[type=file]", { name: "g.pgn", mimeType: "text/plain", buffer: Buffer.from(pgns.join("\n\n")) });
  await tap("#pgn-form button");
  await wait("#coverage-text", "of 8");
  await tap("#show-backup");
  await page.setInputFiles("#backup-form input[type=file]", { name: "b.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)) });
  await tap("#backup-form button:not([type=button])");
  await wait("#coverage-text", "7 of 8");
  await tap("#show-backup");
  await page.reload();
  await tap("#tab-openings");

  // The same numbers as the unit tests would give for these games.
  await tap("#browse-repertoire");
  await tap("#rep-health");
  await wait(tile("coverage"), "63%5 of 8 replies");
  await wait(tile("recall"), "50%1 of 2 remembered");
  await wait(tile("depth"), "Move 3ran out in 8 of 8 games");
  await wait(tile("execution"), "71%held up in 5 of 7 games");
  await wait("#health .depth-detail", "2 to review, 2 not practiced yet");
  await wait("#health .depth-card:first-child", "reached in 8 games");
  await shot("recall");

  const [train, heading] = [await get("#rep-train").boundingBox(), await get("#rep-heading").boundingBox()];
  assert(train.y < heading.y + heading.height, "Train should sit beside the heading");

  // A missing reply opens in the builder, and is a suggestion under the board.
  await tap(tile("coverage"));
  await wait("#health .depth-card", "In 3 games. No saved answer.");
  await shot("coverage");
  await get("#health .depth-prepare").first().tap();
  await wait("#tree-build h2", "What will you play as White?");
  await wait("#tree-path", "c5");
  await tap("#tree-reset");
  // The suggestion joins the others once coverage is worked out, so go around until it is there.
  for (let i = 0; i < 20 && !(await get("#opening-next p").innerText()).includes("no saved answer"); i++) { await tap(".next-other"); await page.waitForTimeout(100); }
  await wait("#opening-next p", "After 1. e4 c5 you have no saved answer. It came up in 3 games.");

  // An example opens its game on the move, and comes back to the same list.
  await tap(tile("execution"));
  await wait("#health .depth-card", "In 2 games. 4. Ba4 lost 180 cp, 1 move after your preparation ended.");
  await wait("#health .depth-detail", "1 game waiting for analysis");
  await shot("execution");
  await tap("#health .depth-chip");
  await wait("#game", "Rival4");
  await tap("#tab-openings");
  await wait("#health .depth-card", "4. Ba4 lost 180 cp");
  await tap(tile("depth"));
  await wait("#health .depth-card", "In 4 games. Your line ends here.");

  // Focused practice: reviews first. The position before the costly move can be played on.
  await wait("#health .health-focus", "Practice weakest (4)Recall each position. One continues against Stockfish");
  await tap("#health .health-focus .primary");
  await answer("e4");
  await wait("#recall-status", "Recalled · e4");
  assert.equal(await get("#recall-actions button").filter({ hasText: "Play the reply" }).count(), 0, "a queue moves on by itself");
  await act("Next position");
  await answer("Nf3");
  await wait("#recall-status", "Recalled · Nf3");
  await act("Play the reply");
  await wait("#recall-status", "Nc6 came next in your game");
  await tap("#recall-begin");
  await get("#recall-status").filter({ hasText: "1 of 3 against Stockfish" }).waitFor({ timeout: 20000 });
  await tap("#recall-close");

  // Results count at once.
  await wait(tile("recall"), "100%2 of 2 remembered");
  await wait("#health .health-focus", "Practice weakest (3)Recall each position. One continues");

  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      for (const key of ["coverage", "recall", "depth", "execution"]) {
        await tap(tile(key));
        await get("#health .depth-card").first().waitFor();
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${key} scrolls sideways at ${width}`);
      }
      await shot(`${colorScheme}-${width}`);
    }
  }
  await tap("#as-black");
  await wait("#health-content", "Save your opening choices");
  assert.deepEqual(errors, []);
  console.log("Health numbers, examples, focused practice and narrow layouts passed.");
} catch (error) {
  console.error(errors, await page?.locator("#health-content").innerText().catch(() => ""));
  await page?.screenshot({ path: "node_modules/health-failed.png", fullPage: true }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await server?.close();
}

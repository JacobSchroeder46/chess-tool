// Run against a production build, in temporary Chrome contexts with synthetic games.
import { openMenu } from "./menu.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { preview } from "vite";
import { Chess } from "chessops/chess";
import { parseSan } from "chessops/san";
import { makeFen } from "chessops/fen";
import { legalMoves } from "../src/core/legal.js";

const server = await preview({ preview: { host: "127.0.0.1", port: 45180 } });
const errors = [];
let browser, page;
const get = (selector) => page.locator(selector);
const click = async (selector) => { await openMenu(page, selector); await get(selector).click(); };
const wait = (selector, hasText) => get(selector).filter({ hasText }).waitFor();
const capture = async (name) => {
  if (process.env.STUDY_SCREENSHOTS) await page.screenshot({ path: "node_modules/study-" + name + ".png" });
};
async function create() {
  page = await browser.newPage({ viewport: { width: 1360, height: 920 } });
  page.setDefaultTimeout(10000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(server.resolvedUrls.local[0]);
  await page.fill("#new-form input", "Tester");
  await click("#new-form button");
  await get("#main").waitFor();
}
async function download(selector) {
  const [file] = await Promise.all([page.waitForEvent("download"), click(selector)]);
  return file.path();
}

async function playBeyond(color) {
  const recall = await get("#recall-count").textContent();
  await get("#recall-level").selectOption("1350");
  await click("#recall-begin");
  let played = 0;
  for (let n = 1; n <= 3; n++) {
    const prompt = color + " to move · " + n + " of 3";
    const status = get("#recall-status");
    await status.filter({ hasText: prompt }).or(status.filter({ hasText: "Saved" })).waitFor();
    if ((await status.innerText()).includes("Saved")) {
      assert.match(await status.innerText(), /Checkmate|Stalemate|Draw/);
      break;
    }
    assert(await get("#recall-reveal").isHidden());
    const board = Chess.default();
    const line = await get("#recall-turn").innerText();
    for (const san of line.replace(/\d+\./g, "").split(" ")) board.play(parseSan(board, san));
    const legal = legalMoves(makeFen(board.toSetup()));
    const move = legal.find((m) => m.san === "d4") ??
      legal.find((m) => !legalMoves(m.fen).some((reply) => reply.san.endsWith("#"))) ?? legal[0];
    if (n === 1) {
      await click("#recall-board [data-square=" + move.from + "]");
      await click("#recall-board [data-square=" + move.to + "]");
    } else {
      await get("#recall-input").fill(move.san);
      await click("#recall-form button.primary");
    }
    played++;
  }
  await wait("#recall-status", "Saved");
  assert.equal(await get("#recall-count").textContent(), recall);
  assert(played > 0);
  assert.equal(await get("#recall-checks .bar").count(), played);
  assert(await get("#recall").evaluate((el) => el.scrollWidth <= el.clientWidth));
  await capture("beyond-" + color);
  return played;
}

try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  await create();
  const pgn = [
    '[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', '[Black "Rival"]',
    '[Result "1-0"]', '[ECO "B50"]', '[UTCDate "2026.04.05"]', '[UTCTime "10:30:00"]', '[TimeControl "180"]',
    '[Link "https://www.chess.com/game/live/23400"]', "", "1. e4 c5 2. Nf3 d6 3. d4 1-0",
  ].join("\n");
  await click("#show-import");
  await page.setInputFiles("#pgn-form input[type=file]", { name: "book.pgn", mimeType: "text/plain", buffer: Buffer.from(pgn) });
  await click("#pgn-form button");
  await wait("#count", "1 game");
  await click("#tab-openings");
  await get("#tree-book input").fill("Najdorf");
  await wait("#tree-book .book-row:first-child", "Najdorf");
  await click("#tree-book .book-row:first-child .book-path button:nth-child(3)");
  await wait("#tree-path", "Nf3");
  await click("#save-route");
  await wait("#rep-message", "2 new White moves");
  await click("#tree-reset");
  await click("#browse-repertoire");
  await wait("#rep-stats", "2 prepared");
  await click("#rep-edit summary");
  await get("#rep-move").selectOption("d2d4");
  await get("#rep-plan").fill("Build a pawn center");
  await click("#rep-form button.primary");
  await wait("#rep-choices", "Build a pawn center");
  await click("#rep-summary");
  await wait("#rep-departures", "No matching games started");
  await click("#rep-past > summary");
  await wait("#rep-historical", "0 of 1");
  await click("#rep-summary");
  await capture("repertoire");
  await click("#tree-board-explore");
  await wait("#explore-turn", "White to move");
  await click("#explore-close");
  await click("#rep-here");
  await click("#recall-board-explore");
  await get("#explore-board").waitFor();
  await page.goBack(); // out of exploring, not out of the exercise
  await get("#recall-board").waitFor();
  await get("#recall-input").fill("d4");
  await click("#recall-form button.primary");
  await wait("#recall-status", "Unscored practice");
  assert.equal(await get("#recall-count").textContent(), "");
  await click("#recall-close");
  await click("#rep-here");
  await get("#recall-input").fill("d4");
  await click("#recall-form button.primary");
  await wait("#recall-status", "Recalled · d4");
  await wait("#recall-status", "Build a pawn center");
  await click("#recall-close");
  await wait("#rep-stats", "1/1 recalled");
  await page.reload();
  await click("#tab-openings");
  await click("#browse-repertoire");
  await wait("#rep-stats", "1/1 recalled");
  await click("#rep-here");
  await click("#recall-board [data-square=e2]");
  await click("#recall-board [data-square=e4]");
  await wait("#recall-status", "Recalled · e4");
  await click("#recall-actions .primary");
  await wait("#recall-status", "c5 appeared in 1");
  await get("#recall-input").fill("Bc4");
  await click("#recall-form button.primary");
  await wait("#recall-status", "outside your repertoire");
  await wait("#recall-count", "1 of 2");
  await click("#recall-actions .primary");
  await wait("#recall-status", "d6");
  const whiteMoves = await playBeyond("White");
  await click("#recall-checks .bar:first-child button:first-child");
  await wait("#tree-path", "d4");
  await click("#tree-back");
  await wait("#tree-path", "d6");
  await wait("#rep-stats", "2/3 recalled");
  await click("#browse-style");
  await click("#tree-style .advice:first-of-type .rep-quick");
  await wait("#rep-message", "saved to your repertoire");
  await click("#browse-repertoire");
  await wait("#rep-stats", "3 prepared");
  await download("#rep-export");
  await click("#show-backup");
  await get("#profile-counts dd").nth(6).filter({ hasText: "3" }).waitFor();
  const backup = await download("#export-data");
  await create();
  await click("#show-backup");
  await page.setInputFiles("#backup-form input", backup);
  await click("#backup-form button:not([type=button])");
  await wait("#backup-result", "Restored 3 repertoire positions");
  await click("#show-backup");
  await click("#tab-openings");
  await click("#browse-repertoire");
  await wait("#rep-stats", "2/3 recalled");
  await wait("#rep-choices", "Build a pawn center");
  await wait("#rep-follow-title", whiteMoves + " move");
  await click("#rep-follow-title");
  await wait("#rep-later", "No later games");
  await click("#rep-rounds summary");
  await wait("#rep-rounds", "cp loss");
  assert.equal(await get("#rep-rounds .bar").count(), whiteMoves);
  // A game played after training, with the same first post-recall decision.
  const later = pgn.replace("2026.04.05", new Date(Date.now() + 86400000).toISOString().slice(0, 10).replaceAll("-", "."))
    .replace("23400", "23401").replace("Rival", "NextOpponent");
  await click("#show-import");
  await page.setInputFiles("#pgn-form input[type=file]", { name: "later.pgn", mimeType: "text/plain", buffer: Buffer.from(later) });
  await click("#pgn-form button");
  await wait("#rep-later", "NextOpponent");
  await wait("#rep-later", "ungraded");
  await click("#rep-later button");
  await get("#scrub").waitFor();
  assert.equal(await get("#scrub").inputValue(), "4");
  await click("#tab-openings");
  await wait("#rep-stats", "2/3 recalled");
  await click("#as-black");
  await wait("#rep-heading", "Black");
  assert(await get("#rep-train").isDisabled());
  await click("#tree-board [data-square=e2]");
  await click("#tree-board [data-square=e4]");
  await wait("#rep-turn", "Your choices here");
  await get("#rep-move").selectOption("c7c5");
  await click("#rep-form button.primary");
  await wait("#rep-stats", "1 prepared");
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ colorScheme: "dark" });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await click("#rep-train");
  assert.equal(await get("#recall-board .square").first().getAttribute("data-square"), "h1");
  await click("#recall-reveal");
  await wait("#recall-status", "c5");
  await capture("recall");
  await click("#recall-actions .primary");
  const blackMoves = await playBeyond("Black");
  await click("#recall-close");
  await wait("#rep-stats", "0/1 recalled");
  await wait("#rep-follow-title", blackMoves + " move");
  await click("#rep-train");
  await click("#recall-reveal");
  await click("#recall-actions .primary");
  await click("#recall-begin");
  await page.keyboard.press("Escape");
  await wait("#rep-stats", "0/2 recalled");
  await wait("#rep-follow-title", blackMoves + " move");
  await click("#tab-review");
  await wait("#daily-mix", "opening recall");
  await click("#daily-start");
  await wait("#daily-heading", "Opening recall");
  await click("#daily-reveal");
  await wait("#daily-feedback", "Prepared");
  await click("#daily-close");
  await wait("#daily-count", "4 of 10");
  await click("#weekly > summary");
  await wait("#weekly-body", "Black openings");
  await get("#weekly-body summary").filter({ hasText: "Black openings" }).click();
  await get("#weekly-body button").filter({ hasText: "Rehearse" }).first().click();
  await wait("#daily-prompt", "Black to move");
  await get("#daily-form input").fill("c5");
  await click("#daily-form button.primary");
  await wait("#daily-tally", "1 of 1 correct");
  await click("#daily-next");
  await click("#tab-openings");
  await wait("#rep-stats", "0/2 recalled");
  assert.deepEqual(errors, []);
  console.log("Repertoire browser checks passed.");
} catch (error) {
  console.error(errors, await get("#message").textContent(), await get("#recall-status").textContent());
  await capture("rep-error");
  throw error;
} finally {
  await browser?.close();
  await server.close();
}

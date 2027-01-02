// Run after npm run build with local Chrome and playwright-core available.
import { openMenu } from "./menu.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { preview } from "vite";

function fenPgn({ linkId, white = "Tester", black = "Rival", result = "1-0", fen, moves, end = "2026.03.10" }) {
  return [
    '[Event "Live Chess"]', '[Site "Chess.com"]', `[White "${white}"]`, `[Black "${black}"]`,
    `[Result "${result}"]`, `[UTCDate "${end}"]`, '[UTCTime "12:00:00"]', '[TimeControl "600"]',
    '[SetUp "1"]', `[FEN "${fen}"]`, `[Link "https://www.chess.com/game/live/${linkId}"]`, "",
    `${moves} ${result}`,
  ].join("\n");
}

const pgns = [
  // 1) White R+P ahead, slips and draws (analyzed later)
  fenPgn({
    linkId: "81001", black: "RookOpp", result: "1/2-1/2",
    fen: "4k3/8/8/8/3RP3/4K3/8/3r4 w - - 4 40",
    moves: "40. Rxd1 Ke7 41. Kf4 Ke6 42. Kg5 Ke5",
  }),
  // 2) Black K+P ahead, missed conversion (Black to move vs White to move)
  fenPgn({
    linkId: "81002", white: "BlackEndOpp", black: "Tester", result: "1/2-1/2",
    fen: "4k3/3pp3/8/8/8/4K3/8/8 w - - 0 45",
    moves: "45. Ke4 Kf7 46. Kf5 e6+",
  }),
  // 3) Duplicate K+P board
  fenPgn({
    linkId: "81003", white: "DupBoardOpp", black: "Tester", result: "1-0",
    fen: "4k3/3pp3/8/8/8/4K3/8/8 w - - 0 45",
    moves: "45. Kd4 Kf7",
  }),
  // 4) Stalemate at entry (finished -> excluded from drill set)
  fenPgn({
    linkId: "81004", black: "StaleOpp", result: "1/2-1/2",
    fen: "7k/5K2/6P1/7P/8/8/8/8 b - - 0 60",
    moves: "",
  }),
  // 5) Checkmating K+P position (White can play 1. g7# / mate in 1 or easy win) -> for testing completed checkmate!
  fenPgn({
    linkId: "81005", black: "MateEndOpp", result: "1-0",
    fen: "7k/4Q3/5K2/8/8/8/8/8 w - - 0 60",
    moves: "60. Qg7#",
  }),
].join("\n\n");

const server = await preview({ preview: { host: "127.0.0.1", port: 45182 } });
let browser, page;
const errors = [];
const get = (id) => page.locator(id);
const click = async (id) => { await openMenu(page, id); await get(id).click(); };
const wait = (id, hasText) => get(id).filter({ hasText }).waitFor();

try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  page.setDefaultTimeout(20000);
  page.on("pageerror", (e) => { errors.push(e.message); console.error(e); });
  page.on("console", (m) => { if (m.type() === "error") { errors.push(m.text()); console.error(m.text()); } });

  await page.goto(server.resolvedUrls.local[0]);
  await page.fill("#new-form input", "Tester");
  await click("#new-form button");
  await click("#show-import");
  await page.setInputFiles("#pgn-form input[type=file]", { name: "endgames.pgn", mimeType: "text/plain", buffer: Buffer.from(pgns) });
  await click("#pgn-form button");
  await wait("#count", "5 games");

  // 1) Inspect Endgames BEFORE analysis (material estimates + exclusions visible)
  await click("#tab-insights");
  await get('#endgame-packs details[data-endgame="K+P"] summary').waitFor();
  await click('#endgame-packs details[data-endgame="K+P"] summary');
  await wait('#endgame-packs details[data-endgame="K+P"]', "Material");
  await wait('#endgame-packs details[data-endgame="K+P"]', "already finished at entry");
  await wait('#endgame-packs details[data-endgame="K+P"]', "duplicate board");
  await wait('#endgame-packs details[data-endgame="K+P"]', "Analyze unanalyzed");

  // 2) Test unanalyzed drill: play as Black when White moves first (Stockfish moves first!)
  const blackRow = get('#endgame-packs details[data-endgame="K+P"] .endgame-game').filter({ hasText: "BlackEndOpp" });
  await blackRow.locator("button", { hasText: "Win it" }).click();
  await get("#endgame-drill").waitFor();
  // Board flipped for Black (h1 top-left) and Stockfish plays White's move 1 automatically!
  assert.equal(await get("#endgame-board .square").first().getAttribute("data-square"), "h1");
  await wait("#endgame-status", "Black to move");
  assert((await get("#endgame-moves").textContent()).trim().length > 0, "Stockfish should play White's opening move");
  assert(await get("#endgame-review").isHidden(), "Review and original result stay hidden while playing");

  // Play a legal Black move, then Finish & explain (practice cutoff evaluation)
  await get("#endgame-input").fill("Kf7");
  await click("#endgame-form .primary");
  await wait("#endgame-status", "Black to move");
  await click("#endgame-finish");
  await get("#endgame-review").waitFor();
  await wait("#endgame-outcome", "Practice cutoff");
  await wait("#endgame-game-summary", "material estimate only");
  await click("#endgame-board-explore");
  await wait("#explore-at", "1 / 1");
  await get("#explore-lines .pv-row").first().waitFor();
  await click("#explore-reset");
  await wait("#explore-turn", "White to move");
  await click("#explore-close");

  // Check with Stockfish (live continuation on unanalyzed game)
  await click("#endgame-check-sf");
  await wait("#endgame-branches", "Stockfish check");

  // Save to Review and verify confirmation
  await click("#endgame-save-review");
  await wait("#endgame-save-feedback", "Saved for review");

  // Switch side (now White to defend!)
  await click("#endgame-switch-review");
  await wait("#endgame-status", "White to move");
  assert.equal(await get("#endgame-board .square").first().getAttribute("data-square"), "a8");

  // Open game from review -> exact return to full game at chosen ply
  await click("#endgame-reveal");
  await get("#endgame-review").waitFor();
  await wait("#endgame-outcome", "Stopped before a result");
  await click("#endgame-open-game");
  await get("#endgame-drill").waitFor({ state: "hidden" });
  await get("#game").waitFor();
  await wait("#bottom-player", "Tester");

  // 3) Test completed checkmate in tablebase_le_7 + tablebase caveat
  await click("#tab-insights");
  await click('#endgame-packs details[data-endgame="tablebase_le_7"] summary');
  await wait('#endgame-packs details[data-endgame="tablebase_le_7"]', "piece count only");
  const mateRow = get('#endgame-packs details[data-endgame="tablebase_le_7"] .endgame-game').filter({ hasText: "MateEndOpp" });
  await mateRow.locator("button", { hasText: "Win it" }).click();
  await get("#endgame-drill").waitFor();
  await wait("#endgame-status", "White to move");
  await get("#endgame-input").fill("Qg7#");
  await click("#endgame-form .primary");
  await get("#endgame-review").waitFor();
  await wait("#endgame-outcome", "Completed result · Checkmate. You won!");
  await wait("#endgame-game-summary", "piece count only");
  await click("#endgame-drill-close");
  await get("#endgame-drill").waitFor({ state: "hidden" });

  // 4) Run background batch analysis, pause it by opening a drill, close drill, and verify batch finishes!
  await click("#show-batch");
  await get("#batch-form [name=max_games]").fill("5");
  await get("#batch-form [name=depth]").fill("8");
  await click("#batch-form button");
  // Open drill right away while batch is active, then close -> batch must resume and finish!
  await click('#endgame-packs details[data-endgame="R+P"] summary');
  await click('#endgame-packs details[data-endgame="R+P"] .endgame-pack-actions button.primary');
  await get("#endgame-drill").waitFor();
  await click("#endgame-drill-close");
  await get("#endgame-drill").waitFor({ state: "hidden" });
  await wait("#batch-text", "Finished: 4 games analyzed");

  // 5) Verify analyzed R+P pack shows Stockfish evidence and multiple starting points
  await click('#endgame-packs details[data-endgame="R+P"] summary');
  await wait('#endgame-packs details[data-endgame="R+P"]', "Stockfish");

  // 6) Verify ordinary puzzle & recall history counters remain 0 (while 1 Saved position was added via Save to Review)
  await click("#show-backup");
  await get("#profile-counts dd").first().waitFor();
  const counts = await get("#profile-counts dd").allTextContents();
  assert.equal(counts[2], "0", "Puzzle attempts must stay 0");
  assert.equal(counts[3], "1", "Saved positions should be 1 after Save to Review");
  assert.equal(counts[5], "1", "Practice attempts should be 1 after Save to Review");
  assert.equal(counts[6], "0", "Repertoire positions must stay 0");
  await click("#show-backup");

  // 7) Mobile 360px layout + dark and light themes
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "No overflow in Insights dark mobile");
  await click('#endgame-packs details[data-endgame="R+P"] .endgame-pack-actions button.primary');
  await get("#endgame-drill").waitFor();
  await wait("#endgame-status", "to move");
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "No overflow in endgame drill dark mobile");
  await page.emulateMedia({ colorScheme: "light" });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "No overflow in endgame drill light mobile");
  await click("#endgame-drill-close");

  // 8) Profile isolation
  await page.setViewportSize({ width: 1440, height: 920 });
  await click("#show-new");
  await page.fill("#new-form input", "EndgameOther");
  await click("#new-form button");
  await wait("#count", "0 games");
  await click("#tab-insights");
  await get("#insights").filter({ hasText: "No finished games match these filters." }).waitFor({ state: "attached" });
  await wait("#start-card", "Where are your games?");

  assert.deepEqual(errors, []);
  console.log("Endgame conversion drill browser checks passed.");
} catch (error) {
  console.error("Message bar:", await page?.locator("#message").textContent().catch(() => ""));
  throw error;
} finally {
  await browser?.close();
  await server.close();
}

// Insights: openings against the ratings, leads and comebacks, and king safety, with synthetic games. Use --live for the site.
import { openMenu } from "./menu.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium, webkit } from "playwright-core";
import { preview } from "vite";

const live = process.argv.includes("--live");
const server = live ? null : await preview({ preview: { host: "127.0.0.1", port: 45201 } });
const SPANISH = "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Nb8 d4 Nbd7 Nbd2 Bb7", QUEENS = "d4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 Nbd7 Rc1 c6 Bd3 dxc4 Bxc4 Nd5 Bxe7 Qxe7 O-O Nxc3";
// Forty games: the Spanish against stronger players, the Queen's Gambit against weaker ones, 50% in both.
const analyses = [];
const pgns = Array.from({ length: 40 }, (_, i) => {
  const spanish = i % 2 === 0, won = i % 4 < 2, sans = (spanish ? SPANISH : QUEENS).split(" "), url = `https://www.chess.com/game/live/960${10 + i}`;
  const pgn = ['[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', `[Black "Rival${i}"]`, `[Result "${won ? "1-0" : "0-1"}"]`,
    `[UTCDate "2026.03.${String(1 + i % 28).padStart(2, "0")}"]`, `[UTCTime "${10 + Math.floor(i / 28)}:16:25"]`, '[TimeControl "180"]', '[WhiteElo "1500"]', `[BlackElo "${spanish ? 1750 : 1250}"]`,
    `[ECO "${spanish ? "C84" : "D61"}"]`, `[ECOUrl "https://www.chess.com/openings/${spanish ? "Ruy-Lopez-Closed" : "Queens-Gambit-Declined"}"]`, `[Link "${url}"]`, "",
    sans.map((san, ply) => (ply % 2 ? san : `${1 + ply / 2}. ${san}`)).join(" ") + (won ? " 1-0" : " 0-1")].join("\n");
  // Lost games: ahead until 9. h3 throws it away, or castling late from a good position. One win comes back from -6.
  const score = (ply) => (i === 0 ? (ply > 6 && ply < 15 ? -600 : 50) : !won && spanish ? (ply > 10 && ply < 17 ? 320 : ply >= 17 ? -150 : 0) : won && ply > 12 ? 550 : 0);
  if (i < 36) analyses.push({ url, pgn_sha256: createHash("sha256").update(pgn).digest("hex"), engine: "fixture", depth: 10, created_at: new Date().toISOString(), capped: 0,
    scores: Array.from({ length: sans.length + 1 }, (_, ply) => [score(ply), null, null, null]) });
  return pgn;
});
const backup = { format: "chess-archive-user-data", version: 1, games: [], saved_filters: [], puzzle_attempts: [], repertoire: [], analyses };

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
  const shot = async (name) => { if (process.env.STUDY_SCREENSHOTS && !live) await page.screenshot({ path: `node_modules/course-${name}.png` }); };
  const settled = () => page.waitForFunction(() => !history.state?.covers);

  await page.goto(live ? "https://chess-tool.jl04schroeder.workers.dev/" : server.resolvedUrls.local[0]);
  await page.fill("#new-form input", "Tester");
  await tap("#new-form button");
  await tap("#show-import");
  await page.setInputFiles("#pgn-form input[type=file]", { name: "g.pgn", mimeType: "text/plain", buffer: Buffer.from(pgns.join("\n\n")) });
  await tap("#pgn-form button");
  await wait("#count", "40 games");
  await tap("#show-backup");
  await page.setInputFiles("#backup-form input[type=file]", { name: "b.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)) });
  await tap("#backup-form button:not([type=button])");
  await wait("#backup-result", "36");
  await settled();
  await page.reload();

  // The same 50% is a good result against stronger players and a poor one against weaker ones.
  await tap("#tab-insights");
  await wait("#insights h3 + .table-wrap tr", "Ruy Lopez Closed");
  await wait("#insights tr", "Clearly worse");
  const row = (name) => get("#insights .stats.cards tr").filter({ hasText: name }).first();
  assert.match(await row("Ruy Lopez Closed").innerText(), /\+3\d\s*Clearly better/);
  assert.match(await row("Queens Gambit Declined").innerText(), /−3\d\s*Clearly worse/);
  assert.match(await row("Queens Gambit Declined").innerText(), /Scores 3\d points below what the ratings suggest/);
  await row("Queens Gambit Declined").scrollIntoViewIfNeeded();
  await shot("openings");

  // Leads: counted, explained, and opened on the board before the slip.
  await tap(".insights-links button:has-text('Leads')");
  await wait("#leads", "From 36 fully analyzed games. 4 more wait for analysis");
  const lead = (name) => get("#leads tr").filter({ hasText: name }).first().innerText();
  assert.match(await lead("Clearly ahead"), /\n?26/);
  await wait("#leads .focus", "9 leads did not become wins");
  await shot("leads");
  await tap("#leads [data-course=saved] > summary");
  await wait("#leads [data-course=saved]", "you were at −6.0 · Win");
  await tap("#leads [data-course=lost] > summary");
  await wait("#leads [data-course=lost]", "Move 9 · you had +3.2 · lost 470 cp · Loss");
  assert.equal(await get("#leads [data-course=lost] .structure-example").count(), 4);
  await tap("#leads [data-course=lost] .show-all");
  assert.equal(await get("#leads [data-course=lost] .structure-example").count(), 9);
  await tap("#leads [data-course=lost] .structure-example-actions button");
  await get("#game-bar").waitFor();
  await wait("#back-games", "← Insights");
  assert.equal(await page.evaluate(() => document.querySelector("#moves .current, #moves [aria-current]")?.textContent.includes("O-O")), true, "the board before 9. h3");
  await page.evaluate(() => history.back());
  await get("#leads [data-course=lost][open]").waitFor();
  await settled();

  // King safety, with the same examples to practice from.
  await tap(".insights-links button:has-text('King')");
  await wait("#king-safety", "From 40 games of at least ten moves. When you castle, it is typically on move 5.");
  await wait("#king-safety tr", "Castled kingside");
  await wait("#king-safety tr", "Castled later or never");
  await wait("#king-safety tr", "Pawn moves in front of your castled king");
  await shot("king");
  await tap("#king-safety [data-course=shield] > summary");
  await tap("#king-safety [data-course=shield] .structure-example-actions button:last-child");
  await get("#practice-setup").waitFor();
  await page.evaluate(() => history.back());
  await get("#king-safety").waitFor();
  await settled();

  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `insights ${width} scrolls sideways`);
      for (const id of ["leads", "king-safety"]) {
        await get(`#${id}`).evaluate((n) => n.scrollIntoView());
        await shot(`${id}-${colorScheme}-${width}`);
      }
    }
  }
  assert.deepEqual(errors, []);
  console.log("Openings for the ratings, leads, comebacks and king safety passed.");
} catch (error) {
  console.error(errors);
  await page?.screenshot({ path: "node_modules/course-failed.png" }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await server?.close();
}

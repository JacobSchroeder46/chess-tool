// Timed sessions, catching up, surprises, written plans and progress in later games, with synthetic data. Use --live for the site.
import { openMenu } from "./menu.mjs";
import assert from "node:assert/strict";
import { INITIAL_FEN } from "chessops/fen";
import { chromium, webkit } from "playwright-core";
import { preview } from "vite";

const live = process.argv.includes("--live");
const server = live ? null : await preview({ preview: { host: "127.0.0.1", port: 45200 } });
const day = 86_400_000, now = Date.now(), practiced = Date.UTC(2026, 2, 11);
// Before the practice the saved 2. Nf3 was rare, afterwards it was the rule.
const games = Array.from({ length: 20 }, (_, i) => (i < 10 ? (i ? "e4 c5 a3 d6" : "e4 c5 Nf3 d6") : i < 19 ? "e4 c5 Nf3 d6" : "e4 a5 d4 d6"));
const pgns = games.map((moves, i) => ['[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', `[Black "Rival${i}"]`, '[Result "1-0"]',
  `[UTCDate "2026.03.${String(1 + i).padStart(2, "0")}"]`, '[UTCTime "13:16:25"]', '[TimeControl "180"]', `[Link "https://www.chess.com/game/live/980${10 + i}"]`, "",
  moves.split(" ").map((san, ply) => (ply % 2 ? san : `${1 + ply / 2}. ${san}`)).join(" ") + " 1-0"].join("\n"));
const saved = (path, uci, at, plan = "") => ({ root: INITIAL_FEN, path, updated: at ?? practiced, choices: [{ uci, plan }], attempts: at ? [{ at, answer: uci, hit: true }] : [] });
const first = ["a2a3", "a2a4", "b2b3", "b2b4", "c2c3", "c2c4", "d2d3", "d2d4", "e2e3", "f2f3", "f2f4", "g2g3", "g2g4", "h2h3", "h2h4", "b1a3"];
const repertoire = [saved("", "e2e4", practiced), saved("e2e4 c7c5", "g1f3", practiced), ...first.map((move) => saved(move, "g8f6", now - 12 * day))];
const backup = { format: "chess-archive-user-data", version: 1, games: [], saved_filters: [], puzzle_attempts: [], analyses: [], repertoire };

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
  const wait = (s, hasText, timeout) => get(s).filter({ hasText }).first().waitFor({ timeout });
  const act = (text) => get("#recall-actions button").filter({ hasText: text }).first().tap();
  const play = async (dialog, san) => { await get(`#${dialog}-form input`).fill(san); await tap(`#${dialog}-form button.primary`); };
  const shot = async (name) => { if (process.env.STUDY_SCREENSHOTS && !live) await page.screenshot({ path: `node_modules/sessions-${name}.png` }); };
  const fits = async (at) => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth
    && [...document.querySelectorAll("dialog[open]")].every((d) => d.scrollWidth <= d.clientWidth)), `${at} scrolls sideways`);

  await page.goto(live ? "https://chess-tool.jl04schroeder.workers.dev/" : server.resolvedUrls.local[0]);
  await page.fill("#new-form input", "Tester");
  await tap("#new-form button");
  await tap("#show-import");
  await page.setInputFiles("#pgn-form input[type=file]", { name: "g.pgn", mimeType: "text/plain", buffer: Buffer.from(pgns.join("\n\n")) });
  await tap("#pgn-form button");
  await wait("#count", "20 games");
  await tap("#show-backup");
  await page.setInputFiles("#backup-form input[type=file]", { name: "b.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)) });
  await tap("#backup-form button:not([type=button])");
  await page.waitForTimeout(500);
  await page.reload();

  // A backlog after a break is explained and taken in parts.
  await tap("#tab-review");
  await wait("#daily-catchup", "Welcome back after 12 days. 18 reviews are waiting");
  await wait("#daily-mix", "10 opening recalls");
  await shot("catchup");
  await get("#daily-goal").selectOption("5m");
  await wait("#daily-count", "0 of 5 minutes today");
  await wait("#daily-mix", "Likely to fit");
  await page.reload();
  await tap("#tab-review");
  await wait("#daily-count", "0 of 5 minutes today");
  assert.equal(await get("#daily-goal").inputValue(), "5m");

  // The answer explains the move. The session ends after the position where the time runs out.
  await tap("#daily-start");
  await wait("#daily-prompt", "Play a prepared move");
  const white = /^White/.test(await get("#daily-prompt").innerText());
  assert(white, "the positions reached in games come first");
  const sicilian = /c5/.test(await get("#daily-prompt").innerText());
  await play("daily", sicilian ? "Nf3" : "e4");
  await wait("#daily-feedback", sicilian ? "Develops the knight." : "Claims space in the center.");
  await wait("#daily-next", "Next");
  await shot("daily");
  await fits("daily");
  await tap("#daily-close");
  // Closing steps back in the browser history. Reloading during that step would be cancelled.
  await page.waitForFunction(() => !history.state?.covers);
  await wait("#daily-count", "1 position");
  const time = await page.evaluate(() => JSON.parse(localStorage.getItem("daily-time:tester")).ms);
  assert(time > 50 && time < 20000, `counted ${time} ms`);
  await page.evaluate(() => localStorage.setItem("daily-time:tester", JSON.stringify({ day: new Date().toDateString(), ms: 299_500 })));
  await page.reload();
  await tap("#tab-review");
  await wait("#daily-count", "4 of 5 minutes today");
  await tap("#daily-start");
  await wait("#daily-prompt", "Play a prepared move");
  await page.waitForTimeout(600);
  await tap("#daily-reveal");
  await wait("#daily-next", "Finish");
  await wait("#daily-tally", "5 of 5 minutes today · 2 positions");
  await tap("#daily-next");
  await wait("#daily-mix", "That’s your 5 minutes for today");
  assert(await get("#daily-start").isHidden());
  await get("#daily-goal").selectOption("15m");
  await wait("#daily-start", "Continue");

  // Both periods, in Train and in the repertoire.
  await tap("#daily-details > summary");
  await wait("#daily-openings tr", "Sicilian Defense");
  await wait("#daily-openings tr", "10% → 100%Better");
  await fits("progress");
  await get("#daily-openings").scrollIntoViewIfNeeded();
  await shot("progress");
  await tap("#tab-openings");
  await tap("#browse-repertoire");
  await wait("#rep-stats", "2 prepared");
  await tap("#rep-progress > summary");
  await wait("#rep-progress-content tr", "Sicilian Defense");

  // A plan written in the drill is kept with the move, and play after it is still saved.
  await wait("#rep-here", "Train here");
  await tap("#rep-here");
  await play("recall", "e4");
  await wait("#recall-status", "Claims space in the center.");
  await tap("#recall-plan > summary");
  await get("#recall-plan textarea").fill("Play d4 next");
  await shot("plan");
  await fits("plan");
  await tap("#recall-plan button");
  await wait("#recall-plan > summary", "Plan saved");
  await tap("#recall-close");
  await wait("#rep-choices", "Play d4 next");

  // Surprises: the reply met in a game first. The answer is checked, and can be kept.
  await tap("#rep-surprise");
  await wait("#recall-status", "Your opponents played d6 here in 10 games");
  await wait("#recall-title", "Surprise 1 of 5");
  await shot("surprise");
  await play("recall", "d4");
  await wait("#recall-count", "1 of 1 good answers", 25000);
  await shot("surprise-answer");
  await fits("surprise");
  await act("Save d4");
  await wait("#recall-actions button", "Saved d4");
  await act("Next surprise");
  await wait("#recall-status", "Your opponents played a5 here in 1 game");
  await play("recall", "g4");
  await wait("#recall-status", /g4 loses|good answer/, 25000);
  await act("Next surprise");
  await wait("#recall-status", "is a known reply");
  await tap("#recall-reveal");
  await wait("#recall-status", "Stockfish plays", 25000);
  await act("Next surprise");
  await wait("#recall-title", "Surprise 4 of 5");
  assert(await get("#recall-board-explore").isVisible() || await get("#explore-board").isVisible());
  await tap("#recall-close");
  await wait("#rep-stats", "3 prepared");
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await fits(`repertoire ${width}`);
    await shot(`repertoire-${width}`);
  }
  assert.deepEqual(errors, []);
  console.log("Timed sessions, catching up, surprises, plans and progress passed.");
} catch (error) {
  console.error(errors);
  await page?.screenshot({ path: "node_modules/sessions-failed.png" }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await server?.close();
}

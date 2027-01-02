// Shared and pasted game links, which games are analyzed, slips of the finger, early
// resignations, reviews that are due, and one board for answering, comparing and exploring.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium, webkit } from "playwright-core";
import { preview } from "vite";

const wk = process.argv.includes("--webkit"), live = process.argv.includes("--live");
const server = live ? null : await preview({ preview: { host: "127.0.0.1", port: wk ? 45206 : 45205 } });
const url = live ? "https://chess-tool.jl04schroeder.workers.dev/" : server.resolvedUrls.local[0];
const browser = wk ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: "block", colorScheme: "dark" });
const page = await context.newPage();
page.setDefaultTimeout(9000);
const problems = [];
page.on("pageerror", (error) => problems.push(error.message));
const get = (selector) => page.locator(selector).first();
const tap = (selector) => get(selector).tap();
const wait = (selector, hasText, timeout) => page.locator(selector).filter({ hasText }).first().waitFor({ timeout });
const shot = async (name) => {
  if (!process.env.STUDY_SCREENSHOTS) return;
  await mkdir("node_modules/.cache/sharing", { recursive: true });
  await page.screenshot({ path: `node_modules/.cache/sharing/${wk ? "webkit-" : ""}${name}.png` });
};
const fits = async (name) => assert(await page.waitForFunction(() => [document.documentElement, ...document.querySelectorAll("dialog[open]")].every((n) => n.scrollWidth <= n.clientWidth + 1), null, { timeout: 1500 }).catch(() => false), `${name} scrolls sideways: ${await page.evaluate(() => [...document.querySelectorAll("dialog[open] *, main *")].filter((n) => n instanceof HTMLElement && n.getBoundingClientRect().right > (n.closest("dialog")?.getBoundingClientRect().right ?? innerWidth) - 12 && !n.closest("#explore-path, .pv-moves, #moves")).map((n) => n.id || n.className || n.tagName).slice(0, 8).join(", "))}`);

const MOVES = "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Nb8 d4 Nbd7".split(" ");
const text = MOVES.map((san, i) => `${i % 2 ? "" : `${1 + i / 2}. `}${san} {[%clk 0:02:${String(59 - i).padStart(2, "0")}]}`).join(" ");
const pgn = (id, day, { result = "0-1", tail = [], lichess = false } = {}) => [`[Event "Live"]`, `[Site "${lichess ? `https://lichess.org/${id}` : "Chess.com"}"]`, '[White "Tester"]', '[Black "Rival"]', `[Result "${result}"]`,
  `[UTCDate "${lichess ? new Date(Date.now() - 600_000).toISOString().slice(0, 10).replaceAll("-", ".") : `2026.03.${day}`}"]`, '[UTCTime "13:16:25"]', '[WhiteElo "1500"]', '[BlackElo "1490"]', '[TimeControl "180+2"]', '[ECO "C84"]', `[Termination "Rival won by resignation"]`,
  ...(lichess ? [] : [`[Link "https://www.chess.com/game/live/${id}"]`]), "", [text, ...tail].join(" ") + ` ${result}`].join("\n");
const pgns = [pgn("880001001", "01"), pgn("880001002", "02"), pgn("880001003", "03"), pgn("880001004", "04", { result: "1-0" })];
// The first game: Bb5 loses, and the best square is right next to it. The second: given up while even.
const scores = (cps, best = {}) => Array.from({ length: MOVES.length + 1 }, (_, i) => [cps(i), null, ...(best[i] ?? [null, null])]);
const analyses = [[pgns[0], scores((i) => (i < 5 ? 20 : -600), { 4: ["f1c4", "Bc4 Nf6"] })], [pgns[1], scores(() => 20)]].map(([game, rows]) => ({
  url: /\[Link "([^"]+)/.exec(game)[1], pgn_sha256: createHash("sha256").update(game).digest("hex"), engine: "fixture", depth: 10, created_at: "2026-03-05T00:00:00Z", capped: 0, scores: rows }));
const backup = { format: "chess-archive-user-data", version: 1, games: [], saved_filters: [], puzzle_attempts: [], analyses };
const wanted = [];
await context.route("https://lichess.org/**", (route) => {
  wanted.push(route.request().url());
  const at = Date.now() - 600_000, other = route.request().url().includes("/zzzz9999");
  route.fulfill({ status: other ? 404 : 200, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: other ? "{}" : JSON.stringify({ id: "abcd1234", rated: true, variant: "standard", speed: "blitz", createdAt: at, lastMoveAt: at, status: "resign", winner: "black",
    players: { white: { user: { name: "Tester", id: "tester" }, rating: 1500 }, black: { user: { name: "Rival", id: "rival" }, rating: 1490 } }, clock: { initial: 180, increment: 2, totalTime: 260 }, pgn: pgn("abcd1234", "20", { lichess: true }) }) });
});
await context.route("https://api.chess.com/**", (route) => route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: route.request().url().endsWith("/archives") ? '{"archives":[]}' : '{"games":[]}' }));

try {
  await page.goto(url);
  await page.fill("#new-form input", "Tester");
  await tap("#new-form button");
  await tap("#show-menu");
  await tap("#show-import");
  await page.locator("#auto-sync").uncheck();
  await page.setInputFiles("#pgn-form input[type=file]", { name: "games.pgn", mimeType: "text/plain", buffer: Buffer.from(pgns.join("\n\n")) });
  await tap("#pgn-form button");
  await wait("#count", "4 games");
  await tap("#show-backup");
  await page.setInputFiles("#backup-form input[type=file]", { name: "b.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)) });
  await tap("#backup-form button:not([type=button])");
  await wait("#backup-result", /\w/);
  await tap("#show-backup");
  await page.waitForFunction(() => !history.state?.covers);
  await page.reload();

  // The list marks what is analyzed, and the panel says what Start would do.
  await wait("#games .analyzed", "Analyzed");
  assert.equal(await page.locator("#games .analyzed:visible").count(), 2);
  await tap("#show-batch");
  await wait("#batch-about", "2 of 4 games analyzed. Start takes the newest 2 of the 2 left.");
  await page.fill("#batch-form [name=max_games]", "1");
  await wait("#batch-about", "Start takes the newest one of the 2 left.");
  await shot("batch");
  await fits("analysis panel");
  await page.selectOption("#batch-form [name=which]", "deeper");
  await page.fill("#batch-form [name=depth]", "8");
  await wait("#batch-about", "None is less deep than 8");
  assert(await get("#batch-form .primary").isDisabled());
  await page.selectOption("#batch-form [name=which]", "new");
  await page.fill("#batch-form [name=max_games]", "20");
  await page.selectOption("#batch-form [name=engines]", "2");
  await tap("#batch-form .primary");
  await wait("#batch-text", "Finished: 2 games analyzed", 45000);
  await page.waitForFunction(() => document.querySelectorAll("#games .analyzed:not([hidden])").length === 4);
  await tap("#show-batch");
  await wait("#batch-about", "4 of 4 games analyzed. Nothing is left to do.");
  await tap("#show-batch");
  await tap("#show-filters");
  await page.selectOption("#filters [name=analyzed]", "no");
  await wait("#count", "0");
  await page.selectOption("#filters [name=analyzed]", "");
  await wait("#count", "4 games");
  await tap("#show-filters");

  // Insights: who resigned too early, and which blunders were slips.
  await tap("#tab-insights");
  await wait("#insights", "Resigned too early?");
  await wait("#insights", /You resigned \d of 3 analyzed games with more than a 25% chance left/);
  const slip = page.locator("#insights .structure-example").filter({ hasText: "Bb5 instead of Bc4" });
  await slip.scrollIntoViewIfNeeded();
  await shot("insights");
  await fits("insights");
  await slip.getByRole("button", { name: "Slip" }).tap();
  await wait("#insights", "1 move marked as a slip stays out of your puzzles");
  await slip.getByRole("button", { name: "Undo" }).tap();
  await slip.getByRole("button", { name: "Open" }).tap();
  await wait("#game-moments", "Did your finger slip?");
  await get("#game-moments .slip-question").scrollIntoViewIfNeeded();
  await shot("moments");

  // One board: the answered one can be moved on and has the lines next to it.
  await tap("#moments-replay");
  await wait("#daily-heading", "Your mistakes");
  await tap("#daily-board-explore");
  await wait("#daily-board-explore", "Back to exercise");
  assert(!await get("#daily-form").isVisible());
  await shot("exploring");
  await page.goBack();
  await get("#daily-form").waitFor();
  assert(await get("#daily-dialog").isVisible() && await get("#daily-board").isVisible());
  const before = await get("#daily-board").boundingBox();
  await page.fill("#daily-form input", "Bb5");
  await tap("#daily-form .primary");
  await wait("#daily-feedback", "You tried Bb5");
  await wait("#branch-lines", "In the game");
  const after = await get("#explore-board").boundingBox();
  assert(Math.abs(before.x - after.x) < 2 && Math.abs(before.y - after.y) < 2 && Math.abs(before.width - after.width) < 2, `the board moves when it is answered: ${JSON.stringify([before, after])}`);
  assert.equal(await page.locator("dialog[open]").count(), 1);
  await tap("#explore-reset");
  await tap("#explore-board [data-square=d2]");
  await tap("#explore-board [data-square=d4]");
  await wait("#explore-path", "d4");
  await get("#explore-lines .pv-row").waitFor();
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await fits(`drill at ${width}`);
    await shot(`drill-${width}`);
  }
  await page.emulateMedia({ colorScheme: "light" });
  await shot("drill-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press("Escape");
  await get("#daily-dialog").waitFor({ state: "hidden" });
  await tap("#game-moments .slip-question button:has-text('Yes')");
  await wait("#game-moments", "Bb5 was a slip");

  // A pasted link opens the game, and gets it first if it isn't here.
  await page.evaluate(() => scrollTo(0, 0));
  await tap("#back-games");
  await tap("#tab-games");
  const paste = async (link) => {
    if (!await get("#import-panel").isVisible()) { if (!await get("#show-import").isVisible()) await tap("#show-menu"); await tap("#show-import"); }
    await page.fill("#link-form input", link);
    await tap("#link-form button");
  };
  await paste("https://www.chess.com/live/game/880001002");
  await get("#game").waitFor();
  assert.equal(wanted.length, 0);
  await tap("#back-games");
  await paste("not a link");
  await wait("#message", "isn’t a link to a game");
  await paste("https://lichess.org/abcd1234/black#12");
  await get("#game").waitFor();
  assert.equal(wanted.length, 1);
  // It is analyzed without asking, and says what the other games have in common with it.
  await wait("#analysis-state", "(saved)", 45000);
  await get("#game-moments").waitFor();
  await tap("#back-games");
  await wait("#count", "5 games");
  assert(await get("#latest").isHidden()); // it has been opened

  // Until then, the newest game has a card with one button.
  await page.evaluate(() => localStorage.removeItem("latest-seen:tester"));
  await page.reload();
  await wait("#latest-title", "New: you lost to Rival");
  await wait("#latest-open", "Review it");
  for (const width of [320, 390]) { await page.setViewportSize({ width, height: 844 }); await fits(`card at ${width}`); }
  await shot("latest");
  await tap("#latest-open");
  await get("#game").waitFor();
  await tap("#back-games");
  await get("#latest").waitFor({ state: "hidden" });

  // What another app shares arrives in the address, and leaves it at once.
  await page.goto(`${url}?shared-title=Chess&shared-text=${encodeURIComponent("Look at this: https://www.chess.com/game/live/880001003")}`);
  await get("#game").waitFor();
  assert.equal(new URL(page.url()).search, "");
  await shot("shared");
  await page.goto(`${url}?shared-text=${encodeURIComponent("https://lichess.org/zzzz9999")}`);
  await wait("body", "Lichess has no game with this link");

  // The shortcuts on the icon.
  await page.goto(`${url}?open=latest`);
  await get("#game").waitFor();
  await wait("#bottom-player", "Tester");
  await page.goto(`${url}?open=train`);
  await get("#daily-title").waitFor();

  // Reviews that are due show on the Train tab, but not those of a slip.
  await tap("#show-menu");
  await tap("#show-backup");
  const attempt = { position: "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq -", result: "failed", attempted_at: Date.UTC(2026, 2, 6) / 1000, time_taken_ms: 900 };
  await page.setInputFiles("#backup-form input[type=file]", { name: "b.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ ...backup, analyses: [], puzzle_attempts: [attempt] })) });
  await tap("#backup-form button:not([type=button])");
  await wait("#backup-result", /\w/);
  await page.reload();
  await page.waitForTimeout(2200);
  assert(await get("#train-due").isHidden());
  await tap("#games tr:last-child .game-opening");
  await tap("#game-moments .slip-question button:has-text('Undo')");
  await wait("#game-moments", "Did your finger slip?");
  await page.reload();
  await wait("#train-due", "1");
  await shot("due");
  assert.deepEqual(problems, []);
  console.log("Sharing checks passed");
} catch (error) {
  await page.screenshot({ path: "node_modules/.cache/sharing-failure.png" }).catch(() => {});
  console.error(await page.locator("#message, #batch-text, #batch-about").allTextContents().catch(() => ""), problems);
  throw error;
} finally {
  await browser.close();
  await server?.close();
}

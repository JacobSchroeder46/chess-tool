// Moments of a game, where losses start, moves against the ratings, analyzing new games, the
// backup reminder and opening the site offline. Chess.com is mocked. Use --live for the site.
import { openMenu } from "./menu.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium, webkit } from "playwright-core";
import { preview } from "vite";

const live = process.argv.includes("--live"), safari = process.argv.includes("--webkit");
const server = live ? null : await preview({ preview: { host: "127.0.0.1", port: 45202 } });
const LINES = ["e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Nb8 d4 Nbd7 Nbd2 Bb7", "d4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O"];
const BEST = { 6: ["b5c6", "Bxc6 dxc6"], 16: ["d2d4", "d4 Bg4"] };
const record = (i) => {
  const url = "https://www.chess.com/game/live/980" + (100 + i), time = Date.UTC(2026, 3, 1 + i % 28, 12) / 1000, lost = i % 3 === 0, sans = LINES[i % 2].split(" ");
  const player = (username, result, rating) => ({ username, result, rating });
  return { url, rules: "chess", time_class: "blitz", time_control: "180", end_time: time, rated: true, uuid: "m" + i,
    white: player("Tester", lost ? "resigned" : "win", 1500), black: player("Rival" + i, lost ? "win" : "resigned", i % 2 ? 1300 : 1700),
    pgn: ['[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', `[Black "Rival${i}"]`, `[Result "${lost ? "0-1" : "1-0"}"]`, `[UTCDate "2026.04.${String(1 + i % 28).padStart(2, "0")}"]`,
      '[UTCTime "12:00:00"]', '[TimeControl "180"]', '[WhiteElo "1500"]', `[BlackElo "${i % 2 ? 1300 : 1700}"]`, `[ECO "${i % 2 ? "D55" : "C84"}"]`, '[ECOUrl "https://www.chess.com/openings/Some-Opening"]', `[Link "${url}"]`, "",
      sans.map((san, ply) => (ply % 2 ? san : `${1 + ply / 2}. ${san}`)).join(" ") + (lost ? " 0-1" : " 1-0")].join("\n") };
};
// The Spanish games are analyzed: 4. Ba4 loses a little, and 9. h3 loses the lost ones.
const analyses = Array.from({ length: 24 }, (_, i) => i).filter((i) => i % 2 === 0).map((i) => {
  const { url, pgn } = record(i), score = (ply) => (ply === 7 ? -110 : ply >= 17 && i % 3 === 0 ? -500 : 30);
  return { url, pgn_sha256: createHash("sha256").update(pgn).digest("hex"), engine: "fixture", depth: 10, created_at: new Date().toISOString(), capped: 0,
    scores: Array.from({ length: 23 }, (_, ply) => [score(ply), null, ...(BEST[ply] ?? ["a2a3", "a3"])]) };
});
const backup = { format: "chess-archive-user-data", version: 1, games: [], saved_filters: [], puzzle_attempts: [], repertoire: [], analyses };

let browser, page, count = 24, offline = false, open = Boolean(server);
const errors = [];
try {
  browser = safari ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: "dark", acceptDownloads: true,
    serviceWorkers: "block" }); // WebKit would no longer ask the mock. They have their own part below.
  const headers = { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" };
  await context.route("https://api.chess.com/**", (route) => (route.fulfill({ headers,
    json: route.request().url().endsWith("/archives") ? { archives: ["https://api.chess.com/pub/player/tester/games/2026/04"] } : { games: Array.from({ length: count }, (_, i) => record(i)) } })));
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !offline) errors.push(m.text()); });
  const get = (s) => page.locator(s);
  const tap = async (s) => { await openMenu(page, s); await get(s).first().tap(); };
  const wait = (s, hasText) => get(s).filter({ hasText }).first().waitFor();
  const fits = async (at) => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${at} scrolls sideways`);
  const shot = async (name) => { if (process.env.STUDY_SCREENSHOTS && !live) await page.screenshot({ path: `node_modules/moments-${name}.png` }); };
  const settled = () => page.waitForFunction(() => !history.state?.covers);
  const store = (values) => page.evaluate((values) => { for (const [name, value] of Object.entries(values)) localStorage.setItem(name, value); }, values);
  const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString();

  await page.goto(live ? "https://chess-tool.jl04schroeder.workers.dev/" : server.resolvedUrls.local[0]);
  await page.fill("#new-form input", "Tester");
  await tap("#new-form button");
  await tap("#start-chesscom");
  await wait("#count", "24 games");
  await wait("#sync-analyze", "Analyze the newest 20");
  await shot("new-games");
  await fits("new games");
  assert(!await get("#backup-reminder").isVisible(), "no reminder on the first day");
  await tap("#show-backup");
  await page.setInputFiles("#backup-form input[type=file]", { name: "b.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)) });
  await tap("#backup-form button:not([type=button])");
  await wait("#backup-result", "12 analyses");
  await tap("#show-backup");

  // A lost game: what mattered, the board before it, and another try without a score.
  await page.reload();
  await tap("#games tr:has-text('Rival18') .game-opening");
  await wait("#game-moments h2", "2 moments to learn from");
  await wait("#game-moments", "9 of your 11 moves were fine.");
  await wait(".moment-list button", "From even to worse");
  await wait(".moment-list button:has-text('9. h3')", "The game turned here");
  // What only the other games can tell: a mistake, or a way of losing, that keeps coming back.
  await wait("#game-moments .habit", /Also went wrong in \d+ other games?|like \d+ of your \d+ other latest/);
  await get("#game-moments").scrollIntoViewIfNeeded();
  await shot("game");
  await fits("moments");
  await tap(".moment-list button:has-text('9. h3')");
  assert.equal(await get("#moves .current").getAttribute("data-ply"), "16");
  await tap("#moments-replay");
  await wait("#daily-heading", "Your mistakes · 1 of 2");
  await get("#daily-board-explore").waitFor();
  await page.fill("#daily-form input", "Ba4");
  await tap("#daily-form .primary");
  await wait("#daily-feedback", "You tried Ba4");
  await wait("#daily-feedback", "Stockfish prefers Bxc6");
  await tap("#daily-next");
  await wait("#daily-heading", "Your mistakes · 2 of 2");
  await page.fill("#daily-form input", "d4");
  await tap("#daily-form .primary");
  await wait("#daily-feedback", "Correct · d4");
  await wait("#daily-tally", "1 of 2 correct in this replay · Unscored");
  await shot("replay");
  await tap("#daily-next");
  await get("#daily-dialog").waitFor({ state: "hidden" });
  await wait("#game-moments h2", "2 moments to learn from");
  await tap("#game-older"); // one that is not analyzed
  await wait("#analyse", "Analyze game");
  assert(!await get("#game-moments").isVisible());
  await tap("#back-games");
  await settled();

  // Insights opens with where losses start.
  await tap("#tab-insights");
  await wait("#losses", "From 4 analyzed lost games, 4 more wait for analysis. In 4 of them, a single move gave it away.");
  const group = ".loss-group:has(.structure-example)";
  await get("#losses").scrollIntoViewIfNeeded();
  await tap(`${group} > summary`);
  await wait(`${group} .structure-example`, "Move 9 · winning chances 53%\u00a0→\u00a014%");
  await shot("losses");
  await tap(`${group} .bar .primary`);
  await wait("#daily-heading", "Where it was lost · 1 of 4");
  await page.evaluate(() => history.back());
  await get("#daily-dialog").waitFor({ state: "hidden" });
  await settled();
  await tap(`${group} .structure-example button`);
  await wait("#back-games", "← Insights");
  assert.equal(await get("#moves .current").getAttribute("data-ply"), "16");
  await page.evaluate(() => history.back());
  await get("#losses").waitFor();
  await settled();

  // The moves in Openings say whether a score is good for these opponents.
  await tap("#tab-openings");
  await tap("#browse-games");
  await wait("#tree-moves tr", "vs 1700");
  assert.match(await get("#tree-moves tbody tr").filter({ hasText: "e4" }).first().innerText(), /\+\d+/);
  assert.match(await get("#tree-moves tbody tr").filter({ hasText: "d4" }).first().innerText(), /−\d+/);
  await get("#tree-moves").scrollIntoViewIfNeeded();
  await shot("tree");
  await fits("move table");

  // A week without a copy: one reminder, which can wait or be followed.
  await store({ "backup-since-tester": daysAgo(8) });
  await page.reload();
  await wait("#backup-reminder", "Your progress is kept in this browser only.");
  await shot("reminder");
  await fits("reminder");
  await tap("#reminder-later");
  await page.reload();
  await get("#games tr[data-id]").first().waitFor();
  await page.waitForTimeout(300);
  assert(!await get("#backup-reminder").isVisible(), "put off");
  await store({ "backup-later-tester": daysAgo(15) });
  await page.reload();
  const [download] = await Promise.all([page.waitForEvent("download"), tap("#reminder-save")]);
  assert.match(download.suggestedFilename(), /^Tester_full_backup_.*\.json$/);
  await get("#backup-reminder").waitFor({ state: "hidden" });
  await tap("#show-backup");

  // New games arrive on a later visit, and one tap starts their analysis.
  count = 26;
  await store({ "auto-sync-at:tester": String(Date.now() - 4 * 60_000) });
  await page.reload();
  await wait("#sync-state", "2 new games");
  await wait("#sync-analyze", "Analyze all 2");
  await tap("#sync-analyze");
  await wait("#batch-text", "of 2 at depth 14");
  assert(!await get("#sync-analyze").isVisible());
  await tap("#batch-cancel");
  await wait("#batch-text", "Cancelled");

  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await tap("#tab-insights");
      await get("#losses .loss-group").first().waitFor();
      await fits(`losses ${width}`);
      await get("#losses").evaluate((node) => node.scrollIntoView());
      await shot(`losses-${colorScheme}-${width}`);
      await tap("#tab-games");
      if (await get("#back-games").isVisible()) { await tap("#back-games"); await settled(); }
      await tap("#games tr:has-text('Rival18') .game-opening");
      await get("#moments-replay").waitFor();
      await get("#moments-replay").scrollIntoViewIfNeeded();
      await fits(`moments ${width}`);
      await shot(`game-${colorScheme}-${width}`);
      if (width < 1100) { await tap("#back-games"); await settled(); }
    }
  }
  await context.close();

  // Without a connection the site opens, and the board, the book and the engine work.
  const visit = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: "dark" });
  page = await visit.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !offline) errors.push(m.text()); });
  await page.goto(live ? "https://chess-tool.jl04schroeder.workers.dev/" : server.resolvedUrls.local[0]);
  const manifest = await page.evaluate(async () => (await fetch(document.querySelector("link[rel=manifest]").href)).json());
  for (const { src } of manifest.icons) assert.equal(await page.evaluate(async (src) => (await fetch(src)).status, src), 200, src);
  await page.fill("#new-form input", "Tester");
  await tap("#new-form button");
  await tap("#show-import");
  await page.setInputFiles("#pgn-form input[type=file]", { name: "g.pgn", mimeType: "text/plain", buffer: Buffer.from([0, 1, 2].map((i) => record(i).pgn).join("\n\n")) });
  await tap("#pgn-form button");
  await wait("#count", "3 games");
  await tap("#show-shortcuts");
  await get("#offline-state").filter({ hasText: "Ready to use without a connection" }).waitFor({ timeout: 40_000 });
  await get("#offline-state").scrollIntoViewIfNeeded();
  await shot("help");
  await page.evaluate(() => document.getElementById("shortcuts").close());
  await settled();
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  // Nothing answers any more. Playwright can't cut WebKit off from a site that stays up.
  if (server || !safari) {
    offline = true;
    if (server) { await server.close(); open = false; } else await visit.setOffline(true);
    await page.reload();
    await wait("#count", "3 games");
    await tap("#games tr:has-text('Rival0') .game-opening");
    await wait("#live-score", /depth \d/);
    await tap("#back-games");
    await settled();
    await tap("#tab-openings");
    await tap("#browse-book");
    await wait("#tree-book", "e4");
    await shot("offline");
  }
  assert.deepEqual(errors, []);
  console.log("Moments, losses, ratings by move, new games, the reminder and offline use passed.");
} catch (error) {
  console.error(errors);
  await page?.screenshot({ path: "node_modules/moments-failed.png" }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  if (open) await server.close();
}

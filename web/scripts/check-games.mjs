// First visit, main menu, Games and opening repairs on a phone, with synthetic games. Use --live for the site.
import { openMenu } from "./menu.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium, webkit } from "playwright-core";
import { preview } from "vite";

const live = process.argv.includes("--live");
const server = live ? null : await preview({ preview: { host: "127.0.0.1", port: 45195 } });
const SLIP = 4, lines = ["e4 e5 Nf3 Nc6 h3 Nf6 Nc3 Bc5", "e4 e5 Nf3 Nc6 a3 Nf6 Nc3 Bc5", "d4 d5 c4 e6 Nc3 Nf6 Bg5 Be7"], analyses = [];
const pgns = Array.from({ length: 60 }, (_, i) => {
  const url = "https://www.chess.com/game/live/980" + (100 + i), sans = lines[i % 3].split(" "), white = i % 4 !== 3;
  const pgn = ['[Event "Live Chess"]', '[Site "Chess.com"]', `[White "${white ? "Tester" : "RatherLongRivalName" + i}"]`, `[Black "${white ? "RatherLongRivalName" + i : "Tester"}"]`,
    `[Result "${i % 5 ? "1-0" : "0-1"}"]`, `[UTCDate "2026.0${1 + Math.floor(i / 28)}.${String(1 + i % 28).padStart(2, "0")}"]`, '[UTCTime "13:16:25"]',
    '[WhiteElo "1512"]', '[BlackElo "1498"]', '[TimeControl "180+2"]', '[ECO "C44"]', '[ECOUrl "https://www.chess.com/openings/Kings-Knight-Opening-With-A-Very-Long-Name"]', `[Link "${url}"]`, "",
    sans.map((san, ply) => (ply % 2 ? san : `${1 + ply / 2}. ${san}`)).join(" ") + (i % 5 ? " 1-0" : " 0-1")].join("\n");
  if (i < 30) analyses.push({ url, pgn_sha256: createHash("sha256").update(pgn).digest("hex"), engine: "fixture", depth: 30, created_at: new Date().toISOString(), capped: 0,
    scores: Array.from({ length: sans.length + 1 }, (_, ply) => [i % 3 < 2 && ply > SLIP ? -180 : 20, null, ply === SLIP && i % 3 < 2 ? "f1b5" : null, ply === SLIP && i % 3 < 2 ? "Bb5" : null]) });
  return pgn;
});
const backup = { format: "chess-archive-user-data", version: 1, games: [], saved_filters: [], puzzle_attempts: [], analyses };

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
  const shot = async (name) => { if (process.env.STUDY_SCREENSHOTS && !live) await page.screenshot({ path: `node_modules/games-${name}.png` }); };
  const fits = async (at) => assert.deepEqual(await page.evaluate(() => (document.documentElement.scrollWidth <= innerWidth ? []
    : [...document.querySelectorAll("body *")].filter((n) => n.offsetParent && n.getBoundingClientRect().right > innerWidth + 1).slice(0, 4).map((n) => n.id || n.className || n.tagName))), [], `${at} scrolls sideways`);
  const inView = async (s) => { const box = await get(s).first().boundingBox(); return box && box.y >= 0 && box.y + box.height <= (await get("[role=tablist]").boundingBox()).y; };
  const views = ["games", "openings", "puzzles", "review", "insights", "trends"];

  await page.goto(live ? "https://chess-tool.jl04schroeder.workers.dev/" : server.resolvedUrls.local[0]);
  // A first visit shows one thing to do, then where the games can come from.
  await wait("#welcome", "Learn from your own chess games");
  assert(await get("#main").isHidden());
  await fits("welcome");
  await page.fill("#new-form input", "Tester");
  await tap("#new-form button");
  for (const view of ["puzzles", "insights", "trends", "games"]) { await tap("#tab-" + view); await get("#start-card").waitFor(); }
  await tap("#tab-openings");
  assert(await get("#start-card").isHidden(), "Openings works without games");
  await get("#tree-board").waitFor();
  await tap("#tab-games");
  await shot("start");
  await tap("#show-shortcuts");
  await wait("#shortcuts", "Explore opens a free board");
  await tap("#shortcuts form button");
  await tap("#start-restore");
  await get("#backup-form").waitFor();
  await tap("#show-backup");
  await tap("#start-pgn");
  await page.setInputFiles("#pgn-form input[type=file]", { name: "g.pgn", mimeType: "text/plain", buffer: Buffer.from(pgns.join("\n\n")) });
  await tap("#pgn-form button");
  await wait("#count", "60 games");
  assert(await get("#start-card").isHidden());
  await tap("#show-backup");
  await page.setInputFiles("#backup-form input[type=file]", { name: "b.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)) });
  await tap("#restore-backup");
  await tap("#tab-puzzles");
  await wait("#coverage-text", "30 of 60");
  await page.reload();
  await get("#games tr[data-id]").first().waitFor();

  // Short rows that show the whole game, and the board on screen after one tap.
  const heights = await get("#games tr").evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().height));
  assert(Math.max(...heights) < 90, `rows are ${Math.max(...heights)} high`);
  assert(await get("#games tr").first().evaluate((row) => { const r = row.getBoundingClientRect();
    return [0.3, 0.5, 0.7, 0.85].every((y) => !document.elementFromPoint(r.left + r.width / 2, r.top + r.height * y).closest("a")); }), "the middle of a row opens the other site");
  await shot("list");
  const chosen = get("#games tr").nth(20), name = (await chosen.locator(".open").innerText()).match(/RatherLong\w+/)[0];
  await chosen.locator(".game-opening").tap();
  await get("#game-bar").waitFor();
  for (const part of ["#back-games", "#board", "#next", "#board-explore"]) assert(await inView(part), `${part} is off screen after opening a game`);
  assert(await get("#games-view").isHidden());
  assert.match(await get("#analyse").innerText(), /^Analyze game$/);
  await shot("game");
  await tap("#next");
  await tap("#board-explore");
  await wait("#explore", "Reset");
  await page.keyboard.press("Escape");
  await get("#explore").waitFor({ state: "hidden" });
  await tap("#game-older");
  await page.waitForFunction((old) => !document.querySelector("#top-player .name").textContent.includes(old) && !document.querySelector("#bottom-player .name").textContent.includes(old), name);
  assert(await inView("#board"));
  await tap("#game-newer");
  await page.waitForFunction((old) => document.querySelector("#game").textContent.includes(old), name);
  await tap("#back-games");
  await get("#games tr.selected").waitFor();
  assert(await inView("#games tr.selected"), "the list forgot its place");
  // The Games tab leads back as well, and notes are not lost without asking.
  await tap("#games tr.selected .game-opening");
  await tap("#game-notes > summary");
  await get("#annotations textarea").fill("Unsaved");
  page.once("dialog", (d) => d.dismiss());
  await tap("#tab-games");
  assert(await get("#game-bar").isVisible());
  page.once("dialog", (d) => d.accept());
  await tap("#tab-games");
  await get("#games-view").waitFor();

  // A recurring opening mistake comes back in training with its moves, and leads to the builder.
  await tap("#tab-review");
  await wait("#daily-mix", "opening repair");
  await tap("#daily-start");
  await wait("#daily-heading", "Opening repair");
  await wait("#daily-prompt", /After 1\. ?e4 e5 2\. ?Nf3 Nc6[\s\S]*first costly move came here in \d+ of \d+ games/);
  assert(!/h3|a3|Bb5/.test(await get("#daily-prompt").innerText()), "the prompt gives the move away");
  await shot("repair");
  await get("#daily-form input").fill("Bb5");
  await tap("#daily-form button.primary");
  await wait("#daily-feedback", "Correct");
  await tap("#daily-prepare");
  // The move is saved with the way to it, without leaving the exercise.
  await wait("#plan-preview", "Bb5");
  await tap("#plan-single");
  await wait("#explore-plan-result", "Saved 1 White move");
  assert(await get("#daily-dialog").isVisible());
  await tap("#daily-close");

  // One size of button, one menu, and no sideways scrolling in any view or theme.
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    for (const width of [320, 390, 800, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      const size = width <= 600 ? 40 : 38;
      for (const view of views) {
        await tap("#tab-" + view);
        await page.waitForTimeout(150);
        await fits(`${view} ${width}`);
        const odd = await get(".primary, #library-bar button, header button, .controls button, .bar > button, .bar > select").evaluateAll((nodes, size) => nodes.filter((n) => n.offsetParent && !n.matches("#pv-settings, #pv-wrap, .open"))
          .map((n) => [n.id || n.textContent, Math.round(n.getBoundingClientRect().height)]).filter(([, h]) => h !== size), size);
        assert.deepEqual(odd, [], `${view} ${width}`);
        const tabs = await get("[role=tab]").evaluateAll((nodes) => nodes.map((n) => [n.getBoundingClientRect().top, n.scrollWidth <= n.clientWidth]));
        assert(tabs.every(([top, fit]) => fit && top === tabs[0][0]), `the main menu is cut off at ${width}`);
        for (const row of ["header > button, #profile", "#library-bar > button, #view-title"]) {
          const mids = await get(row).evaluateAll((nodes) => nodes.filter((n) => n.offsetParent).map((n) => n.getBoundingClientRect()).map((r) => r.top + r.height / 2));
          assert(Math.max(...mids) - Math.min(...mids) < 12, `${view}: ${row} wraps at ${width}`);
        }
        if (width <= 600) assert.equal(Math.round(await get("[role=tablist]").evaluate((n) => innerHeight - n.getBoundingClientRect().bottom)), 0);
      }
      await tap("#tab-games");
      await shot(`${colorScheme}-${width}`);
    }
  }
  assert.deepEqual(errors, []);
  console.log("First visit, Games, main menu, button sizes and opening repairs passed.");
} catch (error) {
  console.error(errors);
  await page?.screenshot({ path: "node_modules/games-failed.png" }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await server?.close();
}

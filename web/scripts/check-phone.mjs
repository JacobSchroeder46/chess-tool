// The back gesture, tables as cards and automatic syncing on a phone. Chess.com is mocked. Use --live for the site.
import { openMenu } from "./menu.mjs";
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright-core";
import { preview } from "vite";

const live = process.argv.includes("--live");
const server = live ? null : await preview({ preview: { host: "127.0.0.1", port: 45199 } });
const lines = ["e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7", "d4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O"];
const record = (i) => {
  const url = "https://www.chess.com/game/live/970" + (100 + i), time = Date.UTC(2026, 2, 1 + i % 28, 12) / 1000, sans = lines[i % 2].split(" ");
  const player = (username, result, rating) => ({ username, result, rating });
  return { url, rules: "chess", time_class: "blitz", time_control: "180", end_time: time, rated: true, uuid: "u" + i,
    white: player("Tester", i % 3 ? "win" : "resigned", 1500), black: player("Rival" + i, i % 3 ? "resigned" : "win", 1490),
    pgn: ['[Event "Live Chess"]', '[Site "Chess.com"]', '[White "Tester"]', `[Black "Rival${i}"]`, `[Result "${i % 3 ? "1-0" : "0-1"}"]`, `[UTCDate "2026.03.${String(1 + i % 28).padStart(2, "0")}"]`,
      '[UTCTime "12:00:00"]', '[TimeControl "180"]', `[ECO "${i % 2 ? "D55" : "C84"}"]`, '[ECOUrl "https://www.chess.com/openings/Some-Opening-With-A-Long-Name"]', `[Link "${url}"]`, "",
      sans.map((san, ply) => (ply % 2 ? san : `${1 + ply / 2}. ${san}`)).join(" ") + (i % 3 ? " 1-0" : " 0-1")].join("\n") };
};

let browser, page, asked = 0, count = 24, broken = false;
const errors = [];
try {
  browser = process.argv.includes("--webkit") ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: "dark", serviceWorkers: "block" }); // or WebKit would not ask the mock
  await context.route("https://api.chess.com/**", (route) => {
    asked++;
    if (broken) return route.fulfill({ status: 404, body: "{}", headers: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" } });
    const body = route.request().url().endsWith("/archives") ? { archives: ["https://api.chess.com/pub/player/tester/games/2026/03"] } : { games: Array.from({ length: count }, (_, i) => record(i)) };
    return route.fulfill({ json: body, headers: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" } });
  });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !broken) errors.push(m.text()); });
  const get = (s) => page.locator(s);
  const tap = async (s) => { await openMenu(page, s); await get(s).first().tap(); };
  const wait = (s, hasText) => get(s).filter({ hasText }).first().waitFor();
  const back = () => page.evaluate(() => history.back());
  const covers = (n) => page.waitForFunction((n) => (history.state?.covers ?? 0) === n, n);
  const fits = async (at) => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${at} scrolls sideways`);
  const shot = async (name) => { if (process.env.STUDY_SCREENSHOTS && !live) await page.screenshot({ path: `node_modules/phone-${name}.png` }); };
  const site = live ? "https://chess-tool.jl04schroeder.workers.dev/" : server.resolvedUrls.local[0];

  await page.goto(site);
  await page.fill("#new-form input", "Tester");
  await tap("#new-form button");
  await get("#start-card").waitFor();
  await page.waitForTimeout(300);
  assert.equal(asked, 0, "a profile that never used Chess.com should not ask it");
  await tap("#start-chesscom");
  await wait("#count", "24 games");

  // New games arrive by themselves on a later visit, at most every three minutes, and quietly.
  count = 26;
  const before = asked;
  await page.reload();
  await get("#games tr[data-id]").first().waitFor();
  const later = () => page.evaluate(() => localStorage.setItem("auto-sync-at:tester", String(Date.now() - 4 * 60_000)));
  await wait("#count", "26 games");
  await wait("#sync-state", "2 new games");
  assert(await get("#sync-panel").isHidden());
  assert(asked > before);
  const settled = asked;
  await page.reload();
  await wait("#count", "26 games");
  await page.waitForTimeout(400);
  assert.equal(asked, settled, "it asked again within three minutes");
  broken = true;
  await later();
  await page.reload();
  await wait("#sync-state", "Couldn’t check for new games");
  assert(await get("#message").isHidden());
  broken = false;
  await tap("#show-import");
  await tap("#auto-sync");
  await later();
  const off = asked;
  await page.reload();
  await wait("#count", "26 games");
  await page.waitForTimeout(400);
  assert.equal(asked, off, "it asked although it is turned off");

  // Back leads from a game to its place in the list, one step at a time.
  await get("#games tr").nth(15).locator(".game-opening").tap();
  await get("#game-bar").waitFor();
  await covers(1);
  await tap("#board-explore");
  await get("#explore").waitFor();
  await covers(2);
  await back();
  await get("#explore").waitFor({ state: "hidden" });
  assert(await get("#game-bar").isVisible());
  await back();
  await get("#games tr.selected").waitFor();
  await covers(0);
  const box = await get("#games tr.selected").boundingBox();
  assert(box.y > 0 && box.y < 780, "the list forgot its place");
  // Closing with a button leaves nothing behind for back to undo.
  await tap("#games tr.selected .game-opening");
  await covers(1);
  await tap("#back-games");
  await covers(0);
  await tap("#show-shortcuts");
  await covers(1);
  await tap("#shortcuts form button");
  await covers(0);
  // Unsaved notes are kept when the player says so.
  await tap("#games tr.selected .game-opening");
  await tap("#game-notes > summary");
  await get("#annotations textarea").fill("Unsaved");
  const stay = page.waitForEvent("dialog").then((d) => d.dismiss());
  await back();
  await stay;
  await covers(1);
  assert(await get("#game-bar").isVisible());
  page.once("dialog", (d) => d.accept());
  await back();
  await get("#games-view").waitFor();
  await covers(0);
  // A reload in a game starts at the list, without a dead step.
  await tap("#games tr .game-opening");
  await covers(1);
  await page.reload();
  await get("#games tr[data-id]").first().waitFor();
  await covers(0);

  // A game opened from a report leads back to that report.
  await tap("#tab-trends");
  await get("#trends .heatmap-cell:enabled").first().tap();
  await get(".heatmap-games button").first().tap();
  await get("#game-bar").waitFor();
  await wait("#back-games", "← Trends");
  await back();
  await get("#trends").waitFor();
  await covers(0);
  assert(await get(".heatmap-games button").first().isVisible(), "the report was not left as it was");

  // Wide tables are cards with their labels.
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      for (const view of ["insights", "trends", "openings"]) {
        await tap("#tab-" + view);
        if (view === "openings") await tap("#browse-games");
        await page.waitForFunction(() => {
          const panel = [...document.querySelectorAll("main [role=tabpanel]")].find((n) => n.offsetParent);
          for (const d of panel.querySelectorAll("details:not(#health, #depth, #positions)")) d.open = true;
          return [...panel.querySelectorAll(".stats.cards")].some((t) => t.offsetParent);
        });
        await fits(`${view} ${width}`);
        const wide = await get(".stats.cards").evaluateAll((tables) => tables.filter((t) => t.offsetParent && t.parentElement.scrollWidth > t.parentElement.clientWidth + 1).map((t) => t.textContent.slice(0, 60)));
        assert.deepEqual(wide, [], `${view} ${width}`);
        assert(await get(".stats.cards td:not(:first-child)").evaluateAll((cells) => cells.every((c) => c.dataset.label)), "a value has no label");
        await get(".stats.cards:visible").first().evaluate((n) => n.scrollIntoView());
        await shot(`${view}-${colorScheme}-${width}`);
      }
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await tap("#tab-insights");
  await get("#insights thead th").first().waitFor();
  assert.deepEqual(errors, []);
  console.log("Back gesture, automatic sync and card tables passed.");
} catch (error) {
  console.error(errors, asked);
  await page?.screenshot({ path: "node_modules/phone-failed.png" }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await server?.close();
}

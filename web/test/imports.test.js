import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { parseLine } from "../src/core/imports.js";
import { splitGames } from "../src/core/pgn.js";
import { readChesscomRecord, readLichessGame, readPgnGame } from "../src/core/records.js";
import { chesscomRecord, lichessRecord, ndjson, seconds, setUp } from "./helpers.js";

const BASE = "https://api.chess.com/pub/player/tester/games";

/** Chess.com with these months: {"2026/01": [records]}. */
const chesscom = (months) => (url) => {
  if (url === `${BASE}/archives`) return { archives: Object.keys(months).map((month) => `${BASE}/${month}`) };
  const games = months[url.slice(BASE.length + 1)];
  return games instanceof Function ? games() : games ? { games } : null;
};
const failed = (status) => new Response("{}", { status });

describe("reading games", () => {
  test("a Chess.com record", () => {
    expect(readChesscomRecord(chesscomRecord(1), "2026-01", "tester").game).toEqual({
      source: "chesscom", uuid: "00000001-aaaa-bbbb-cccc-000000000000", url: "https://www.chess.com/game/live/1", month: "2026-01",
      start_time: seconds("2026-01-10T11:59:00Z"), end_time: seconds("2026-01-10T12:00:00Z"), sort_time: seconds("2026-01-10T12:00:00Z"),
      time_class: "blitz", time_control: "180", rules: "chess", white: "Tester", white_rating: 1500, black: "Rival", black_rating: 1600,
      color: "white", result: "win", result_detail: "resigned", eco: "C44", opening: "Kings Knight Opening",
      has_clk: true, own_moves: 2, own_clocks: [180, 50], low_clock_moves: 1, move_count: 2, rating_change: null,
      pgn: chesscomRecord(1).pgn.trim(),
    });
    for (const bad of [null, 5, [], {}, { pgn: "" }, { pgn: "1. e4" }]) expect(readChesscomRecord(bad, "2026-01", "tester").skipped).toBeTruthy();
  });

  test("a PGN file from Chess.com gives the same game", () => {
    const record = chesscomRecord(1);
    const { game } = readPgnGame(record.pgn.trim(), "TESTER");
    const expected = readChesscomRecord(record, "2026-01", "Tester").game;
    expect(game).toEqual({ ...expected, month: null, url: `https://www.chess.com/game/live/${record.uuid}` });
  });

  test("daily games: clock tags are the time spent, so they are no time trouble", () => {
    const { game } = readChesscomRecord(chesscomRecord(1, undefined, { time_class: "daily", time_control: "1/86400" }), "2026-01", "tester");
    expect([game.has_clk, game.own_clocks, game.low_clock_moves]).toEqual([true, [], 0]);
  });

  test("a Lichess game, from the API and from a file", () => {
    const record = lichessRecord("abcd1234");
    const { game } = readLichessGame(record.pgn.trim(), "rival", record);
    expect(game).toMatchObject({
      source: "lichess", uuid: "lichess:abcd1234", url: "https://lichess.org/abcd1234", end_time: seconds("2026-01-05T10:01:30Z"),
      time_class: "blitz", color: "black", result: "win", result_detail: "resigned", black_rating: 1700, rating_change: 4,
      opening: "Kings Knight Opening Normal Variation", rules: "chess", own_clocks: [179.5, 170],
    });
    // A file doesn't say when the game ended: 130 and 10 seconds were used on the clocks.
    expect(readPgnGame(record.pgn.trim(), "rival").game).toEqual({ ...game, end_time: game.start_time + 140, sort_time: game.start_time + 140 });
  });

  test("games that can't be used", () => {
    const { pgn } = lichessRecord("abcd1234");
    expect(readPgnGame(pgn, "Somebody").skipped).toContain("one of the players");
    expect(readPgnGame(pgn.replaceAll("0-1", "*"), "Tester").skipped).toBe("unfinished");
    expect(readPgnGame(pgn.replace("lichess.org", "example.org"), "Tester").skipped).toContain("not from");
    // The address ends up in a link, so it has to be one of Chess.com.
    const elsewhere = chesscomRecord(1).pgn.replace("https://www.chess.com/game", "javascript:alert(1)//");
    expect(readPgnGame(elsewhere, "Tester").skipped).toContain("not from");
  });

  test("lines of NDJSON, and splitting a file", () => {
    expect(['{"id": 1}', "", "  ", '{"id": ', "[1]"].map(parseLine)).toEqual([{ id: 1 }, null, null, {}, {}]);
    const games = [1, 2, 3].map((n) => chesscomRecord(n).pgn.trim());
    games[1] = games[1].replace("2. Nf3", "{ a comment\n[over lines] }\n2. Nf3");
    expect([...splitGames(`\uFEFF${games.join("\n\n\n").replaceAll("\n", "\r\n")}`)]).toEqual(games);
    expect([...splitGames("\n\n")]).toEqual([]);
  });
});

describe("Chess.com", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-04-20T12:00:00Z") }); });
  afterEach(() => { vi.useRealTimers(); });

  test("later visits only ask sites that have worked for this profile", async () => {
    const { imported, core } = await setUp({ sites: chesscom({ "2026/04": [chesscomRecord(1, "2026-04-10T12:00:00Z")] }) });
    expect(await core("syncSources", "tester")).toEqual({ chesscom: false, lichess: "" });
    await imported("importPgn", "Tester", new Blob([chesscomRecord(2).pgn]));
    expect(await core("syncSources", "tester")).toEqual({ chesscom: false, lichess: "" });
    await imported("syncChesscom");
    expect(await core("syncSources", "tester")).toEqual({ chesscom: true, lichess: "" });
  });

  test("syncs month by month, and later only asks for recent ones", async () => {
    const months = { "2026/01": [chesscomRecord(1)], "2026/02": [chesscomRecord(2, "2026-02-10T12:00:00Z"), {}], "2026/03": [], "2026/04": [chesscomRecord(4, "2026-04-10T12:00:00Z")] };
    let running = 0, most = 0;
    const site = chesscom(months);
    const { imported, list, requests, core } = await setUp({
      sites: async (url) => { most = Math.max(most, ++running); await new Promise((r) => { setTimeout(r, 2); }); running--; return site(url); },
    });
    const job = await imported("syncChesscom");
    expect(job).toMatchObject({ source: "Chess.com", state: "done", index: { new: 3, changed: 0, skipped: 1 }, positions: { indexed: 3 } });
    expect(requests.map(({ url }) => url)).toEqual([`${BASE}/archives`, ...Object.keys(months).map((month) => `${BASE}/${month}`)]);
    expect(most).toBe(1); // strictly one request at a time
    expect((await list()).map((game) => game.url.at(-1))).toEqual(["4", "2", "1"]);

    requests.length = 0;
    months["2026/04"].push(chesscomRecord(5, "2026-04-12T12:00:00Z"));
    expect((await imported("syncChesscom")).index).toMatchObject({ new: 1, changed: 0 });
    expect(requests.map(({ url }) => url.slice(BASE.length))).toEqual(["/archives", "/2026/03", "/2026/04"]);
    expect(requests.every(({ cache }) => cache === "no-cache")).toBe(true);
    expect((await core("facets", "tester")).games).toBe(4);
  });

  test("a month that was still running when it was synced is asked for again", async () => {
    const { imported, requests } = await setUp({ sites: chesscom({ "2026/04": [chesscomRecord(1)], "2026/05": [], "2026/06": [] }) });
    await imported("syncChesscom");
    vi.setSystemTime(new Date("2026-07-20T12:00:00Z"));
    requests.length = 0;
    await imported("syncChesscom");
    expect(requests.map(({ url }) => url.slice(BASE.length))).toContain("/2026/04");
    requests.length = 0;
    await imported("syncChesscom");
    expect(requests.map(({ url }) => url.slice(BASE.length))).not.toContain("/2026/04");
  });

  test("a changed game keeps its id, note and tags, but not its old analysis", async () => {
    const months = { "2026/04": [chesscomRecord(1)] };
    const { imported, list, core, service } = await setUp({ sites: chesscom(months) });
    await imported("syncChesscom");
    const [{ id }] = await list();
    await core("saveAnnotations", "tester", id, "my note", ["Mine"]);
    const { pgn_sha256 } = await service.archive.gameRecord("tester", id);
    expect(await service.archive.saveAnalysis("tester", id, pgn_sha256, { engine: "x", depth: 10, capped: 0, rows: [] })).toBe(true);
    expect(await service.archive.saveAnalysis("tester", id, "other", { engine: "x", depth: 11, capped: 0, rows: [] })).toBe(false);

    months["2026/04"] = [{ ...chesscomRecord(1), white: { username: "Tester", rating: 1777, result: "win" } }];
    expect((await imported("syncChesscom")).index).toMatchObject({ new: 0, changed: 1 });
    expect(await core("game", "tester", id)).toMatchObject({ white_rating: 1777, note: "my note", tags: ["Mine"], analysis: { depth: 10 } });

    months["2026/04"] = [chesscomRecord(1, undefined, { moves: "1. d4 d5" })];
    expect((await imported("syncChesscom")).positions).toMatchObject({ indexed: 1 });
    const game = await core("game", "tester", id);
    expect([game.note, game.analysis, game.moves.map((move) => move.san)]).toEqual(["my note", null, ["d4", "d5"]]);
    expect(game.index.zobrist).toHaveLength(3);
  });

  test("retries, then reports what is missing and continues next time", async () => {
    let answers = [failed(429), new TypeError("offline"), failed(503)];
    const months = { "2026/01": () => answers.shift() ?? { games: [chesscomRecord(1)] }, "2026/02": () => failed(410), "2026/03": [chesscomRecord(3, "2026-03-10T12:00:00Z")] };
    const { imported, list, pauses } = await setUp({ sites: chesscom(months) });
    const job = await imported("syncChesscom");
    expect(job).toMatchObject({ state: "incomplete", index: { new: 2 } });
    expect(job.lines.at(-2)).toContain("INCOMPLETE: 1 of 3 months");
    expect(pauses).toHaveLength(3);
    expect(pauses[0]).toBeGreaterThanOrEqual(2);
    expect(pauses[2]).toBeGreaterThan(pauses[0]);

    months["2026/02"] = [chesscomRecord(2, "2026-02-10T12:00:00Z")];
    expect((await imported("syncChesscom")).state).toBe("done");
    expect(await list()).toHaveLength(3);
  });

  test("rate limited to the end: stops asking", async () => {
    const { imported, requests } = await setUp({ sites: chesscom({ "2026/01": () => failed(429), "2026/02": [] }) });
    expect((await imported("syncChesscom")).state).toBe("incomplete");
    expect(requests).toHaveLength(1 + 6); // the list, and six tries for the first month
  });

  test("unknown player, and one sync at a time", async () => {
    const { imported } = await setUp();
    expect(await imported("syncChesscom")).toMatchObject({ state: "failed", error: "Chess.com has no player named Tester" });
    let release;
    const slow = await setUp({ sites: () => new Promise((resolve) => { release = () => resolve({ archives: [] }); }) });
    await slow.core("syncChesscom", "tester");
    await expect(slow.core("syncLichess", "tester", "Tester")).rejects.toThrow("still running");
    await vi.waitUntil(() => release);
    release();
    await slow.service.imports.running;
    expect((await slow.core("syncStatus", "tester")).state).toBe("done");
    const busy = await setUp({ exclusively: async () => false });
    expect((await busy.imported("syncChesscom")).error).toContain("Another tab is syncing");
  });
});

describe("Lichess", () => {
  test("syncs next to Chess.com and only asks for new games", async () => {
    let games = [lichessRecord("aaaa0001"), {}, lichessRecord("aaaa0002", "2026-03-20T10:00:00Z")];
    const { imported, list, requests, core } = await setUp({ sites: () => `${ndjson(games)}{broken\n` });
    const job = await imported("syncLichess", " Tester ");
    expect(job).toMatchObject({ source: "Lichess", state: "done", index: { new: 2, already_here: 0, skipped: 2 } });
    const url = new URL(requests[0].url);
    expect(url.origin + url.pathname).toBe("https://lichess.org/api/games/user/Tester");
    expect(Object.fromEntries(url.searchParams)).toEqual({ clocks: "true", evals: "false", opening: "true", pgnInJson: "true", sort: "dateAsc" });
    expect((await core("profiles"))[0].lichess_username).toBe("Tester");

    games = [...games, lichessRecord("aaaa0003", "2026-03-21T10:00:00Z")];
    expect((await imported("syncLichess", "tester")).index).toMatchObject({ new: 1, already_here: 2 });
    const since = Number(new URL(requests[1].url).searchParams.get("since"));
    expect(new Date(since).toISOString()).toBe("2026-01-19T10:00:00.000Z"); // 60 days before the newest game
    expect((await list({ source: "lichess" })).map((game) => game.url.slice(-1))).toEqual(["3", "2", "1"]);
  });

  test("a lost connection keeps what arrived; the next sync continues", async () => {
    const games = [1, 2, 3].map((n) => lichessRecord(`aaaa000${n}`, `2026-01-0${n}T10:00:00Z`));
    const cut = () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode(ndjson(games.slice(0, 2)) + '{"id":')); },
      pull(controller) { controller.error(new TypeError("lost")); },
    }));
    let answer = cut;
    const { imported, list } = await setUp({ sites: () => answer() });
    expect(await imported("syncLichess", "Tester")).toMatchObject({ state: "incomplete", index: { new: 2 } });
    answer = () => ndjson(games);
    expect(await imported("syncLichess", "Tester")).toMatchObject({ state: "done", index: { new: 1, already_here: 2 } });
    expect(await list()).toHaveLength(3);
  });

  test("problems", async () => {
    let answers = [failed(429), failed(429), ndjson([lichessRecord("aaaa0001")])];
    const { imported, core, pauses } = await setUp({ sites: () => answers.shift() ?? null });
    expect((await imported("syncLichess", "Tester")).state).toBe("done");
    expect(pauses).toEqual([60, 60]);
    expect((await imported("syncLichess", "Nobody")).error).toBe("Lichess found no player named Nobody");
    expect((await core("profiles"))[0].lichess_username).toBe("Tester"); // only names that worked are kept
    answers = [failed(500)];
    expect((await imported("syncLichess", "Tester")).error).toContain("error 500");
    await expect(core("syncLichess", "tester", "../x")).rejects.toThrow("Usernames use only");
  });
});

describe("PGN files", () => {
  const upload = (...records) => new Blob([records.map((record) => record.pgn).join("\n\n")]);

  test("games from both sites, never twice, whichever way they come", async () => {
    const lichess = lichessRecord("aaaa0001"), record = chesscomRecord(1);
    const sites = (url) => (url.includes("lichess") ? ndjson([lichess]) : chesscom({ "2026/01": [record] })(url));
    const { imported, list, core } = await setUp({ sites });
    const plain = lichessRecord("aaaa0001", undefined, { moves: "1. e4 e5 2. Nf3 Nc6" });
    const job = await imported("importPgn", "tester", upload(record, plain, lichessRecord("aaaa0009", undefined, { white: "Someone" })));
    expect(job).toMatchObject({ source: "PGN file", state: "done", index: { new: 2, skipped: 1 } });
    const before = await list();
    for (const { id } of before) await core("saveAnnotations", "tester", id, "keep", []);

    expect((await imported("syncLichess", "Tester")).index).toMatchObject({ new: 0, changed: 1 }); // now with clocks
    expect((await imported("syncChesscom")).index).toMatchObject({ new: 0, changed: 1 }); // now with its real address
    const after = await list();
    expect(after.map(({ id }) => id)).toEqual(before.map(({ id }) => id));
    expect(after.map(({ url, has_clk }) => [url, has_clk])).toEqual([[record.url, true], ["https://lichess.org/aaaa0001", true]]);
    expect((await core("game", "tester", after[1].id)).note).toBe("keep");

    const again = await imported("importPgn", "tester", upload(record, plain, record));
    expect(again.index).toMatchObject({ new: 0, changed: 0, already_here: 3 });
    expect((await imported("syncChesscom")).index).toMatchObject({ new: 0, changed: 0 });
  });

  test("a file without usable games", async () => {
    const { imported } = await setUp();
    expect((await imported("importPgn", "tester", new Blob(["nothing here"]))).error).toContain("no Chess.com or Lichess games");
    expect((await imported("importPgn", "Other", upload(chesscomRecord(1)))).error).toContain("played by Other");
  });

  test("the app's own PGN download can be imported again", async () => {
    const first = await setUp({ sites: chesscom({ "2026/01": [chesscomRecord(1), chesscomRecord(2, "2026-01-11T12:00:00Z")] }) });
    await first.imported("syncChesscom");
    const file = await first.service.methods.gamesPgn("tester", {});
    expect(await file.text()).toBe([1, 2].map((n) => `${chesscomRecord(n, `2026-01-1${n - 1}T12:00:00Z`).pgn.trim()}\n\n`).join(""));
    const second = await setUp();
    expect((await second.imported("importPgn", "Tester", file)).index).toMatchObject({ new: 2 });
  });
});

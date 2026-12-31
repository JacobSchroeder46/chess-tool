import { IDBFactory } from "fake-indexeddb";
import { describe, expect, test } from "vitest";
import { cleanTags } from "../src/core/archive.js";
import { done, transact } from "../src/core/db.js";
import { cleanFilters } from "../src/core/filters.js";
import { parsePosition } from "../src/core/position.js";
import { readLichessGame, readPgnGame } from "../src/core/records.js";
import { chesscomRecord, lichessRecord, seconds, setUp } from "./helpers.js";

/** Store made-up games directly: {url, ...columns}. Returns their ids. */
async function add(service, games, profile = "tester") {
  const complete = games.map((columns, i) => {
    const { game } = readPgnGame(chesscomRecord(i + 1, columns.end ?? "2026-01-10T12:00:00Z", { moves: columns.moves ?? "1. e4 e5" }).pgn.trim(), "Tester");
    const { end, moves, ...rest } = columns;
    return { ...game, uuid: `game-${i}`, url: `https://www.chess.com/game/live/${i}`, ...rest };
  });
  await service.archive.storeGames(profile, complete, () => "keep");
  await service.archive.indexPositions(profile);
  const stored = await service.archive.games(profile);
  return complete.map(({ uuid }) => stored.find((game) => game.uuid === uuid).id);
}

describe("the database", () => {
  test("survives being closed and opened again", async () => {
    const first = await setUp({ name: "kept" });
    const [id] = await add(first.service, [{}]);
    await first.core("saveAnnotations", "tester", id, "note", ["a"]);
    first.db.close();
    const { core, list } = await setUp({ name: "kept" });
    expect(await core("profiles")).toEqual([{ key: "tester", username: "Tester", lichess_username: "" }]);
    expect(await list()).toMatchObject([{ id, tags: ["a"] }]);
    expect(await core("game", "tester", id)).toMatchObject({ note: "note", moves: [{ san: "e4" }, { san: "e5" }] });
  });

  test("a failing transaction stores nothing", async () => {
    const { db, service, list } = await setUp();
    await expect(transact(db, ["saved_filters"], "readwrite", async (tx) => {
      await done(tx.objectStore("saved_filters").put({ profile: "tester", key: "x", name: "x", params: {}, saved_at: "" }));
      throw new Error("stop");
    })).rejects.toThrow("stop");
    expect((await service.archive.listSavedFilters("tester")).map(({ name }) => name)).toEqual(["Scramble wins"]);
    const good = readLichessGame(lichessRecord("aaaa0001").pgn, "Tester").game;
    await expect(service.archive.storeGames("tester", [good], () => "keep", () => { throw new Error("late"); })).rejects.toThrow("late");
    expect(await list()).toEqual([]);
  });

  test("refuses a second copy of a game, whatever the code does", async () => {
    const { db, service } = await setUp();
    await add(service, [{}]);
    await expect(transact(db, ["games"], "readwrite",
      (tx) => done(tx.objectStore("games").add({ profile: "tester", uuid: "game-0" })))).rejects.toThrow();
  });

  test("profiles are separate, and their names ignore case", async () => {
    const { core, service, list } = await setUp();
    await expect(core("createProfile", "TESTER")).rejects.toThrow("already a profile");
    await expect(core("createProfile", "../x")).rejects.toThrow("Usernames use only");
    await core("createProfile", "Other");
    const [id] = await add(service, [{}, {}]);
    await add(service, [{}], "other"); // the same game in both
    expect([(await list()).length, (await core("games", "other", {}, 50, 0)).total]).toEqual([2, 1]);
    await expect(core("saveAnnotations", "other", id, "x", [])).rejects.toThrow("no longer in the archive");
    await expect(core("game", "other", id)).rejects.toThrow("no longer in the archive");
  });
});

describe("notes, tags and saved filters", () => {
  test("notes and tags", async () => {
    const { core, service, list, changes } = await setUp();
    const [id] = await add(service, [{}]);
    changes.length = 0;
    expect(await core("saveAnnotations", "tester", id, "Näh ♞", [" b  c ", "A", "a", ""])).toEqual(["A", "b c"]);
    expect(changes).toEqual(["tester"]); // for other tabs
    expect(await core("game", "tester", id)).toMatchObject({ note: "Näh ♞", tags: ["A", "b c"] });
    expect(await list({ tag: "B C" })).toHaveLength(1);
    expect((await core("facets", "tester")).tags).toEqual(["A", "b c"]);
    await expect(core("saveAnnotations", "tester", id, "", ["x".repeat(51)])).rejects.toThrow("50 characters");
    await core("saveAnnotations", "tester", id, "  ", []);
    expect(await core("game", "tester", id)).toMatchObject({ note: "", tags: [] });
    expect(cleanTags(["x", "X "])).toEqual(["x"]);
  });

  test("saved filters", async () => {
    const { core } = await setUp();
    expect(await core("savedFilters", "tester")).toEqual([{ name: "Scramble wins", params: { clock_moves: 20, clock_seconds: 60, result: "win" } }]);
    await core("saveFilter", "tester", " Mine ", { last_games: "25", opening: " Sicilian ", unknown: "x", color: "" });
    const filters = await core("saveFilter", "tester", "MINE", { last_games: "50", has_clk_tags: "false" });
    expect(filters).toEqual([{ name: "MINE", params: { has_clk_tags: false, last_games: 50 } }, expect.anything()]);
    await expect(core("saveFilter", "tester", "x", { position: "nonsense" })).rejects.toThrow("position: Not a FEN");
    await expect(core("saveFilter", "tester", " ", {})).rejects.toThrow("name");
    expect(await core("deleteFilter", "tester", "mine")).toHaveLength(1);
  });
});

describe("filters", () => {
  const GAMES = [
    { end: "2026-01-01T12:00:00Z", time_class: "blitz", color: "white", result: "win", opening: "Sicilian Defense", eco: "B20", white_rating: 1500, black_rating: 1600, own_clocks: [100, 50, 5], low_clock_moves: 20, move_count: 30, result_detail: "checkmated", has_clk: true },
    { end: "2026-01-02T12:00:00Z", time_class: "rapid", color: "black", result: "loss", opening: "French Defense", eco: "C00", white: "Magnus", black: "Tester", white_rating: 1500, black_rating: 1600, own_clocks: [300], low_clock_moves: 0, move_count: 60, result_detail: "timeout", has_clk: true },
    { end: "2026-01-03T12:00:00Z", time_class: "daily", color: "white", result: "draw", opening: null, eco: null, black: "Nobody", white_rating: 1500, black_rating: null, own_clocks: [], low_clock_moves: 0, move_count: 10, result_detail: "stalemate", has_clk: false },
    { end: "2026-01-04T12:00:00Z", time_class: "blitz", color: null, result: null, opening: "Sicilian Defense Najdorf", eco: "B90", own_clocks: [], low_clock_moves: 0, move_count: 5, result_detail: null, has_clk: false, source: "lichess" },
  ];
  // What each filter should find, by the number of the game above.
  const CASES = [
    [{}, [3, 2, 1, 0]], [{ time_class: "blitz" }, [3, 0]], [{ color: "black" }, [1]], [{ result: "draw" }, [2]],
    [{ opening: "sicilian" }, [3, 0]], [{ opening: "B" }, [3, 0]], [{ opening: "b2" }, [0]], [{ opening: "Najdorf" }, [3]],
    [{ source: "lichess" }, [3]], [{ opponent: "magnus" }, [1]], [{ opponent: "Rival" }, [0]], [{ has_clk_tags: "false" }, [3, 2]],
    [{ last_games: 2 }, [3, 2]], [{ last_games: 1, time_class: "rapid" }, [1]],
    [{ start_date: "2026-01-02" }, [3, 2, 1]], [{ end_date: "2026-01-02" }, [1, 0]], [{ start_date: "2026-01-02", end_date: "2026-01-02" }, [1]],
    [{ clock_moves: 2 }, [0]], [{ clock_moves: 2, clock_seconds: 5 }, []], [{ clock_seconds: 300 }, [1, 0]], [{ scramble: true }, [0]],
    [{ opp_rating_min: 1600 }, [0]], [{ opp_rating_max: 1500 }, [1]], [{ rating_diff_min: 0 }, [0]], [{ rating_diff_max: -100 }, [1]],
    [{ moves_min: 30 }, [1, 0]], [{ moves_min: 6, moves_max: 30 }, [2, 0]],
    [{ termination: "checkmate" }, [0]], [{ termination: "draw" }, [2]], [{ termination: "timeout", color: "black" }, [1]],
  ];

  test.each(CASES)("%j", async (params, expected) => {
    const { service, list } = await setUp();
    const ids = await add(service, GAMES);
    expect((await list(params)).map(({ id }) => ids.indexOf(id))).toEqual(expected);
  });

  test("periods count back from now", async () => {
    const { service, list } = await setUp();
    const ago = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
    await add(service, [{ end: ago(1) }, { end: ago(40) }, { end: ago(800) }]);
    expect([await list({ last_period: "30d" }), await list({ last_period: "3m" }), await list({ last_period: "9y" })].map((l) => l.length)).toEqual([1, 2, 3]);
  });

  test("positions, endgames and pieces come from the index", async () => {
    const { service, core, list } = await setUp();
    const ids = await add(service, [{ moves: "1. e4 e5 2. Nf3" }, { moves: "1. Nf3 e5 2. e4", end: "2026-01-11T12:00:00Z" }, { moves: "1. d4" },
      { moves: "", pgn: `${chesscomRecord(9).pgn.split("\n\n")[0]}\n[FEN "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"]\n[SetUp "1"]\n\n1. e4 Kd7 1-0` }]);
    const fen = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";
    const found = await list({ position: fen });
    expect(found.map(({ id, match_ply }) => [ids.indexOf(id), match_ply])).toEqual([[1, 3], [0, 3]]); // a transposition
    expect(await list({ position: parsePosition(fen) })).toEqual(found);
    expect((await list({ endgame: "K+P" })).map(({ id }) => ids.indexOf(id))).toEqual([3]);
    expect((await list({ pieces_max: 3 })).map(({ id }) => ids.indexOf(id))).toEqual([3]);
    expect(await list({ pieces_max: 2 })).toEqual([]);
    expect((await core("game", "tester", ids[3])).index).toMatchObject({ endgame: ["K+P", "K+P", "K+P"], material: [1, 1, 1] });
    await expect(list({ position: "nonsense" })).rejects.toThrow("Not a FEN");
  });

  test("the first new position of each game, also when older games are added later", async () => {
    const { service, core } = await setUp();
    const novelties = async (ids) => Promise.all(ids.map(async (id) => (await core("game", "tester", id)).index.novelty_ply));
    const [older, newer] = await add(service, [{ moves: "1. e4 e5 2. Nf3" }, { moves: "1. e4 e5 2. Nc3", end: "2026-01-11T12:00:00Z" }]);
    expect(await novelties([older, newer])).toEqual([1, 3]);
    const { game } = readPgnGame(chesscomRecord(7, "2026-01-01T12:00:00Z", { moves: "1. e4 c5" }).pgn.trim(), "Tester");
    await service.archive.storeGames("tester", [game], () => "keep");
    await service.archive.indexPositions("tester");
    expect(await novelties([older, newer])).toEqual([2, 3]);
  });

  test("checking filters", () => {
    expect(cleanFilters({ result: "", color: null, scramble: false, has_clk_tags: "true", clock_seconds: "2.5", rating_diff_min: "-50", junk: 1 }))
      .toEqual({ has_clk_tags: true, clock_seconds: 2.5, rating_diff_min: -50 });
    for (const bad of [{ color: "red" }, { last_games: "0" }, { last_games: "1.5" }, { clock_seconds: "x" }, { last_period: "5w" }, { start_date: "2026-02-30" },
      { has_clk_tags: "maybe" }, { pieces_max: 33 }, { opening: "x".repeat(101) }, { tag: 5 }]) {
      expect(() => cleanFilters(bad), JSON.stringify(bad)).toThrow(Object.keys(bad)[0]);
    }
  });
});

describe("backup", () => {
  /** The same two games in a second, empty copy of the app. */
  async function pair() {
    const first = await setUp(), second = await setUp();
    const moves = { moves: "1. e4 e5 2. Nf3" };
    return { first, second, ids: await add(first.service, [moves, {}]), otherIds: await add(second.service, [moves, {}]) };
  }

  test("round trip", async () => {
    const { first, second, ids, otherIds } = await pair();
    await first.core("saveAnnotations", "tester", ids[0], "Näh ♞", ["a", "b"]);
    await first.core("saveFilter", "tester", "Mine", { last_games: "5" });
    const { pgn_sha256 } = await first.service.archive.gameRecord("tester", ids[0]);
    const scores = [[30, null, "e2e4", "e4 e5"], [25, null, "e7e5", "e5"], [-900, null, "g1f3", "Nf3"], [20, null, "b8c6", "Nc6"]];
    const analysis = { url: "https://www.chess.com/game/live/0", uuid: "game-0", pgn_sha256, engine: "Fish", depth: 12, created_at: "2026-01-01T00:00:00+00:00", capped: 1, scores };
    const attempts = [{ position: "p w - -", result: "failed", attempted_at: 1000.25, time_taken_ms: 1234 }, { position: "p w - -", result: "solved", attempted_at: 9000.5, time_taken_ms: null }];
    const empty = await first.core("exportUserData", "tester");
    expect(await first.core("importUserData", "tester", { ...empty, analyses: [analysis], puzzle_attempts: attempts })).toMatchObject({ analyses: 1, puzzle_attempts: 2 });

    const backup = await first.core("exportUserData", "tester");
    expect(backup).toMatchObject({ format: "chess-archive-user-data", version: 1, username: "Tester", puzzle_attempts: attempts, analyses: [analysis] });
    expect(backup.games).toEqual([{ url: "https://www.chess.com/game/live/0", uuid: "game-0", note: "Näh ♞", note_updated_at: expect.stringMatching(/T.*\+00:00$/), tags: ["a", "b"] }]);
    expect(JSON.stringify(backup)).not.toContain("[Event");

    const counts = { notes: 1, tags: 2, saved_filters: 1, puzzle_attempts: 2, analyses: 1, kept_newer: 0, unknown_games: 0 };
    expect(await second.core("importUserData", "tester", backup)).toEqual(counts);
    expect(await second.core("importUserData", "tester", backup)).toEqual(Object.fromEntries(Object.keys(counts).map((name) => [name, 0])));
    expect({ ...await second.core("exportUserData", "tester"), exported_at: 0 }).toEqual({ ...backup, exported_at: 0 });
    const game = await second.core("game", "tester", otherIds[0]);
    expect(game.analysis).toMatchObject({ engine: "Fish", depth: 12, capped: 1 });
    expect(game.analysis.evals[2].tags).toEqual([]); // 1... e5 was the engine's own move
    expect(game.analysis.evals[3].text).toBe("+0.20");
  });

  test("a file from the Python version", async () => {
    const { second } = await pair();
    const backup = {
      format: "chess-archive-user-data", version: 1, username: "Tester", exported_at: "2026-01-01T00:00:00+00:00",
      games: [{ url: "https://www.chess.com/game/live/1", uuid: null, note: "from Python", note_updated_at: "2026-01-01T00:00:00+00:00", tags: ["x"] },
        { url: "https://www.chess.com/game/live/999", uuid: "unknown", note: null, note_updated_at: null, tags: ["y"] }],
      saved_filters: [{ name: "Upsets", params: { start_date: "2025-01-01", rating_diff_min: 100, has_clk_tags: true }, saved_at: "2026-01-01T00:00:00+00:00" },
        { name: "Scramble wins", params: { clock_moves: 20, clock_seconds: 60.0, result: "win" }, saved_at: "" }],
      puzzle_attempts: [],
    };
    expect(await second.core("importUserData", "tester", backup)).toEqual(
      { notes: 1, tags: 1, saved_filters: 1, puzzle_attempts: 0, analyses: 0, kept_newer: 0, unknown_games: 1 });
  });

  test("the later edit stays, whichever side it is on", async () => {
    const { first, ids } = await pair();
    await first.core("saveAnnotations", "tester", ids[0], "mine", ["a"]);
    const backup = await first.core("exportUserData", "tester");
    const edited = (note, note_updated_at) => ({ ...backup, games: [{ ...backup.games[0], note, note_updated_at, tags: ["A", "c"] }] });
    expect(await first.core("importUserData", "tester", edited("older", "2001-01-01T00:00:00+00:00"))).toMatchObject({ kept_newer: 1, notes: 0, tags: 1 });
    expect(await first.core("importUserData", "tester", edited("newer", "2999-01-01T00:00:00+00:00"))).toMatchObject({ kept_newer: 0, notes: 1, tags: 0 });
    expect(await first.core("game", "tester", ids[0])).toMatchObject({ note: "newer", tags: ["a", "c"] });
  });

  test("damaged files change nothing", async () => {
    const { first } = await pair();
    const backup = await first.core("exportUserData", "tester");
    for (const change of [{ format: "x" }, { version: 2 }, { games: null }, { games: [null] }, { puzzle_attempts: [{ position: "p", result: "won", attempted_at: 1 }] },
      { saved_filters: [{ name: "x", params: { last_period: "x" }, saved_at: "" }] }, { analyses: [{ engine: 5 }] }]) {
      const good = [{ url: "https://www.chess.com/game/live/0", uuid: null, note: "x", note_updated_at: null, tags: [] }];
      await expect(first.core("importUserData", "tester", { ...backup, games: good, ...change }), JSON.stringify(change)).rejects.toThrow();
    }
    expect(await first.core("exportUserData", "tester")).toMatchObject({ games: [] });
  });
});

test("fake-indexeddb is what these tests run on", () => { expect(indexedDB).toBeInstanceOf(IDBFactory); expect(seconds("1970-01-01T00:00:01Z")).toBe(1); });

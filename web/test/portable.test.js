import { expect, it } from "vitest";
import { INITIAL_FEN } from "chessops/fen";
import { chesscomRecord, lichessRecord, setUp } from "./helpers.js";
import { positionKey } from "../src/core/position.js";

const file = (data) => new Blob([JSON.stringify(data)]);
const position = positionKey(INITIAL_FEN);

async function fixture() {
  const app = await setUp();
  const { core, service: { archive } } = app;
  await archive.storeMonth("tester", "Tester", "2026-01", [chesscomRecord(7)], {});
  await app.imported("importPgn", "Tester", new Blob([lichessRecord("ABcd1234").pgn]));
  await archive.rememberLichessName("tester", "SecondName");
  const [game] = await archive.games("tester");
  await core("saveAnnotations", "tester", game.id, "Study ♞", ["opening"]);
  await core("saveFilter", "tester", "My games", { last_games: "5" });
  await core("saveStudy", "tester", game.id, { root: INITIAL_FEN, revision: game.pgn_sha256, ply: 0, path: "d2d4",
    flipped: false, chess960: false, pinned: true, due: 123, updated: 100, attempts: [], marks: [],
    reviews: [{ at: 95, guess: "g8f6", rating: "good", grade: "Good alternative" }] });
  await core("editRepertoire", "tester", { root: INITIAL_FEN, path: "", color: "white", kind: "save", uci: "e2e4", plan: "Centre" });
  const data = await core("exportUserData", "tester");
  data.training.push({ kind: "set", id: crypto.randomUUID(), name: "My set", positions: [position], updated: 5000 });
  data.puzzle_attempts.push({ position, attempted_at: 1000, result: "failed", time_taken_ms: 5000 });
  data.analyses.push({ url: game.url, pgn_sha256: game.pgn_sha256, engine: "Fixture", depth: 12, capped: 0,
    created_at: "2026-01-02", scores: Array.from({ length: 5 }, () => [5, null, null, null]) });
  await core("importUserData", "tester", data);
  return app;
}

it("moves an entire mixed archive offline, re-keys progress and rebuilds indexes exactly once", async () => {
  const src = await fixture(), dest = await setUp();
  await dest.core("createProfile", "Separate");
  await dest.service.archive.storeMonth("separate", "Tester", "2026-01", [chesscomRecord(8)], {});
  const { blob } = await src.core("backupFile", "tester", true);
  const before = JSON.parse(await blob.text());
  expect(before.library).toHaveLength(2);
  expect(before.library[0]).not.toHaveProperty("profile");
  expect(before.library[0]).not.toHaveProperty("id");
  const result = await dest.core("restoreFile", "tester", blob);
  expect(result).toMatchObject({ games: 2, existing: 0, notes: 1, saved_filters: 1, analyses: 1, puzzle_attempts: 1,
    studies: 1, repertoire: 1, sets: 1 });
  expect(result.indexPending).toBeUndefined();
  expect(await dest.core("facets", "tester")).toMatchObject({ positions_indexed: 2 });
  const game = (await dest.list()).find((row) => row.source === "chesscom");
  expect(game.id).not.toBe(1);
  expect(await dest.core("game", "tester", game.id)).toMatchObject({ note: "Study ♞", analysis: { depth: 12 } });
  expect(await dest.core("reviewInbox", "tester", {})).toMatchObject([{ game_id: game.id, stale: false }]);
  expect(await dest.core("restoreFile", "tester", blob)).toMatchObject({ games: 0, existing: 2, notes: 0, analyses: 0, puzzle_attempts: 0 });
  const copy = JSON.parse(await (await dest.core("backupFile", "tester", true)).blob.text());
  expect({ ...copy, exported_at: before.exported_at }).toEqual(before);
  expect(await dest.core("profileSummary", "separate")).toMatchObject({ games: 1, positions: 0, puzzles: 0 });
  expect(dest.requests).toEqual([]);
});

it("rejects damaged or inconsistent backups without partial writes, even after beginning a merge", async () => {
  const src = await fixture(), dest = await setUp();
  const original = await (await src.core("backupFile", "tester", true)).blob.text();
  for (const change of [
    (f) => { f.library[1].pgn += "x"; },
    (f) => { f.library[0].url = "https://unrelated.invalid/game"; },
    (f) => { f.library[0].sort_time = "tomorrow"; },
    (f) => { f.library.push(f.library[0]); },
    (f) => { f.library.reverse(); },
    (f) => { f.games[0].game_index = 9; },
    (f) => { f.analyses[0].scores.pop(); },
    (f) => { f.studies[0].path = "bad"; },
    (f) => { delete f.repertoire; },
  ]) {
    const data = JSON.parse(original);
    change(data);
    await expect(dest.core("restoreFile", "tester", file(data))).rejects.toThrow();
    expect(await dest.core("profileSummary", "tester")).toMatchObject({ games: 0, positions: 0, puzzles: 0, sets: 0 });
    expect((await dest.core("profiles"))[0].lichess_username).toBe("");
  }
});

it("preserves unlinked games and their notes when restoring twice", async () => {
  const src = await setUp(), dest = await setUp();
  const record = chesscomRecord(9, undefined, { url: null, uuid: null });
  await src.service.archive.storeMonth("tester", "Tester", "2026-01", [record], {});
  await src.core("saveAnnotations", "tester", 1, "No link", []);
  const { blob } = await src.core("backupFile", "tester", true);
  expect(await dest.core("restoreFile", "tester", blob)).toMatchObject({ games: 1, notes: 1 });
  expect(await dest.core("restoreFile", "tester", blob)).toMatchObject({ games: 0, notes: 0 });
  expect((await dest.core("game", "tester", 1)).note).toBe("No link");
});

it("keeps the local game revision and avoids attaching analysis of different moves", async () => {
  const src = await fixture(), dest = await setUp();
  await dest.service.archive.storeMonth("tester", "Tester", "2026-01", [chesscomRecord(7, undefined, { moves: "1. d4 d5" })], {});
  const { blob } = await src.core("backupFile", "tester", true);
  expect(await dest.core("restoreFile", "tester", blob)).toMatchObject({ games: 1, different: 1, analyses: 0 });
  expect(await dest.core("reviewInbox", "tester", {})).toMatchObject([{ stale: true }]);
  expect((await dest.service.archive.gameRecord("tester", 1)).pgn).toContain("1. d4 d5");
});

it("requires explicit cross-profile approval and still reads progress-only files", async () => {
  const src = await fixture(), dest = await setUp();
  await dest.core("createProfile", "Other");
  const { blob } = await src.core("backupFile", "tester", true);
  expect(await dest.core("restoreFile", "other", blob)).toEqual({ confirmProfile: "Tester" });
  expect(await dest.core("profileSummary", "other")).toMatchObject({ games: 0 });
  expect(await dest.core("restoreFile", "other", blob, "Tester")).toMatchObject({ games: 2 });
  const progress = await src.core("backupFile", "tester", false);
  expect(await progress.blob.text()).not.toContain("[Event");
  expect(await dest.core("restoreFile", "tester", progress.blob)).toMatchObject({ unknown_games: 1, puzzle_attempts: 1 });
});

it("checks file sizes before reading and handles invalid JSON without writing", async () => {
  const { core } = await setUp();
  const large = { size: 257 * 1024 ** 2, text() { throw new Error("Should not read"); } };
  await expect(core("restoreFile", "tester", large)).rejects.toThrow("256 MiB");
  await expect(core("importPgn", "tester", "Tester", large)).rejects.toThrow("64 MiB");
  await expect(core("restoreFile", "tester", new Blob(["{"]))).rejects.toThrow("JSON backup");
});

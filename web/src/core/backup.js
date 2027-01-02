// Backup of what the player made: notes, tags, saved filters and puzzle history,
// in the format of user_data.py, so files move between the two versions. This
// version adds engine analyses, which took this computer a long time to make;
// the Python version ignores them.
//
// Importing merges: nothing is deleted, and of two notes or filters the one
// edited last stays.

import { cleanTags, nowIso } from "./archive.js";
import { done, startingWith, transact } from "./db.js";
import { cleanFilters } from "./filters.js";
import { readBoards, replay } from "./pgn.js";
import { cleanStudy, matchesAnchor, studyKey } from "./studies.js";
import { cleanRepertoire } from "./repertoire.js";
import { cleanTraining } from "./training.js";
import { RESULTS } from "./puzzle-history.js";
import { gradeGame } from "./quality.js";
import { PORTABLE, mergeLibrary, prepareLibrary, snapshotLibrary } from "./portable.js";

const FORMAT = "chess-archive-user-data", VERSION = 1;

// Count committed records in one snapshot. Avoid reading PGNs or engine lines.
export async function profileSummary(archive, profile) {
  const [games, runs, puzzles, studies, repertoire, sets] = await transact(
    archive.db, ["games", "analyses", "puzzle_history", "studies", "repertoire", "training"], "readonly", (tx) => Promise.all([
      done(tx.objectStore("games").index("profile").count(profile)),
      done(tx.objectStore("analyses").index("profile").getAllKeys(profile)),
      done(tx.objectStore("puzzle_history").count(startingWith(profile))),
      done(tx.objectStore("studies").getAll(startingWith(profile))),
      done(tx.objectStore("repertoire").count(startingWith(profile))),
      done(tx.objectStore("training").count(startingWith(profile, "set"))),
    ]));
  return { games, analyzed: new Set(runs.map(([id]) => id)).size, puzzles, positions: studies.length, repertoire, sets,
    drills: studies.reduce((sum, s) => sum + s.reviews.length, 0),
    practice: studies.reduce((sum, s) => sum + s.attempts.length, 0) };
}

export async function exportUserData(archive, profile, full = false) {
  const stores = ["profiles", "games", "notes_tags", "saved_filters", "puzzle_history", "analyses", "studies", "repertoire", "training"];
  if (full) stores.push("pgns");
  const [{ username, lichess_username }, annotations, filters, attempts, analyses, studies, repertoire, training, snapshot] = await transact(
    archive.db, stores, "readonly", (tx) => Promise.all([
      done(tx.objectStore("profiles").get(profile)),
      done(tx.objectStore("notes_tags").index("profile").getAll(profile)),
      done(tx.objectStore("saved_filters").getAll(startingWith(profile))),
      done(tx.objectStore("puzzle_history").getAll(startingWith(profile))),
      done(tx.objectStore("analyses").index("profile").getAll(profile)),
      done(tx.objectStore("studies").getAll(startingWith(profile))),
      done(tx.objectStore("repertoire").getAll(startingWith(profile))),
      done(tx.objectStore("training").getAll(startingWith(profile))),
      done(tx.objectStore("games").index("profile").getAll(profile)).then(async (rows) =>
        ({ rows, library: full ? await snapshotLibrary(tx, rows) : null })),
    ]));
  const games = new Map(snapshot.rows.map((game, index) => [game.id, { ...game, index }]));
  // The portable file uses local array offsets even for games without a URL.
  const address = (id) => full ? { game_index: games.get(id).index, pgn_sha256: games.get(id).pgn_sha256 }
    : { url: games.get(id).url ?? null, uuid: games.get(id).uuid ?? null };
  const byTime = (a, b) => games.get(a.game_id).sort_time - games.get(b.game_id).sort_time;
  return {
    format: full ? PORTABLE : FORMAT, version: VERSION, username, exported_at: nowIso(),
    ...(full && { library: snapshot.library, lichess_username: lichess_username ?? "" }),
    training: training.map(({ profile, ...record }) => record),
    repertoire: repertoire.map(({ root, path, choices, attempts, updated, versions }) => ({ root, path, choices, attempts, updated, versions })),
    studies: studies.map(({ profile, game_id, ...study }) => ({ ...address(game_id), ...study })),
    games: annotations.sort(byTime).map((item) => ({
      ...address(item.game_id), note: item.note, note_updated_at: item.updated_at, tags: item.tags,
    })),
    saved_filters: filters.map(({ name, params, saved_at }) => ({ name, params, saved_at })),
    puzzle_attempts: attempts.sort((a, b) => a.attempted_at - b.attempted_at)
      .map(({ position, result, attempted_at, time_taken_ms, test }) =>
        ({ position, result, attempted_at, time_taken_ms, ...(test && { test }) })),
    analyses: analyses.sort(byTime).map(({ game_id, pgn_sha256, engine, depth, created_at, capped, rows }) => ({
      ...address(game_id), pgn_sha256, engine, depth, created_at, capped,
      // Only what the engine said; the grades follow from it.
      scores: rows.map((row) => [row.eval_cp, row.mate_in, row.best_move_uci, row.best_line]),
    })),
  };
}

// --- Checking a file -------------------------------------------------------

const isText = (value, max) => typeof value === "string" && value.length <= max;
const isTextOrNull = (value, max) => value === undefined || value === null || isText(value, max);
const isWhole = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const isWholeOrNull = (value) => value === null || isWhole(value, -1e6, 1e6);

const CHECKS = {
  games: (item) => isTextOrNull(item.url, 500) && isTextOrNull(item.uuid, 100) && isTextOrNull(item.note, 20_000)
    && isTextOrNull(item.note_updated_at, 40) && Array.isArray(item.tags ?? []) && (item.tags ?? []).every((tag) => isText(tag, 50)),
  saved_filters: (item) => isText(item.name, 60) && item.name.trim() !== "" && isText(item.saved_at, 40)
    && typeof item.params === "object" && item.params !== null && !Array.isArray(item.params) && Boolean(cleanFilters(item.params)),
  puzzle_attempts: (item) => isText(item.position, 120) && item.position !== "" && RESULTS.includes(item.result)
    && (item.test === undefined || (isText(item.test, 40) && item.test.trim().length > 0))
    && Number.isFinite(item.attempted_at) && item.attempted_at > 0
    && (item.time_taken_ms === undefined || item.time_taken_ms === null || isWhole(item.time_taken_ms, 0, 1e12)),
  analyses: (item) => isTextOrNull(item.url, 500) && isTextOrNull(item.uuid, 100) && isText(item.pgn_sha256, 64)
    && isText(item.engine, 100) && isWhole(item.depth, 1, 100) && isText(item.created_at, 40) && isWhole(item.capped, 0, 1e6)
    && Array.isArray(item.scores) && item.scores.every((score) => Array.isArray(score) && isWholeOrNull(score[0])
      && isWholeOrNull(score[1]) && isTextOrNull(score[2], 5) && isTextOrNull(score[3], 200)),
};

/** Throws unless this is a complete backup file. */
function checkBackup(data) {
  if (data?.format !== FORMAT && data?.format !== PORTABLE) throw new Error("That file isn't a user data backup.");
  if (data.version !== VERSION) throw new Error(`This backup has version ${data.version}, which this app can't read.`);
  if (data.format === PORTABLE && ![data.studies, data.training, data.repertoire, data.analyses].every(Array.isArray)) {
    throw new Error("This full backup is missing part of the profile.");
  }
  if (data.studies !== undefined && !Array.isArray(data.studies)) throw new Error("Invalid studies in backup.");
  if (data.repertoire !== undefined && !Array.isArray(data.repertoire)) throw new Error("Invalid repertoire in backup.");
  if (data.training !== undefined && !Array.isArray(data.training)) throw new Error("Invalid puzzle sets in backup.");
  for (const [part, check] of Object.entries(CHECKS)) {
    if (part === "analyses" && data[part] === undefined) continue; // from the Python version
    if (!Array.isArray(data[part])) throw new Error(`The backup is damaged: it has no ${part}.`);
    data[part].forEach((item, i) => {
      let good = false, reason = "";
      try { good = typeof item === "object" && item !== null && check(item); } catch (error) { reason = ` (${error.message})`; }
      if (!good) throw new Error(`The backup is damaged: item ${i + 1} of ${part} isn't valid${reason}.`);
    });
  }
}

// --- Importing -------------------------------------------------------------

const sorted = (params) => JSON.stringify(Object.entries(params).sort());

/** Merge a backup file and count what it added. */
export async function importUserData(archive, profile, data) {
  checkBackup(data);
  const library = data.format === PORTABLE ? await prepareLibrary(data) : null;
  const counts = { notes: 0, tags: 0, saved_filters: 0, puzzle_attempts: 0, analyses: 0, kept_newer: 0, unknown_games: 0 };
  const uuids = new Map(), urls = new Map();
  for (const game of library ? [] : await archive.games(profile)) {
    if (game.uuid) uuids.set(game.uuid, game);
    if (game.url) urls.set(game.url, game);
  }
  const unknown = new Set();
  const find = (item) => {
    if (library) {
      if (!isWhole(item.game_index, 0, library.length - 1) || item.pgn_sha256 !== data.library[item.game_index].pgn_sha256) {
        throw new Error("Invalid game reference in full backup.");
      }
      return library[item.game_index];
    }
    const game = uuids.get(item.uuid) ?? urls.get(item.url);
    if (!game) unknown.add(item.uuid ?? item.url);
    return game;
  };

  // Grading an analysis needs the game's moves, so prepare them before the transaction.
  const analyses = [], runs = new Set();
  for (const item of data.analyses ?? []) {
    const game = find(item);
    if (library) {
      const key = item.game_index + "/" + item.depth;
      if (runs.has(key)) throw new Error("Duplicate analysis in full backup.");
      runs.add(key);
    }
    if (!game || game.pgn_sha256 !== item.pgn_sha256) continue;
    const { boards, ucis } = readBoards(game.pgn ?? (await archive.get("pgns", game.id)).pgn);
    if (!boards.length || boards.length !== item.scores.length) {
      if (library) throw new Error("Analysis length does not match its game.");
      continue;
    }
    const scores = item.scores.map(([cp, mate, best, line]) => ({ cp, mate, best: best ?? null, line: line ?? null }));
    const { pgn_sha256, engine, depth, created_at, capped } = item;
    analyses.push({ game, profile, pgn_sha256, engine, depth, created_at, capped, rows: gradeGame(boards, ucis, scores) });
  }

  const studies = [], checked = new Map();
  for (const item of data.studies ?? []) {
    const study = cleanStudy(item);
    const game = find(item);
    if (!game) continue;
    // Keep older revisions detached. The player can explicitly reattach them.
    if (game.pgn_sha256 === study.revision) {
      if (!checked.has(game)) checked.set(game, replay(game.pgn ?? (await archive.get("pgns", game.id)).pgn));
      if (!matchesAnchor(checked.get(game), study)) throw new Error("A saved position does not match its game.");
    }
    studies.push({ ...study, game, profile });
  }
  const repertoire = (data.repertoire ?? []).map(cleanRepertoire);
  const training = (data.training ?? []).map(cleanTraining);
  const stores = ["notes_tags", "saved_filters", "puzzle_history", "analyses", "studies", "repertoire", "training"];
  if (library) stores.push("profiles", "games", "pgns");
  await transact(archive.db, stores, "readwrite", async (tx) => {
    if (library) await mergeLibrary(tx, profile, library, data.lichess_username, counts);
    for (const row of training) {
      const store = tx.objectStore("training");
      const old = await done(store.get([profile, row.kind, row.id]));
      if (old && old.updated >= row.updated) {
        if (old.updated > row.updated) counts.kept_newer++;
        continue;
      }
      store.put({ ...row, profile });
      if (row.kind === "seen" || row.kind === "slip") continue;
      const field = row.kind === "set" ? "sets" : "labels";
      counts[field] = (counts[field] ?? 0) + 1;
    }
    for (const row of repertoire) {
      const store = tx.objectStore("repertoire");
      const old = await done(store.get([profile, row.key]));
      if (old && old.updated >= row.updated) {
        if (old.updated > row.updated) counts.kept_newer++;
        continue;
      }
      store.put({ ...row, profile });
      counts.repertoire = (counts.repertoire ?? 0) + 1;
    }
    for (const { game, ...fields } of studies) {
      const study = { ...fields, game_id: game.id };
      const store = tx.objectStore("studies");
      const old = await done(store.get(studyKey(profile, study.game_id, study)));
      if (old && old.updated >= study.updated) {
        if (old.updated > study.updated) counts.kept_newer++;
        continue;
      }
      store.put(study);
      counts.studies = (counts.studies ?? 0) + 1;
    }
    for (const item of data.games) {
      const game = find(item);
      if (!game) continue;
      const store = tx.objectStore("notes_tags");
      const old = await done(store.get(game.id)) ?? { game_id: game.id, profile, note: null, updated_at: null, tags: [] };
      const tags = cleanTags([...old.tags, ...item.tags ?? []]);
      const record = { ...old, tags };
      counts.tags += tags.length - old.tags.length;
      if (item.note?.trim() && item.note !== old.note) {
        const updated_at = item.note_updated_at ?? "";
        if (old.note && (old.updated_at ?? "") >= updated_at) {
          counts.kept_newer++;
        } else {
          Object.assign(record, { note: item.note, updated_at });
          counts.notes++;
        }
      }
      if (record.note || tags.length) store.put(record);
    }
    for (const item of data.saved_filters) {
      const store = tx.objectStore("saved_filters");
      const name = item.name.trim(), params = cleanFilters(item.params);
      const old = await done(store.get([profile, name.toLowerCase()]));
      if (old && sorted(old.params) === sorted(params)) continue;
      if (old && old.saved_at >= item.saved_at) { counts.kept_newer++; continue; }
      store.put({ profile, key: name.toLowerCase(), name, params, saved_at: item.saved_at });
      counts.saved_filters++;
    }
    for (const { position, result, attempted_at, time_taken_ms = null, test } of data.puzzle_attempts) {
      const store = tx.objectStore("puzzle_history");
      if (await done(store.getKey([profile, position, attempted_at]))) continue;
      store.put({ profile, position, result, attempted_at, time_taken_ms, ...(test && { test }) });
      counts.puzzle_attempts++;
    }
    for (const { game, ...run } of analyses) {
      if (game.pgn_sha256 !== run.pgn_sha256) continue;
      run.game_id = game.id;
      const store = tx.objectStore("analyses");
      if (await done(store.getKey([run.game_id, run.depth]))) continue;
      store.put(run);
      counts.analyses++;
    }
  });
  counts.unknown_games = unknown.size;
  archive.changed(profile);
  if (library) {
    // Derived indexes are rebuildable. Never report a committed restore as lost.
    try { await archive.indexPositions(profile); }
    catch { counts.indexPending = true; }
  }
  return counts;
}

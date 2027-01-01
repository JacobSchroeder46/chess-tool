// One browser profile, independent of database IDs, sync cursors and derived indexes.
import { sha256 } from "./archive.js";
import { done } from "./db.js";
import { splitPgn, moveColumns } from "./pgn.js";
import { USERNAME } from "./records.js";

export const PORTABLE = "chess-archive-profile";
const MiB = 1024 * 1024;

// Check before allocating the full text. The export uses the same ceiling so
// we never offer a file that this importer would refuse because of its size.
export function checkFile(file, kind) {
  const limit = kind === "PGN" ? 64 : 256;
  if (typeof file?.text !== "function" || (kind === "backup" && file.size === 0)) throw new Error(`Choose a nonempty ${kind} file.`);
  if (file.size > limit * MiB) throw new Error(`The ${kind} file exceeds the ${limit} MiB limit.`);
}

export async function readBackupFile(file) {
  checkFile(file, "backup");
  let data;
  try { data = JSON.parse(await file.text()); }
  catch { throw new Error("Could not read this JSON backup. Check that the download finished."); }
  if (!data || typeof data !== "object" || Array.isArray(data)
    || (data.username !== undefined && (typeof data.username !== "string" || !USERNAME.test(data.username)))) {
    throw new Error("Invalid backup or profile name.");
  }
  return data;
}

export function backupDownload(data) {
  const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
  checkFile(blob, "backup");
  return { blob, username: data.username, exported_at: data.exported_at };
}

// Some API metadata (e.g. the exact finish time) cannot be recovered from PGN.
// Only retain these fields. Never accept local IDs, indexes or sync state.
const fields = ["source", "uuid", "url", "month", "start_time", "end_time", "sort_time",
  "time_class", "time_control", "rules", "white", "black", "white_rating", "black_rating",
  "color", "result", "result_detail", "eco", "opening", "rating_change", "pgn_sha256"];
const metadata = (g) => Object.fromEntries(fields.map((key) => [key, g[key] ?? null]));
const text = (s, n) => typeof s === "string" && s.length <= n;
const optional = (s, n) => s === null || text(s, n);
const time = (value) => Number.isFinite(value) && Math.abs(value) < 8.64e12;

function validate(g, index) {
  const valid = g && ["chesscom", "lichess"].includes(g.source)
    && optional(g.uuid, 100) && optional(g.url, 500)
    && (g.url === null || (g.source === "lichess" ? /^https:\/\/lichess\.org\/\w{8,12}$/
      : /^https:\/\/(?:www\.)?chess\.com\/(?:[\w-]+\/)*[\w-]+$/).test(g.url))
    && (g.month === null || (text(g.month, 7) && /^\d{4}-(0[1-9]|1[0-2])$/.test(g.month)))
    && time(g.sort_time) && [g.start_time, g.end_time].every((v) => v === null || time(v))
    && [g.white_rating, g.black_rating, g.rating_change].every((v) => v === null || Number.isSafeInteger(v))
    && [g.time_class, g.time_control, g.rules, g.white, g.black].every((v) => text(v, 256))
    && [null, "white", "black"].includes(g.color) && [null, "win", "draw", "loss"].includes(g.result)
    && optional(g.eco, 50) && optional(g.opening, 1000) && optional(g.result_detail, 100)
    && text(g.pgn_sha256, 64) && /^[a-f0-9]{64}$/.test(g.pgn_sha256)
    && text(g.pgn, 4 * MiB) && /^\[\w+\s+"/.test(g.pgn);
  if (!valid) throw new Error(`Invalid game ${index + 1} in the full backup.`);
}

// Called in the same snapshot as notes, attempts, studies and engine runs.
export async function snapshotLibrary(tx, games) {
  const store = tx.objectStore("pgns");
  return Promise.all(games.map(async (game, i) => {
    const row = { ...metadata(game), pgn: (await done(store.get(game.id)))?.pgn };
    validate(row, i);
    return row;
  }));
}

export async function prepareLibrary(data) {
  if (!Array.isArray(data.library) || !text(data.username, 64) || !USERNAME.test(data.username)
    || !text(data.lichess_username, 64) || (data.lichess_username && !USERNAME.test(data.lichess_username))) {
    throw new Error("This full backup is missing its library or profile information.");
  }
  const games = [], ids = new Set(), urls = new Set();
  for (const [i, row] of data.library.entries()) {
    validate(row, i);
    if ((row.uuid && ids.has(row.uuid)) || (row.url && urls.has(row.url))) {
      throw new Error(`Duplicate game in backup at game ${i + 1}.`);
    }
    ids.add(row.uuid);
    urls.add(row.url);
    const { pgn } = row;
    if (await sha256(pgn) !== row.pgn_sha256) throw new Error(`Game ${i + 1} is damaged. Its PGN checksum does not match.`);
    const { headers, movetext } = splitPgn(pgn);
    games.push({ ...metadata(row), pgn, has_clk: /\[%clk\s/.test(pgn),
      ...moveColumns(headers, movetext, row.color, row.time_class) });
  }
  return games;
}

// Resolve references inside the write transaction so another tab cannot
// replace a game between matching its revision and attaching saved analyses.
export async function mergeLibrary(tx, profile, games, lichess, counts) {
  const profiles = tx.objectStore("profiles"), store = tx.objectStore("games");
  const owner = await done(profiles.get(profile));
  if (!owner) throw new Error("Choose a profile before restoring.");
  if (lichess && !owner.lichess_username) profiles.put({ ...owner, lichess_username: lichess });
  const ids = new Map(), urls = new Map(), unlinked = new Map(), matched = new Set();
  for (const g of await done(store.index("profile").getAll(profile))) {
    if (g.uuid) ids.set(g.uuid, g);
    if (g.url) urls.set(g.url, g);
    if (!g.uuid && !g.url) {
      if (!unlinked.has(g.pgn_sha256)) unlinked.set(g.pgn_sha256, []);
      unlinked.get(g.pgn_sha256).push(g);
    }
  }
  counts.games = counts.existing = counts.different = 0;
  for (const game of games) {
    const a = ids.get(game.uuid), b = urls.get(game.url);
    if (a && b && a.id !== b.id) throw new Error("Conflicting game links. No changes were saved.");
    const old = a ?? b ?? (!game.uuid && !game.url ? unlinked.get(game.pgn_sha256)?.shift() : null);
    if (old) {
      if (matched.has(old.id)) throw new Error("Two games match the same local record. No changes were saved.");
      matched.add(old.id);
      if (old.pgn_sha256 !== game.pgn_sha256) counts.different++;
      game.id = old.id;
      game.pgn_sha256 = old.pgn_sha256;
      counts.existing++;
      continue;
    }
    const { pgn, ...record } = game;
    if (!record.uuid) delete record.uuid;
    if (!record.url) delete record.url;
    game.id = await done(store.add({ ...record, profile, index_version: 0, skipped: null, novelty_ply: null,
      novelty_checked: false, endgames: [], min_pieces: null }));
    tx.objectStore("pgns").add({ game_id: game.id, pgn });
    counts.games++;
  }
}

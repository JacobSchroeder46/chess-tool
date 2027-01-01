// The browser database. The stores correspond to the tables of archive.db.

export const DB_NAME = "chess-archive";
const DB_VERSION = 4;

// `profile` is always the lower-case username, so that lookups ignore case.
const STORES = {
  // {key, username, lichess_username}
  profiles: { keyPath: "key" },
  // Months already downloaded from Chess.com: {profile, month, sha256, game_count, checked_at}
  months: { keyPath: ["profile", "month"] },
  // Start of the newest game received per Lichess player: {profile, player, newest_ms}
  lichess_syncs: { keyPath: ["profile", "player"] },
  // The columns of records.js, pgn_sha256, and what the position index knows (see
  // Archive.indexPositions). Kept without the PGN, so that the list loads fast.
  games: {
    keyPath: "id", autoIncrement: true,
    indexes: {
      profile: ["profile"],
      uuid: [["profile", "uuid"], { unique: true }], url: [["profile", "url"], { unique: true }],
    },
  },
  pgns: { keyPath: "game_id" }, // {game_id, pgn}
  // One record per game with one array item per position: X-FEN, Zobrist hash, pawn
  // hash, material, piece count and endgame class.
  positions: { keyPath: "game_id", indexes: { zobrist: ["zobrist", { multiEntry: true }] } },
  // One Stockfish run: {game_id, depth, profile, pgn_sha256, engine, created_at, capped, rows}
  analyses: { keyPath: ["game_id", "depth"], indexes: { profile: ["profile"] } },
  notes_tags: { keyPath: "game_id", indexes: { profile: ["profile"] } }, // {game_id, profile, note, updated_at, tags}
  saved_filters: { keyPath: ["profile", "key"] }, // {profile, key, name, params, saved_at}
  // Every attempt; when a puzzle comes back is worked out from them.
  puzzle_history: { keyPath: ["profile", "position", "attempted_at"] }, // and {result, time_taken_ms}
  // The path is a sequence of UCI moves from the archived ply. A sync that
  // replaces a PGN leaves the old revision available for manual reattachment.
  studies: { keyPath: ["profile", "game_id", "revision", "ply", "path"] },
  repertoire: { keyPath: ["profile", "key"] },
  training: { keyPath: ["profile", "kind", "id"] },
};

/** The result of a request, as a promise. */
export const done = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export function openDatabase(name = DB_NAME) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, DB_VERSION);
    request.onupgradeneeded = () => {
      // Only creates what is missing, so later versions can add to the list above.
      for (const [store, { indexes = {}, ...options }] of Object.entries(STORES)) {
        if (request.result.objectStoreNames.contains(store)) continue;
        const created = request.result.createObjectStore(store, options);
        for (const [index, [keyPath, settings]] of Object.entries(indexes)) created.createIndex(index, keyPath, settings);
      }
    };
    request.onsuccess = () => {
      // Let a newer version of the app in another tab upgrade the database.
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
}

/**
 * Run work(tx) in one transaction and resolve once it is safely stored. If work
 * throws, nothing is stored. Inside it, only wait for database requests: the
 * browser ends a transaction that waits for anything else.
 */
export async function transact(db, stores, mode, work) {
  const tx = db.transaction(stores, mode);
  const finished = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error ?? new Error("The database transaction was aborted"));
  });
  let result;
  try {
    result = await work(tx);
  } catch (error) {
    finished.catch(() => {}); // the first error is the one worth reporting
    try { tx.abort(); } catch { /* it has ended already */ }
    throw error;
  }
  await finished;
  return result;
}

/** Every key that starts with these parts, for stores with a compound key. */
export const startingWith = (...parts) => IDBKeyRange.bound(parts, [...parts, []]);

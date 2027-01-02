// Everything the app stores and looks up. Follows chess_archive.py and
// position_index.py, on IndexedDB instead of SQLite.

import { summarizeGameClocks } from "./clock.js";
import { summarizeGame } from "./coaching.js";
import { summarizeGameEndgames } from "./endgames.js";
import { summarizeGameStructures } from "./structures.js";
import { summarizeCourse } from "./game-course.js";
import { done, startingWith, transact } from "./db.js";
import { SCRAMBLE_WINS, cleanFilters, selectGames } from "./filters.js";
import { moveDurations, readPositions, replay } from "./pgn.js";
import { parsePosition } from "./position.js";
import { USERNAME, readChesscomRecord } from "./records.js";
import { capped, scoreText, tenth, whiteChance } from "./quality.js";

const INDEXER_VERSION = 1; // raise this when the stored values change, to re-index every game
const BATCH = 25; // games per transaction while indexing

const LIST_COLUMNS = ["id", "url", "source", "end_time", "time_class", "time_control", "rules", "white", "white_rating",
  "black", "black_rating", "color", "result", "result_detail", "eco", "opening", "has_clk", "own_moves", "low_clock_moves", "tags"];
const NOT_INDEXED = { index_version: 0, skipped: null, novelty_ply: null, novelty_checked: false, endgames: [], min_pieces: null };

/** A time as the Python version writes it, so that the two compare as text. */
export const nowIso = () => new Date().toISOString().replace(/\.\d+Z$/, "+00:00");

export async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const keyOf = (name) => name.toLowerCase();
/** The deepest analysis of a game, inside a transaction. */
async function deepest(tx, id) {
  const cursor = await done(tx.objectStore("analyses").openCursor(startingWith(id), "prev"));
  return cursor?.value;
}

const byName = (a, b) => a.localeCompare(b, undefined, { sensitivity: "base" });

/** Tidy tags: no surplus spaces, no empty ones, none twice. */
export function cleanTags(tags) {
  const result = new Map();
  for (const tag of tags) {
    const clean = tag.trim().split(/\s+/).join(" ");
    if (clean && !result.has(clean.toLowerCase())) result.set(clean.toLowerCase(), clean);
  }
  return [...result.values()].sort(byName);
}

function mostCommon(values) {
  const counts = new Map();
  for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).map(([value]) => value);
}

export class Archive {
  /** `onChange(profile)` is called after anything in a profile's game list changed. */
  constructor(db, onChange = () => {}) {
    this.db = db;
    this.onChange = onChange;
    this.lists = new Map(); // profile -> promise of its games, to filter without reading them again
    this.computed = { summaries: new Map(), lines: new Map(), tactics: new Map(), weekly: new Map(), clocks: new Map(), endgames: new Map(), structures: new Map(), course: new Map() }; // profile -> what compute() found last time
  }

  /** Forget the games in memory, because the database has changed. */
  forget(profile) {
    this.lists.delete(profile);
  }

  changed(profile) {
    this.forget(profile);
    this.onChange(profile);
  }

  /** Every game of a profile with its tags, without PGN. Don't modify the result. */
  games(profile) {
    let list = this.lists.get(profile);
    if (!list) {
      list = this.loadGames(profile);
      this.lists.set(profile, list);
      list.catch(() => this.forget(profile));
    }
    return list;
  }

  loadGames(profile) {
    return transact(this.db, ["games", "notes_tags"], "readonly", async (tx) => {
      const [games, annotations] = await Promise.all(
        ["games", "notes_tags"].map((store) => done(tx.objectStore(store).index("profile").getAll(profile))));
      const tags = new Map(annotations.map((item) => [item.game_id, item.tags]));
      return games.map((game) => ({ ...game, tags: tags.get(game.id) ?? [] }));
    });
  }

  get(store, key) {
    return transact(this.db, [store], "readonly", (tx) => done(tx.objectStore(store).get(key)));
  }

  // --- Profiles ------------------------------------------------------------

  listProfiles() {
    return transact(this.db, ["profiles"], "readonly", (tx) => done(tx.objectStore("profiles").getAll()));
  }

  async createProfile(username) {
    username = username.trim();
    if (!USERNAME.test(username)) throw new Error("Usernames use only letters, digits, '_' and '-'");
    const profile = { key: keyOf(username), username, lichess_username: "" };
    await transact(this.db, ["profiles", "saved_filters"], "readwrite", async (tx) => {
      if (await done(tx.objectStore("profiles").get(profile.key))) throw new Error(`There is already a profile for '${username}'`);
      tx.objectStore("profiles").put(profile);
      // No date, so that the player's own version in a backup always counts as newer.
      tx.objectStore("saved_filters").put(
        { profile: profile.key, key: "scramble wins", name: "Scramble wins", params: SCRAMBLE_WINS, saved_at: "" });
    });
    return profile;
  }

  rememberLichessName(profile, name) {
    return transact(this.db, ["profiles"], "readwrite", async (tx) => {
      const stored = await done(tx.objectStore("profiles").get(profile));
      tx.objectStore("profiles").put({ ...stored, lichess_username: name });
    });
  }

  // --- Adding games --------------------------------------------------------

  /**
   * Store games in one transaction, together with extra(tx). decide(old, new)
   * says what to do with a game that is here already: "update", or "keep".
   * Updating never changes a game's id, so notes stay attached to it.
   */
  async storeGames(profile, games, decide, extra = () => {}) {
    const known = await this.games(profile);
    const uuids = new Map(), urls = new Map();
    const remember = (game) => {
      if (game.uuid) uuids.set(game.uuid, game);
      if (game.url) urls.set(game.url, game);
    };
    known.forEach(remember);
    // Hash first: a transaction can't wait for that.
    const hashes = await Promise.all(games.map(({ pgn }) => sha256(pgn)));
    const counts = { new: 0, changed: 0, already_here: 0 };
    await transact(this.db, ["games", "pgns", "positions", "analyses", "months", "lichess_syncs"], "readwrite", async (tx) => {
      const store = (name) => tx.objectStore(name);
      for (const [i, { pgn, ...columns }] of games.entries()) {
        const old = (columns.uuid && uuids.get(columns.uuid)) || (columns.url && urls.get(columns.url));
        const game = { ...columns, profile, pgn_sha256: hashes[i] };
        // IndexedDB leaves games without these out of the indexes, but refuses null.
        for (const name of ["uuid", "url"]) if (!game[name]) delete game[name];
        if (!old) {
          Object.assign(game, NOT_INDEXED);
          game.id = await done(store("games").add(game));
          counts.new++;
        } else if (decide(old, game) === "update") {
          const { tags, ...stored } = old;
          const moved = old.pgn_sha256 !== game.pgn_sha256;
          Object.assign(game, { ...stored, ...game, ...(moved ? NOT_INDEXED : {}) });
          if (moved) { // these describe the old moves
            store("positions").delete(game.id);
            store("analyses").delete(startingWith(game.id));
          }
          store("games").put(game);
          counts.changed++;
        } else {
          counts.already_here++;
          continue;
        }
        store("pgns").put({ game_id: game.id, pgn });
        remember(game);
      }
      await extra(tx);
    });
    if (counts.new || counts.changed) this.changed(profile);
    return counts;
  }

  getMonths(profile) {
    return transact(this.db, ["months"], "readonly", (tx) => done(tx.objectStore("months").getAll(startingWith(profile))));
  }

  /** Store a monthly archive of the Chess.com API, and that it has been read. */
  async storeMonth(profile, username, month, records, entry) {
    const games = [], seen = new Set();
    let skipped = 0;
    for (const record of records) {
      const { game } = readChesscomRecord(record, month, username);
      if (!game) { skipped++; continue; }
      const id = game.uuid ?? game.url ?? game.pgn;
      if (seen.has(id)) continue; // a second copy: the first one wins
      seen.add(id);
      game.record_hash = await sha256(JSON.stringify(record));
      games.push(game);
    }
    const decide = (old, game) => (old.record_hash === game.record_hash || (old.month && old.month < month) ? "keep" : "update");
    const counts = await this.storeGames(profile, games, decide,
      (tx) => { tx.objectStore("months").put({ profile, month, ...entry }); });
    return { ...counts, skipped };
  }

  // --- Position index ------------------------------------------------------

  /** Index games that are new or whose moves changed, oldest first. */
  async indexPositions(profile, onProgress = () => {}) {
    const result = { indexed: 0, unchanged: 0, unsupported: 0, incomplete: 0 };
    const games = [...await this.games(profile)].sort((a, b) => a.sort_time - b.sort_time || a.id - b.id);
    const pending = games.filter((game) => game.index_version !== INDEXER_VERSION);
    result.unchanged = games.length - pending.length;
    for (let i = 0; i < pending.length; i += BATCH) {
      const ids = pending.slice(i, i + BATCH).map((game) => game.id);
      const read = [...(await this.pgns(ids)).values()].map(readPositions);
      await transact(this.db, ["games", "positions"], "readwrite", async (tx) => {
        for (const [n, { skipped, incomplete, ...positions }] of read.entries()) {
          const game = await done(tx.objectStore("games").get(ids[n]));
          tx.objectStore("positions").put({ game_id: game.id, ...positions });
          tx.objectStore("games").put({
            ...game, index_version: INDEXER_VERSION, skipped, novelty_ply: null, novelty_checked: false,
            // Repeated here, so that filtering doesn't have to read every position.
            endgames: [...new Set(positions.endgame)].filter((name) => name !== "none"),
            min_pieces: positions.piece_count.length ? Math.min(...positions.piece_count) : null,
          });
          if (skipped) result.unsupported++;
          else result.indexed++;
          if (incomplete) result.incomplete++;
        }
      });
      this.forget(profile);
      onProgress(Math.min(i + BATCH, pending.length), pending.length);
    }
    await this.updateNovelties(profile);
    if (pending.length) this.changed(profile);
    return result;
  }

  /**
   * Set each game's novelty ply: its first position in none of the earlier games.
   * Recomputed for all games, because an older game that is added later can take
   * a novelty away from a newer one. Transpositions count as known.
   */
  async updateNovelties(profile) {
    const games = [...await this.games(profile)].sort((a, b) => a.sort_time - b.sort_time || a.id - b.id);
    if (games.every((game) => game.novelty_checked)) return;
    const seen = new Set(), found = [];
    for (let i = 0; i < games.length; i += 200) {
      const part = games.slice(i, i + 200);
      const rows = await transact(this.db, ["positions"], "readonly",
        (tx) => Promise.all(part.map(({ id }) => done(tx.objectStore("positions").get(id)))));
      part.forEach((game, n) => {
        let novelty = null;
        rows[n]?.zobrist.forEach((hash, ply) => {
          // Ply 0 is where the game was set up, not something a player chose.
          if (ply && novelty === null && !seen.has(hash)) novelty = ply;
          seen.add(hash);
        });
        if (!game.novelty_checked || game.novelty_ply !== novelty) found.push([game.id, novelty]);
      });
    }
    await transact(this.db, ["games"], "readwrite", async (tx) => {
      const store = tx.objectStore("games");
      for (const [id, novelty] of found) {
        store.put({ ...await done(store.get(id)), novelty_ply: novelty, novelty_checked: true });
      }
    });
    this.changed(profile);
  }

  // --- Searching -----------------------------------------------------------

  /** Games matching the filters of the form, newest first. */
  async find(profile, params) {
    const filters = cleanFilters(params);
    const games = await this.games(profile);
    const analyzed = filters.analyzed ? await this.analyzedDepths(profile) : null;
    if (!filters.position) return selectGames(games, filters, undefined, undefined, analyzed);
    const hash = parsePosition(filters.position);
    const ids = await transact(this.db, ["positions"], "readonly",
      (tx) => done(tx.objectStore("positions").index("zobrist").getAllKeys(hash)));
    return selectGames(games, filters, new Set(ids), undefined, analyzed);
  }

  async search(profile, params, limit, offset) {
    const [found, depths] = await Promise.all([this.find(profile, params), this.analyzedDepths(profile)]);
    const games = found.slice(offset, offset + limit).map((game) => ({
      ...Object.fromEntries(LIST_COLUMNS.map((name) => [name, game[name]])), analyzed: depths.get(game.id) ?? null }));
    if (params.position) { // where in the game to look
      const hash = parsePosition(params.position);
      await transact(this.db, ["positions"], "readonly", (tx) => Promise.all(games.map(async (game) => {
        game.match_ply = (await done(tx.objectStore("positions").get(game.id))).zobrist.indexOf(hash);
      })));
    }
    return { total: found.length, games };
  }

  /** Matching games as a PGN file, oldest first, with their text unmodified. */
  async exportPgn(profile, params) {
    const games = (await this.find(profile, params)).sort((a, b) => a.sort_time - b.sort_time || (a.url ?? "").localeCompare(b.url ?? ""));
    const pgns = await this.pgns(games.map(({ id }) => id));
    return new Blob([...pgns.values()].map((pgn) => `${pgn}\n\n`), { type: "application/x-chess-pgn" });
  }

  /** game id -> PGN, in the order of the ids. */
  async pgns(ids) {
    const found = await transact(this.db, ["pgns"], "readonly",
      (tx) => Promise.all(ids.map((id) => done(tx.objectStore("pgns").get(id)))));
    return new Map(found.map(({ game_id, pgn }) => [game_id, pgn]));
  }

  /** Values to offer in the filter controls. */
  async facets(profile) {
    const games = await this.games(profile);
    return {
      games: games.length, positions_indexed: games.filter((game) => game.index_version).length,
      time_classes: mostCommon(games.map((game) => game.time_class)),
      openings: mostCommon(games.map((game) => game.opening)).slice(0, 300),
      tags: cleanTags(games.flatMap((game) => game.tags)),
    };
  }

  // --- One game ------------------------------------------------------------

  async gameRecord(profile, id) {
    const game = (await this.games(profile)).find((item) => item.id === id);
    if (!game) throw new Error("This game is no longer in the archive");
    return { ...game, pgn: (await this.get("pgns", id)).pgn };
  }

  async getGame(profile, id) {
    const record = await this.gameRecord(profile, id);
    const [annotation, positions, analysis] = await Promise.all(
      [this.get("notes_tags", id), this.get("positions", id), this.getAnalysis(id)]);
    const shown = replay(record.pgn);
    moveDurations(shown.moves, record.time_control, record.time_class).forEach((spent, i) => { shown.moves[i].spent = spent; });
    return {
      ...Object.fromEntries(LIST_COLUMNS.map((name) => [name, record[name]])), ...shown,
      start_time: record.start_time, note: annotation?.note ?? "", analysis, revision: record.pgn_sha256,
      index: positions ? { skipped: record.skipped, novelty_ply: record.novelty_ply, ...positions } : null,
    };
  }

  /** Replace a game's note and tags. Returns the tags as stored. */
  async saveAnnotations(profile, id, note, tags) {
    if (note.length > 20_000) throw new Error("A note can have at most 20,000 characters");
    tags = cleanTags(tags);
    if (tags.length > 30 || tags.some((tag) => tag.length > 50)) throw new Error("At most 30 tags of up to 50 characters each");
    await this.gameRecord(profile, id); // refuses games of another profile
    await transact(this.db, ["notes_tags"], "readwrite", async (tx) => {
      const store = tx.objectStore("notes_tags");
      const old = await done(store.get(id));
      if (!note.trim() && !tags.length) return store.delete(id);
      const updated_at = !note.trim() ? null : old?.note === note ? old.updated_at : nowIso();
      store.put({ game_id: id, profile, note: note.trim() ? note : null, updated_at, tags });
    });
    this.changed(profile);
    return tags;
  }

  // --- Analyses ------------------------------------------------------------

  /** The deepest analysis of a game, with every depth that is stored. */
  async getAnalysis(id) {
    const runs = await transact(this.db, ["analyses"], "readonly", async (tx) => {
      const store = tx.objectStore("analyses");
      const keys = await done(store.getAllKeys(startingWith(id)));
      return keys.length ? { depths: keys.map(([, depth]) => depth), deepest: await done(store.get(keys.at(-1))) } : null;
    });
    if (!runs) return null;
    const { engine, depth, created_at, capped, rows } = runs.deepest;
    return {
      engine, depth, created_at, capped, depths: runs.depths,
      evals: rows.map((row) => {
        const score = { cp: row.eval_cp, mate: row.mate_in, best: row.best_move_uci };
        return {
          text: scoreText(score), white_pct: tenth(whiteChance(score)), best: row.best_line?.split(" ")[0] ?? null,
          eval_cp: row.eval_cp, mate_in: row.mate_in, best_move_uci: row.best_move_uci, cpl: row.cpl, phase: row.phase,
          tags: [row.severity, row.missed].filter(Boolean),
        };
      }),
    };
  }

  /** game id -> deepest analysis, for every analyzed game of a profile. */
  async analyzedDepths(profile) {
    const keys = await transact(this.db, ["analyses"], "readonly",
      (tx) => done(tx.objectStore("analyses").index("profile").getAllKeys(profile)));
    return new Map(keys); // keys are sorted, so the deepest one of a game comes last
  }

  deepestRun(id) {
    return transact(this.db, ["analyses"], "readonly", (tx) => deepest(tx, id));
  }

  /**
   * game id -> summary (see coaching.js), for the games that are analyzed or reach an
   * endgame.
   */
  summaries(profile) {
    return this.compute("summaries", profile, (game, analyzed) => game.color && (analyzed || game.endgames.length),
      (game, run, positions) => summarizeGame(game, run?.rows ?? null, positions ?? null));
  }

  /**
   * game id -> the hash of every position, and if the game is analyzed, White's
   * evaluation of it and what the move before it lost. For the opening tree.
   */
  lines(profile) {
    return this.compute("lines", profile, (game) => game.index_version && !game.skipped, (game, run, { zobrist, fens }) => ({
      zobrist, black_first: fens[0]?.split(" ")[1] === "b",
      evals: run?.rows.map((row) => capped({ cp: row.eval_cp, mate: row.mate_in })) ?? null,
      cpl: run?.rows.map((row) => row.cpl) ?? null, win_drop: run?.rows.map((row) => row.win_drop) ?? null,
    }));
  }

  /**
   * game id -> first middlegame appearance and role per named pawn structure.
   */
  structures(profile) {
    return this.compute("structures", profile, (game) => Boolean(game.color && game.index_version && !game.skipped),
      (game, run, positions) => summarizeGameStructures(game, run, positions));
  }

  /**
   * game id -> detailed endgame entry, slip and playability info per reached class.
   */
  endgames(profile) {
    return this.compute("endgames", profile, (game) => Boolean(game.color && game.endgames.length),
      (game, run, positions) => summarizeGameEndgames(game, run, positions));
  }

  /**
   * game id -> {lead, king, turn, slips, resigned}: leads and comebacks, castling and moves
   * around the king, where a lost game was lost, possible mis-taps, and resigning.
   */
  course(profile) {
    return this.compute("course", profile, (game) => Boolean(game.color && game.index_version && !game.skipped), summarizeCourse);
  }

  /**
   * game id -> usable live clock decisions aligned with Stockfish grades.
   */
  clocks(profile) {
    return this.compute("clocks", profile, (game) => Boolean(game.color && game.time_class !== "daily" && game.has_clk),
      (game, run, _positions, pgn) => summarizeGameClocks(game, run, pgn), true);
  }

  /**
   * game id -> read(game, deepest analysis, positions, pgn) for the wanted games. Reading
   * every analysis takes a while, so it is only done once for each.
   */
  async compute(kind, profile, isWanted, read, withPgn = false) {
    const [games, depths] = await Promise.all([this.games(profile), this.analyzedDepths(profile)]);
    const known = this.computed[kind].get(profile), result = new Map(), missing = [];
    for (const game of games) {
      if (!isWanted(game, depths.has(game.id))) continue;
      const version = [game.pgn_sha256, game.index_version, depths.get(game.id)].join();
      const old = known?.get(game.id);
      if (old?.version !== version) missing.push([game, version]);
      result.set(game.id, old); // keeps the place; replaced below if it is out of date
    }
    const stores = withPgn ? ["analyses", "positions", "pgns"] : ["analyses", "positions"];
    for (let i = 0; i < missing.length; i += 100) {
      await transact(this.db, stores, "readonly", (tx) => Promise.all(missing.slice(i, i + 100).map(async ([game, version]) => {
        const [run, positions, pgnRow] = await Promise.all([
          deepest(tx, game.id),
          done(tx.objectStore("positions").get(game.id)),
          withPgn ? done(tx.objectStore("pgns").get(game.id)) : null,
        ]);
        result.set(game.id, { version, ...read(game, run, positions, pgnRow?.pgn ?? null) });
      })));
    }
    this.computed[kind].set(profile, result);
    return result;
  }

  /** Store an analysis, unless a sync changed the game while it was running. */
  saveAnalysis(profile, id, pgn_sha256, run) {
    return transact(this.db, ["games", "analyses"], "readwrite", async (tx) => {
      const game = await done(tx.objectStore("games").get(id));
      if (game?.pgn_sha256 !== pgn_sha256) return false;
      tx.objectStore("analyses").put({ game_id: id, profile, pgn_sha256, created_at: nowIso(), ...run });
      return true;
    });
  }

  // --- Saved filters -------------------------------------------------------

  async listSavedFilters(profile) {
    const filters = await transact(this.db, ["saved_filters"], "readonly",
      (tx) => done(tx.objectStore("saved_filters").getAll(startingWith(profile))));
    return filters.map(({ name, params }) => ({ name, params }));
  }

  /** Save under a name, replacing a filter of the same name. */
  async saveFilter(profile, name, params) {
    name = name.trim();
    if (!name || name.length > 60) throw new Error("A filter's name needs 1 to 60 characters");
    const filter = { profile, key: keyOf(name), name, params: cleanFilters(params), saved_at: nowIso() };
    await transact(this.db, ["saved_filters"], "readwrite", (tx) => { tx.objectStore("saved_filters").put(filter); });
    return this.listSavedFilters(profile);
  }

  async deleteFilter(profile, name) {
    await transact(this.db, ["saved_filters"], "readwrite",
      (tx) => { tx.objectStore("saved_filters").delete([profile, keyOf(name)]); });
    return this.listSavedFilters(profile);
  }
}

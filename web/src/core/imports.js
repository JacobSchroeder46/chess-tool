// Gets games from Chess.com, Lichess and PGN files into the archive.
//
// Both sites ask for one request at a time, so everything here is serial, and
// jobs.js never runs two imports at once. Progress is saved along the way: an
// interrupted import continues where it stopped.

import { nowIso, sha256 } from "./archive.js";
import { splitGames } from "./pgn.js";
import { USERNAME, readLichessGame, readPgnGame } from "./records.js";

const CHESSCOM = "https://api.chess.com/pub/player";
const LICHESS = "https://lichess.org/api/games/user";
const LICHESS_GAME = "https://lichess.org/game/export";
const RECHECK_LATEST = 2; // newest months, which are asked for on every sync
const MONTH_END_GRACE_MS = 2 * 86_400_000; // allows for time zones and API caching
const MAX_RETRIES = 5;
const RATE_LIMIT_PAUSE = 60; // seconds; Lichess asks for a full minute after a 429
const RATE_LIMIT_TRIES = 3;
const BATCH = 100;
// Correspondence games end long after they began, so the newest stretch is asked
// for again each time. Games already here are simply passed over.
const OVERLAP_MS = 60 * 86_400_000;

/** A message for the user. */
export class ImportProblem extends Error {}
/** Rate limited or offline after all retries: stop, don't try more months. */
class Unavailable extends ImportProblem {}

const defaultSleep = (seconds) => new Promise((resolve) => { setTimeout(resolve, seconds * 1000); });

export function checkUsername(name) {
  if (!USERNAME.test(name.trim())) throw new Error("Usernames use only letters, digits, '_' and '-'");
  return name.trim();
}

// --- Chess.com -------------------------------------------------------------

/** GET text, retrying 429, 5xx and network errors with growing pauses. */
async function getText(url, { fetch, sleep, log }) {
  for (let attempt = 0; ; attempt++) {
    let problem, Kind = Unavailable;
    try {
      // The browser keeps the last answer and its ETag. "no-cache" makes it ask
      // Chess.com whether that is still current, which saves the download.
      const response = await fetch(url, { cache: "no-cache" });
      if (response.ok) return await response.text();
      problem = `error ${response.status}`;
      if (response.status === 404) throw Object.assign(new ImportProblem(`${problem} for ${url}`), { status: 404 });
      if (response.status < 500 && response.status !== 429) throw new ImportProblem(`${problem} for ${url}`);
      if (response.status !== 429) Kind = ImportProblem; // may affect just this one month
    } catch (error) {
      if (error instanceof ImportProblem) throw error;
      problem = "no connection";
    }
    if (attempt === MAX_RETRIES) throw new Kind(`Chess.com: ${problem} after ${MAX_RETRIES} retries`);
    const delay = Math.min(60, 2 * 2 ** attempt) * (1 + Math.random() / 4);
    log(`Chess.com: ${problem}. Trying again in ${Math.round(delay)} s`);
    await sleep(delay);
  }
}

function parseList(text, name, url) {
  let list;
  try { list = JSON.parse(text)[name]; } catch { /* reported below */ }
  if (!Array.isArray(list)) throw new ImportProblem(`Chess.com sent something unexpected for ${url}`);
  return list;
}

/** False if the month was still in progress when we last looked at it. */
function isComplete(month, entry) {
  const [year, number] = month.split("-").map(Number);
  return Date.parse(entry.checked_at) >= Date.UTC(year, number, 1) + MONTH_END_GRACE_MS;
}

/** Download new and recent months, one at a time. */
export async function syncChesscom(archive, profile, username, { fetch = globalThis.fetch, sleep = defaultSleep, log }) {
  const tools = { fetch, sleep, log };
  const base = `${CHESSCOM}/${username.toLowerCase()}/games`;
  let urls;
  try {
    urls = parseList(await getText(`${base}/archives`, tools), "archives", `${base}/archives`);
  } catch (error) {
    if (error.status === 404) throw new ImportProblem(`Chess.com has no player named ${username}`);
    throw error;
  }
  const months = [...new Set(urls.map((url) => /\/games\/(\d{4})\/(0[1-9]|1[0-2])\/?$/.exec(url)).filter(Boolean)
    .map((match) => `${match[1]}-${match[2]}`))].sort();
  const known = new Map((await archive.getMonths(profile)).map((entry) => [entry.month, entry]));
  const latest = new Set(months.slice(-RECHECK_LATEST));
  const counts = { new: 0, changed: 0, already_here: 0, skipped: 0 };
  const failed = [];
  for (const [i, month] of months.entries()) {
    const entry = known.get(month);
    if (entry && !latest.has(month) && isComplete(month, entry)) continue;
    const url = `${base}/${month.replace("-", "/")}`;
    try {
      const checked_at = nowIso(); // before the request: games may be added while it runs
      const text = await getText(url, tools);
      const records = parseList(text, "games", url);
      const hash = await sha256(text);
      const unchanged = entry?.sha256 === hash;
      const added = await archive.storeMonth(profile, username, month, unchanged ? [] : records,
        { sha256: hash, game_count: records.length, checked_at });
      for (const name of Object.keys(counts)) counts[name] += added[name];
      log(unchanged ? `${month}: no changes` : `${month}: ${records.length} games, ${added.new} new`);
    } catch (error) {
      if (!(error instanceof ImportProblem)) throw error;
      log(error.message);
      if (error instanceof Unavailable) {
        failed.push(...months.slice(i));
        break;
      }
      failed.push(month);
    }
  }
  if (failed.length) log(`INCOMPLETE: ${failed.length} of ${months.length} months are missing or not up to date`);
  return { counts, complete: !failed.length };
}

// --- Lichess ---------------------------------------------------------------

/** Lines of a response while it arrives. */
async function* readLines(body) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const lines = (rest + value).split("\n");
    rest = lines.pop();
    yield* lines;
  }
  yield rest;
}

/** One JSON object per line. Blank lines keep the connection open; broken ones become {}. */
export function parseLine(line) {
  if (!line.trim()) return null;
  try {
    const record = JSON.parse(line);
    return typeof record === "object" && record && !Array.isArray(record) ? record : {};
  } catch {
    return {};
  }
}

async function requestLichess(username, since, { fetch, sleep, log }) {
  const params = new URLSearchParams({ clocks: true, evals: false, opening: true, pgnInJson: true, sort: "dateAsc" });
  if (since > 0) params.set("since", since);
  for (let attempt = 1; ; attempt++) {
    let response;
    try {
      response = await fetch(`${LICHESS}/${username}?${params}`, { headers: { Accept: "application/x-ndjson" } });
    } catch {
      throw new ImportProblem("Lichess can't be reached. Are you online?");
    }
    if (response.ok) return response;
    if (response.status === 404) throw new ImportProblem(`Lichess found no player named ${username}`);
    if (response.status !== 429 || attempt === RATE_LIMIT_TRIES) {
      throw new ImportProblem(`Lichess answered with error ${response.status}. Try again later.`);
    }
    log(`Lichess asks to slow down. Waiting ${RATE_LIMIT_PAUSE} s`);
    await sleep(RATE_LIMIT_PAUSE);
  }
}

// A game first imported from a file without clocks is completed; others stay.
const addClocks = (old, game) => (game.has_clk && !old.has_clk ? "update" : "keep");

export async function syncLichess(archive, profile, username, { fetch = globalThis.fetch, sleep = defaultSleep, log }) {
  const player = username.toLowerCase();
  let newest = (await archive.get("lichess_syncs", [profile, player]))?.newest_ms ?? 0;
  const counts = { new: 0, changed: 0, already_here: 0, skipped: 0 };
  let batch = [], received = 0, complete = true;

  async function flush() {
    const games = [];
    for (const record of batch) {
      const { game } = typeof record.pgn === "string" ? readLichessGame(record.pgn.trim(), username, record) : {};
      if (game) games.push(game);
      else counts.skipped++;
      if (Number.isInteger(record.createdAt)) newest = Math.max(newest, record.createdAt);
    }
    batch = [];
    // The games and the place to continue from belong together.
    const added = await archive.storeGames(profile, games, addClocks,
      (tx) => { tx.objectStore("lichess_syncs").put({ profile, player, newest_ms: newest }); });
    for (const name of Object.keys(added)) counts[name] += added[name];
  }

  log(`Asking Lichess for the games of ${username}`);
  const response = await requestLichess(username, newest - OVERLAP_MS, { fetch, sleep, log });
  const lines = readLines(response.body);
  for (;;) {
    let next;
    try {
      next = await lines.next();
    } catch {
      log(`INCOMPLETE: the connection was lost after ${received} games`);
      complete = false;
      break;
    }
    if (next.done) break;
    const record = parseLine(next.value);
    if (!record) continue;
    batch.push(record);
    received++;
    if (batch.length === BATCH) {
      await flush();
      log(`Received ${received} games`);
    }
  }
  await flush();
  log(`Received ${received} games in total: ${counts.new} new, ${counts.already_here} already here, ${counts.skipped} skipped`);
  return { counts, complete };
}

/** One game by its id. names: what the player may be called on Lichess. */
export async function importLichessGame(archive, profile, names, id, { fetch = globalThis.fetch, log }) {
  log("Asking Lichess for the game");
  const params = new URLSearchParams({ clocks: true, evals: false, opening: true, pgnInJson: true });
  let response;
  try {
    response = await fetch(`${LICHESS_GAME}/${id}?${params}`, { headers: { Accept: "application/json" } });
  } catch {
    throw new ImportProblem("Lichess can't be reached. Are you online?");
  }
  if (response.status === 404) throw new ImportProblem("Lichess has no game with this link.");
  if (!response.ok) throw new ImportProblem(`Lichess answered with error ${response.status}. Try again later.`);
  const record = parseLine(await response.text());
  if (typeof record?.pgn !== "string") throw new ImportProblem("Lichess sent something unexpected.");
  const found = names.map((name) => readLichessGame(record.pgn.trim(), name, record));
  const game = found.find((item) => item.game)?.game;
  if (!game) {
    const other = found.find(({ skipped }) => !skipped.includes("one of the players"))?.skipped;
    throw new ImportProblem(other === "unfinished" ? "This game isn't finished yet. Open it again when it is."
      : other ? `This game can't be added: ${other}.` : `${names.join(" or ")} didn't play this game. Open the profile of the player first.`);
  }
  return { counts: { skipped: 0, ...await archive.storeGames(profile, [game], addClocks) }, complete: true };
}

// --- PGN files -------------------------------------------------------------

/** Import a PGN file with games from Lichess, Chess.com or both. */
export async function importPgn(archive, profile, username, text, { log }) {
  if (text.includes("\0")) throw new ImportProblem("Use a plain UTF-8 PGN file.");
  // Preflight before committing the first batch. Avoid a partial import if
  // a later game is too large for the portable backup format.
  for (const pgn of splitGames(text)) {
    if (pgn.length > 4 * 1024 * 1024) throw new ImportProblem("A single game exceeds the PGN size limit.");
  }
  const counts = { new: 0, changed: 0, already_here: 0, skipped: 0 };
  const reasons = new Map();
  let batch = [], read = 0;
  async function flush() {
    const added = await archive.storeGames(profile, batch, addClocks);
    batch = [];
    for (const name of Object.keys(added)) counts[name] += added[name];
  }
  for (const pgn of splitGames(text)) {
    const { game, skipped } = readPgnGame(pgn, username);
    read++;
    if (game) {
      batch.push(game);
    } else {
      counts.skipped++;
      reasons.set(skipped, (reasons.get(skipped) ?? 0) + 1);
    }
    if (batch.length === BATCH) {
      await flush();
      if (read % 500 < BATCH) log(`Read ${read} games`);
    }
  }
  await flush();
  for (const [reason, count] of reasons) log(`Skipped ${count}: ${reason}`);
  if (counts.skipped === read) throw new ImportProblem(`The file has no Chess.com or Lichess games played by ${username}`);
  return { counts, complete: true };
}

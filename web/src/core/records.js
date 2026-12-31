// Turns what the two sites send into one kind of game, with the columns of the
// games table in chess_archive.py. Functions return {game} or {skipped: "why"}.

import { ECO, gameResult, headerTime, moveColumns, ownClocks, parseTimeControl, readBoards, splitPgn, startTime } from "./pgn.js";
import { positionFen, positionKey } from "./position.js";

export const USERNAME = /^[A-Za-z0-9_-]{1,64}$/;
export const DRAW_CODES = ["50move", "agreed", "insufficient", "repetition", "stalemate", "timevsinsufficient"];

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value) => (typeof value === "string" && value ? value : null);
const integer = (value) => (Number.isInteger(value) ? value : null);
const headerInteger = (value) => (/^[+-]?\d+$/.test(value ?? "") ? Number(value) : null);
const monthOf = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 7);
const hasClocks = (pgn) => /\[%clk\s/.test(pgn);

function ownColor(names, username) {
  return ["white", "black"].find((color) => names[color].toLowerCase() === username.toLowerCase()) ?? null;
}

/** ".../openings/Indian-Game-2.Nc3-g6" -> "Indian Game" */
function chesscomOpening(url) {
  if (typeof url !== "string" || !url.includes("/openings/")) return null;
  return url.split("/").pop().replace(/[-.]+\d+\..*$/, "").replaceAll("-", " ").trim() || null;
}

// --- Chess.com -------------------------------------------------------------

/** A game from a monthly archive of the Chess.com API. */
export function readChesscomRecord(record, month, username) {
  if (!isObject(record)) return { skipped: "not a game" };
  const pgn = typeof record.pgn === "string" ? record.pgn.trim() : "";
  if (!/^\[\w+\s+"/.test(pgn)) return { skipped: "no PGN" }; // some variants and aborted games

  const { headers, movetext } = splitPgn(pgn);
  const players = { white: isObject(record.white) ? record.white : {}, black: isObject(record.black) ? record.black : {} };
  const names = {
    white: String(players.white.username || headers.White || "?"),
    black: String(players.black.username || headers.Black || "?"),
  };
  // Null if the account was renamed since: the game is still listed.
  const color = ownColor(names, username);
  const timeClass = String(record.time_class || "unknown");
  const endTime = typeof record.end_time === "number" && record.end_time > 0 ? record.end_time : null;
  const own = color && text(players[color].result);
  return {
    game: {
      source: "chesscom", uuid: text(record.uuid), url: text(record.url), month,
      start_time: startTime(headers), end_time: endTime, sort_time: endTime ?? Date.parse(`${month}-01T00:00:00Z`) / 1000,
      time_class: timeClass, time_control: String(record.time_control || headers.TimeControl || ""),
      rules: String(record.rules || "chess"),
      white: names.white, white_rating: integer(players.white.rating),
      black: names.black, black_rating: integer(players.black.rating),
      color,
      result: gameResult(headers, color) ?? (own && (own === "win" ? "win" : DRAW_CODES.includes(own) ? "draw" : "loss")),
      // The loser's code says how the game ended ("resigned", "timeout", ...).
      result_detail: [players.white.result, players.black.result].find((code) => typeof code === "string" && code !== "win") ?? null,
      eco: headers.ECO ?? null, opening: chesscomOpening(headers.ECOUrl || record.eco),
      has_clk: hasClocks(pgn), ...moveColumns(headers, movetext, color, timeClass),
      rating_change: null, pgn,
    },
  };
}

const CHESSCOM_ENDINGS = [
  [/won by resignation$/, "resigned"], [/won by checkmate$/, "checkmated"], [/won on time$/, "timeout"],
  [/game abandoned$/, "abandoned"], [/drawn by agreement$/, "agreed"], [/drawn by repetition$/, "repetition"],
  [/drawn by stalemate$/, "stalemate"], [/drawn by timeout vs insufficient material$/, "timevsinsufficient"],
  [/drawn by insufficient material$/, "insufficient"], [/drawn by 50-move rule$/, "50move"],
];

/** A game from a PGN file made by Chess.com, or by this app from Chess.com games. */
function readChesscomPgn(pgn, headers, movetext, username) {
  const names = { white: headers.White ?? "?", black: headers.Black ?? "?" };
  const color = ownColor(names, username);
  if (!color) return { skipped: `${username} isn't one of the players` };
  const result = gameResult(headers, color);
  if (!result) return { skipped: "unfinished" };
  const start = startTime(headers);
  const end = headerTime(headers.EndDate, headers.EndTime?.split(" ")[0]) ?? start;
  if (end === null) return { skipped: "no date" };
  // Chess.com counts anything from 10 minutes on as rapid.
  const control = parseTimeControl(headers.TimeControl);
  const length = control && control.base + 40 * control.increment;
  const timeClass = !control ? "daily" : length < 180 ? "bullet" : length < 600 ? "blitz" : "rapid";
  // The link ends in the uuid that the API uses, so a later sync finds this game
  // and completes it. No month: that means it isn't from a monthly archive.
  const id = headers.Link.split("/").pop();
  return {
    game: {
      source: "chesscom", uuid: id.includes("-") ? id : null, url: headers.Link, month: null,
      start_time: start, end_time: end, sort_time: end, time_class: timeClass, time_control: headers.TimeControl ?? "",
      rules: (headers.Variant ?? "chess").toLowerCase().replace(/[^a-z0-9]/g, ""),
      white: names.white, white_rating: headerInteger(headers.WhiteElo),
      black: names.black, black_rating: headerInteger(headers.BlackElo),
      color, result,
      result_detail: CHESSCOM_ENDINGS.find(([pattern]) => pattern.test(headers.Termination ?? ""))?.[1] ?? null,
      eco: headers.ECO ?? null, opening: chesscomOpening(headers.ECOUrl),
      has_clk: hasClocks(pgn), ...moveColumns(headers, movetext, color, timeClass), rating_change: null, pgn,
    },
  };
}

// --- Lichess ---------------------------------------------------------------

function lichessTimeClass(headers, speed) {
  if (speed) return { ultraBullet: "bullet", correspondence: "daily" }[speed] ?? speed;
  const control = parseTimeControl(headers.TimeControl);
  if (!control) return "daily"; // "-": correspondence or no clock at all
  const length = control.base + 40 * control.increment;
  return length < 180 ? "bullet" : length < 480 ? "blitz" : length < 1500 ? "rapid" : "classical";
}

/** Seconds both players took together, read from their last clock times. */
function timeUsed(headers, movetext) {
  const control = parseTimeControl(headers.TimeControl);
  let used = 0;
  for (const color of control ? ["white", "black"] : []) {
    const { moves, clocks } = ownClocks(headers, movetext, color);
    if (clocks.length) used += Math.max(0, control.base + control.increment * moves - clocks.at(-1));
  }
  return used;
}

/** How a Lichess game ended, in Chess.com's words, which the filters know. */
function lichessEnding(headers, movetext, pgn, status) {
  const draw = headers.Result === "1/2-1/2", termination = (headers.Termination ?? "").toLowerCase();
  if (termination === "time forfeit") return draw ? "timevsinsufficient" : "timeout";
  if (termination === "abandoned" || termination === "rules infraction") return termination.replace(" ", "");
  if (status === "variantEnd") return "variantend";
  if (!draw) return movetext.includes("#") ? "checkmated" : "resigned";
  const { boards } = readBoards(pgn);
  const last = boards.at(-1);
  if (!last) return "agreed";
  if (last.isStalemate()) return "stalemate";
  if (last.isInsufficientMaterial()) return "insufficient";
  if (timesReached(boards, boards.length - 1) >= 3) return "repetition";
  return last.halfmoves >= 100 ? "50move" : "agreed";
}

/** How often the position at this ply has been on the board up to then. */
export function timesReached(boards, ply) {
  const key = (pos) => positionKey(positionFen(pos));
  const wanted = key(boards[ply]);
  let count = 0;
  // Nothing before a pawn move or capture can come back.
  for (let i = ply; i >= Math.max(0, ply - boards[ply].halfmoves); i -= 2) if (key(boards[i]) === wanted) count++;
  return count;
}

/**
 * A game from Lichess. The API's record adds the exact end of the game; a PGN
 * file only allows an estimate from the clocks.
 */
export function readLichessGame(pgn, username, record = {}) {
  const { headers, movetext } = splitPgn(pgn);
  const site = /lichess\.org\/(?:game\/)?(\w{8})/.exec(headers.Site ?? "");
  const id = record.id || headers.GameId || site?.[1];
  if (!site || !id) return { skipped: "not a Lichess game" };
  const names = { white: headers.White ?? "?", black: headers.Black ?? "?" };
  const color = ownColor(names, username);
  if (!color) return { skipped: `${username} isn't one of the players` };
  const result = gameResult(headers, color);
  if (!result) return { skipped: "unfinished" };
  const timeClass = lichessTimeClass(headers, record.speed);
  const columns = moveColumns(headers, movetext, color, timeClass);
  const start = startTime(headers);
  if (!columns.move_count || start === null) return { skipped: "no moves or no date" };
  const end = Number.isInteger(record.lastMoveAt) ? record.lastMoveAt / 1000 : start + timeUsed(headers, movetext);
  const variant = (headers.Variant ?? "Standard").toLowerCase().replace(/[^a-z0-9]/g, "");
  // Written like Chess.com's names, so that the same opening is found on both sites.
  const opening = (headers.Opening ?? "").replaceAll("-", " ").replace(/[:,'’.]/g, "");
  return {
    game: {
      source: "lichess", uuid: `lichess:${id}`, url: `https://lichess.org/${id}`, month: monthOf(end),
      start_time: start, end_time: end, sort_time: end, time_class: timeClass, time_control: headers.TimeControl ?? "",
      rules: ["standard", "fromposition"].includes(variant) ? "chess" : variant,
      white: names.white, white_rating: headerInteger(headers.WhiteElo),
      black: names.black, black_rating: headerInteger(headers.BlackElo),
      color, result, result_detail: lichessEnding(headers, movetext, pgn, record.status),
      eco: ECO.test(headers.ECO ?? "") ? headers.ECO : null, opening: opening && opening !== "?" ? opening : null,
      has_clk: hasClocks(pgn), ...columns,
      rating_change: headerInteger(headers[color === "white" ? "WhiteRatingDiff" : "BlackRatingDiff"]), pgn,
    },
  };
}

/** One game of a PGN file from either site. */
export function readPgnGame(pgn, username) {
  const { headers, movetext } = splitPgn(pgn);
  if (/^https:\/\/www\.chess\.com\/(?:[\w-]+\/)*[\w-]+$/.test(headers.Link ?? "")) {
    return readChesscomPgn(pgn, headers, movetext, username);
  }
  const lichess = readLichessGame(pgn, username);
  return lichess.skipped === "not a Lichess game" ? { skipped: "not from Chess.com or Lichess" } : lichess;
}

// How games went rather than how moves were: leads kept or lost, comebacks,
// castling, and what happened around the king. Needs every position of a game,
// and for leads a complete analysis.
import { groupBy, judgesByScore, results } from "./coaching.js";
import { cleanFilters, opponentOf } from "./filters.js";
import { capped, tenth } from "./quality.js";
import { lossReport, summarizeTurn } from "./turning.js";

export const CLEAR = 200, WINNING = 500; // centipawns for the player
const GONE = 100; // a lead below this has slipped away
const CASTLED_BY = 10; // own moves after which a king in the center is looked at
const EXAMPLES = 12;
const FILES = { kingside: "fgh", queenside: "abc" };

const numberAt = (fen) => Number(fen.split(" ")[5]);
const costly = (row) => row.cpl >= 100 || (row.win_drop ?? 0) >= 10;

/** The first position of two in a row that pass: one move of holding on to it, not a chance that was missed at once. */
function reached(values, passes) {
  const ply = values.findIndex((value, i) => i + 1 < values.length && passes(value) && passes(values[i + 1]));
  return ply < 0 ? null : ply;
}

export function summarizeLead(game, run, positions) {
  const rows = run?.rows, fens = positions?.fens;
  if (!rows || !fens?.length || rows.length < fens.length) return null;
  const sign = game.color === "white" ? 1 : -1, own = rows.map((row) => sign * capped({ cp: row.eval_cp, mate: row.mate_in }));
  const lead = {}, ahead = reached(own, (value) => value >= CLEAR), behind = reached(own, (value) => value <= -CLEAR);
  if (ahead !== null) {
    lead.ahead = { ply: ahead, winning: reached(own, (value) => value >= WINNING) !== null, slip: null };
    const gone = own.findIndex((value, ply) => ply > ahead && value < GONE);
    if (game.result !== "win" && gone > 0) {
      let worst = null;
      for (let ply = ahead + 1; ply <= gone; ply++) {
        if (rows[ply].mover === game.color && (worst === null || rows[ply].win_drop > rows[worst].win_drop)) worst = ply;
      }
      if (worst !== null) lead.ahead.slip = { ply: worst - 1, number: numberAt(fens[worst - 1]), phase: rows[worst].phase, loss: rows[worst].cpl, had: own[worst - 1] };
    }
  }
  if (behind !== null) {
    const worst = Math.min(...own.slice(behind)), turn = game.color[0];
    let ply = own.indexOf(worst, behind);
    if (fens[ply].split(" ")[1] !== turn && ply + 1 < fens.length) ply++;
    lead.behind = { ply, losing: reached(own, (value) => value <= -WINNING) !== null, worst, number: numberAt(fens[ply]) };
  }
  return lead;
}

/** Square of a side's king, like "e1", and whether the other side still has a queen. */
function scan(fen, white) {
  const king = white ? "K" : "k", queen = white ? "q" : "Q", board = fen.slice(0, fen.indexOf(" "));
  let rank = 8, file = 0, square = null;
  for (const ch of board) {
    if (ch === "/") { rank--; file = 0; }
    else if (ch >= "1" && ch <= "8") file += Number(ch);
    else { if (ch === king) square = "abcdefgh"[file] + rank; file++; }
  }
  return { square, queen: board.includes(queen) };
}

/** When and where a side castled: the only king move over two files. */
function castling(seen, fens, white) {
  const home = white ? "e1" : "e8";
  for (let ply = 1; ply < seen.length; ply++) {
    const before = seen[ply - 1].square, after = seen[ply].square;
    if (before === after) continue;
    if (before !== home) return null;
    const wing = after === `g${home[1]}` ? "kingside" : after === `c${home[1]}` ? "queenside" : null;
    return wing && { wing, ply, move: numberAt(fens[ply - 1]) };
  }
  return null;
}

export function summarizeKing(game, run, positions) {
  const fens = positions?.fens;
  if (!fens?.length || game.rules !== "chess" || !fens[0].includes(" KQkq")) return null;
  const white = game.color === "white", own = fens.map((fen) => scan(fen, white)), other = fens.map((fen) => scan(fen, !white));
  const castled = castling(own, fens, white), theirs = castling(other, fens, !white);
  const moves = Math.floor((fens.length - (white ? 0 : 1)) / 2);
  const tally = () => ({ moves: 0, costly: 0, plies: [] }), king = { castled, theirs: theirs?.wing ?? null, moves, shield: tally(), safe: tally(), center: tally() };
  for (const [ply, row] of (run?.rows ?? []).entries()) {
    if (!ply || row.mover !== game.color || typeof row.cpl !== "number" || !own[ply - 1]?.queen) continue;
    const home = castled && ply > castled.ply, from = row.move_uci.slice(0, 2);
    let group = null;
    if (home) {
      const pawn = pieceAt(fens[ply - 1], from)?.toLowerCase() === "p";
      group = pawn && FILES[castled.wing].includes(from[0]) ? "shield" : "safe";
    } else if (numberAt(fens[ply - 1]) > CASTLED_BY && "de".includes(own[ply - 1].square[0]) && !(castled && ply === castled.ply)) group = "center";
    if (!group) continue;
    king[group].moves++;
    if (costly(row)) { king[group].costly++; king[group].plies.push({ ply: ply - 1, number: numberAt(fens[ply - 1]), loss: row.cpl }); }
  }
  return king;
}

function pieceAt(fen, square) {
  const row = fen.split("/", 8)[8 - Number(square[1])];
  let file = "abcdefgh".indexOf(square[0]);
  for (const ch of row) {
    if (ch === " ") return null;
    if (ch >= "1" && ch <= "8") { file -= Number(ch); if (file < 0) return null; }
    else if (file-- === 0) return ch;
  }
  return null;
}

export const summarizeCourse = (game, run, positions) => ({ lead: summarizeLead(game, run, positions), king: summarizeKing(game, run, positions), turn: summarizeTurn(game, run, positions) });

const about = (game) => ({ gameId: game.id, date: game.end_time, opponent: opponentOf(game), color: game.color, result: game.result });
const newest = (a, b) => (b.sort_time ?? 0) - (a.sort_time ?? 0) || b.id - a.id;

function leadReport(games) {
  const known = games.filter((game) => game.lead), ahead = known.filter((game) => game.lead.ahead), behind = known.filter((game) => game.lead.behind);
  const lost = ahead.filter((game) => game.result !== "win").sort(newest), slips = { opening: 0, middlegame: 0, endgame: 0, clock: 0, other: 0 };
  for (const { lead, result_detail } of lost) slips[lead.ahead.slip?.phase ?? (result_detail === "timeout" ? "clock" : "other")]++;
  const saved = behind.filter((game) => game.result !== "loss").sort((a, b) => a.lead.behind.worst - b.lead.behind.worst || newest(a, b));
  return {
    analyzed: known.length, waiting: games.length - known.length,
    ahead: results(ahead), winning: results(ahead.filter((game) => game.lead.ahead.winning)),
    behind: results(behind), losing: results(behind.filter((game) => game.lead.behind.losing)),
    lost: lost.length, slips,
    lostExamples: lost.filter((game) => game.lead.ahead.slip).slice(0, EXAMPLES).map((game) => ({ ...about(game), ...game.lead.ahead.slip })),
    saved: saved.length,
    savedExamples: saved.slice(0, EXAMPLES).map((game) => ({ ...about(game), ply: game.lead.behind.ply, number: game.lead.behind.number, worst: game.lead.behind.worst })),
  };
}

function kingReport(games) {
  const known = games.filter((game) => game.king), long = known.filter(({ king }) => king.moves >= CASTLED_BY);
  const group = ({ king: { castled } }) => (!castled || castled.move > CASTLED_BY ? "late" : castled.wing);
  const byWing = new Map(groupBy(long, group).map((items) => [group(items[0]), items]));
  const opposite = long.filter(({ king }) => king.castled && king.theirs && king.castled.wing !== king.theirs);
  const same = long.filter(({ king }) => king.castled && king.castled.wing === king.theirs);
  const moves = known.map(({ king }) => king.castled?.move).filter(Boolean).sort((a, b) => a - b);
  const total = (name) => known.reduce((sum, { king }) => ({ moves: sum.moves + king[name].moves, costly: sum.costly + king[name].costly }), { moves: 0, costly: 0 });
  const rate = (name) => { const sum = total(name); return { ...sum, rate: sum.moves ? tenth((100 * sum.costly) / sum.moves) : null }; };
  const examples = (name) => known.flatMap((game) => game.king[name].plies.map((slip) => ({ ...about(game), ...slip })))
    .sort((a, b) => b.loss - a.loss || b.date - a.date).slice(0, EXAMPLES);
  return {
    games: long.length, short: known.length - long.length, other: games.length - known.length, by: CASTLED_BY,
    typical: moves.length ? moves[Math.floor((moves.length - 1) / 2)] : null,
    castling: ["kingside", "queenside", "late"].map((key) => ({ key, ...results(byWing.get(key) ?? []) })).filter((row) => row.games),
    sides: [{ key: "same", ...results(same) }, { key: "opposite", ...results(opposite) }].filter((row) => row.games),
    moves: { shield: rate("shield"), safe: rate("safe"), center: rate("center") },
    shieldExamples: examples("shield"), centerExamples: examples("center"),
  };
}

export async function courseReport(archive, profile, params) {
  const [found, course] = await Promise.all([archive.find(profile, params), archive.course(profile)]);
  const games = found.filter((game) => game.color && game.result && course.has(game.id)).map((game) => ({ ...game, ...course.get(game.id) }));
  return { games: games.length, judged: judgesByScore(cleanFilters(params)), leads: leadReport(games), king: kingReport(games), losses: lossReport(games) };
}

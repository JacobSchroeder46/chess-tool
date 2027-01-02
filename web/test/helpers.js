import { spawn } from "node:child_process";
import { execPath } from "node:process";
import { createInterface } from "node:readline";
import { normalizeMove } from "chessops/chess";
import { parseFen } from "chessops/fen";
import { makeUci, parseUci } from "chessops/util";
import { setupPosition } from "chessops/variant";
import { expect, onTestFinished } from "vitest";
import { openDatabase } from "../src/core/db.js";
import { readBoards } from "../src/core/pgn.js";
import { gradeGame } from "../src/core/quality.js";
import { createService } from "../src/core/service.js";

let databases = 0;

/** A service on an empty database, with a profile "Tester". `sites` answers its requests. */
export async function setUp({ sites = () => null, createEngine, exclusively = async (work) => { await work(); }, name } = {}) {
  const db = await openDatabase(name ?? `test-${++databases}`);
  onTestFinished(() => db.close());
  const requests = [], pauses = [], changes = [];
  const network = {
    fetch: async (url, options) => {
      requests.push({ url, ...options });
      const answer = await sites(url, options);
      if (answer instanceof Error) throw answer;
      if (answer instanceof Response) return answer;
      return answer === null ? new Response("{}", { status: 404 }) : new Response(typeof answer === "string" ? answer : JSON.stringify(answer));
    },
    sleep: async (seconds) => { pauses.push(seconds); },
  };
  const service = createService({ db, createEngine, exclusively, network, onChange: (profile) => changes.push(profile) });
  const core = async (method, ...args) => structuredClone(await service.methods[method](...args)); // as postMessage does
  if (!(await core("profiles")).length) await core("createProfile", "Tester");
  const imported = async (method, ...args) => {
    await core(method, "tester", ...args);
    await service.imports.running;
    return core("syncStatus", "tester");
  };
  const list = async (params = {}, limit = 1000) => (await core("games", "tester", params, limit, 0)).games;
  return { db, core, service, imported, list, requests, pauses, changes };
}

export const seconds = (text) => Date.parse(text) / 1000;

const MOVES = "1. e4 {[%clk 0:03:00]} 1... e5 {[%clk 0:02:59.5]} 2. Nf3 {[%clk 0:00:50]} 2... Nc6 {[%clk 0:02:50]}";

export function chesscomRecord(number, end = "2026-01-10T12:00:00Z", { moves = MOVES, result = "1-0", white = "Tester", black = "Rival", ...more } = {}) {
  const start = new Date(Date.parse(end) - 60_000).toISOString();
  const day = (iso) => iso.slice(0, 10).replaceAll("-", "."), time = (iso) => iso.slice(11, 19);
  const uuid = `0000000${number}-aaaa-bbbb-cccc-000000000000`;
  const pgn = `[Event "Live Chess"]\n[Site "Chess.com"]\n[White "${white}"]\n[Black "${black}"]\n[Result "${result}"]\n[UTCDate "${day(start)}"]\n`
    + `[UTCTime "${time(start)}"]\n[WhiteElo "1500"]\n[BlackElo "1600"]\n[TimeControl "180"]\n[Termination "${white} won by resignation"]\n`
    + `[EndDate "${day(end)}"]\n[EndTime "${time(end)}"]\n[ECO "C44"]\n[ECOUrl "https://www.chess.com/openings/Kings-Knight-Opening-2...Nc6"]\n`
    + `[Link "https://www.chess.com/game/live/${uuid}"]\n\n${moves} ${result}\n`;
  return {
    url: `https://www.chess.com/game/live/${number}`, uuid, pgn, end_time: seconds(end), time_class: "blitz", time_control: "180", rules: "chess",
    white: { username: white, rating: 1500, result: "win" }, black: { username: black, rating: 1600, result: "resigned" }, ...more,
  };
}

export function lichessRecord(id, start = "2026-01-05T10:00:00Z", { moves = MOVES.replaceAll("{[", "{ [").replaceAll("]}", "] }"), white = "Tester", black = "Rival", result = "0-1", speed = "blitz" } = {}) {
  const pgn = `[Event "rated blitz game"]\n[Site "https://lichess.org/game/${id}"]\n[White "${white}"]\n[Black "${black}"]\n[Result "${result}"]\n[GameId "${id}"]\n`
    + `[UTCDate "${start.slice(0, 10).replaceAll("-", ".")}"]\n[UTCTime "${start.slice(11, 19)}"]\n[WhiteElo "1500"]\n[BlackElo "1700"]\n[WhiteRatingDiff "-4"]\n`
    + `[BlackRatingDiff "+4"]\n[Variant "Standard"]\n[TimeControl "180+0"]\n[ECO "C44"]\n[Opening "King's Knight Opening: Normal Variation"]\n[Termination "Normal"]\n\n${moves} ${result}\n\n\n`;
  return { id, speed, status: "resign", createdAt: Date.parse(start), lastMoveAt: Date.parse(start) + 90_000, pgn };
}

export const ndjson = (records) => records.map((record) => JSON.stringify(record)).join("\n") + "\n";

/** Some legal move in the position of a UCI command like "position fen ... moves ...". */
export function legalReply(command) {
  const [, fen, moves = ""] = /^position fen (.*?)(?: moves (.*))?$/.exec(command);
  const pos = setupPosition("chess", parseFen(fen).unwrap()).unwrap();
  for (const uci of moves.split(" ").filter(Boolean)) pos.play(normalizeMove(pos, parseUci(uci)));
  const [from, targets] = [...pos.allDests()].find(([, squares]) => squares.nonEmpty());
  return makeUci({ from, to: targets.first(), promotion: pos.board.pawn.has(from) && [0, 7].includes(targets.first() >> 3) ? "queen" : undefined });
}

/** Stands in for the Stockfish worker: every search answers with reply(), [cp, mate] for the side to move. */
export function scriptedEngine(reply, onCommand = () => {}) {
  let move;
  const worker = {
    terminate() {},
    postMessage(command) {
      onCommand(command);
      if (command.startsWith("position")) move = legalReply(command);
      const answer = (...lines) => setTimeout(() => { for (const data of lines) worker.onmessage({ data }); }, 0);
      if (command === "uci") answer("uciok");
      if (command === "isready") answer("readyok");
      if (command.startsWith("go ")) {
        const [cp, mate] = reply();
        answer(`info depth 99 score ${mate === null ? `cp ${cp}` : `mate ${mate}`} nodes 1 pv ${move}`, `bestmove ${move}`);
      }
    },
  };
  return worker;
}

/** The published engine file, run by Node as a process instead of by a browser as a worker. */
export function realEngine() {
  const process = spawn(execPath, ["node_modules/stockfish/bin/stockfish-19-lite-single.js"], { stdio: ["pipe", "pipe", "inherit"] });
  const worker = {
    postMessage: (line) => process.stdin.write(`${line}\n`),
    terminate: () => process.kill(),
  };
  createInterface({ input: process.stdout }).on("line", (data) => worker.onmessage({ data }));
  process.on("error", (error) => worker.onerror(error));
  onTestFinished(() => { process.kill(); });
  return worker;
}

const clock = (left) => `{[%clk 0:${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}]}`;

/**
 * Games a day apart from 1 January, oldest first, in blitz with 180 seconds:
 * {moves: "e4 e5 ...", result, spent: [own think times, null without a tag], cps, rows, color}.
 * cps are White's scores from the initial position on, the last one repeating.
 */
export async function openingArchive(games) {
  const app = await setUp();
  const pgns = games.map(({ moves, spent = [], color = "white", control = "180", headers = "", day = null, result = "1-0" }, i) => {
    let left = 180, own = 0;
    const text = moves.split(" ").map((san, ply) => {
      const white = ply % 2 === 0, mine = white === (color === "white");
      let tag = ` ${clock(180)}`;
      if (mine) {
        const used = spent[own++];
        if (used === null) tag = "";
        else tag = ` ${clock(left -= used ?? 1)}`;
      }
      return `${white ? `${1 + ply / 2}. ` : `${(ply + 1) / 2}... `}${san}${tag}`;
    }).join(" ");
    const { pgn } = chesscomRecord(i + 1, new Date(Date.UTC(2026, 0, day ?? 1 + i, 12)).toISOString(),
      { moves: text, result, ...(color === "white" ? {} : { white: "Rival", black: "Tester" }) });
    return headers + pgn.replace('[TimeControl "180"]', `[TimeControl "${control}"]`);
  });
  await app.imported("importPgn", "Tester", new Blob([pgns.join("\n\n")]));
  const stored = (await app.service.archive.games("tester")).toSorted((a, b) => a.sort_time - b.sort_time);
  expect(stored).toHaveLength(games.length);
  for (const [i, { cps, rows, best = {} }] of games.entries()) {
    if (!cps) continue;
    const { boards, ucis } = readBoards(pgns[i]);
    const scores = boards.map((_, ply) => ({ cp: cps[Math.min(ply, cps.length - 1)], mate: null, best: "a1a1", line: "x", ...best[ply] }));
    await app.service.archive.saveAnalysis("tester", stored[i].id, stored[i].pgn_sha256,
      { engine: "x", depth: 10, capped: 0, rows: gradeGame(boards, ucis, scores).slice(0, rows) });
  }
  return { ...app, ids: stored.map(({ id }) => id) };
}

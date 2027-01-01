import { expect, it } from "vitest";
import { INITIAL_FEN } from "chessops/fen";
import { parsePgn } from "chessops/pgn";
import { chooseReply, dueAt, planMatcher, playHistory, repertoirePgn, replyPlan } from "../src/core/repertoire.js";
import { gradeGame } from "../src/core/quality.js";
import { readBoards } from "../src/core/pgn.js";
import { legalMoves } from "../src/core/legal.js";
import { positionKey } from "../src/core/position.js";
import { expandLine } from "../src/core/studies.js";
import { chesscomRecord, setUp } from "./helpers.js";

const route = { root: INITIAL_FEN, path: "", color: "white" };
async function fixture() {
  const { core } = await setUp();
  const edit = (options) => core("editRepertoire", "tester", { ...route, kind: "save", ...options });
  const list = (color = "white") => core("repertoire", "tester", color);
  return { core, edit, list };
}

it("merges transpositions, keeps the example route, and accepts all answers for that board", async () => {
  const { core, edit, list } = await fixture();
  const path = "g1f3 d7d5 d2d4 g8f6", other = "d2d4 g8f6 g1f3 d7d5";
  await edit({ path, uci: "c2c4", plan: "Challenge d5" });
  await edit({ path: other, uci: "g2g3", plan: "Develop on g2" });
  await edit({ path: other, uci: "c2c4" });
  const rows = await list();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ path, choices: [
    { uci: "c2c4", plan: "Challenge d5" }, { uci: "g2g3", plan: "Develop on g2" },
  ] });
  const { result } = await edit({ path: other, uci: "g2g3", kind: "answer", updated: rows[0].updated });
  expect(result.hit).toBe(true);
  expect((await list())[0].due).toBe(result.at + 86400000);
  expect(await list("black")).toEqual([]);
  await core("createProfile", "Other");
  expect(await core("repertoire", "other", "white")).toEqual([]);
  expect((await core("profileSummary", "tester")).repertoire).toBe(1);
});

it("promotes a main move without losing plans, valid alternatives or recall history", async () => {
  const { edit, list } = await fixture();
  await edit({ uci: "e2e4", plan: "Open lines" });
  await edit({ uci: "d2d4", kind: "also" });
  await edit({ uci: "g1f3", kind: "also" });
  const { result } = await edit({ kind: "answer", uci: "d2d4", updated: (await list())[0].updated });
  await edit({ kind: "main", uci: "d2d4" });
  await edit({ kind: "also", uci: "e2e4" });
  await expect(edit({ kind: "main", uci: "c2c4" })).rejects.toThrow("Repertoire");
  expect(await list()).toMatchObject([{ choices: [{ uci: "d2d4" }, { uci: "e2e4", plan: "Open lines" }, { uci: "g1f3" }], attempts: [result] }]);
  await edit({ uci: "c2c4" }); // legacy and manual choices may exceed three
  await edit({ kind: "main", uci: "c2c4" });
  expect((await list())[0].choices.map((c) => c.uci)).toEqual(["c2c4", "d2d4", "e2e4", "g1f3"]);
});

it("weights coverage by personal replies and includes unseen engine and saved lines", () => {
  const legal = legalMoves(INITIAL_FEN);
  const saved = new Map(legal.filter((m) => ["e4", "c4"].includes(m.san)).map((m) => [positionKey(m.fen), { choices: [{ uci: "e7e5" }] }]));
  const plan = replyPlan(legal, [{ san: "e4", games: 8 }, { san: "d4", games: 2 }], ["g1f3", "d2d4"], saved);
  expect(plan).toMatchObject({ total: 10, covered: 8 });
  expect(plan.replies.map((r) => r.move.san)).toEqual(["e4", "d4", "Nf3", "c4"]);
  expect(replyPlan(legal, [], ["g1f3"], saved)).toMatchObject({ total: 0, covered: 0 });
});

it("prepares a full route for either side and does not overwrite plans on a repeat save", async () => {
  const { edit, list } = await fixture();
  const line = { kind: "line", path: "e2e4 c7c5 g1f3 d7d6 d2d4" };
  await edit({ uci: "e2e4", plan: "Open lines" });
  expect(await edit(line)).toMatchObject({ added: 2 });
  expect(await edit(line)).toMatchObject({ added: 0 });
  expect(await edit({ ...line, color: "black" })).toMatchObject({ added: 2 });
  expect((await list("black")).map((r) => r.choices[0].uci)).toEqual(["c7c5", "d7d6"]);
  expect((await list())[0].choices[0].plan).toBe("Open lines");
  await edit({ kind: "remove", uci: "e2e4" });
  expect(await list()).toHaveLength(2);
});

it("ignores repeated submissions and schedules a review after a miss or reveal", async () => {
  const { edit, list } = await fixture();
  await edit({ uci: "e2e4" });
  const attempt = { kind: "answer", uci: "b1c3", updated: (await list())[0].updated };
  const { result } = await edit(attempt);
  expect(result.hit).toBe(false);
  await expect(edit(attempt)).rejects.toThrow("changed");
  const [row] = await list();
  expect(row.attempts).toHaveLength(1);
  expect(row.due).toBe(result.at + 600000);
  await edit({ ...attempt, updated: row.updated, uci: null });
  expect((await list())[0].attempts.at(-1).hit).toBe(false);
  expect(dueAt({ attempts: [{ hit: true, at: 5 }, { hit: true, at: 10 }] })).toBe(10 + 3 * 86400000);
});

it("rejects illegal, mismatched and damaged records without affecting earlier work", async () => {
  const { core, edit, list } = await fixture();
  await expect(edit({ uci: "e2e5" })).rejects.toThrow();
  await expect(edit({ uci: "e7e5", color: "black" })).rejects.toThrow();
  await expect(edit({ kind: "line", path: "e2e4 c7c5 e4e7" })).rejects.toThrow();
  await edit({ uci: "d2d4" });
  const data = await core("exportUserData", "tester");
  data.repertoire.push({ ...data.repertoire[0], choices: [{ uci: "d1d5", plan: "" }] });
  await expect(core("importUserData", "tester", data)).rejects.toThrow();
  expect((await list())[0].choices).toEqual([{ uci: "d2d4", plan: "" }]);
});

it("restores without a game archive and respects newer plans and older backups", async () => {
  const { core, edit, list } = await fixture();
  await edit({ uci: "e2e4", plan: "Control the center" });
  await edit({ kind: "answer", uci: "e2e4", updated: (await list())[0].updated });
  const backup = await core("exportUserData", "tester");
  const copy = await fixture();
  const restore = () => copy.core("importUserData", "tester", backup);
  expect(await restore()).toMatchObject({ repertoire: 1 });
  await restore();
  expect(await copy.list()).toEqual(await list());
  await copy.edit({ uci: "e2e4", plan: "Newer" });
  expect(await restore()).toMatchObject({ kept_newer: 1 });
  delete backup.repertoire;
  await restore();
  expect((await copy.list())[0].choices[0].plan).toBe("Newer");
});

it("exports moves and plans as a PGN with variations", async () => {
  const { edit, list } = await fixture();
  await edit({ kind: "line", path: "e2e4 c7c5 g1f3" });
  await edit({ uci: "d2d4", plan: "Queen pawn" });
  const [game] = parsePgn(repertoirePgn(await list(), "white"));
  expect([...game.moves.mainline()].map((m) => m.san)).toEqual(["e4", "c5", "Nf3"]);
  expect(game.moves.children[1].data).toMatchObject({ san: "d4", comments: ["Queen pawn"] });
});

it("weights opponent replies by games, favors prepared positions and avoids loops", () => {
  const moves = legalMoves(expandLine(INITIAL_FEN, "e2e4")[0].fen);
  const key = (san) => positionKey(moves.find((m) => m.san === san).fen);
  const prepared = new Set([key("c5"), key("e5")]);
  const played = [{ san: "c5", games: 3 }, { san: "e5", games: 1 }, { san: "d5", games: 10 }];
  const pick = (roll, visited = new Set()) => chooseReply(moves, prepared, played, visited, () => roll);
  const replies = Array.from({ length: 100 }, (_, i) => pick(i / 100).move.san);
  expect(replies.filter((s) => s === "c5")).toHaveLength(75);
  expect(pick(0, new Set([key("c5")])).move.san).toBe("e5");
  expect(pick(0, prepared)).toMatchObject({ prepared: false, move: { san: "d5" } });
  expect(chooseReply(moves, prepared, [], new Set()).prepared).toBe(true);
  expect(chooseReply(moves, new Set(), [], new Set())).toBeNull();
});

it("compares games with all saved choices and counts only the first deviation per game", async () => {
  const { core, imported } = await setUp();
  const games = ["1. e4 c5 2. Nf3 d6", "1. e4 e5 2. Nf3 Nc6", "1. d4 d5 2. c4 e6"];
  const file = new Blob([games.map((moves, i) => chesscomRecord(i + 1, undefined, { moves }).pgn).join("\n\n")]);
  await imported("importPgn", "Tester", file);
  const save = (uci, path = "") => core("editRepertoire", "tester", { ...route, kind: "save", uci, path });
  const compare = () => core("repertoireReport", "tester", "white", {}, true);
  await save("d2d4");
  await save("b1c3", "e2e4 c7c5");
  expect(await core("repertoireReport", "tester", "white", {})).toEqual({ reached: 0, outside: 0, examples: [] });
  expect(await compare()).toMatchObject({ reached: 3, outside: 2, examples: [{ san: "e4", count: 2, ply: 0 }] });
  await save("e2e4");
  expect(await compare()).toMatchObject({ reached: 3, outside: 1, examples: [{ san: "Nf3", count: 1, ply: 2 }] });
  await save("g1f3", "e2e4 c7c5");
  expect(await compare()).toEqual({ reached: 3, outside: 0, examples: [] });
});

it("checks the actual plan at game start, preserves alternatives and skips unknown or earlier starts", async () => {
  const { core, imported, service } = await setUp();
  const games = [1, 2, 3, 4, 5].map((n) => chesscomRecord(n, `2026-01-0${n}T12:01:00Z`, { moves: "1. d4 d5 2. Nf3" }).pgn);
  await imported("importPgn", "Tester", new Blob([games.join("\n\n")]));
  const at = (day) => Date.UTC(2026, 0, day, 12);
  const data = await core("exportUserData", "tester");
  data.repertoire = [{ ...route, choices: [{ uci: "e2e4", plan: "" }], updated: at(4) + 5, attempts: [],
    versions: [{ at: at(2), moves: ["e2e4"] }, { at: at(3) + 1, moves: ["e2e4", "d2d4"] }, { at: at(4) + 5, moves: ["e2e4"] }] }];
  await core("importUserData", "tester", data);
  const report = () => core("repertoireReport", "tester", "white", {});
  expect(await report()).toMatchObject({ reached: 3, outside: 2, examples: [{ count: 2, san: "d4", planned: ["e4"] }] });
  const records = await service.archive.games("tester");
  const game = (day) => core("studyGame", "tester", records.find((r) => r.start_time * 1000 === at(day)).id);
  expect((await game(2)).decisions).toEqual([]);
  expect((await game(3)).decisions).toMatchObject([{ ply: 0, prepared: false, planned: ["e4"] }]);
  expect((await game(4)).decisions).toMatchObject([{ ply: 0, prepared: true, planned: ["e4", "d4"] }]);
  const last = await game(5);
  const match = planMatcher(await core("repertoire", "tester", "white"));
  expect([...match({ ...last, start_time: null }, last.index)]).toEqual([]);
  expect([...match({ ...last, color: "black" }, last.index)]).toEqual([]);
  await core("editRepertoire", "tester", { ...route, kind: "also", uci: "d2d4" });
  expect(await report()).toMatchObject({ outside: 2, examples: [{ acceptedNow: true, planned: ["e4"] }] });
  expect(await core("repertoireReport", "tester", "white", { result: "loss" })).toMatchObject({ reached: 0 });
});

it("flags Black's decision across transpositions, once per position and regardless of the opponent's choices", async () => {
  const { core, imported } = await setUp();
  const moves = "1. Nf3 d5 2. d4 e6 3. Nc3 Nf6";
  await imported("importPgn", "Tester", new Blob([chesscomRecord(1, undefined, { moves, white: "Rival", black: "Tester" }).pgn]));
  const data = await core("exportUserData", "tester");
  data.repertoire = [{ ...route, path: "d2d4 d7d5 g1f3", updated: 1, choices: [{ uci: "g8f6", plan: "" }], attempts: [] }];
  await core("importUserData", "tester", data);
  expect(await core("repertoireReport", "tester", "black", {})).toMatchObject({
    outside: 1, examples: [{ ply: 3, san: "e6", planned: ["Nf6"] }],
  });
  expect(await core("repertoireReport", "tester", "white", {})).toMatchObject({ reached: 0 });
});

it("uses a conservative date for old records and keeps choice dates across practice, comments and backups", async () => {
  const { core, list, edit } = await fixture();
  const data = await core("exportUserData", "tester");
  data.repertoire = [{ ...route, updated: 1000, choices: [{ uci: "e2e4", plan: "" }], attempts: [] }];
  await core("importUserData", "tester", data);
  await edit({ kind: "answer", updated: 1000, uci: "e2e4" });
  await edit({ uci: "e2e4", plan: "Center" });
  expect((await list())[0].versions).toEqual([{ at: 1000, moves: ["e2e4"] }]);
  await edit({ kind: "also", uci: "d2d4" });
  await edit({ kind: "main", uci: "d2d4" });
  await edit({ kind: "remove", uci: "e2e4" });
  const backup = await core("exportUserData", "tester", true);
  const copy = await fixture();
  await copy.core("importUserData", "tester", backup);
  expect(await copy.list()).toEqual(await list());
  expect((await list())[0].versions.map((v) => v.moves)).toEqual([["e2e4"], ["e2e4", "d2d4"], ["d2d4", "e2e4"], ["d2d4"]]);
  backup.repertoire[0].versions[0].moves = ["e2e7"];
  await expect(copy.core("importUserData", "tester", backup)).rejects.toThrow();
});

it("saves a variation for one side without adding the line that led to it", async () => {
  const { edit, list } = await fixture();
  await edit({ kind: "line", path: "e2e4 c7c5 g1f3 d7d6 d2d4", fromPly: 2 });
  expect((await list()).map((r) => r.path)).toEqual(["e2e4 c7c5", "e2e4 c7c5 g1f3 d7d6"]);
  expect(await list("black")).toEqual([]);
});

const sample = {
  path: "e2e4 c7c5 g1f3 d7d6 d2d4 c5d4 f3d4 g8f6", level: "1600",
  grades: [{ best: "g1f3", depth: 13, loss: 0 }, { best: "d2d4", depth: 13, loss: 0 },
    { best: "d1d4", depth: 12, loss: 45 }],
};

it("keeps continuation grades separate from recall and restores them without games", async () => {
  const { edit, list, core } = await fixture();
  await edit({ uci: "e2e4" });
  const { result } = await edit({ kind: "answer", updated: (await list())[0].updated, uci: null });
  const action = { kind: "play", updated: result.at, play: sample };
  await edit(action);
  await expect(edit(action)).rejects.toThrow("changed");
  const [row] = await list();
  expect(row.due).toBe(result.at + 600000);
  expect(row.attempts).toMatchObject([{ hit: false, answer: null, play: sample }]);
  const data = await core("exportUserData", "tester");
  const copy = await fixture();
  await copy.core("importUserData", "tester", data);
  expect(playHistory(await copy.list())).toEqual(playHistory(await list()));
  expect(await copy.list("black")).toEqual([]);
  await copy.core("createProfile", "Other");
  expect(await copy.core("repertoire", "other", "white")).toEqual([]);
});

it("rejects damaged lines and stale continuations without losing first attempts", async () => {
  const { edit, list, core } = await fixture();
  await edit({ uci: "e2e4" });
  await edit({ uci: "d2d4" });
  const { result } = await edit({ kind: "answer", updated: (await list())[0].updated, uci: "e2e4" });
  const save = (play) => edit({ kind: "play", updated: result.at, play });
  for (const change of [{ level: "unknown" }, { grades: [] }, { path: "e2e4 c7c5 g1f3" },
    { path: sample.path.replace("e2e4", "d2d4") }, { path: sample.path.replace("c7c5", "c7c4") },
    { grades: sample.grades.map((g) => ({ ...g, best: "e2e5" })) }]) {
    await expect(save({ ...sample, ...change })).rejects.toThrow();
  }
  const file = await core("exportUserData", "tester");
  file.repertoire[0].attempts[0].play = { ...sample, at: result.at, grades: sample.grades.map((g) => ({ ...g, loss: -1 })) };
  await expect(core("importUserData", "tester", file)).rejects.toThrow("Invalid opening");
  await edit({ uci: "e2e4", plan: "Changed during play" });
  await expect(save(sample)).rejects.toThrow("changed");
  expect((await list())[0].attempts).toEqual([result]);
});

it("stores a short Black continuation ending immediately on the player's checkmate", async () => {
  const { edit, list } = await fixture();
  const start = { path: "f2f3", color: "black", uci: "e7e5" };
  await edit(start);
  const { result } = await edit({ ...start, kind: "answer", updated: (await list("black"))[0].updated });
  const play = { path: "e7e5 g2g4 d8h4", level: "max", grades: [{ best: "d8h4", loss: 0, depth: 8 }] };
  await edit({ ...start, kind: "play", updated: result.at, play });
  expect(playHistory(await list("black"))).toMatchObject([play]);
});

it("restores the route actually played when the prepared position was reached by transposition", async () => {
  const { edit, list } = await fixture();
  const path = "g1f3 d7d5 d2d4 g8f6", prefix = "d2d4 g8f6 g1f3 d7d5";
  await edit({ path, uci: "c2c4" });
  const { result } = await edit({ kind: "answer", path, uci: "c2c4", updated: (await list())[0].updated });
  const play = { root: INITIAL_FEN, prefix, path: "c2c4 e7e6 b1c3 c7c5", level: "1900",
    grades: [{ best: "b1c3", loss: 0, depth: 13 }] };
  const save = (p) => edit({ kind: "play", updated: result.at, path, play: p });
  await expect(save({ ...play, prefix: "" })).rejects.toThrow();
  await save(play);
  expect(playHistory(await list())).toMatchObject([{ prefix, row: { path } }]);
});

it("matches only later decisions, comparing against the latest preceding practice and retaining ungraded games", async () => {
  const { core, imported, service: { archive } } = await setUp();
  const moves = "1. e4 c5 2. Nc3 Nc6 3. Nb1 Nb8 4. Nf3 d6";
  const files = ["2026-01-01", "2026-01-10", "2026-01-12"].map((date, i) =>
    chesscomRecord(i + 1, date + "T12:00:00Z", { moves, black: "Rival" + i }).pgn);
  await imported("importPgn", "Tester", new Blob([files.join("\n\n")]));
  const game = (await archive.games("tester")).find((g) => g.black === "Rival1");
  const { boards, ucis } = readBoards(files[1]);
  const rows = gradeGame(boards, ucis, boards.map((_, i) =>
    ({ cp: i === 3 ? -55 : 0, mate: null, best: null, line: null })));
  await archive.saveAnalysis("tester", game.id, game.pgn_sha256, { engine: "fixture", depth: 12, capped: 0, rows });
  const file = await core("exportUserData", "tester");
  const attempts = [5, 8, 11].map((day) => {
    const at = Date.UTC(2026, 0, day);
    return { at, answer: "e2e4", hit: true, play: { ...sample, at: at + 5000,
      path: "e2e4 c7c5 g1f3 d7d6", grades: [{ best: "b1c3", loss: day, depth: 13 }] } };
  });
  file.repertoire = [{ ...route, choices: [{ uci: "e2e4", plan: "" }], updated: Date.UTC(2026, 0, 12), attempts }];
  await core("importUserData", "tester", file);
  const report = (filter = {}) => core("laterDecisions", "tester", "white", filter);
  expect(await report()).toMatchObject([
    { opponent: "Rival2", ply: 2, san: "Nc3", loss: null, prior: { played: "Nf3", loss: 11 } },
    { opponent: "Rival1", ply: 2, san: "Nc3", loss: 55, prior: { played: "Nf3", loss: 8 } },
  ]);
  expect(await report({ last_games: 1 })).toHaveLength(1);
  expect(await core("laterDecisions", "tester", "black", {})).toEqual([]);
});

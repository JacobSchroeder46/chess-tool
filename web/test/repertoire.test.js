import { expect, it } from "vitest";
import { INITIAL_FEN } from "chessops/fen";
import { parsePgn } from "chessops/pgn";
import { chooseReply, dueAt, repertoirePgn } from "../src/core/repertoire.js";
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
  const compare = () => core("repertoireReport", "tester", "white", {});
  await save("d2d4");
  await save("b1c3", "e2e4 c7c5");
  expect(await compare()).toMatchObject({ reached: 3, outside: 2, examples: [{ san: "e4", count: 2, ply: 0 }] });
  await save("e2e4");
  expect(await compare()).toMatchObject({ reached: 3, outside: 1, examples: [{ san: "Nf3", count: 1, ply: 2 }] });
  await save("g1f3", "e2e4 c7c5");
  expect(await compare()).toEqual({ reached: 3, outside: 0, examples: [] });
});

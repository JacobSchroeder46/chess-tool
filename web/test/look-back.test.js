// What other games say about a game, and the card of the newest one.
import { describe, expect, it } from "vitest";
import { bookmark } from "../src/core/links.js";
import { openingArchive } from "./helpers.js";

const MOVES = "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Nb8 d4 Nbd7";
const flat = (n, cp) => Array(n).fill(cp);
const lost = { moves: MOVES, cps: [...flat(17, 20), -600], result: "0-1" };

describe("looking back", () => {
  it("counts the other games with the same mistake, and losses in the same place", async () => {
    const { core, ids } = await openingArchive([lost, lost, { ...lost, cps: [...flat(11, 20), -600] }, lost, lost, lost, { moves: MOVES, result: "0-1" }]);
    const { repeats, place } = await core("lookBack", "tester", ids[0]);
    expect(repeats).toEqual([{ ply: expect.any(Number), key: expect.any(String), games: 4 }]);
    expect(place).toMatchObject({ games: 5, of: 5 });
    expect((await core("lookBack", "tester", ids[2])).repeats).toEqual([]);
    expect(await core("lookBack", "tester", ids[6])).toEqual({ repeats: [], place: null });
    // A slip is no habit.
    await core("markSlip", "tester", repeats[0].key, true);
    expect(await core("lookBack", "tester", ids[0])).toEqual({ repeats: [], place: null });
  });

  it("says nothing about the place with only a few losses to compare", async () => {
    const { core, ids } = await openingArchive([lost, lost, lost, lost, lost]);
    expect((await core("lookBack", "tester", ids[0])).place).toBe(null);
  });

  it("finds the newest game", async () => {
    const { core, ids } = await openingArchive([lost, lost, { moves: MOVES, result: "1-0" }]), order = (await core("games", "tester", {}, 50, 0)).games.map((g) => g.id);
    expect(await core("latestGame", "tester")).toMatchObject({ id: ids[2], result: "win", opponent: "Rival", playable: true, analyzed: null, repeats: [], place: null });
    expect((await core("games", "tester", {}, 50, 0)).games.map((g) => g.id)).toEqual(order);
  });
});

it("makes a bookmark that sends the address of the page", () => {
  let opened;
  new Function("open", "location", "encodeURIComponent", bookmark("https://example.test/").replace("javascript:", ""))((to) => { opened = to; }, { href: "https://lichess.org/abcd1234?a=b&c" }, encodeURIComponent);
  expect(opened).toBe("https://example.test/?shared-url=https%3A%2F%2Flichess.org%2Fabcd1234%3Fa%3Db%26c");
});

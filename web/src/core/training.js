// Sets are snapshots of position keys. The source game and strongest analysis
// can change, while attempts, set membership and personal labels stay linked.
import { parseFen } from "chessops/fen";
import { setupPosition } from "chessops/variant";
import { done, startingWith, transact } from "./db.js";
import { positionFen, positionKey } from "./position.js";

const invalid = () => { throw new Error("Invalid puzzle set or personal label."); };
const levels = ["", "Easy", "Medium", "Hard"];
function position(value) {
  if (typeof value !== "string" || value.length > 120) invalid();
  const setup = parseFen(value);
  if (!setup.isOk) invalid();
  const pos = setupPosition("chess", setup.value);
  if (!pos.isOk || positionKey(positionFen(pos.value)) !== value) invalid();
  return value;
}

export function cleanTraining({ kind, id, name, positions, themes, difficulty, slip, updated }) {
  if (!Number.isSafeInteger(updated) || updated < 1 || updated >= 8.64e15) invalid();
  if (kind === "slip") { // null: no longer marked, so that this also wins over an older backup
    if (![true, false, null].includes(slip)) invalid();
    return { kind, id: position(id), slip, updated };
  }
  if (kind === "seen") return { kind, id: position(id), updated };
  if (kind === "set") {
    if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id) || typeof name !== "string" ||
        !name.trim() || name.length > 64 || !Array.isArray(positions)) invalid();
    return { kind, id, updated, name: name.trim(), positions: [...new Set(positions.map(position))] };
  }
  if (kind !== "label" || !levels.includes(difficulty) || !Array.isArray(themes) || themes.length > 12 ||
      themes.some((t) => typeof t !== "string" || !t.trim() || t.length > 40 || t.includes(","))) invalid();
  return { kind, id: position(id), updated, difficulty, themes: [...new Set(themes.map((t) => t.trim()))] };
}

export async function trainingData(archive, profile) {
  const rows = await transact(archive.db, ["training"], "readonly",
    (tx) => done(tx.objectStore("training").getAll(startingWith(profile))));
  const sets = rows.filter((r) => r.kind === "set").sort((a, b) => a.name.localeCompare(b.name));
  const labels = new Map(rows.filter((r) => r.kind === "label").map((r) => [r.id, r]));
  const seen = new Set(rows.filter((r) => r.kind === "seen").map((r) => r.id));
  const slips = new Set(rows.filter((r) => r.kind === "slip" && r.slip).map((r) => r.id));
  return { sets, labels, seen, slips };
}

// Remember exposure even when a guided or abandoned exercise had no score.
export function markSeen(archive, profile, id) {
  return transact(archive.db, ["training"], "readwrite", async (tx) => {
    const store = tx.objectStore("training");
    if (await done(store.getKey([profile, "seen", id]))) return false;
    store.put({ profile, kind: "seen", id: position(id), updated: Date.now() });
    return true;
  });
}

/** Say whether the move played in a position was a slip of the finger; null takes that back. */
export function markSlip(archive, profile, id, slip) {
  return transact(archive.db, ["training"], "readwrite", async (tx) => {
    const store = tx.objectStore("training"), prior = await done(store.get([profile, "slip", id]));
    store.put({ ...cleanTraining({ kind: "slip", id, slip, updated: Math.max(Date.now(), (prior?.updated ?? 0) + 1) }), profile });
  });
}

export function editTraining(archive, profile, change) {
  return transact(archive.db, ["training"], "readwrite", async (tx) => {
    const store = tx.objectStore("training"), { action, name, positions } = change;
    const kind = action === "label" ? "label" : "set";
    const id = action === "create" ? crypto.randomUUID() : change.id;
    const key = [profile, kind, id];
    const prior = await done(store.get(key));
    if (!prior && !["create", "label"].includes(action)) throw new Error("That puzzle set is no longer available.");
    const updated = Math.max(Date.now(), (prior?.updated ?? 0) + 1);
    if (action === "delete") { store.delete(key); return; }
    let item;
    if (kind === "label") {
      item = { difficulty: change.difficulty, themes: change.themes };
    } else if (action === "create") {
      item = { name, positions };
    } else if (action === "rename") {
      item = { name, positions: prior.positions };
    } else if (action === "add" || action === "remove") {
      if (!Array.isArray(positions)) invalid();
      const members = new Set(prior.positions);
      for (const pos of positions) {
        if (action === "add") members.add(pos); else members.delete(pos);
      }
      item = { name: prior.name, positions: [...members] };
    } else invalid();
    const row = cleanTraining({ kind, id, updated, ...item });
    if (action === "create" || action === "rename") {
      const sets = await done(store.getAll(startingWith(profile, "set")));
      if (sets.some((s) => s.id !== id && s.name.toLowerCase() === row.name.toLowerCase())) {
        throw new Error("Choose a different name. A set with that name already exists.");
      }
    }
    store.put({ ...row, profile });
    return { id, size: row.positions?.length };
  });
}

export function personalLevels(attempts) {
  const ratings = new Map();
  for (const { position, result } of attempts) {
    const previous = ratings.get(position);
    ratings.set(position, result !== "solved" ? "Hard" : previous === "Easy" || previous === "Medium" ? "Easy" : "Medium");
  }
  return ratings;
}

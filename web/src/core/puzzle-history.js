// Puzzle attempts, and when each puzzle should come back (Leitner boxes). Like
// puzzle_history.py.
//
// The attempts are all that is stored: a puzzle's box and due time are worked out
// from them each time, so attempts restored from a backup fall into place.

import { done, startingWith, transact } from "./db.js";
import { tenth } from "./quality.js";

const MINUTE = 60, DAY = 86400;
// How long a puzzle in each box stays away. Solving it when it's due moves it up a
// box; failing or revealing it puts it back into the first.
const INTERVALS = [10 * MINUTE, 3 * DAY, 7 * DAY, 16 * DAY, 35 * DAY, 90 * DAY];
export const RESULTS = ["solved", "failed", "revealed"];
export const UNTRIED = { last_result: null, due_at: null, due: false };

const now = () => Date.now() / 1000;

/** {box, due} after these {result, attempted_at} attempts, oldest first. */
export function schedule(attempts) {
  let box = 0, due = 0;
  for (const { result, attempted_at: at } of attempts) {
    if (result !== "solved") {
      box = 0;
      due = at + INTERVALS[0];
    } else if (at >= due) { // solving it early shows little, so that changes nothing
      box = Math.min(box + 1, INTERVALS.length - 1);
      due = at + INTERVALS[box];
    }
  }
  return { box, due };
}

/** Every attempt of a profile, oldest first. */
export async function loadAttempts(archive, profile) {
  const attempts = await transact(archive.db, ["puzzle_history"], "readonly",
    (tx) => done(tx.objectStore("puzzle_history").getAll(startingWith(profile))));
  return attempts.sort((a, b) => a.attempted_at - b.attempted_at);
}

/** Store an attempt made now. Returns all attempts, this one included. */
export async function recordAttempt(archive, profile, position, result, time_taken_ms, daily) {
  await transact(archive.db, ["puzzle_history"], "readwrite", async (tx) => {
    const store = tx.objectStore("puzzle_history");
    if (daily) {
      const prior = await done(store.getAll(startingWith(profile, position)));
      if ((prior.at(-1)?.attempted_at ?? null) !== daily.previous || (daily.test && prior.length)) {
        throw new Error("This exercise has already been answered. Reopen today’s plan.");
      }
    }
    store.put({ profile, position, result, attempted_at: now(), time_taken_ms, ...(daily?.test && { test: daily.test }) });
  });
  return loadAttempts(archive, profile);
}

/** position -> {last_result, due_at, due}, from attempts that are oldest first. */
export function puzzleStates(attempts) {
  const byPosition = new Map();
  for (const attempt of attempts) {
    if (!byPosition.has(attempt.position)) byPosition.set(attempt.position, []);
    byPosition.get(attempt.position).push(attempt);
  }
  const states = new Map();
  for (const [position, own] of byPosition) {
    const { due } = schedule(own);
    states.set(position, { last_result: own.at(-1).result, due_at: due, due: due <= now() });
  }
  return states;
}

/** Counters over every attempt, the newest attempts deciding the current streak. */
export function progress(attempts) {
  let solved = 0, streak = 0, best = 0;
  for (const { result } of attempts) {
    streak = result === "solved" ? streak + 1 : 0;
    if (streak) solved++;
    best = Math.max(best, streak);
  }
  return {
    attempts: attempts.length, solved, streak, best_streak: best,
    accuracy: attempts.length ? tenth((100 * solved) / attempts.length) : null,
  };
}

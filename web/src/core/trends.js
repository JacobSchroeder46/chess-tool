// Playing sessions, tilt, time of day and opponents, like trends.py.
//
// Sessions and losing streaks are built from all live games, whatever the filter
// says: a game as White right after a loss as Black still follows a loss. The filter
// only decides which games are counted. Daily games run for days, so they belong to
// no session and to no hour.

import { groupBy, judgesByScore, orderBy, results } from "./coaching.js";
import { cleanFilters, opponentOf } from "./filters.js";
import { tenth, whole } from "./quality.js";

export const DEFAULT_GAP = 20; // minutes from the end of one game to the start of the next
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const HOURS_PER_BLOCK = 4;
const MIN_OPPONENT_GAMES = 3;
const MIN_COMPARED = 20; // games on each side before two groups are compared in words
const LIST_LENGTH = 10;
// A new rating jumps by hundreds of points, which says nothing about the opponent.
const NEW_RATING_GAMES = 10;

/** Split games with "start" and "end" times wherever the break was longer than the gap. */
export function groupSessions(games, gapMinutes) {
  const sessions = [];
  let lastEnd = null;
  for (const game of [...games].sort(orderBy((game) => [game.start, game.end]))) {
    if (lastEnd === null || game.start - lastEnd > gapMinutes * 60) {
      sessions.push([]);
      lastEnd = game.end;
    }
    sessions.at(-1).push(game);
    lastEnd = Math.max(lastEnd, game.end);
  }
  return sessions;
}

/** Counted games after 0, 1, 2 and 3 or more losses in a row within the session. */
export function tilt(sessions) {
  const buckets = [[], [], [], []];
  for (const session of sessions) {
    let losses = 0;
    for (const game of session) {
      if (game.counted) buckets[Math.min(losses, 3)].push(game);
      losses = game.result === "loss" ? losses + 1 : 0;
    }
  }
  return buckets;
}

/** Counted games by their place in the session: 1-3, 4-6, and 7 or later. */
export function fatigue(sessions) {
  const buckets = [[], [], []];
  for (const session of sessions) {
    session.forEach((game, number) => { if (game.counted) buckets[Math.min(Math.floor(number / 3), 2)].push(game); });
  }
  return buckets;
}

/** A sentence on two groups' scores, careful not to read meaning into chance. */
export function compare(name, group, otherName, other) {
  const a = results(group), b = results(other);
  if (Math.min(a.games, b.games) < MIN_COMPARED) return null;
  const text = `You score ${whole(a.score)}% ${name}, against ${whole(b.score)}% ${otherName}.`;
  // Two standard errors of a difference between two win rates near 50%.
  const noise = 100 * (1 / a.games + 1 / b.games) ** 0.5;
  return Math.abs(a.score - b.score) > noise ? text : `${text} That difference could be chance.`;
}

/**
 * Finished games with what the rating did in each. Chess.com only gives the rating
 * after a game, so compare it with the game before. Every combination of site, time
 * class and rules has its own rating.
 */
function withRatingChanges(games) {
  const finished = games.filter((game) => game.color && game.result)
    .sort(orderBy((game) => [game.source, game.time_class, game.rules, game.sort_time, game.id]));
  const own = (game) => game[`${game.color}_rating`] ?? null;
  return groupBy(finished, (game) => `${game.source} ${game.time_class} ${game.rules}`).flatMap((rated) => rated.map((game, i) => {
    let change = game.rating_change ?? null;
    if (game.source === "chesscom") change = i && own(game) !== null && own(rated[i - 1]) !== null ? own(game) - own(rated[i - 1]) : null;
    return { ...game, rating_change: i < NEW_RATING_GAMES ? null : change };
  }));
}

export async function trends(archive, profile, params, gapMinutes = DEFAULT_GAP) {
  gapMinutes = Number(gapMinutes);
  if (!(gapMinutes >= 1 && gapMinutes <= 1440)) throw new Error("The break between sessions should be from 1 to 1440 minutes");
  const [everything, chosen] = await Promise.all([archive.games(profile), archive.find(profile, params)]);
  const counted = new Set(chosen.map((game) => game.id));
  const games = withRatingChanges(everything).map((game) => ({
    result: game.result, source: game.source, daily: game.time_class === "daily", opponent: opponentOf(game),
    rating_change: game.rating_change, start: game.start_time ?? game.end_time ?? game.sort_time,
    end: game.end_time ?? game.sort_time, counted: counted.has(game.id),
  }));
  const live = games.filter((game) => !game.daily), countedLive = live.filter((game) => game.counted);
  const sessions = groupSessions(live, gapMinutes).filter((session) => session.some((game) => game.counted));
  const byLosses = tilt(sessions), byNumber = fatigue(sessions);
  const days = DAYS.map(() => []), blocks = Array.from({ length: 24 / HOURS_PER_BLOCK }, () => []);
  for (const game of countedLive) {
    const when = new Date(game.start * 1000); // local time
    days[(when.getDay() + 6) % 7].push(game);
    blocks[Math.floor(when.getHours() / HOURS_PER_BLOCK)].push(game);
  }

  const table = (labels, groups) => groups.map((group, i) => ({ label: labels[i], ...results(group) }));
  const hour = (block) => `${String(block * HOURS_PER_BLOCK).padStart(2, "0")}:00`;
  const judged = judgesByScore(cleanFilters(params));
  const notes = [
    compare("after a loss in the same session", byLosses.slice(1).flat(), "otherwise", byLosses[0]),
    compare("from the 4th game of a session on", byNumber.slice(1).flat(), "in the first three", byNumber[0]),
  ];
  const lengths = sessions.map((session) => session.length);
  return {
    judged_by_score: judged, notes: judged ? notes.filter(Boolean) : [], overall: results(countedLive),
    daily_games: games.filter((game) => game.counted).length - countedLive.length,
    sessions: {
      count: sessions.length, gap_minutes: gapMinutes,
      average_games: lengths.length ? tenth(lengths.reduce((a, b) => a + b) / lengths.length) : null,
      longest: lengths.reduce((a, b) => Math.max(a, b), 0),
    },
    tilt: table(["No losses", "1 loss", "2 losses", "3 or more"], byLosses),
    fatigue: table(["Games 1–3", "Games 4–6", "Game 7 and later"], byNumber),
    days: table(DAYS, days), hours: table(blocks.map((_, i) => `${hour(i)}–${hour(i + 1)}`), blocks),
    opponents: opponents(games.filter((game) => game.counted)),
    min_opponent_games: MIN_OPPONENT_GAMES, new_rating_games: NEW_RATING_GAMES,
  };
}

/** The most played, the hardest, and who took or gave the most rating points. */
function opponents(games) {
  const known = games.filter(({ opponent }) => opponent && !["?", "Anonymous"].includes(opponent));
  const everyone = groupBy(known, (game) => `${game.source} ${game.opponent.toLowerCase()}`).map((group) => {
    const changes = group.map((game) => game.rating_change).filter((change) => change !== null);
    return {
      name: group.at(-1).opponent, source: group[0].source, ...results(group),
      rating_change: changes.length ? changes.reduce((a, b) => a + b) : null,
      last_played: group.reduce((latest, game) => Math.max(latest, game.end), -Infinity),
    };
  });
  const top = (key, wanted = () => true) =>
    everyone.filter(wanted).sort(orderBy((entry) => [...key(entry), -entry.last_played])).slice(0, LIST_LENGTH);
  return {
    most_played: top((entry) => [-entry.games]),
    nemeses: top((entry) => [entry.score, -entry.games], (entry) => entry.games >= MIN_OPPONENT_GAMES && entry.score < 50),
    took_rating: top((entry) => [entry.rating_change], (entry) => entry.rating_change < 0),
    gave_rating: top((entry) => [-entry.rating_change], (entry) => entry.rating_change > 0),
  };
}

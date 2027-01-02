// Opening results next to what the ratings predict. A 45% score against much
// stronger players can be a good result, and 60% against weaker ones a poor one.
import { judgesByScore } from "./coaching.js";
import { cleanFilters, ratings } from "./filters.js";
import { tenth } from "./quality.js";

export const MIN_RATED = 10; // rated games before a difference is called one
const POINTS = { win: 1, draw: 0.5, loss: 0 };

/** The share of points the Elo formula gives a player against an opponent. */
export const expectedScore = (own, theirs) => 1 / (1 + 10 ** ((theirs - own) / 400));

const mean = (values) => values.reduce((total, value) => total + value, 0) / values.length;

/** The games with both ratings and a result: [{game, points, expected}]. */
const ratedGames = (games) => games.flatMap((game) => {
  const { own, theirs } = ratings(game);
  return own && theirs && game.result ? [{ game, points: POINTS[game.result], expected: expectedScore(own, theirs) }] : [];
});

/**
 * A function that says how a group of games went next to what the ratings and the
 * player's usual results in all of these games suggest, in percent, or null.
 */
export function againstRatings(games) {
  const rated = ratedGames(games);
  if (!rated.length) return () => null;
  const usual = mean(rated.map(({ points, expected }) => points - expected));
  const spread = Math.sqrt(mean(rated.map(({ points, expected }) => (points - expected - usual) ** 2)));
  return (group) => {
    const some = ratedGames(group);
    if (!some.length) return null;
    const score = mean(some.map(({ points }) => points)), expected = mean(some.map((game) => game.expected)) + usual;
    const diff = score - expected, margin = (1.645 * spread) / Math.sqrt(some.length);
    return { games: some.length, score: tenth(100 * score), expected: tenth(100 * Math.min(1, Math.max(0, expected))),
      diff: tenth(100 * diff), margin: tenth(100 * margin),
      verdict: some.length < MIN_RATED || Math.abs(diff) <= margin ? null : diff > 0 ? "above" : "below" };
  };
}

/**
 * "ECO color" -> {games, score, expected, diff, margin, verdict}, in percent. The
 * expectation is shifted by how the player usually does with that color, which
 * covers White's first move and a rating that lags behind. So differences say
 * which openings do better or worse than the player's others.
 */
export async function adjustedOpenings(archive, profile, params) {
  if (!judgesByScore(cleanFilters(params))) return { openings: {}, unrated: 0, judged: false };
  const openings = {};
  let unrated = 0;
  const games = (await archive.find(profile, params)).filter((game) => game.color && game.result && game.eco);
  for (const color of ["white", "black"]) {
    const own = games.filter((game) => game.color === color), rated = ratedGames(own).map(({ game }) => game);
    unrated += own.length - rated.length;
    const compare = againstRatings(rated), groups = new Map();
    for (const game of rated) groups.set(game.eco, [...(groups.get(game.eco) ?? []), game]);
    for (const [eco, group] of groups) openings[`${eco} ${color}`] = compare(group);
  }
  return { openings, unrated, judged: true };
}

/** The verdict on an opening once ratings count: a score is only poor or good compared with what was to be expected. */
export function judgeOpening({ verdict, reasons }, adjusted) {
  if (!adjusted) return { verdict, reasons };
  const points = `${Math.abs(Math.round(adjusted.diff))} points ${adjusted.diff > 0 ? "above" : "below"} what the ratings suggest`;
  const quality = reasons.filter((reason) => !reason.startsWith("scores"));
  if (verdict === "avoid" && quality.length) return { verdict, reasons: adjusted.verdict === "below" ? [`scores ${points}`, ...quality] : quality };
  if (adjusted.verdict === "below") return { verdict: "avoid", reasons: [`scores ${points}`] };
  if (adjusted.verdict === "above") return { verdict: "play", reasons: [`scores ${points}`] };
  if (verdict === "avoid") return adjusted.diff < 0 ? { verdict, reasons } : { verdict: null, reasons: [] };
  return verdict === "play" && adjusted.diff <= 0 ? { verdict: null, reasons: [] } : { verdict, reasons };
}

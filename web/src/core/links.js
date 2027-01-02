// Links to games, as the two sites and their apps share them.
const NOT_GAMES = ["analysis", "practice", "training", "streamer", "insights"]; // pages of Lichess as long as a game's id

/** The game a text links to: {site, id}, or null. */
export function readLink(text) {
  const lichess = /\blichess\.org\/(?:game\/export\/|embed\/(?:game\/)?)?([A-Za-z0-9]{8})(?:[A-Za-z0-9]{4})?(?![\w-])/.exec(text);
  if (lichess && !NOT_GAMES.includes(lichess[1])) return { site: "lichess", id: lichess[1] };
  const chesscom = /\bchess\.com\/(?=\S*(?:game|live|daily))\S*?(?<![\w-])([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\d{6,})(?![\w-])/.exec(text);
  return chesscom && { site: "chesscom", id: chesscom[1] };
}

/** A bookmark that opens the game on the page one is looking at. */
export const bookmark = (site) => `javascript:void open(${JSON.stringify(`${site}?shared-url=`)}+encodeURIComponent(location.href))`;

/** The linked game among these, or null. */
export const findLinked = (games, { site, id }) => games.find((game) => game.source === site
  && (site === "lichess" ? game.uuid === `lichess:${id}` : game.uuid === id || game.url?.split("/").pop() === id)) ?? null;

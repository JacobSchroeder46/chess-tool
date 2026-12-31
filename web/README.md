# Chess archive, web version

A static site that does the work of the Python app in the visitor's browser. There
is no server and nothing is uploaded: games come straight from Chess.com and
Lichess, IndexedDB keeps them, and Stockfish runs on the visitor's computer.

It has everything the Python app has: syncing, the filterable game list, board and
playback, notes, position search, Stockfish analysis, insights, puzzles with spaced
repetition, trends, and backups. Only here:

- The Openings tab: a tree of the moves you played, gaps in your repertoire, and
  opening traps.
- A graph of the evaluation and both clocks under the board. Click or drag to jump.
- Play From Here: practice against Stockfish from the position on the board, at about
  1350, 1600, 1900 or 2200 Elo (its own estimate) or at full strength. Queued analyses
  wait meanwhile, and the archived game stays as it is.
- Keyboard shortcuts: press `?` for the list.
- In Puzzles, open **Why this many puzzles?** to see how the filtered games became
  distinct positions and when your next review is due. Previous and Next browse
  30 positions at a time. **Next puzzle** crosses pages automatically. Once you
  start, the list stays in order as you answer or Stockfish finishes a batch.
  **Refresh list** uses the latest ranking. Changing the status, filters or
  profile also starts a new list. Reopening a position during the same profile
  visit is practice until its next review. Accuracy and streaks are profile-wide.

## Commands

    npm ci --ignore-scripts
    npm run dev        # while working on it
    npm test
    npm run build      # writes dist/
    npm run preview    # serves dist/ with the headers from public/_headers

For an optional end-to-end puzzle check, build first. With Google Chrome installed,
run the following from `web/`. This uses a temporary browser profile, synthetic
games and the bundled Stockfish engine. Playwright is only needed for this check.

    npm install --no-save --ignore-scripts playwright-core
    node scripts/check-puzzles.mjs

## Publishing

First set `SOURCE_REPO_URL` in `src/config.js` to the address of the public
repository and build again. The footer then links to it, and the build stops warning.

- **Cloudflare Workers**: root directory `web`, build command `npm run build`, deploy
  command `npx wrangler deploy`. `wrangler.jsonc` has the Worker's name, which has to
  be the one in the Cloudflare dashboard, and publishes `dist/`. `_headers` is applied
  automatically.
- **Cloudflare Pages**: the same root directory and build command, output directory `dist`.
- **GitHub Pages**: publish the contents of `dist/`. All addresses are relative, so a
  project page in a folder works. GitHub ignores `_headers`; the app runs without it.

Chessops (GPL-3.0-or-later) and Stockfish (GPL-3.0) are part of the published files,
so a public site has to offer its source under the GPL. That is what the link is for.

IndexedDB belongs to one address. Moving the site to another domain starts empty, so
export a backup before and import it after.

## Layout

| Path | Contents |
| --- | --- |
| `src/ui/` | The page. Ported from `../static/`; `core.js` calls the worker instead of a server. |
| `src/worker.js` | The core worker: database, parsing, indexing, searching. |
| `src/core/service.js` | What the page can ask the worker for. |
| `src/core/db.js`, `archive.js`, `backup.js` | IndexedDB stores, everything on top of them, and the backup file. |
| `src/core/imports.js`, `records.js`, `pgn.js` | Chess.com, Lichess and PGN files. |
| `src/core/position.js`, `quality.js`, `filters.js` | X-FEN, Zobrist hashes, endgame classes, move grades, filters. |
| `src/core/coaching.js` | Insights, and which positions are puzzles. |
| `src/core/puzzle-history.js` | Answers to puzzles, and when each comes back. |
| `src/core/openings.js` | The opening tree, traps and repertoire gaps, by Zobrist hash. |
| `src/core/practice.js`, `practice-session.js` | Play From Here: Stockfish as an opponent, and the practice game. |
| `src/core/trends.js` | Sessions, tilt, time of day and opponents. |
| `src/core/engine.js`, `jobs.js` | Stockfish over UCI, and its queue. |
| `src/config.js` | The link to the source code. |
| `test/reference.json`, `coaching.json` | Results of the Python version, which the tests compare with. Made by the scripts in `scripts/` from made-up and public games. |

Stockfish is always the lite single-threaded build for now. The headers already make
the page cross-origin isolated on Cloudflare, which the multi-threaded build needs;
`engine.js` says what to change to add it.

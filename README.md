# Chess Tool

Keeps an archive of your Chess.com and Lichess games and helps you learn from them:
filters, board playback with the real clock times, position search, Stockfish
analysis, opening and endgame insights, puzzles made from your own mistakes, and
trends such as tilt, time of day and results against each opponent.

There are two versions. They can exchange notes, tags, saved filters and puzzle
history through a backup file. The web version also has an
opening explorer, a graph of every game, and practice against Stockfish.

## Web version

A static site in [`web/`](web/README.md). Games, notes and analyses stay in your
browser, and Stockfish runs there too. Needs Node.js 22.12 or later:

    cd web
    npm ci --ignore-scripts
    npm run dev

[`web/README.md`](web/README.md) explains how to build and publish it.

## Python app

Runs on your own computer and keeps everything in a `profiles` folder next to the
code. Written with Python 3.13:

    python -m pip install -r requirements.txt
    python ui_app.py

Then open http://127.0.0.1:8765. Stockfish is optional and not included. The app
finds it on the `PATH`, installed with winget, in an `engines` folder, or through
`--stockfish`.

`chesscom_export.py` also works by itself, to save a player's games as one PGN file.

## Tests

    python -m unittest        # Python app
    cd web && npm test        # web version, also compared with results of the Python app

## License

Free software under the GNU General Public License, version 3: see [LICENSE](LICENSE).
It uses [python-chess](https://github.com/niklasf/python-chess),
[chessops](https://github.com/niklasf/chessops) and, in the web version,
[Stockfish.js](https://github.com/nmrugg/stockfish.js). The chess pieces are by
Colin M.L. Burnett.

Not affiliated with Chess.com or Lichess.

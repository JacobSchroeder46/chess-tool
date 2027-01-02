# Chess archive, web version

A static site that does the work of the Python app in the visitor's browser. There
is no server and nothing is uploaded: games come straight from Chess.com and
Lichess, IndexedDB keeps them, and Stockfish runs on the visitor's computer.

It has everything the Python app has: syncing, the filterable game list, board and
playback, notes, position search, Stockfish analysis, insights, puzzles with spaced
repetition, trends, and backups. Only here:

- **Openings** lets you explore the [Lichess opening book](opening-data/README.md),
  your games, and Stockfish from the same position. Search by name or ECO,
  click through a line, or play a legal move on the board. Book counts measure
  named variations. **My games** has actual results and sample sizes.
  See the [opening roadmap](OPENING_ROADMAP.md) for planned improvements.
- Under the **Openings** board, one suggestion shows what to do next: review
  due positions, prepare an answer where you often make your first costly
  move or keep meeting a reply you have no answer to, train new positions,
  or extend your repertoire. Tap **›** for another.
  It uses the color and filters on show. Long lists show their first few rows
  with a **Show all** button, and **Reports ↓** jumps to the reports below.
- **Openings → Opening weaknesses** checks your first ten moves in games
  from the usual starting position. A loss of at least 100 centipawns or
  10 percentage points of winning chances counts. The median is over games
  with a mistake. A position appears when your first mistake occurred there
  in at least two games. The table includes only those mistakes. Playing
  several different moves is fine. **Open game** goes to the decision.
  Separately, a position before your fifth move is flagged if your score
  there in 10+ games is at least 15 percentage points below your other
  games reaching that move (20+ of the same color and time class). Result
  and scramble filters disable comparisons. Later play and opponent strength
  can affect scores.
- **Openings → Repertoire health** puts four answers side by side, comparing
  your first ten moves in matching games with today's plan. **Coverage** is
  the share of replies you had an answer for, counted only where you prepared
  for at least one reply, so the end of a line isn't a gap. **Recall** is your
  last try at each position. **Depth** is the median move where saved answers
  run out. **Execution** is the share of analyzed games without a costly move
  in your next three moves, and how often you followed your plan. Each has its
  own sample, so there is no combined score. Tap one for the positions behind
  it, most frequent first, with a button to train, prepare, extend or practice.
  **Practice weakest** is a session of up to eight positions, reviews first.
  Where your games went wrong just after preparation, **Play the reply** brings
  up the same reply to play out against Stockfish. **Saved moves to check**
  appears when a saved move was costly in most of your analyzed games.
- **Openings → Depth and execution** shows how far your openings carry you
  through your first 10, 15 or 20 moves from the usual starting position.
  Each card is a separate question with its own sample. **Preparation ends**
  at your first decision without a saved answer after a prepared move. **Left
  your plan** is the first move outside your saved choices. **First long
  think** uses 8 seconds in Bullet, 15 in Blitz, 30 in Rapid and 60 in Other
  live, like Insights. **First costly move** uses the same loss as Opening
  weaknesses. The typical move is the median over games where the event
  happened. Games without it stay in the sample, split into those that got
  through the chosen moves and those that ended sooner. A game is left out,
  with the reason shown, if a missing clock, grade, start time or plan means
  the first event can't be known. Select a card and a range of moves to
  browse examples grouped by board. Each chip opens the game on that exact
  decision, and returning to Openings brings you back to the example.
  **Prepare →** opens the builder there. Plans are matched as they were when
  each game began. Choose **Today's plan** to compare older games with your
  current choices. The timing of two events doesn't show that one caused
  the other.
- **Openings → Positions after moves 5, 10 and 15** shows how often you stand
  at −1.00 or better once both sides have made that many moves, with the
  median evaluation from your side. Each checkpoint has its own sample. Games
  that ended sooner are counted beside it with the number lost, because
  leaving them out can flatter the later checkpoints. Tap a checkpoint to
  change the chart and examples. The chart uses months, quarters or years,
  whichever fits, and outlines bars with fewer than five games. Tap a bar
  for the games of that period. **By opening** uses the deepest position each
  game reached in the Lichess book, so move orders and site names don't
  split a line. Tap one to see its variations, and sort by least playable to
  find where to work. **Where it slipped** lists games that dropped below
  −1.00 since the previous checkpoint and opens your move that lost most.
  **Quiet slips** had no costly move, only smaller losses that added up.
  **Trends → Opening positions over time** leads here too. Periods differ in
  opponents and analysis depth, so small changes mean little.
- **Insights → Suggest** jumps to a book decision in the selected opening,
  weighting repeated evaluation losses and how often you reached the board.
  **Openings → For you** checks moves for the side you chose. It looks at
  your first eight moves in up to 80 recent standard games of that color,
  including all results. With fewer than five eligible games it skips style
  ranking. For larger samples it scores familiar moves, move timing and
  patterns such as development, pawn pushes and captures. Stockfish checks
  up to four candidates plus its preferred move if in the book, at up to
  depth 13. The app filters out missed wins, missed mates, grade flags and
  losses above 60 centipawns. These short searches are estimates.
- **Moves / Book / Tools** switches the game sidebar. Live analysis follows
  the board into variations. Select any move in a Stockfish line to follow it.
  Settings adjusts the depth and number of lines. **Analyze game** saves
  full-game grades and feeds the original game's graph and puzzles.
- **Openings → Build repertoire** guides you through opponent replies. Pick a
  side. For White, choose **Main** beside e4 and **Continue e4**. For Black,
  choose a White first move. Replies are ordered by how often you faced them
  in matching games. Stockfish also suggests up to three replies at depth 12.
  Coverage counts recorded replies for which you've saved an answer, weighted
  by how often each occurred. Unseen engine choices add no weight.
  **Main** saves your preferred answer immediately. **Also** adds up to two
  alternatives. The builder combines the engine's pick, screened **For you**
  suggestions and your most frequent move. Your own move can have a good
  score and still lose evaluation. Use **Other legal move** for any other
  choice. **Next reply** skips prepared replies, **All replies** returns to
  the branch and **Continue** goes deeper. Tap a move to try it freely.
  **Reset** returns to the start, where **Resume last position** reopens
  your most recently updated noninitial decision for that side.
  Existing choices keep their order with the first shown as main. Promoting
  a different one preserves plans, alternatives and recall history. To edit
  or remove choices, including older sets of more than three, use **Repertoire**.
- **Openings → Repertoire** stores your planned choices separately for White
  and Black. Save a recommendation in **For you**, choose **Save line** after
  playing through the opening, or enter individual moves with **Prepare a move**.
  A line adds every move you made for the selected side, preserving existing plans.
  Different move orders that reach the same board share answers and training history.
  **Export PGN** includes variations and plan comments for the chosen side.
- **Train** starts with a new or due decision. **Train here** rehearses the
  selected board. Play on the board or type SAN or UCI. Any prepared move
  is accepted. The first answer or reveal is recorded, and you can play on
  from a saved choice. When several replies lead to your preparation, sampling
  favors how often opponents played each across your games for that side.
  With no recorded examples it samples the prepared replies equally.
  Misses and reveals return after ten minutes. Consecutive hits schedule
  reviews after 1, 3, 7, 14 and then 30 days.
- In **Openings → Repertoire → Train**, follow **Play the reply** until the
  prepared line ends. Select a Stockfish strength and choose **Play 3 moves**.
  If a reply from your games is already on the board, you move first.
  Otherwise Stockfish replies to the prepared move. Background analysis
  pauses during play. Closing early keeps the recall result and discards
  unfinished play. A game that ends early saves any graded decisions.
- **Beyond the repertoire** records completed rounds separately from recall.
  A second search at unrestricted strength checks your decisions at up to
  depth 13. The displayed depth is the lower search depth before and after
  your move. Select your move or the engine alternative to explore that
  branch and optionally save it. Your plans and recall schedule stay intact.
  The opponent setting affects replies only. Lower centipawn loss is better.
- Open **Beyond the repertoire** to see later games that reached the same
  positions. The comparison uses the latest practice before each recorded
  game start, the chosen side and current game filters. Each position counts
  once per game. Games with unknown starts are excluded. Unanalyzed moves
  are listed separately from the paired averages. Search depths may differ,
  so a change in average loss alone cannot establish a training effect.
- **Games → Off plan** takes you to the board before your first deviation.
  The move list marks prepared moves with a check and flags each departure.
  **Show plan at game time** reveals your choices. **Train here** asks for
  a move from your current repertoire, keeping the game open underneath.
  Deviations are recall prompts. They carry no engine penalty or failed
  practice score by themselves.
- **Openings → Repertoire → Opening deviations** compares each game against
  the choices saved before it started. All alternatives count, including
  transpositions. Only your first visit to each prepared decision counts.
  A game with several flags counts once in the total. The active filters
  and selected side apply. Games without a known start are skipped.
  **Train deviations** practices each distinct flagged position once,
  most recurrent examples first, with ordinary recall scheduling. **Review**
  lets you adopt the move you played. Newly accepted moves stay visible in
  past games and leave the targeted queue. **Compare all games with today’s
  plan** is a separate retrospective view of up to 12 first departures.
- Choice history is local and included in both backup formats. A change of
  main move, addition or removal records the new choices. Editing a note or
  practicing preserves their effective dates. For older plans, tracking starts
  at the last recorded update before this feature was available. Deleting the
  final choice removes that position and its history.
- **Save to repertoire** in Games or Explore previews the moves for either
  side. Save just the last move for that color or all of its moves on the
  visible line. In a variation only the new branch is added. Earlier moves
  locate the board and remain unchanged. Explore works from Review and Puzzles
  too. Saving never replaces an existing main move. Existing rules for
  unscored exploration still apply. Standard chess positions are supported.
- **Save for review** remembers a branch, annotations and a decision journal.
  Review can compare boards, export a study PGN and run a blind drill. Rate
  the drill to save its moves and schedule another try. Practice attempts
  have a separate save button. The recorded game stays unchanged.
- A graph of the evaluation and both clocks under the board. Click or drag to jump.
- **Explore** opens a temporary copy of the current board. Play either side by
  dragging, tapping squares or entering a move. On completed exercises and
  comparison boards you can also start by moving a piece directly. Toggle
  **Live lines** for one to three Stockfish suggestions in chess and Chess960.
  Select a move in a suggestion to play through it. **Reset** returns to the
  exercise start or the position where you began the variation. Undo and redo
  also work with the arrow keys. Close to discard the branch.
- **Explore unscored** before answering makes that puzzle, daily exercise or
  opening recall attempt practice only. A timed drill pauses during exploration
  and an assisted answer is excluded from the session score. Blind reviews
  remain self-rated and record when analysis was used before answering.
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
- **Training options and sets** saves the current puzzle list across all pages.
  Use **Save to a set** on an individual puzzle to adjust membership. The same
  position shares its history across games and sets. Shuffle keeps the current
  list together. Hide game move removes the reminder of your original move.
  Guided practice identifies the piece and skips scoring. Reopening the hinted
  puzzle during the next ten minutes of this visit also counts as practice.
- **Level** follows your recorded results. Untried positions are New. A miss
  or reveal makes a puzzle Hard, one solve makes it Medium and two consecutive
  solves make it Easy. After solving or revealing, edit your themes or level
  under **Sets, themes and difficulty**. Clear overrides to use automatic labels.
- **Compare lines**, under an answered puzzle, shows the best move, the game move
  and a different first try next to one board. See the next section.

## One board per exercise

Every drill has a single board (`src/ui/explore.js`). Once an exercise is
answered, that board takes any move, and below it are the lines to compare and
Stockfish's live lines. Nothing opens on top of it, and **Next** stays in place.
Tap a move in a line to show it, or move a piece to leave the line. Arrow keys
step and Home or **Reset** goes back to the start of the exercise. Scores of the
lines are for the decision itself, from White's point of view. **Check deeper**
searches each of them again with the same tolerance as puzzle grading, and
leaves the saved analysis, attempts and schedule intact.

Before the answer, **Explore** swaps the board in the same place and **Back to
exercise**, Escape or the back gesture returns. Seeing lines early makes the
attempt practice only, as before. A board on the page itself, such as a game or
an opening, opens the same explorer in a dialog, because there is no exercise
around it. When you add a drill, give its dialog the class `drill` and call
`offerExplore` with `free` after the answer. Don't open a dialog from a dialog.

## Finding your way around

The main menu has six views: **Games**, **Openings**, **Puzzles**, **Train**,
**Insights** and **Trends**. On phones it is a bar at the bottom of the screen
that stays in place. Each view starts with its name, the number of games and
one line about what it is for. **Help** explains the views, the boards and
where data is kept. With no games yet, the views that need them only ask where
your games are. Openings and Train work without games.

Games lists the opponent, result, opening and date of each game. The dot is
the color you had, and the edge repeats the result. On screens up to 1100
pixels wide an opened game takes the place of the list. **← Games** or the
Games tab returns to the same place in the list, and **Newer** and **Older**
step through it. Under the board come the engine lines, **Analyze game**, the
moves and then the graph. On phones, Add games, Backup and New profile are
behind the **☰** button.

The browser's back button or gesture closes what covers the page: first a
dialog, then practice, then the game. A game opened from a report leads back to
that report as it was left. `src/ui/back.js` keeps one history entry for each.

Opening the site, or returning to it after three minutes, also gets new games.
It only asks sites that have worked for the profile before. The switch is under
**Add games**. When new games arrive, one tap analyzes them, newest first and at
most 20 at a time. **Analyze new games right away** does it without asking. The
screen stays on while a batch runs, where the browser allows it, because a phone
that locks stops the engine. On phones, tables with more than four columns become cards.

### Coming from Chess.com or Lichess

The newest game of the last week has a card above the list until it is opened.
One button opens it and starts its analysis. What a review of one game can't
know is said there and under the game: whether a mistake also happened in other
analyzed games, and whether the game was lost in the same part as at least three
of up to 20 other latest analyzed losses (`src/core/look-back.js`).

A link to one game works too, and its analysis also starts by itself:

- On Android, the installed app is in the **Share** menu of other apps.
- **Add games** → **Paste and open** takes a copied link.
- On a computer, Help has a bookmark to drag to the bookmarks bar.
- The installed app's icon has shortcuts to the latest game and to Train.

All of these open the site with the link in its address. The page removes it at
once, and the service worker asks the server for the page without it. A game that
isn't here yet is requested from Lichess by its id only. Chess.com can't be asked
for one game, so the site syncs and looks again. It may take Chess.com some
minutes to list a new game.

The number on **Train** is how many reviews are due. An installed app can show
it on its icon on Windows, macOS, and on iPhone once notifications are allowed
(Help has the switch; the app never sends any). Chrome on Android can't.

### Which games are analyzed

Analyzed games have a mark in the list and a filter. **Analyze games** says how
many there are and what Start would take. **Not analyzed yet** never repeats a
game, whatever the depth. **Analyzed, but less deep** is for going back to games
at a higher depth. Several games are analyzed at once, each with its own engine:
half the processor, at most four, or two on phones. **At once** changes that. If
the device has no room for another engine, those that run do all the work.

Every button, menu and field takes its height from `--control` in
`src/ui/style.css`. Don't give a feature its own button size.

**Practice surprises**, in Openings → Repertoire, asks for an answer to replies
you have none for: first those your opponents played, then those in the opening
book. Stockfish checks the answer and you can save it. This leaves recall scores
alone. During recall you can also write down your plan for the move.

## Today’s training

Open **Train** and pick 5, 15 or 30 minutes, or 5, 10 or 20 positions. The
choice is remembered for this browser and profile. Time counts while an
exercise is open, at most three minutes for each, and is kept in this browser
only. The plan estimates what fits from your recent answers. It never
interrupts a position: the session ends after the one where the time runs out.

After a break, when at least 15 reviews wait and more than fit, the plan says
how many wait, takes the openings your games reach and your costliest mistakes
first, and holds new positions back until you have caught up. An opening move
recalled after a long gap also comes back later than one recalled on time.

Progress is calculated from recorded puzzle attempts,
opening recall and rated saved reviews across the whole profile. Each board
counts once per local day, even with multiple routes or attempts. Game filters
still apply to the saved review list below the plan.

**Opening recall** asks for saved positions: reviews that are due first, then
new ones, and within each the boards your games reach most. **Opening repair**
covers what is not saved yet. When the first costly move of two or more
analyzed standard games came on the same board, and the repertoire has no
answer there, that board joins the plan. It shows the moves that led to it, not
what was played. **Save this move** then adds it to the repertoire, with the way
to it, without leaving the exercise.
After an answer, opening recall adds what the move does on the board, such as
what it attacks, covers or opens (`src/core/ideas.js`), and shows your plan.
Repairs are kept as puzzle attempts, so they return on the puzzle schedule and
are part of both backup formats.

**Start** mixes due and new work. Use the board or type a move, then compare
the lines or move on. Opening decisions accept every saved choice. Rate a
saved review to finish it. The plan updates when you return to Train.

When possible, the plan sets aside another example of a practiced tactical
theme for at least 24 hours after the first scored attempt. A **Delayed test**
hides the theme, previous move and solution until the first guess or reveal.
Positions in saved reviews or the repertoire, earlier attempts and puzzles
already opened since exposure tracking began are ineligible. The Puzzles tab
remains unrestricted. The app cannot detect prior study outside the site.

**How am I improving?** starts with your openings. For each position you
practiced, it compares games started before and after the first practice: how
often a saved move was played, and how often the move was costly. It uses
today's saved moves for both periods. "Better" and "Worse" need at least eight
decisions on each side and a difference unlikely to be chance, and do not prove
that practice was the reason. The same report is in Openings → Repertoire.

For tactics, it separates practice, delayed tests and later decisions
in analyzed standard games. The report picks one theme per position using
the engine move’s geometry. Puzzle theme overrides can change the practice
group. Click a theme’s game examples to inspect the evidence. Positions
already attempted before the game are excluded from the game score. A move
counts as good if it keeps a forced mate when present and loses at most 50
centipawns or less than 2.5 percentage points of estimated winning chances.
This includes sound alternatives. A higher ratio by itself does not establish
that training caused an improvement.

## Weekly coaching report

In **Train**, expand **Weekly coaching report**. Pick 7 or 30 local calendar
days, including today so far. The arrows move one period at a time. Each
report compares the selected dates with the immediately preceding dates of
the same length. The report includes the whole profile, regardless of game
filters. Use **Save report** for a local Markdown file with results, source
games and positions to replay. The file contains opponent names and game
links, so review it before sharing.

The activity chart counts distinct boards trained each day. Success rates
use the first decision per board within each category and period. Practice,
delayed tests and opening recall have separate denominators. Saved reviews
count as activity. The game analysis count covers dated standard games,
and only analyzed decisions contribute to tactical scores. **After practice**
is the subset of game decisions played after the first recorded puzzle
attempt for that theme. Previously practiced puzzle boards are excluded.
Expanding a skill shows both periods and opens supporting games at the
decision. Results use the latest available analysis and current puzzle labels.

The report compares rates once each period has five distinct examples.
A drop of 15 percentage points flags a skill to revisit. A score below 70%
suggests practice, especially if both periods were below that threshold.
At 70% or better, a rise of 15 points flags improvement. A stable score
of at least 85% suggests maintenance. These are coaching heuristics.

**Replay** picks up to three distinct misses, favoring different skills and
larger game losses. Replay uses current saved choices for openings. It leaves
the daily goal, first attempts and schedules unchanged. Opening a position
in replay or following a game example records exposure so it cannot be
selected later as an unseen delayed test.

## Time management and clock-pressure drills

In **Insights**, choose **Time** in the report shortcuts. The report follows the active
profile and game filters and separates Bullet, Blitz, Rapid and Other live
controls. Switching speeds keeps the other Insights sections open. Daily games are excluded because their clock tags record time spent
on a move rather than remaining clock. Coverage counts show how many live games
and decisions have usable clocks and Stockfish grades, along with excluded
daily games, missing tags and added-time jumps. Expand the coverage line for details.

Think time is calculated from `before − after + increment` using the game's
time control. A missing clock tag excludes that move and the next move by the
same side. Only moves with both usable clocks and Stockfish grades enter
centipawn-loss and error-rate averages. Tables compare remaining clock before
the move and think time against decision quality, and expandable lists surface
quick mistakes made with plenty of time, costly long thinks and low-clock
mistakes with explicit criteria and sample sizes. Observations do not claim
that speed or clock pressure caused a mistake.

Choose **Open** on any example to jump to the exact pre-move position, or
choose **Retry** / **Clock-pressure drill** to answer against a countdown
(defaulting to the time control or remaining clock, with an adjustable timer).
The played move and engine suggestions stay hidden until you answer, reveal
or run out of time. Afterward, the drill shows the played move, Stockfish's
alternative and continuation, and the lines to compare. Timed practice is kept
separate from first-try puzzle and opening recall scores, while recording
exposure so the board is not later picked as an unseen delayed test.

### Think time vs. move quality

Switch between **Time left** and **Think time** to compare the timing tables.
With graded moves, choose **Move chart** to plot each decision with usable
clocks and an engine grade. Read seconds horizontally and centipawn loss
vertically. Both axes use square-root spacing to show small differences
alongside outliers. A lower point means less loss. Red marks major errors.

Filter by phase, legal move count or major errors. The number of legal moves
describes the choice available before the move. It cannot tell you how hard
the decision was or whether thinking longer would have improved the result.
The chart uses stored analysis and starts no new engine searches.

Tap a point to preview the board from your side, see exact values and
**Open** or **Retry** the decision. Tap again to cycle overlapping moves.
Use the arrows below the plot to browse by think time. With an arrow button
focused, Left and Right step through the points and Home and End jump to the
shortest and longest thinks. Only previewed boards are marked as seen for
delayed tests. Browsing does not change first attempts or recall scores.

### Reviewing your clock history

Three expandable reports use the same filters and selected time class. You can
inspect your recorded times before running analysis. **Open** takes you to the
board before a decision. **Retry** appears when a saved engine line is available.

- **Where time trouble started** shows the first move that left you at or
  below the low-clock threshold (15 seconds in Bullet, 30 in Blitz, 60 in
  Rapid, 180 in Other live). Compare your three longest earlier thinks with
  the crossing move and the first recorded major error made on low time
  afterward. Total think time includes the increments you earned. Net cost
  is the starting clock minus your remaining time. A long think can be justified.
- **Your clock vs. your opponent’s** compares four situations before your
  move. The opponent's last completed move supplies their reading, or the
  starting clock if they have yet to move. Unusable clock pairs are excluded.
  Each graded decision counts toward CPL and major error rates. Each finished
  game counts once per situation for win rate and score (a draw earns half a
  point). Games can appear in multiple situations. Filtering by result or
  scramble hides those outcome columns. Select a situation to inspect examples.
- **Opening clock costs** ranks openings by the average percentage of starting
  time used, grouped by opening, color and exact time control. Choose your
  last included move from 1 to 30 (default 10). The marker shows 30% and
  the count shows how many games exceeded it. Negative costs mean your
  increments outpaced your thinking time. Expand a row to revisit the
  longest thinks in up to three games.

Time-trouble traces and opening costs require a standard starting position
and uninterrupted readings on your own moves through the point being
measured. A gap later in the game does not invalidate an earlier measurement.
The reports use cached game data and add no new profile or backup fields.

## Endgame conversion drills

In **Insights**, expand any reached class below the **Endgames** table to
inspect its source games, first qualifying position, player color and
evaluation source (saved Stockfish score or material-only estimate when
unanalyzed). Counts match the Endgames table, and a game can appear in more
than one class. For analyzed games entered at +2.00 or better, the list notes
the first player move that crossed below +2.00 and whether the advantage later
recovered.

Choose **Practice conversion** or **Defend other side** to launch a short set
of up to three distinct games (prioritizing missed conversions, including a
won example when available, and skipping duplicate boards and finished entry
positions with explicit counts). Inside the drill, choose the starting moment
(**Advantage slipped**, **Endgame entry**, or **Before transition** when
available), side (**Convert** or **Defend**), and Stockfish strength. If the
opponent moves first, Stockfish opens automatically. Repetition history and
halfmove counters from the original game are preserved.

The original result, played move and engine lines stay hidden until checkmate,
draw, or **Finish & explain** (**Show answer** before the first move). Afterward, the dialog distinguishes
a completed win or draw from a Stockfish estimate at a practice cutoff or an
unfinished stop, and lets you step through Stockfish's line, what happened in
the game, and your practice moves. On unanalyzed games Stockfish checks the
starting board by itself. **Analyze game** queues full-game analysis. Use **Save for review** to keep the position and practice attempt
under Train, or **Open game** to jump back to the exact ply. Seven-piece
classification uses piece count only and does not prove an exact tablebase
result. Endgame practice stays separate from first-try puzzle and opening
recall scores, while recording exposure consistently with other drills.

## Your mistakes in one game

Under the board of an analyzed game, **moments to learn from** lists your
mistakes, blunders, missed mates and missed wins in order, with what each one
changed: from better to even, for example. It says how many of your moves were
fine, and in a lost game marks where it turned. Tap a move for the board before
it. **Find the better moves** shows the positions one by one to try again.
These tries are not scored and leave the puzzle schedule alone.

## Where your losses start

Insights opens with this. Each analyzed loss counts once, in the phase where it
got away: after the last position where your winning chances were at least 40%,
at your most costly move on the way down to 25%. A single move gave it away if
it cost at least 15 points. Losses without such a move are listed as lost on the
clock or as ended while still in the game. Each group opens on its positions, to
practice without a score, to open in the game or to play on.

## Resigned too early, and slips of the finger

**Resigned too early?** counts the analyzed losses by resignation in which the
last position still had more than a 25% winning chance, and those at 40% or
more. **Play on** continues from there against Stockfish. Chances assume good
moves, and Lichess reports games that were left as resigned.

**Slips of the finger** lists blunders with the right piece that landed one
square from the best one. King and pawn moves are left out, because their
squares are always next to each other. Nobody else can tell a slip from a
misjudgment, so you decide, here or under the game. A slip leaves puzzles,
training and the habits above, and has its own group in Where your losses start.
Centipawn loss still counts it. Decisions are in both backup formats and can be
undone (`src/core/slips.js`).

## Openings for the ratings

The opening tables in **Insights** compare each score with what was to be
expected: the Elo share for both ratings, shifted by how you usually do with
that color in the games that match. "Clearly better" and "Clearly worse" need at
least ten rated games and a difference outside a 90% range. An opening is only
listed as strong or worth reviewing for its score when the ratings agree.

## Leads, comebacks and king safety

**Leads and comebacks** covers fully analyzed games in which either side was
ahead by two pawns or more for two positions in a row. It shows how those games
ended, in which phase leads slipped away or that they ended on the clock, and
your comebacks. **King safety** compares games by when and where you castled,
and shows how often pawn moves in front of your castled king, or moves with the
king still in the center after move ten, were costly. Games under ten moves are
left out of the castling results. **Open** shows an example on its board, and
**Practice** plays on from there against Stockfish.

## Pawn structures

In **Insights**, scroll to **Pawn structures** to see your results grouped
across eight named middlegame structures (Isolated Queen’s Pawn, Hanging
Pawns, Carlsbad Structure, French Pawn Chain, King’s Indian Chain, Maróczy
Bind, Open Sicilian and Caro-Kann / Slav Shell), including color-reversed
orientations. Structures are detected from indexed FEN pawn placement through
move 20 while both sides still have at least two non-pawn pieces, grouping
different openings that transpose into the same pawn skeleton.

Expand any structure to view the matching pattern criteria, which openings led
into it, role-by-role results with typical strategic plans, post-entry CPL on
analyzed games, and source games. Choose **Open** to jump to the exact move
where the structure formed, or **Practice** to open that board with **Play
From Here** ready against Stockfish.

## Schedule heatmap, fatigue and break rules

In **Trends**, **When you play** displays a joint 7×6 day-of-week by
four-hour heatmap in your local timezone with sample counts per cell. Switch
between **Score** and **CPL** (when analyzed games are available) and click
any populated cell to inspect its score, uncertainty margin, analyzed error
rate, and recent games. Shading applies only once a cell has at least three
games.

Under **Tilt and fatigue**, expand **Break-rule check & finer losing streaks**
to view 0, 1, 2, 3 and 4+ consecutive-loss buckets (with ± uncertainty margins
and analyzed CPL) and test a personal stop-after-N-losses rule against your
archive. Expand **Game-by-game session fatigue & quality** to see Games 1
through 7+ with analysis coverage and CPL, optionally isolated to a single
consistent time control. Daily games are excluded from sessions and local-hour
slots.

## On the home screen and offline

The site can be installed from the browser's menu or with **Install app** under
**☰**, where the browser offers it. After the first visit it also opens without a
connection, with the boards, the opening book and Stockfish. Only getting new
games needs one. Online, the page always comes from the network, so an update
shows on the next visit. `src/sw.js` keeps the copy and the build fills in its
list of files. On an iPhone or iPad the installed app has its own storage and
starts empty: save a full backup in Safari and restore it in the app.

A week after the first games, and a month after the last full backup, a notice
offers to save a copy. **Later** puts it off for two weeks.

## Keeping a profile

Open this site in the same browser profile on the same device to resume.
Use **Backup → Full backup** before clearing site data, moving to another
device or changing the site address. This downloads an unencrypted JSON file.
Keep a private copy outside the browser. Check that the file actually arrived
in Downloads. The date in the panel records a download request, and the panel
reminds you after 30 days. The storage estimate covers all profiles on this
site. You can request persistent storage in browsers that support it. Clearing
site data still removes your profiles.

1. Save any game notes and let imports and analysis finish. The full file
   includes all stored games regardless of filters, their PGNs, the linked
   Lichess name and all saved progress. Temporary lines, pending jobs, sync
   cursors and device preferences stay out of the file.
2. Open the app on the other device and create or select the matching profile.
   Open **Backup**, select your JSON file and choose **Import backup**.
   A full file works in an empty profile without a game sync. Importing again
   merges the same records. The app asks before merging different profile names.
3. Check the counts and reopen a saved game. **Progress only** keeps the older
   JSON format for use with the Python app. For those files and older backups,
   sync or import the original games before restoring their notes and analysis.

The full restore checks PGN checksums and game references. A checksum can
catch damaged data. Only open files from a source you trust. The app writes
games and progress in one transaction, then rebuilds position indexes locally.
If indexing stops, free storage and import the same file again. Existing games
keep their local moves, and analyses for a different revision are skipped.
Files are read in memory, with a 256 MiB JSON limit and a 64 MiB PGN import
limit. Each individual PGN is limited to 4,194,304 characters.

Repertoire choices, plans and recall history restore independently of the
games. Completed Stockfish rounds travel with their recall attempts. A newer
repertoire record takes precedence for the same position.
Puzzle sets and personal labels merge by latest edit. A saved position becomes
playable when a matching analyzed puzzle is available under the current filters.
Backups include delayed test results and the positions opened for puzzle
practice. Older backups have no record of unscored exposure.
Analyses require matching game revisions. Reviews from changed revisions
can be reattached explicitly at a matching board. There is no cloud sync.

## Commands

    npm ci --ignore-scripts
    npm run dev        # while working on it
    npm test
    npm run build      # writes dist/
    npm run preview    # serves dist/ with the headers from public/_headers

For optional end-to-end checks, build first. With Google Chrome installed,
run the following from `web/`. This uses a temporary browser profile, synthetic
games and the bundled Stockfish engine. Playwright is only needed for this check.

    npm install --no-save --ignore-scripts playwright-core
    node scripts/check-backup.mjs
    node scripts/check-puzzles.mjs
    node scripts/check-study.mjs
    node scripts/check-repertoire.mjs
    node scripts/check-openings.mjs
    node scripts/check-deviations.mjs
    node scripts/check-depth.mjs
    node scripts/check-positions.mjs
    node scripts/check-openings-mobile.mjs
    node scripts/check-health.mjs
    node scripts/check-games.mjs
    node scripts/check-phone.mjs
    node scripts/check-sessions.mjs
    node scripts/check-course.mjs
    node scripts/check-moments.mjs
    node scripts/check-sharing.mjs
    node scripts/check-clock.mjs
    node scripts/check-endgames.mjs
    node scripts/check-structures.mjs
    node scripts/check-habits.mjs
    node scripts/check-navigation.mjs

The backup check downloads a full file, rejects a damaged copy, restores
twice offline in a fresh browser profile, then reloads to verify notes and
tags. It accepts `--webkit` and `--live`. Dependabot is configured to check
the web project's npm dependencies weekly. Review changes and run the tests
before merging dependency updates.

The deviation check covers before and after dates, game flags, recall,
and saving from a game or Explore. Like `check-sharing.mjs` (links, analyzed
games, slips, resignations, reviews due, one board per exercise), it supports `--webkit` and `--live`.
The depth check covers exclusions, plan dates, example filters and opening
the exact decision on narrow screens. It supports `--webkit` and `--live`.
The mobile openings check covers the suggestion under the board, training
from it, folded lists and narrow screens, with the same options.
The health check covers the four numbers, their examples and a focused
session that continues against Stockfish, with the same options.
The positions check covers checkpoints, periods, lines, quiet slips and the
way in from Trends, with the same options.
The opening check exercises the weakness report, reply coverage, move
preferences and resume on a phone-sized screen. It supports `--webkit` and
`--live` and uses synthetic games in a temporary browser context.

The navigation check switches from Openings to Trends with a 100-game
filter and verifies that the report refreshes. For the WebKit version, run
`npx playwright-core install webkit` once, then
`node scripts/check-navigation.mjs --webkit`. The local test gives the
worker a distinct entry URL to catch accidental imports of its startup code
by the opening book. Add `--live` to check normal navigation on the public
site in a fresh browser profile. The puzzle and clock checks also accept
`--live` to exercise Explore on the deployed site. Run
`node scripts/check-puzzles.mjs --webkit` to check repeated Stockfish
starts, free play, reset and returning to the original drill in WebKit.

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
| `src/core/clock.js` | Time-management analysis and clock-pressure drills. |
| `src/core/clock-review.js` | Time-trouble traces, two-clock comparisons and opening clock costs. |
| `src/ui/clock-chart.js`, `clock-chart-data.js` | Move chart, filters, selection and pre-move board preview. |
| `src/core/endgames.js` | Endgame conversion packs, sparring setup and explanations. |
| `src/core/game-course.js` | Leads, comebacks, castling and costly moves around the king. |
| `src/core/adjusted.js` | Opening scores against what the ratings predict. |
| `src/core/moments.js`, `turning.js` | The moments that mattered in a game, and where losses start. |
| `src/core/slips.js`, `look-back.js`, `links.js` | Possible mis-taps, mistakes that are a habit, and links to games. |
| `src/ui/explore.js`, `due.js` | Comparing and exploring on the exercise's own board, and the number of reviews due. |
| `src/core/reminder.js` | When a backup is due. |
| `src/sw.js`, `src/ui/install.js` | The copy for use without a connection, and installing the site. |
| `src/core/structures.js` | Named pawn-structure classification and cross-opening matrix. |
| `src/core/puzzle-history.js` | Answers to puzzles, and when each comes back. |
| `src/core/openings.js` | The opening tree, traps and opening weaknesses, by Zobrist hash. |
| `src/core/opening-depth.js` | Where preparation ends or is left, the first long think and the first costly move. |
| `src/core/opening-next.js` | The suggested next step under the Openings board. |
| `src/core/repertoire-health.js` | Coverage, recall, depth and execution of the saved repertoire, and the weakest positions. |
| `src/core/opening-positions.js` | Positions after moves 5, 10 and 15, by line and period, and where they slipped. |
| `src/core/practice.js`, `practice-session.js` | Play From Here: Stockfish as an opponent, and the practice game. |
| `src/core/trends.js` | Sessions, tilt, time of day and opponents. |
| `src/core/habits.js` | Joint schedule heatmap, per-control fatigue curve and break-rule check. |
| `src/core/engine.js`, `jobs.js` | Stockfish over UCI, and its queue. |
| `src/config.js` | The link to the source code. |
| `test/reference.json`, `coaching.json` | Results of the Python version, which the tests compare with. Made by the scripts in `scripts/` from made-up and public games. |

Stockfish is always the lite single-threaded build for now. The headers already make
the page cross-origin isolated on Cloudflare, which the multi-threaded build needs;
`engine.js` says what to change to add it.
Preview uses the same immutable cache policy for hashed assets and the
versioned engine as the public site. WebKit can block a revalidated worker
on its second start under the cross-origin embedder policy.

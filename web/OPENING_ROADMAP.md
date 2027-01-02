# Opening analysis and repertoire roadmap

Two questions should be easy to answer from any board.

- What do I want to play against each reply?
- Where does my play first go wrong, and what can I do about it?

## 1. Opening weaknesses

Available now — recurring first mistakes, median move, separate move-five
score comparisons and direct links to examples and the builder. Dated
deviations have a dedicated recall queue. Clock, repeated recall failure
and richer statistical comparisons remain planned.

Retire the rule that three different answers imply a weakness. Several sound
plans can be an intentional choice. Keep these signals separate.

- **Recurring early mistake** — find the first costly decision by the player
  in each analyzed opening. Group by position across move orders. Show the
  move number, frequency, loss, sample and an example before the mistake.
  A repeated single move qualifies. Don't blame every position on the way.
- **Low score** — compare against other games of the same color and speed.
  Show both sample sizes. A low score can come from later play. Suppress
  comparisons under result filters. Refine with opponent strength, confidence
  intervals and recent form as samples grow.
- **Preparation** — distinguish a frequent unanswered reply, a forgotten plan,
  and a first mistake just beyond preparation. No plan is a coverage question.
  Several sound choices need no warning.
- **Clock and recall** — flag repeated long thinks or failed recall separately
  from evaluation drops. Prioritize by exposure, severity, earliness, recency
  and confidence. Offer review, preparation and practice at the exact board.

## 2. Guided builder

Available now — both colors, weighted coverage, common and engine replies,
style suggestions, main and alternate moves, horizontal and deeper navigation,
and resume from the most recently updated saved decision.

Make **Build repertoire** visible in Openings. Keep the board playable, with
Back, Reset and Explore available. For White, pick a first move such as 1.e4.
For Black, start with White's first moves. Show the opponent's replies ordered
by personal frequency and supplement them with strong Stockfish candidates,
including replies never faced. Keep book variation counts, game frequencies
and engine evidence distinct. Show coverage weighted by recorded replies.

For each position, choose a main move and up to two preferred alternatives.
Offer an engine pick, style matches and personal experience, with reasons and
sample sizes. Allow any legal move. Save immediately, preserve notes, existing
choices and recall history, and accept all saved moves in practice. Use the same
position key across transpositions. Offer **Next reply** to work across the
opening, **Continue** to go deeper, and a way to resume later.

Later, allow explicit style goals, practical or surprise options and a preview
of the plans and typical positions after each candidate. Don't infer style
from a handful of games or claim a short search proves a move best.

## 3. Save from any board

Available now — save one choice or the visible line from Games and Explore,
including Explore from Review and Puzzles. Preview the side and moves before
saving. The game viewer marks prepared moves and deviations using the plan
in effect when play started. The game list links to the first deviation.
Drill flagged positions individually or as a set using today's choices.

Depth and execution marks the end of preparation separately from departures.
Next, preview existing choices alongside new additions and link Insights to the decision.

## 4. Depth and execution

Available now — typical move, sample and exclusions for four separate events:
preparation running out, leaving a known plan, the first long think and the
first costly move. Filter examples by move range, open any event on its exact
board, and compare with the plan at game time or today's.

Positions after moves 5, 10 and 15 show the playable share and typical
evaluation by opening, variation and period, with examples of where the
position slipped, including quiet slips without a costly move. Trends links
there. Later, adjust for opponent strength and analysis depth.

Show typical move numbers for first departure, first slowdown and first
significant mistake separately. Include games without an event in the
denominator and distinguish incomplete analysis. Track evaluation and the
share of playable positions at moves 5, 10 and 15 by line and over time.
Offer game examples, including quiet mistakes. Link these to Trends.

## 5. Repertoire health and practice

Keep coverage, recall, engine quality, depth, execution beyond preparation
and adjusted results visible separately. Let the player switch between
Explore, Build, Train and Analyze with the same position. On phones put the
board and next action first and collapse detailed evidence.

Available now — coverage, recall, depth and execution side by side with the
positions behind each, a focused session on the weakest of them that plays on
where games went wrong, and a warning for saved moves that are usually costly.
Frequent missing replies are suggested under the board. On phones that
suggestion comes first and long lists are folded. Surprise
drills ask for an answer to replies that have none saved, recall explains what
a move does and keeps your plan, and a report compares games before and after
practice. Insights compares opening scores with what the ratings predict. The
move tables in Openings do not yet.

Build on existing recall scheduling, opponent sampling and practice beyond
the saved line. Add drills for surprises, repairing weaknesses and explaining
plans. Feed selected decisions into Daily, Review and Puzzles without counting
free exploration as a graded attempt. Recheck in later games to show progress.

Today's training in the Train tab now takes part too. It asks for saved
positions in order of how often games reach them, and brings back boards where
the first costly move recurred and no answer is saved.

## Longer term

Support comparing and migrating repertoires, finding shared positions and
estimating memory burden, middlegame structure fit, engine rechecks and a
searchable personal opening encyclopedia. Test understanding separately from
memorization. Keep data local and portable.

Opponent-specific preparation comes last. It only helps people who meet the
same opponents often, in tournaments or rated games against friends.

See the [web guide](README.md) for the features available today.

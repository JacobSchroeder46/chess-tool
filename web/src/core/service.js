// The operations the page can ask for. Each corresponds to an endpoint of ui_app.py.

import { Archive } from "./archive.js";
import { exportUserData, importUserData, profileSummary } from "./backup.js";
import { backupDownload, checkFile, readBackupFile } from "./portable.js";
import { answerClockDrill, beginClockDrill, timeManagement } from "./clock.js";
import { clockReview } from "./clock-review.js";
import { checkGuess, insights, puzzlePage, puzzles, puzzleSelection } from "./coaching.js";
import { beginEndgameDrill, endgameReport, reviewEndgameDrill } from "./endgames.js";
import { habitsReport } from "./habits.js";
import { structureReport } from "./structures.js";
import { courseReport } from "./game-course.js";
import { adjustedOpenings } from "./adjusted.js";
import { checkUsername, importLichessGame, importPgn, syncChesscom, syncLichess } from "./imports.js";
import { findLinked } from "./links.js";
import { latestGame, lookBack } from "./look-back.js";
import { slipMarks } from "./slips.js";
import { AnalysisQueue, canAnalyze, DEFAULT_DEPTH, Imports, SECONDS_PER_POSITION } from "./jobs.js";
import { legalMoves } from "./legal.js";
import { LiveAnalysis } from "./live.js";
import { expandLine, reviewInbox, storeStudy, studyList } from "./studies.js";
import { openingReport, openingTree } from "./openings.js";
import { depthRoutes, openingDepth } from "./opening-depth.js";
import { openingPositions } from "./opening-positions.js";
import { repertoireHealth } from "./repertoire-health.js";
import { editRepertoire, gamePlans, laterDecisions, planMatcher, repertoireList, repertoireReport } from "./repertoire.js";
import { Practice } from "./practice.js";
import { trends } from "./trends.js";
import { editTraining, markSeen, markSlip, trainingData } from "./training.js";
import { dailyPlan, reviewsDue, skillReport } from "./daily.js";
import { surprises } from "./surprises.js";
import { practiceProgress } from "./practice-progress.js";
import { weeklyReport } from "./weekly.js";
import { puzzleHint, puzzleLesson } from "./lesson.js";

const MAX_BATCH = 500;

function checkNumber(value, min, max, name) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new Error(`${name} should be a whole number from ${min} to ${max}`);
  return number;
}
const checkDepth = (depth) => checkNumber(depth, 6, 30, "The depth");

/**
 * db: from openDatabase. createEngine: makes a Stockfish worker. exclusively and
 * onChange: see Imports and Archive. engines: how many games are analyzed at once. network: fetch and sleep, replaced in tests.
 */
export function createService({ db, createEngine, exclusively, onChange, network = {}, engines = 1 }) {
  const archive = new Archive(db, onChange);
  const imports = new Imports(archive, exclusively);
  const analyses = new AnalysisQueue(archive, createEngine, engines);
  const practice = new Practice(createEngine, analyses);
  const live = new LiveAnalysis(createEngine);
  // Independent from a drill's own opponent, grading and the game viewer.
  const exploration = new LiveAnalysis(createEngine);
  const advisor = new LiveAnalysis(createEngine);
  const coach = new LiveAnalysis(createEngine);
  let lessonRequest = 0;
  let endgameReviewRequest = 0;
  let exercise, dailyRequest = 0;
  let request = 0;

  const analysisStatus = async (profile, id) => {
    // Look at the job first: once it says "done", the result is in the database.
    const job = analyses.status(profile, id);
    const copy = job && { ...job, paused: analyses.paused };
    return { job: copy, analysis: await archive.getAnalysis(id) };
  };
  const batchStatus = (profile) => ({ batch: analyses.batchStatus(profile), default_depth: DEFAULT_DEPTH });

  return {
    archive, imports, analyses,
    methods: {
      profiles: () => archive.listProfiles(),
      createProfile: (username) => archive.createProfile(username),

      syncChesscom: async (profile) => {
        const { username } = await archive.get("profiles", profile);
        return imports.start(profile, "Chess.com", (log) => syncChesscom(archive, profile, username, { ...network, log }));
      },
      syncLichess: (profile, player) => {
        const name = checkUsername(player);
        return imports.start(profile, "Lichess", async (log) => {
          const result = await syncLichess(archive, profile, name, { ...network, log });
          await archive.rememberLichessName(profile, name); // only once it has worked
          return result;
        });
      },
      importPgn: (profile, player, file) => {
        const name = checkUsername(player);
        checkFile(file, "PGN");
        return imports.start(profile, "PGN file",
          async (log) => importPgn(archive, profile, name, await file.text(), { log }));
      },
      /** The id of a linked game that is here already, or null. link: from readLink. */
      findGame: async (profile, link) => findLinked(await archive.games(profile), link)?.id ?? null,
      // Chess.com has no way to ask for one game: there, the page syncs instead.
      importLink: async (profile, { id }) => {
        const { username, lichess_username } = await archive.get("profiles", profile);
        const names = [...new Map([lichess_username, username].filter(Boolean).map((name) => [name.toLowerCase(), name])).values()];
        return imports.start(profile, "Lichess", (log) => importLichessGame(archive, profile, names, id, { ...network, log }));
      },
      syncStatus: (profile) => imports.status(profile),
      // Only sites that have worked before: a profile's name can belong to someone else on another one.
      syncSources: async (profile) => ({
        chesscom: (await archive.getMonths(profile)).length > 0,
        lichess: (await archive.get("profiles", profile)).lichess_username,
      }),

      exportUserData: (profile) => exportUserData(archive, profile),
      backupFile: async (profile, full) => backupDownload(await exportUserData(archive, profile, full)),
      restoreFile: async (profile, file, approvedName) => {
        const data = await readBackupFile(file);
        if (data.username && data.username.toLowerCase() !== profile && approvedName !== data.username) {
          return { confirmProfile: data.username };
        }
        if (imports.active) throw new Error("Wait for the current game import to finish before restoring.");
        let result;
        const ran = await exclusively(async () => {
          archive.forget(profile);
          result = await importUserData(archive, profile, data);
        });
        if (ran === false) throw new Error("Another tab is importing games. Wait until it finishes.");
        return result;
      },
      profileSummary: (profile) => profileSummary(archive, profile),
      openingBook: async (fen, query) => (await import("./book.js")).openingBook(fen, query),
      openingDecision: async (...args) => (await import("./advisor.js")).openingDecision(archive, ...args),
      cancelSuggestions: () => { request++; advisor.stop(); },
      suggestions: async (profile, color, fen) => {
        const mine = ++request;
        advisor.stop();
        try {
          return await (await import("./advisor.js")).suggest(archive, profile, color, fen, advisor, () => request !== mine);
        } finally { if (mine === request) advisor.stop(); }
      },
      importUserData: (profile, data) => importUserData(archive, profile, data),

      facets: (profile) => archive.facets(profile),
      games: (profile, params, limit, offset) => archive.search(profile, params, limit, offset),
      gamePlans: (profile, ids) => gamePlans(archive, profile, ids),
      gamesPgn: (profile, params) => archive.exportPgn(profile, params),
      game: (profile, id) => archive.getGame(profile, id),
      studyGame: async (profile, id) => {
        const [game, studies, marks] = await Promise.all([archive.getGame(profile, id), studyList(archive, profile, id), slipMarks(archive, profile)]);
        const rows = await repertoireList(archive, profile, game.color);
        const decisions = [...planMatcher(rows)(game, game.index)];
        return { ...game, decisions, slips: [...marks], studies: studies.filter((s) => s.revision === game.revision) };
      },
      reviewInbox: (profile, filters) => reviewInbox(archive, profile, filters),
      saveStudy: (profile, id, study) => storeStudy(archive, profile, id, study),
      deleteStudy: (profile, id, study) => storeStudy(archive, profile, id, study, true),
      liveEvaluation: (request, progress) => live.evaluate(request, progress),
      stopLive: () => live.stop(),
      exploreEvaluation: (request, progress) => exploration.evaluate(request, progress),
      stopExploring: () => exploration.stop(),
      saveAnnotations: (profile, id, note, tags) => archive.saveAnnotations(profile, id, note, tags),
      legalMoves,

      savedFilters: (profile) => archive.listSavedFilters(profile),
      saveFilter: (profile, name, params) => archive.saveFilter(profile, name, params),
      deleteFilter: (profile, name) => archive.deleteFilter(profile, name),

      insights: (profile, params) => insights(archive, profile, params),
      endgameReport: (profile, params) => endgameReport(archive, profile, params),
      structureReport: (profile, params) => structureReport(archive, profile, params),
      courseReport: (profile, params) => courseReport(archive, profile, params),
      adjustedOpenings: (profile, params) => adjustedOpenings(archive, profile, params),
      beginEndgameDrill: (profile, target) => beginEndgameDrill(archive, profile, target, practice),
      reviewEndgameDrill: async (profile, payload) => {
        const mine = ++endgameReviewRequest;
        coach.stop();
        try {
          return await reviewEndgameDrill(archive, profile, payload, coach, () => endgameReviewRequest !== mine);
        } finally { if (mine === endgameReviewRequest) coach.stop(); }
      },
      cancelEndgameReview: () => { endgameReviewRequest++; coach.stop(); },
      timeManagement: (profile, params) => timeManagement(archive, profile, params),
      clockReview: (profile, params, control, report, through) => clockReview(archive, profile, params, control, report, through),
      beginClockDrill: (profile, target) => beginClockDrill(archive, profile, target),
      answerClockDrill: (profile, answer) => answerClockDrill(archive, profile, answer, createEngine, SECONDS_PER_POSITION),
      openingTree: (profile, params, color, fen) => openingTree(archive, profile, params, color, fen),
      repertoire: (profile, color) => repertoireList(archive, profile, color),
      repertoireReport: (profile, color, params, retrospective) => repertoireReport(archive, profile, color, params, retrospective),
      repertoireHealth: (profile, params, color) => repertoireHealth(archive, profile, params, color),
      laterDecisions: (profile, color, params) => laterDecisions(archive, profile, color, params),
      surprises: async (profile, params, color) => surprises(archive, profile, params, color, (await import("./book.js")).openingBook),
      practiceProgress: async (profile, params, color) =>
        practiceProgress(archive, profile, params, color, (await import("./book.js")).openingNames()),
      editRepertoire: (profile, action) => editRepertoire(archive, profile, action),
      openingReport: (profile, params, color) => openingReport(archive, profile, params, color),
      openingDepth: (profile, params, color, options) => openingDepth(archive, profile, params, color, options),
      openingPositions: async (profile, params, color, options) =>
        openingPositions(archive, profile, params, color, (await import("./book.js")).openingNames(), options),
      depthRoutes: (profile, items) => depthRoutes(archive, profile, items),
      trends: (profile, params, gapMinutes) => trends(archive, profile, params, gapMinutes),
      habitsReport: (profile, params, gapMinutes) => habitsReport(archive, profile, params, gapMinutes),
      puzzles: (profile, params, status, limit) => puzzles(archive, profile, params, status, limit),
      puzzleSelection: (profile, params, status, theme, options) => puzzleSelection(archive, profile, params, status, theme, options),
      editTraining: (profile, change) => editTraining(archive, profile, change),
      markSeen: (profile, key) => markSeen(archive, profile, key),
      markSlip: (profile, key, slip) => markSlip(archive, profile, key, slip),
      lookBack: (profile, id) => lookBack(archive, profile, id),
      latestGame: (profile) => latestGame(archive, profile),
      reviewsDue: (profile) => reviewsDue(archive, profile),
      skillReport: (profile) => skillReport(archive, profile),
      weeklyReport: (profile, days, offset) => weeklyReport(archive, profile, days, offset),
      dailyPlan: async (profile, goal) => {
        const { next, ...summary } = await dailyPlan(archive, profile, goal);
        return { ...summary, next: next?.type ?? null };
      },
      beginDaily: async (profile, goal, replay = null) => {
        const id = ++dailyRequest;
        exercise = null;
        let next;
        if (replay) {
          if (replay.source === "recall") {
            const row = await archive.get("repertoire", [profile, replay.key]);
            if (!row || row.updated !== replay.updated) throw new Error("Refresh your coaching report. This opening changed.");
            next = { type: "opening", key: row.key, updated: row.updated };
          } else {
            const { pgn_sha256 } = await archive.gameRecord(profile, replay.gameId);
            if (pgn_sha256 !== replay.revision) throw new Error("Refresh your coaching report. This game changed.");
            next = { type: "retry", key: replay.key, gameId: replay.gameId, ply: replay.ply + 1 };
          }
        } else ({ next } = await dailyPlan(archive, profile, goal));
        if (!next || id !== dailyRequest) return null;
        if (next.study) return { type: next.type, study: next.study };
        let fen = next.key, chess960 = false;
        if (next.type !== "opening") {
          const [page] = await puzzlePage(archive, profile, [{ game_id: next.gameId, ply: next.ply, position: next.key }]);
          fen = page.fens.at(-1);
          chess960 = page.chess960;
          const fresh = await markSeen(archive, profile, next.key);
          if (next.test && !fresh) throw new Error("This puzzle was just opened. Refresh your plan.");
        }
        if (id !== dailyRequest) return null;
        exercise = { id, profile, next, unscored: Boolean(replay) };
        // How the board came about. Never what was played there, which would give the answer away.
        const about = next.path === undefined ? {} : { line: expandLine(next.root, next.path, false).map(({ san, color, number }) => ({ san, color, number })),
          ...(next.type === "repair" ? { games: next.games, reached: next.reached } : {}) };
        return { type: next.type, id, fen, chess960, ...about };
      },
      answerDaily: async (profile, id, guess, timeTaken, assisted = false) => {
        const item = exercise;
        if (!item || item.profile !== profile || item.id !== id || item.busy) throw new Error("Reopen today’s plan.");
        item.busy = true;
        if (assisted) item.unscored = true;
        const { next } = item;
        try {
          if (next.type === "opening") {
            const row = await archive.get("repertoire", [profile, next.key]);
            if (item.unscored) {
              if (!row || row.updated !== next.updated) throw new Error("Refresh your coaching report. This opening changed.");
              return { correct: row.choices.some((c) => c.uci === guess), choices: row.choices };
            }
            const { result } = await editRepertoire(archive, profile, { ...next, kind: "answer", uci: guess });
            return { correct: result.hit, choices: row.choices };
          }
          const { gameId, ply, key: position, previous, test } = next;
          const result = await checkGuess(archive, profile,
            { gameId, ply, guess, expectedPosition: position, timeTaken: item.unscored ? null : timeTaken,
              daily: { previous, test } }, createEngine, SECONDS_PER_POSITION);
          const opening = next.type === "repair" ? { root: next.root, path: expandLine(next.root, next.path, false) } : null;
          return { ...result, test, opening, lesson: { gameId, ply, position, guess } };
        } catch (error) {
          item.busy = false;
          throw error;
        }
      },
      puzzleLabels: async (profile, position) => {
        const { sets, labels } = await trainingData(archive, profile);
        return { label: labels.get(position), sets: sets.map(({ id, name, positions }) =>
          ({ id, name, included: positions.includes(position) })) };
      },
      puzzlePage: (profile, entries) => puzzlePage(archive, profile, entries),
      checkPuzzle: (profile, answer) => checkGuess(archive, profile, answer, createEngine, SECONDS_PER_POSITION),
      puzzleHint: (profile, puzzle) => puzzleHint(archive, profile, puzzle),
      puzzleLesson: async (profile, puzzle, fresh = false) => {
        const mine = ++lessonRequest;
        coach.stop();
        try {
          return await puzzleLesson(archive, profile, puzzle, fresh ? coach : null, () => lessonRequest !== mine);
        } finally { if (mine === lessonRequest) coach.stop(); }
      },
      cancelLesson: () => { lessonRequest++; coach.stop(); },

      practiceStart: (request) => practice.start(request),
      practiceMove: (request) => practice.reply(request),
      practiceHint: (request) => practice.hint(request),
      practiceStop: () => practice.stop(),

      analysisStatus,
      /** How many matching games are analyzed, how many of the others can be, and how many less deep than this. */
      analysisCoverage: async (profile, params, depth = 0) => {
        const [games, depths] = await Promise.all([archive.find(profile, params), archive.analyzedDepths(profile)]);
        const missing = games.filter((game) => !depths.has(game.id));
        return { games: games.length, analyzed: games.length - missing.length, waiting: missing.filter(canAnalyze).length,
          shallower: games.filter((game) => depths.get(game.id) < depth && canAnalyze(game)).length, max: MAX_BATCH };
      },
      /** Queue a game, unless it has an analysis of at least this depth. */
      analyze: async (profile, id, depth) => {
        depth = checkDepth(depth);
        const status = await analysisStatus(profile, id);
        if (status.analysis?.depth >= depth) return { ...status, job: null };
        return { ...status, job: analyses.add(profile, id, depth) };
      },
      batchStatus,
      /** The deepest analysis of each of these games or null, for the marks in the list. */
      analyzedGames: async (profile, ids) => {
        const depths = await archive.analyzedDepths(profile);
        return ids.map((id) => depths.get(id) ?? null);
      },
      /** Games analyzed at once: a number, or null for what suits this device. */
      setEngines: (wanted) => {
        analyses.engines = Math.max(1, Math.min(wanted || engines, 8));
        analyses.start();
      },
      /** which: see AnalysisQueue.addBatch. */
      analyzeBatch: async (profile, params, maxGames, depth, which = "all") => {
        if (!["new", "deeper", "all"].includes(which)) throw new Error("Choose which games to analyze.");
        maxGames = checkNumber(maxGames, 1, MAX_BATCH, "The number of games");
        depth = checkDepth(depth);
        await analyses.addBatch(profile, await archive.find(profile, params), depth, maxGames, which);
        return batchStatus(profile);
      },
      cancelAnalysis: (profile) => {
        analyses.cancel(profile);
        return batchStatus(profile);
      },
    },
  };
}

// Named pawn-structure classification, cross-opening win-rate matrix and
// role-based positional summaries (M6 · #17 & W10.02).
//
// Structures are detected purely from middlegame pawn placement (both standard
// and color-reversed orientations) using the indexed FENs in positions.

import { judgesByScore, orderBy, results } from "./coaching.js";
import { cleanFilters, opponentOf } from "./filters.js";
import { tenth } from "./quality.js";

const MAX_SCAN_PLY = 40; // through move 20
const CPL_WINDOW_PLIES = 20; // evaluate the next ~10 player moves in this structure
const MAX_EXAMPLES = 6;
const MIN_ROLE_SAMPLE = 3;

export const STRUCTURE_DEFS = [
  {
    id: "iqp",
    label: "Isolated Queen’s Pawn",
    criteria: "Pawn on d4 (or d5) with no friendly c/e pawns and no opposing d-pawn.",
    roles: {
      with: {
        label: "With IQP",
        plan: "Use active piece play, e5/d5 breaks and kingside pressure before trading into an ending.",
      },
      against: {
        label: "Against IQP",
        plan: "Blockade the square in front of the isolated pawn, trade minor pieces and target the pawn later.",
      },
    },
    match(l) {
      if (l.white.has("d4") && !l.whiteFiles[2] && !l.whiteFiles[4] && !l.blackFiles[3]) {
        return { white: "with", black: "against" };
      }
      if (l.black.has("d5") && !l.blackFiles[2] && !l.blackFiles[4] && !l.whiteFiles[3]) {
        return { black: "with", white: "against" };
      }
      return null;
    },
  },
  {
    id: "hanging",
    label: "Hanging Pawns",
    criteria: "Pawns on c4+d4 (or c5+d5) with no friendly b/e pawns and no opposing c/d pawns.",
    roles: {
      with: {
        label: "With hanging pawns",
        plan: "Keep pieces active and prepare a timely d5 or c5 break before the pair becomes fixed.",
      },
      against: {
        label: "Against hanging pawns",
        plan: "Provoke one pawn forward to create weak squares, then blockade and pressure the pair.",
      },
    },
    match(l) {
      if (l.white.has("c4") && l.white.has("d4") && !l.whiteFiles[1] && !l.whiteFiles[4] && !l.blackFiles[2] && !l.blackFiles[3]) {
        return { white: "with", black: "against" };
      }
      if (l.black.has("c5") && l.black.has("d5") && !l.blackFiles[1] && !l.blackFiles[4] && !l.whiteFiles[2] && !l.whiteFiles[3]) {
        return { black: "with", white: "against" };
      }
      return null;
    },
  },
  {
    id: "carlsbad",
    label: "Carlsbad Structure",
    criteria: "d4+e3 (no c-pawn) vs c6+d5 (no e-pawn), or color-reversed.",
    roles: {
      minority: {
        label: "Minority-attack side",
        plan: "Consider the b4–b5 minority attack to weaken the c-file, or prepare an e3–e4 central push.",
      },
      kingside: {
        label: "Kingside-play side",
        plan: "Use the e4/e5 outpost, defend the c-pawn solidly, and look for kingside play or a c5/c4 break.",
      },
    },
    match(l) {
      if (l.white.has("d4") && l.white.has("e3") && !l.whiteFiles[2] && l.black.has("c6") && l.black.has("d5") && !l.blackFiles[4]) {
        return { white: "minority", black: "kingside" };
      }
      if (l.black.has("d5") && l.black.has("e6") && !l.blackFiles[2] && l.white.has("c3") && l.white.has("d4") && !l.whiteFiles[4]) {
        return { black: "minority", white: "kingside" };
      }
      return null;
    },
  },
  {
    id: "french_chain",
    label: "French Pawn Chain",
    criteria: "Locked central chain d4+e5 vs d5+e6, or color-reversed.",
    roles: {
      space: {
        label: "Space side (e5/e4)",
        plan: "Support the d4/d5 base, use kingside space, and watch for the opponent’s c- and f-file breaks.",
      },
      undermine: {
        label: "Undermining side",
        plan: "Challenge the pawn chain at its base with c5/c4 or f6/f3 and activate your hemmed-in bishop.",
      },
    },
    match(l) {
      if (l.white.has("d4") && l.white.has("e5") && l.black.has("d5") && l.black.has("e6")) {
        return { white: "space", black: "undermine" };
      }
      if (l.black.has("d5") && l.black.has("e4") && l.white.has("d4") && l.white.has("e3")) {
        return { black: "space", white: "undermine" };
      }
      return null;
    },
  },
  {
    id: "kid_chain",
    label: "King’s Indian Chain",
    criteria: "Locked chain c4+d5+e4 vs d6+e5, or color-reversed.",
    roles: {
      queenside: {
        label: "Queenside-space side",
        plan: "Expand on the queenside with c4–c5 and b4 before the opponent’s kingside attack develops.",
      },
      kingside: {
        label: "Kingside-break side",
        plan: "Prepare the f7–f5 (or f2–f4) break while slowing down the opponent’s queenside expansion.",
      },
    },
    match(l) {
      if (l.white.has("c4") && l.white.has("d5") && l.white.has("e4") && l.black.has("d6") && l.black.has("e5")) {
        return { white: "queenside", black: "kingside" };
      }
      if (l.black.has("c5") && l.black.has("d4") && l.black.has("e5") && l.white.has("d3") && l.white.has("e4")) {
        return { black: "queenside", white: "kingside" };
      }
      return null;
    },
  },
  {
    id: "maroczy",
    label: "Maróczy Bind",
    criteria: "c4+e4 (no d-pawn) clamping d5 against d6 (no c-pawn), or color-reversed.",
    roles: {
      bind: {
        label: "Bind side",
        plan: "Keep control of d5/d4, avoid trades that relieve the opponent’s space deficit, and press patiently.",
      },
      counter: {
        label: "Counterplay side",
        plan: "Prepare a freeing pawn break (b5, d5 or f5) and trade a pair of minor pieces.",
      },
    },
    match(l) {
      if (l.white.has("c4") && l.white.has("e4") && !l.whiteFiles[3] && l.black.has("d6") && !l.blackFiles[2]) {
        return { white: "bind", black: "counter" };
      }
      if (l.black.has("c5") && l.black.has("e5") && !l.blackFiles[3] && l.white.has("d3") && !l.whiteFiles[2]) {
        return { black: "bind", white: "counter" };
      }
      return null;
    },
  },
  {
    id: "sicilian_open",
    label: "Open Sicilian",
    criteria: "e4 (no c4, no d-pawn) vs d6 (no c-pawn), or color-reversed.",
    roles: {
      open_d: {
        label: "Open-d side",
        plan: "Use rapid development, central outposts and kingside initiative before queenside counterplay lands.",
      },
      half_open_c: {
        label: "Half-open c-file side",
        plan: "Use the c-file, protect the d6/d3 pawn, and time the central d5/d4 or queenside b5/b4 break.",
      },
    },
    match(l) {
      if (l.white.has("e4") && !l.white.has("c4") && !l.whiteFiles[3] && l.black.has("d6") && !l.blackFiles[2]) {
        return { white: "open_d", black: "half_open_c" };
      }
      if (l.black.has("e5") && !l.black.has("c5") && !l.blackFiles[3] && l.white.has("d3") && !l.whiteFiles[2]) {
        return { black: "open_d", white: "half_open_c" };
      }
      return null;
    },
  },
  {
    id: "caro_slav",
    label: "Caro-Kann / Slav Shell",
    criteria: "c6+e6 (no d-pawn) facing a single central d4 or e4 pawn, or color-reversed.",
    roles: {
      shell: {
        label: "Solid-shell side",
        plan: "Develop pieces actively outside the pawn chain and time the freeing c5 or e5 break.",
      },
      central: {
        label: "Central-pawn side",
        plan: "Use the extra central space and active minor pieces while restricting the opponent’s freeing break.",
      },
    },
    match(l) {
      if (l.black.has("c6") && l.black.has("e6") && !l.blackFiles[3]
          && ((l.white.has("e4") && !l.whiteFiles[3]) || (l.white.has("d4") && !l.whiteFiles[4]))) {
        return { black: "shell", white: "central" };
      }
      if (l.white.has("c3") && l.white.has("e3") && !l.whiteFiles[3]
          && ((l.black.has("e5") && !l.blackFiles[3]) || (l.black.has("d5") && !l.blackFiles[4]))) {
        return { white: "shell", black: "central" };
      }
      return null;
    },
  },
];

const DEF_BY_ID = Object.fromEntries(STRUCTURE_DEFS.map((d) => [d.id, d]));

/** Fast pawn-placement and minor/major piece count scan from a FEN string. */
export function readPawnLayout(fen) {
  const board = fen.split(" ")[0];
  const white = new Set(), black = new Set();
  const whiteFiles = new Uint8Array(8), blackFiles = new Uint8Array(8);
  let whitePieces = 0, blackPieces = 0;
  let rank = 8, file = 0;
  for (let i = 0; i < board.length; i++) {
    const ch = board[i];
    if (ch === "/") { rank--; file = 0; continue; }
    if (ch >= "1" && ch <= "8") { file += ch.charCodeAt(0) - 48; continue; }
    const sq = `${"abcdefgh"[file]}${rank}`;
    if (ch === "P") { white.add(sq); whiteFiles[file]++; }
    else if (ch === "p") { black.add(sq); blackFiles[file]++; }
    else if (ch === "N" || ch === "B" || ch === "R" || ch === "Q") whitePieces++;
    else if (ch === "n" || ch === "b" || ch === "r" || ch === "q") blackPieces++;
    file++;
  }
  return { white, black, whiteFiles, blackFiles, whitePieces, blackPieces };
}

/**
 * Return every named pawn structure matching this FEN in the middlegame
 * (requires at least 2 non-pawn non-king pieces per side).
 */
export function classifyPawnStructure(fen) {
  if (!fen) return [];
  const layout = readPawnLayout(fen);
  if (layout.whitePieces < 2 || layout.blackPieces < 2) return [];
  const found = [];
  for (const def of STRUCTURE_DEFS) {
    const roles = def.match(layout);
    if (roles) found.push({ id: def.id, roles });
  }
  return found;
}

/**
 * Per-game pawn-structure summary for archive.compute("structures", ...).
 * Records the first middlegame ply each named structure appeared, the player's
 * role, and post-entry Stockfish CPL when the game is analyzed.
 */
export function summarizeGameStructures(game, run, positions) {
  const entries = {};
  if (!game.color || !positions?.fens?.length) return { entries };
  const limit = Math.min(positions.fens.length, MAX_SCAN_PLY + 1);
  const rows = run?.rows ?? null;

  for (let ply = 0; ply < limit; ply++) {
    const matches = classifyPawnStructure(positions.fens[ply]);
    for (const { id, roles } of matches) {
      if (id in entries) continue;
      let cplSum = 0, gradedMoves = 0;
      if (rows) {
        const endPly = Math.min(rows.length - 1, ply + CPL_WINDOW_PLIES);
        for (let k = ply + 1; k <= endPly; k++) {
          const row = rows[k];
          if (!row || row.mover !== game.color || row.cpl === null) continue;
          if (row.phase === "endgame") break;
          cplSum += row.cpl;
          gradedMoves++;
        }
      }
      entries[id] = {
        id,
        ply,
        number: Number(positions.fens[ply].split(" ")[5]) || Math.floor(ply / 2) + 1,
        role: roles[game.color],
        gradedMoves,
        cplSum,
        avgCpl: gradedMoves ? tenth(cplSum / gradedMoves) : null,
      };
    }
  }
  return { entries };
}

function aggregateRole(def, roleId, items) {
  let cplSum = 0, moves = 0, analyzed = 0;
  for (const item of items) {
    if (item.gradedMoves > 0) {
      analyzed++;
      cplSum += item.cplSum;
      moves += item.gradedMoves;
    }
  }
  const byColor = ["white", "black"]
    .map((color) => ({ color, ...results(items.filter((i) => i.color === color)) }))
    .filter((c) => c.games > 0);
  return {
    role: roleId,
    label: def.roles[roleId].label,
    plan: def.roles[roleId].plan,
    ...results(items),
    analyzed,
    cpl: moves ? tenth(cplSum / moves) : null,
    byColor,
  };
}

function openingBreakdown(items) {
  const counts = new Map();
  for (const item of items) {
    const label = [item.eco, item.opening].filter(Boolean).join(" ") || "Unnamed opening";
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 6)
    .map(([name, games]) => ({ name, games }));
}

function structureNote(def, roleStats, judgeScore) {
  if (!judgeScore || roleStats.length < 2) return null;
  const [a, b] = roleStats;
  if (a.games < MIN_ROLE_SAMPLE || b.games < MIN_ROLE_SAMPLE) return null;
  const diff = a.score - b.score;
  if (Math.abs(diff) < 15) return null;
  const [high, low] = diff > 0 ? [a, b] : [b, a];
  return `In this sample you scored ${Math.round(high.score)}% as ${high.label.toLowerCase()} (${high.games} games) vs ${Math.round(low.score)}% as ${low.label.toLowerCase()} (${low.games} games).`;
}

/**
 * Cross-opening pawn-structure matrix for the active profile and filters.
 */
export async function structureReport(archive, profile, params = {}) {
  const [found, summaries] = await Promise.all([
    archive.find(profile, params),
    archive.structures(profile),
  ]);
  const finished = found.filter((game) => game.color && game.result);
  const indexed = finished.filter((game) => game.index_version && !game.skipped);
  const judgeScore = judgesByScore(cleanFilters(params));

  const buckets = new Map(STRUCTURE_DEFS.map((d) => [d.id, []]));
  const gamesMatched = new Set();

  for (const game of indexed) {
    const entries = summaries.get(game.id)?.entries;
    if (!entries) continue;
    for (const [id, entry] of Object.entries(entries)) {
      gamesMatched.add(game.id);
      buckets.get(id)?.push({
        ...entry,
        gameId: game.id,
        sort_time: game.sort_time,
        date: game.end_time,
        opponent: opponentOf(game),
        color: game.color,
        result: game.result,
        resultDetail: game.result_detail,
        eco: game.eco,
        opening: game.opening,
      });
    }
  }

  const structures = [];
  for (const def of STRUCTURE_DEFS) {
    const items = buckets.get(def.id);
    if (!items.length) continue;
    let cplSum = 0, moves = 0, analyzed = 0;
    for (const item of items) {
      if (item.gradedMoves > 0) {
        analyzed++;
        cplSum += item.cplSum;
        moves += item.gradedMoves;
      }
    }
    const roleIds = Object.keys(def.roles);
    const roles = roleIds.map((roleId) => aggregateRole(def, roleId, items.filter((i) => i.role === roleId)));
    const openings = openingBreakdown(items);
    const examples = [...items]
      .sort(orderBy((item) => [
        item.result === "loss" ? 0 : item.result === "draw" ? 1 : 2,
        -(item.avgCpl ?? -1),
        -(item.sort_time ?? 0),
        -item.gameId,
      ]))
      .slice(0, MAX_EXAMPLES)
      .map((item) => ({
        gameId: item.gameId,
        ply: item.ply,
        number: item.number,
        date: item.date,
        opponent: item.opponent,
        color: item.color,
        role: item.role,
        roleLabel: def.roles[item.role].label,
        result: item.result,
        eco: item.eco,
        opening: item.opening,
        avgCpl: item.avgCpl,
      }));

    structures.push({
      id: def.id,
      label: def.label,
      criteria: def.criteria,
      ...results(items),
      analyzed,
      cpl: moves ? tenth(cplSum / moves) : null,
      openings,
      openingCount: new Set(items.map((i) => i.eco || i.opening || "")).size,
      roles,
      note: structureNote(def, roles, judgeScore),
      examples,
    });
  }

  structures.sort(orderBy((s) => [-s.games, s.label]));

  return {
    coverage: {
      finishedGames: finished.length,
      indexedGames: indexed.length,
      matchedGames: gamesMatched.size,
      judgedByScore: judgeScore,
    },
    structures,
  };
}

export { DEF_BY_ID };

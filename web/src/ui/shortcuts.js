// Which key does what, and when. The page carries it out: see its keydown listener.

const STEPS = { ArrowLeft: "prev", ArrowRight: "next", Home: "first", End: "last" };
const KEYS = { ...STEPS, f: "flip", " ": "play", j: "next-game", k: "previous-game", a: "analyse", t: "tags", "?": "help" };
const TREE = { ArrowLeft: "tree-back", Home: "tree-reset" };

/**
 * The action for a keydown event, or null to leave the key alone.
 * state: view (the tab), game, puzzle and practice (whether one is on the board),
 * help (whether the list of shortcuts is open), clicked (whether the focused button was
 * clicked, not reached with the keyboard).
 */
export function shortcutFor(event, { view, game, puzzle, practice, help, clicked }) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return null;
  if (event.target?.isContentEditable || event.target?.closest?.("input, select, textarea")) return null;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (!Object.hasOwn(KEYS, key)) return null;
  const action = KEYS[key];
  if (event.repeat && !(key in STEPS)) return null;
  if (action === "help") return action;
  if (help) return null;
  if (view === "openings") return TREE[key] ?? null; // the game isn't in sight
  if (puzzle || practice) return action === "flip" ? action : null; // anything else would leave its position
  if (!game) return action.endsWith("-game") ? action : null;
  // Space presses the button that was reached with the keyboard.
  if (key === " " && !clicked && event.target?.closest?.("button, a, summary")) return null;
  return action;
}

/**
 * The row to open for "next-game" (by 1) or "previous-game" (by -1): {index}, or
 * {page: 1 or -1} if it is on the next or previous page, or null at the end of the list.
 */
export function neighbor(ids, current, by, { newer, older }) {
  if (!ids.length) return null;
  const at = ids.indexOf(current);
  if (at < 0) return { index: 0 }; // not in this list: start at its top
  if (ids[at + by] !== undefined) return { index: at + by };
  return (by > 0 ? older : newer) ? { page: by } : null;
}

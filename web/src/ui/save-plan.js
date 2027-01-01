// Both game playback and free exploration save only the portion on screen.
// The earlier moves locate the board without adding them to the repertoire.
import { expandLine } from "../core/studies.js";
import { core } from "./core.js";
import { $, capital } from "./dom.js";

const dialog = $("save-plan"), side = $("plan-side"), single = $("plan-single"), line = $("plan-line");
let profile, session;

export function setupPlanSaver(getProfile) {
  profile = getProfile;
}

export function offerSave(id, source) {
  const open = $(id + "-save-plan"), result = $(id + "-plan-result");
  result.textContent = "";
  open.hidden = !source;
  open.onclick = !source ? null : () => {
    source.enter?.();
    const { root, prefix, moves, color } = source;
    try {
      const ucis = [...prefix, ...moves.map((m) => m.uci ?? m.from + m.to + (m.promotion ?? ""))];
      const route = expandLine(root, ucis.join(" "), false);
      session = { root, ucis, route, fromPly: prefix.length, profile: profile(), result, source };
      side.value = color;
      $("plan-error").textContent = "";
      preview();
      dialog.showModal();
    } catch (e) { result.textContent = e.message; }
  };
}

function preview() {
  const s = session;
  const moves = s.route.slice(s.fromPly).filter((m) => m.color === side.value);
  const name = capital(side.value);
  $("plan-preview").textContent = moves.length
    ? moves.map((m) => m.number + (m.color === "white" ? ". " : "… ") + m.san).join("   ·   ")
    : "There are no " + name + " moves in this line. Change sides or play another move.";
  single.hidden = !moves.length;
  single.textContent = "Save " + (moves.at(-1)?.san ?? "");
  line.hidden = moves.length < 2;
  line.textContent = `Save all ${moves.length} ${name} moves`;
  s.last = s.route.lastIndexOf(moves.at(-1));
}

async function save(all) {
  const s = session;
  if (!s || s.last < 0 || s.profile !== profile() || s.saving) return;
  const color = side.value;
  const action = all ? { kind: "line", path: s.ucis.join(" "), fromPly: s.fromPly }
    : { kind: "save", path: s.ucis.slice(0, s.last).join(" "), uci: s.ucis[s.last] };
  s.saving = true;
  dialog.inert = true;
  try {
    const { added } = await core("editRepertoire", s.profile, { ...action, root: s.root, color });
    if (session !== s) return;
    s.result.textContent = added ? `Saved ${added} ${capital(color)} ${added === 1 ? "move" : "moves"}.` : "Already saved.";
    dialog.close();
    if (added) s.source.saved?.();
  } catch (e) {
    if (session === s) $("plan-error").textContent = e.message;
  } finally {
    s.saving = false;
    dialog.inert = false;
  }
}

side.onchange = preview;
single.onclick = () => save(false);
line.onclick = () => save(true);
$("save-plan-close").onclick = () => dialog.close();
dialog.onclose = () => { if (!dialog.open) session = null; };

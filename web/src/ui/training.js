import { core } from "./core.js";
import { $, el, guard, showError } from "./dom.js";

export function setupTraining({ board, load, selection, shuffle }) {
  const set = $("puzzle-set"), level = $("puzzle-level"), mode = $("puzzle-mode");
  let serial = 0;
  const filters = () => ({ set: set.value, level: level.value });
  function reset() {
    serial++;
    set.replaceChildren(new Option("All puzzles", ""));
    level.value = "";
    mode.value = "standard";
    $("set-name").value = $("set-feedback").textContent = "";
    $("training-options").open = $("puzzle-organize").open = false;
  }
  function render(data, options) {
    const chosen = data.sets.find((s) => s.id === options.set);
    set.replaceChildren(new Option("All puzzles", ""), ...data.sets.map((s) => new Option(s.name + " (" + s.size + ")", s.id)));
    if (options.set && !chosen) set.add(new Option("Missing set", options.set));
    set.value = options.set;
    level.replaceChildren(new Option("Any level", ""), ...Object.entries(data.levels).map(([label, n]) =>
      new Option(label + " (" + n + ")", label)));
    level.value = options.level;
    $("set-rename").hidden = $("set-delete").hidden = !chosen;
    const size = selection().order.length;
    $("set-create").disabled = !size;
    $("puzzle-mix").disabled = size < 2;
    $("set-details").textContent = (chosen ? `${data.inSet} of ${chosen.size} saved positions match the current games and analyses. ` : "")
      + `Save this list copies all ${size} positions across every page. Each position keeps its history across sets.`;
  }
  function choose(id) {
    if (id && ![...set.options].some((o) => o.value === id)) set.add(new Option("Loading…", id));
    set.value = id;
    $("puzzle-status").value = "all";
    $("puzzle-theme").value = level.value = "";
    $("set-name").value = "";
    $("set-feedback").textContent = "";
    return load(true);
  }
  level.onchange = guard(() => load());
  set.onchange = guard(() => choose(set.value));
  $("puzzle-mix").onclick = guard(shuffle);
  async function changeSet(action) {
    const profile = board.profile(), id = set.value, name = $("set-name").value.trim();
    if (action === "delete" && !confirm("Delete this set? Your games, puzzles and attempts will stay saved.")) return;
    if (action !== "delete" && !name) throw new Error("Enter a set name first.");
    const positions = action === "create" ? selection().order.map((p) => p.position) : undefined;
    const result = await core("editTraining", profile, { id, name, action, positions });
    if (profile !== board.profile() || set.value !== id) return;
    await choose(result?.id ?? "");
    if (profile !== board.profile()) return;
    $("set-feedback").textContent = result ? `Saved ${name} · ${result.size} positions` : "Set deleted. History retained.";
    if ($("puzzle-organize").open) await membership();
  }
  $("set-form").onsubmit = guard(() => changeSet("create"));
  $("set-rename").onclick = guard(() => changeSet("rename"));
  $("set-delete").onclick = guard(() => changeSet("delete"));

  function opened() {
    serial++;
    $("puzzle-organize").open = false;
    $("puzzle-organize").querySelector("summary").textContent = "Save to a set";
    $("label-form").hidden = true;
    $("set-membership").replaceChildren();
    $("organize-feedback").textContent = $("single-name").value = "";
    $("label-form").reset();
  }

  async function membership(fill = true) {
    const mine = ++serial, game = board.game();
    if (!game?.puzzle) return;
    const { sets, label } = await core("puzzleLabels", board.profile(), game.puzzle.position);
    if (mine !== serial || board.game() !== game) return;
    $("set-membership").replaceChildren(...sets.map((s) => {
      const button = el("button", { type: "button", textContent: (s.included ? "✓ " : "+ ") + s.name,
        title: s.included ? "Remove from this set" : "Add to this set" });
      button.setAttribute("aria-pressed", String(s.included));
      button.onclick = guard(() => update({ id: s.id, action: s.included ? "remove" : "add" }));
      return button;
    }));
    if (fill && game.over) {
      $("my-level").value = label?.difficulty ?? "";
      $("my-themes").value = label?.themes.join(", ") ?? "";
    }
  }
  async function update(change) {
    const game = board.game(), { position } = game.puzzle, profile = board.profile();
    const labels = change.action === "label";
    $("puzzle-organize").inert = true;
    try {
      await core("editTraining", profile, { ...change, positions: [position] });
      if (board.profile() !== profile) return;
      await load(labels || change.id === set.value);
      if (board.game() !== game) return;
      if (change.action === "create") $("single-name").value = "";
      await membership(labels);
      $("organize-feedback").textContent = labels ? "Personal labels saved." : change.action === "remove" ? "Removed from set." : "Added to set.";
    } finally { $("puzzle-organize").inert = false; }
  }
  $("puzzle-organize").ontoggle = () => { if ($("puzzle-organize").open) membership().catch(showError); };
  $("single-set").onsubmit = guard(() => update({ action: "create", name: $("single-name").value.trim() }));
  $("label-form").onsubmit = guard(() => {
    const themes = $("my-themes").value.split(",").map((s) => s.trim()).filter(Boolean);
    if (themes.length > 12 || themes.some((t) => t.length > 40)) throw new Error("Use up to 12 themes of 40 characters each.");
    return update({ action: "label", id: board.game().puzzle.position, difficulty: $("my-level").value, themes });
  });
  function finished(result) {
    $("puzzle-organize").querySelector("summary").textContent = "Sets, themes and difficulty";
    $("label-form").hidden = false;
    $("my-themes").placeholder = result.themes?.map((t) => t.name).join(", ") || "Automatic";
    if ($("puzzle-organize").open) membership().catch(showError);
  }
  return { filters, reset, render, opened, finished, choose, mode: () => mode.value };
}

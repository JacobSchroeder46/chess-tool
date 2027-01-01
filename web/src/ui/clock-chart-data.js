// Keep short thinks and small losses legible alongside outliers. Ticks are
// evenly spaced in square-root space and labeled in the original units.
function axis(max) {
  const step = Math.max(1, Math.ceil(Math.sqrt(max) / 4));
  return [0, 1, 2, 3, 4].map((i) => (step * i) ** 2);
}

export function chartData(points, phase, choices, errorsOnly) {
  const moves = points.filter((d) => {
    if (errorsOnly && !d.major) return false;
    if (phase && d.phase !== phase) return false;
    if (!choices) return true;
    if (d.choices == null) return false;
    return (d.choices <= 10 ? "few" : d.choices <= 30 ? "some" : "many") === choices;
  });
  let maxTime = 0, maxLoss = 0, total = 0, errors = 0;
  const games = new Set();
  for (const d of moves) {
    maxTime = Math.max(maxTime, d.spent);
    maxLoss = Math.max(maxLoss, d.cpl);
    total += d.cpl;
    if (d.major) errors++;
    games.add(d.gameId);
  }
  const xTicks = axis(maxTime), yTicks = axis(maxLoss);
  return {
    moves, xTicks, yTicks, games: games.size, errors, mean: moves.length ? Math.round(total / moves.length) : null,
    coords: moves.map((d) => [Math.sqrt(d.spent / xTicks[4]), 1 - Math.sqrt(d.cpl / yTicks[4])]),
  };
}

// Distances are in screen pixels so a narrow plot is just as easy to pick.
// Repeated taps cycle through moves with identical coordinates.
export function nearestPoint(coords, x, y, width, height, selected) {
  let best = -1, distance = Infinity;
  for (let n = 1; n <= coords.length; n++) {
    const i = (selected + n) % coords.length;
    const [cx, cy] = coords[i];
    const delta = (x - cx * width) ** 2 + (y - cy * height) ** 2;
    if (delta < distance) { best = i; distance = delta; }
  }
  return best;
}

// Everything lives in one browser, so now and then it is time for a copy.
const DAY = 86_400_000;
const FIRST = 7, AGAIN = 30, SNOOZE = 14; // days

/**
 * Times in milliseconds or null. full: the last full backup. since: when this
 * browser first had games. later: when the player put the reminder off.
 */
export function backupDue({ full, since, later }, now = Date.now()) {
  if (later && now - later < SNOOZE * DAY) return null;
  const days = Math.floor((now - (full ?? since ?? now)) / DAY);
  return days >= (full ? AGAIN : FIRST) ? { days, never: !full } : null;
}

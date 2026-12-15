// How many Hatch alarm changes HomeHub sends (routes/hatch.ts). In memory, like
// the other provider limits: about 20 writes per household and 100 for the whole
// server every 10 minutes. Counted before anything is sent, so a failed or
// refused change still uses one. Hatch throttles hard, and a change is never
// retried, so these are the only way a run of taps reaches Hatch.

export const HATCH_EDIT_LIMITS = { windowMs: 10 * 60_000, household: 20, server: 100 } as const;

const perHousehold = new Map<number, number[]>();
let serverWide: number[] = [];

// `writes` is how many changes the request may send to Hatch (one per field changed), so a request
// changing time, days and on/off at once counts three.
export function allowHatchEdit(householdId: number, now = Date.now(), writes = 1): { ok: true } | { ok: false; reason: "household" | "server" } {
  const cutoff = now - HATCH_EDIT_LIMITS.windowMs;
  serverWide = serverWide.filter(at => at > cutoff);
  const mine = (perHousehold.get(householdId) ?? []).filter(at => at > cutoff);
  if (mine.length + writes > HATCH_EDIT_LIMITS.household) { perHousehold.set(householdId, mine); return { ok: false, reason: "household" }; }
  if (serverWide.length + writes > HATCH_EDIT_LIMITS.server) { perHousehold.set(householdId, mine); return { ok: false, reason: "server" }; }
  for (let i = 0; i < writes; i++) { mine.push(now); serverWide.push(now); }
  perHousehold.set(householdId, mine);
  return { ok: true };
}

/** For tests. */
export function resetHatchEditLimits(): void {
  perHousehold.clear();
  serverWide = [];
}

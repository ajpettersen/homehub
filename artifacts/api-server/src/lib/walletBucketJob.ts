/**
 * The wallet buckets' background work (lib/walletBuckets.ts): Invest
 * interest at each lot's 30-day marks, the Give match of wall-screen splits
 * once their Undo window has passed, and stars turned into money at the
 * level a parent set. All are safe to run on two servers at once or after a
 * restart: interest is one entry per lot per mark (a unique index), and stars
 * are worked out with the kid's row locked from what's left.
 *
 * Logs counts only: never a kid, an amount or a name.
 */
import { db } from "@workspace/db";
import { recordActivity } from "./householdActivity";
import { SCREEN_MATCH_DELAY_MS, bucketsMissing, convertStarsAuto, payInterestDue, settleScreenMatches } from "./walletBuckets";

type Log = { info: (data: object, message: string) => void; warn: (data: object, message: string) => void };

/** How often the job runs. Marks are days apart, so this is about stars more than interest. */
export const WALLET_JOB_EVERY_MS = 10 * 60_000;

function today() {
  return new Date().toISOString().slice(0, 10);
}

export async function runWalletJob(log: Log, now = new Date()): Promise<void> {
  try {
    const paid = await payInterestDue(db, now, log);
    for (const item of paid) {
      await recordActivity({
        householdId: item.householdId,
        kind: "money.interest",
        actor: { memberId: null, label: "Invest" },
        subjectMemberId: item.memberId,
        count: item.cents,
        groupKey: `${item.memberId}:${today()}`,
      });
    }
    const matched = await settleScreenMatches(db, now, undefined, log);
    const converted = await convertStarsAuto(db, undefined, now, log);
    for (const item of converted) await recordStars(item);
    if (paid.length || matched.length || converted.length) {
      log.info({ interestLots: paid.length, matchedSplits: matched.length, starsKids: converted.length }, "Wallet buckets job");
    }
  } catch (err) {
    if (bucketsMissing(err)) return;
    log.warn({ reason: (err as Error)?.name ?? "unknown" }, "Wallet buckets job failed");
  }
}

async function recordStars(item: { householdId: number; memberId: number; points: number; cents: number }) {
  await recordActivity({
    householdId: item.householdId,
    kind: "money.stars",
    actor: { memberId: item.memberId, label: null },
    count: item.cents,
    target: `${item.points} stars`,
  });
}

const soon = new Map<number, ReturnType<typeof setTimeout>>();

/**
 * Right after stars are earned: converts that household's stars half a
 * minute later (past the wall screen's 15 s Undo; several check-offs in a
 * row make one pass). Never throws.
 */
export function convertStarsSoon(householdId: number): void {
  if (soon.has(householdId)) return;
  const timer = setTimeout(() => {
    soon.delete(householdId);
    convertStarsAuto(db, householdId)
      .then(async converted => { for (const item of converted) await recordStars(item); })
      .catch(err => { if (!bucketsMissing(err)) console.warn("Couldn't turn stars into money", (err as Error)?.name); });
  }, 30_000);
  timer.unref?.();
  soon.set(householdId, timer);
}

const matchSoon = new Map<number, { timer: ReturnType<typeof setTimeout>; at: number; later: number | null }>();

function armMatch(householdId: number, at: number): void {
  const timer = setTimeout(() => {
    const later = matchSoon.get(householdId)?.later ?? null;
    matchSoon.delete(householdId);
    // A split made after this timer was set: its own turn next.
    if (later !== null) armMatch(householdId, later);
    settleScreenMatches(db, new Date(), householdId)
      .catch(err => { if (!bucketsMissing(err)) console.warn("Couldn't pay a Give match", (err as Error)?.name); });
  }, Math.max(0, at - Date.now()));
  timer.unref?.();
  matchSoon.set(householdId, { timer, at, later: null });
}

/**
 * Right after a wall-screen split with a Give match: pays it about 20 s
 * later, once its Undo window has passed. One timer per household at a
 * time; a split made while one is waiting gets its own turn when that one
 * fires, so each is paid on time, not left for the 10-minute job (which
 * still pays anything a restart dropped). Never throws.
 */
export function settleMatchSoon(householdId: number, now = Date.now()): void {
  const at = now + SCREEN_MATCH_DELAY_MS + 2_000;
  const existing = matchSoon.get(householdId);
  if (!existing) {
    armMatch(householdId, at);
  } else if (at > existing.at) {
    existing.later = Math.max(existing.later ?? 0, at);
  }
}

/** For tests: when this household's match timer fires next, and the turn after it. */
export function matchSoonAt(householdId: number): { at: number; later: number | null } | null {
  const entry = matchSoon.get(householdId);
  return entry ? { at: entry.at, later: entry.later } : null;
}

export function startWalletJob(log: Log): void {
  const run = () => void runWalletJob(log);
  const first = setTimeout(run, 60_000);
  first.unref();
  const timer = setInterval(run, WALLET_JOB_EVERY_MS);
  timer.unref();
}

import { db, kioskExitPinsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { hashPassword, verifyPassword } from "./passwords";

// The wall screen's exit PIN keeps kids from leaving the wall screen. It
// guards nothing else: leaving only reaches HomeHub's sign-in page, which
// still needs a password. So 4 to 8 digits, with wrong tries limited.

export const EXIT_PIN_MAX_MISSES = 5;
export const EXIT_PIN_LOCK_MS = 15 * 60_000;

export function exitPinProblem(pin: unknown): string | null {
  if (typeof pin !== "string" || !/^\d{4,8}$/.test(pin)) return "Use 4 to 8 digits.";
  return null;
}

/** Wrong tries per household, in memory (a restart forgets them, like sign-in limits). */
const misses = new Map<number, { count: number; lockedUntil: number }>();

export function exitPinLocked(householdId: number, now = Date.now()): boolean {
  const entry = misses.get(householdId);
  return !!entry && entry.lockedUntil > now;
}

export function recordExitPinMiss(householdId: number, now = Date.now()): void {
  const entry = misses.get(householdId) ?? { count: 0, lockedUntil: 0 };
  if (entry.lockedUntil && entry.lockedUntil <= now) { entry.count = 0; entry.lockedUntil = 0; }
  entry.count += 1;
  if (entry.count >= EXIT_PIN_MAX_MISSES) entry.lockedUntil = now + EXIT_PIN_LOCK_MS;
  misses.set(householdId, entry);
}

export function clearExitPinMisses(householdId: number): void {
  misses.delete(householdId);
}

export async function getExitPinHash(householdId: number): Promise<string | null> {
  return db.select({ pinHash: kioskExitPinsTable.pinHash }).from(kioskExitPinsTable)
    .where(eq(kioskExitPinsTable.householdId, householdId))
    .then(rows => rows[0]?.pinHash ?? null)
    .catch(err => {
      // Before migration 0049 the table doesn't exist yet: no PIN.
      const code = (err as { code?: string })?.code;
      if (code !== "42P01") console.error("Failed to read the wall screen exit PIN", code ?? (err as Error)?.message);
      return null;
    });
}

export async function saveExitPin(householdId: number, pin: string | null): Promise<void> {
  if (pin === null) {
    await db.delete(kioskExitPinsTable).where(eq(kioskExitPinsTable.householdId, householdId));
  } else {
    const pinHash = await hashPassword(pin);
    const updatedAt = new Date();
    await db.insert(kioskExitPinsTable).values({ householdId, pinHash, updatedAt })
      .onConflictDoUpdate({ target: kioskExitPinsTable.householdId, set: { pinHash, updatedAt } });
  }
  clearExitPinMisses(householdId);
}

export type ExitPinResult = "ok" | "wrong" | "locked" | "not_set";

export async function checkExitPin(householdId: number, pin: unknown): Promise<ExitPinResult> {
  if (exitPinLocked(householdId)) return "locked";
  const stored = await getExitPinHash(householdId);
  if (!stored) return "not_set";
  if (typeof pin === "string" && pin.length <= 8 && await verifyPassword(pin, stored)) {
    clearExitPinMisses(householdId);
    return "ok";
  }
  recordExitPinMiss(householdId);
  return exitPinLocked(householdId) ? "locked" : "wrong";
}

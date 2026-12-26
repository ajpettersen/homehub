// Which of the household's wall tablets reads the 3D printer. A household can
// have up to three relays (lib/sonosRelayStore.ts), maybe in different homes;
// only one at a time gets the access code, so only one connects. It keeps the
// job while it checks in and reaches the printer; one that goes quiet, or
// can't reach it for a while when another tablet is asking, hands it on.
// Memory only: after a restart the next to ask gets it.
import type { PrinterLink } from "./printerRules";

export const LEASE_SILENT_MS = 3 * 60_000;
export const LEASE_STUCK_MS = 5 * 60_000;
/** One tablet asks at most this often. */
export const RELAY_GAP_MS = 5_000;

interface Lease { relayId: number; at: number; /** Last time it reached the printer, or when it got the job. */ goodAt: number }

const leases = new Map<number, Lease>();
const asked = new Map<number, number>();
const lastAsk = new Map<number, number>();

/** False when this tablet asked a moment ago. */
export function takeRelayAsk(relayId: number, now = Date.now()): boolean {
  const last = lastAsk.get(relayId);
  if (last !== undefined && now - last < RELAY_GAP_MS && now >= last) return false;
  if (lastAsk.size > 5_000) lastAsk.clear();
  lastAsk.set(relayId, now);
  return true;
}

/** Notes the ask and says whether this tablet is the one reading the printer. */
export function holdsPrinter(householdId: number, relayId: number, link: PrinterLink | null, now = Date.now()): boolean {
  asked.set(householdId, now);
  const lease = leases.get(householdId);
  if (!lease) {
    leases.set(householdId, { relayId, at: now, goodAt: now });
    return true;
  }
  if (lease.relayId === relayId) {
    lease.at = now;
    // The printer answered it, whatever it said.
    if (link !== null && link !== "looking" && link !== "unreachable" && link !== "several") lease.goodAt = now;
    return true;
  }
  if (now - lease.at > LEASE_SILENT_MS || now - lease.goodAt > LEASE_STUCK_MS) {
    leases.set(householdId, { relayId, at: now, goodAt: now });
    return true;
  }
  return false;
}

/** A new code or none: whoever asks next starts over. */
export function forgetPrinterLease(householdId: number): void {
  leases.delete(householdId);
}

/** When a tablet app new enough to know about the printer last asked. */
export function printerAskedAt(householdId: number): number | null {
  return asked.get(householdId) ?? null;
}

export function resetPrinterRelayForTests(): void {
  leases.clear();
  asked.clear();
  lastAsk.clear();
}

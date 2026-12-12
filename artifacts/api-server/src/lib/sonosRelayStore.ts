import { timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { db, sonosRelaysTable } from "@workspace/db";
import { forgetRelayGroups } from "./sonosRelayNowPlaying";
import { RELAY_TOKEN, newPairCode, newRelayToken, normalizePairCode, sha256 } from "./sonosRelayCodes";

// Pairing codes and tokens for the wall screen app's Sonos relay
// (lib/sonosRelay.ts). Only SHA-256 hashes are stored.

export const PAIR_CODE_TTL_MS = 15 * 60_000;
export const MAX_RELAYS = 3;

export interface RelayRow { id: number; name: string; paired: boolean; lastSeenAt: Date | null; createdAt: Date }

export async function listRelays(householdId: number): Promise<RelayRow[]> {
  const rows = await db.select().from(sonosRelaysTable)
    .where(and(eq(sonosRelaysTable.householdId, householdId), isNull(sonosRelaysTable.revokedAt)))
    .orderBy(desc(sonosRelaysTable.createdAt));
  return rows.map(row => ({ id: row.id, name: row.name, paired: row.tokenHash !== null, lastSeenAt: row.lastSeenAt, createdAt: row.createdAt }));
}

/** A new relay (or a new code for one not yet paired / being re-paired). Returns the code, shown once. */
export async function createRelayCode(householdId: number, createdBy: string, name: string, relayId: number | null): Promise<{ id: number; code: string; expiresAt: Date } | "too_many" | "not_found"> {
  const code = newPairCode();
  const expiresAt = new Date(Date.now() + PAIR_CODE_TTL_MS);
  const pairCodeHash = sha256(normalizePairCode(code)!);
  if (relayId !== null) {
    const [row] = await db.update(sonosRelaysTable).set({ pairCodeHash, pairExpiresAt: expiresAt })
      .where(and(eq(sonosRelaysTable.id, relayId), eq(sonosRelaysTable.householdId, householdId), isNull(sonosRelaysTable.revokedAt)))
      .returning({ id: sonosRelaysTable.id });
    return row ? { id: row.id, code, expiresAt } : "not_found";
  }
  if ((await listRelays(householdId)).length >= MAX_RELAYS) return "too_many";
  const [row] = await db.insert(sonosRelaysTable).values({ householdId, createdBy, name, pairCodeHash, pairExpiresAt: expiresAt })
    .returning({ id: sonosRelaysTable.id });
  return { id: row.id, code, expiresAt };
}

/** Trades a pairing code for a token (once): the code is cleared and any older token stops working. */
export async function pairRelay(code: string): Promise<{ token: string; householdId: number; relayId: number } | null> {
  const token = newRelayToken();
  const [row] = await db.update(sonosRelaysTable)
    .set({ tokenHash: sha256(token), pairCodeHash: null, pairExpiresAt: null, pairedAt: new Date(), lastSeenAt: new Date() })
    .where(and(eq(sonosRelaysTable.pairCodeHash, sha256(code)), gt(sonosRelaysTable.pairExpiresAt, new Date()), isNull(sonosRelaysTable.revokedAt)))
    .returning({ id: sonosRelaysTable.id, householdId: sonosRelaysTable.householdId });
  // A re-paired relay starts over: what the old pairing said it was playing is dropped.
  if (row) forgetRelayGroups(row.householdId);
  return row ? { token, householdId: row.householdId, relayId: row.id } : null;
}

const seenWrites = new Map<number, number>();

/** The relay a bearer token belongs to, if it's still valid. Notes when it was last seen (at most once a minute). */
export async function relayForToken(token: unknown): Promise<{ householdId: number; relayId: number } | null> {
  if (typeof token !== "string" || !RELAY_TOKEN.test(token)) return null;
  const hash = sha256(token);
  const [row] = await db.select({ id: sonosRelaysTable.id, householdId: sonosRelaysTable.householdId, tokenHash: sonosRelaysTable.tokenHash })
    .from(sonosRelaysTable)
    .where(and(eq(sonosRelaysTable.tokenHash, hash), isNull(sonosRelaysTable.revokedAt)));
  if (!row?.tokenHash || !timingSafeEqual(Buffer.from(row.tokenHash), Buffer.from(hash))) return null;
  const now = Date.now();
  if (now - (seenWrites.get(row.id) ?? 0) > 60_000) {
    seenWrites.set(row.id, now);
    void db.update(sonosRelaysTable).set({ lastSeenAt: new Date(now) }).where(eq(sonosRelaysTable.id, row.id)).catch(() => undefined);
  }
  return { householdId: row.householdId, relayId: row.id };
}

export async function revokeRelay(householdId: number, relayId: number): Promise<boolean> {
  const rows = await db.update(sonosRelaysTable).set({ revokedAt: new Date(), tokenHash: null, pairCodeHash: null })
    .where(and(eq(sonosRelaysTable.id, relayId), eq(sonosRelaysTable.householdId, householdId), isNull(sonosRelaysTable.revokedAt)))
    .returning({ id: sonosRelaysTable.id });
  // Its last report about what's playing goes with it, rather than lingering until it ages out.
  if (rows.length > 0) forgetRelayGroups(householdId);
  return rows.length > 0;
}

import { db, ringConnectionsTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { RING_TOKEN_PURPOSE, decryptSecret, encryptSecret } from "./hatchCrypto";
import { ringHardwareId, type RingTokenStore } from "./ringClient";

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret) throw new Error("SESSION_SECRET is required to store a Ring login");
  return secret;
}

/** What Settings shows. Never includes the token or the hardware id. */
export async function getRingConnectionInfo(householdId: number): Promise<{ needsReconnect: boolean } | null> {
  const [row] = await db.select({ needsReconnect: ringConnectionsTable.needsReconnect })
    .from(ringConnectionsTable).where(eq(ringConnectionsTable.householdId, householdId)).limit(1);
  return row ?? null;
}

/**
 * The hardware id to sign in with: the connection's own when there is one
 * (so reconnecting doesn't add another device to the Ring account),
 * otherwise the household's derived one.
 */
export async function ringHardwareIdFor(householdId: number): Promise<string> {
  const [row] = await db.select({ hardwareId: ringConnectionsTable.hardwareId })
    .from(ringConnectionsTable).where(eq(ringConnectionsTable.householdId, householdId)).limit(1);
  return row?.hardwareId || ringHardwareId(householdId, sessionSecret());
}

export async function saveRingConnection(householdId: number, details: { refreshToken: string; hardwareId: string; connectedBy: string }): Promise<void> {
  const values = {
    encryptedRefreshToken: encryptSecret(details.refreshToken, sessionSecret(), RING_TOKEN_PURPOSE),
    hardwareId: details.hardwareId,
    needsReconnect: false,
    connectedBy: details.connectedBy,
    updatedAt: new Date(),
  };
  await db.insert(ringConnectionsTable)
    .values({ householdId, ...values })
    .onConflictDoUpdate({ target: ringConnectionsTable.householdId, set: values });
}

export async function deleteRingConnection(householdId: number): Promise<void> {
  await db.delete(ringConnectionsTable).where(eq(ringConnectionsTable.householdId, householdId));
}

/**
 * Which login a refresh loaded: the row's time, plus its sealed token. Sealing
 * uses a fresh IV each time, so a reconnect never has the same ciphertext.
 */
export interface RingLoginVersion { at: Date; sealed: string }

function isLoginVersion(version: unknown): version is RingLoginVersion {
  return typeof version === "object" && version !== null && (version as RingLoginVersion).at instanceof Date && typeof (version as RingLoginVersion).sealed === "string";
}

function sameLogin(householdId: number, version: unknown) {
  const byHousehold = eq(ringConnectionsTable.householdId, householdId);
  return isLoginVersion(version) ? and(byHousehold, eq(ringConnectionsTable.updatedAt, version.at))! : byHousehold;
}

/** The database-backed token store the Ring session uses. */
export const ringTokenStore: RingTokenStore = {
  async load(householdId) {
    const [row] = await db.select({
      encryptedRefreshToken: ringConnectionsTable.encryptedRefreshToken,
      hardwareId: ringConnectionsTable.hardwareId,
      needsReconnect: ringConnectionsTable.needsReconnect,
      updatedAt: ringConnectionsTable.updatedAt,
    }).from(ringConnectionsTable).where(eq(ringConnectionsTable.householdId, householdId)).limit(1);
    if (!row) return null;
    const refreshToken = decryptSecret(row.encryptedRefreshToken, sessionSecret(), RING_TOKEN_PURPOSE);
    // A token that won't decrypt (SESSION_SECRET changed) is as good as revoked.
    const version: RingLoginVersion = { at: row.updatedAt, sealed: row.encryptedRefreshToken };
    if (!refreshToken) return { refreshToken: "", hardwareId: row.hardwareId, needsReconnect: true, version };
    return { refreshToken, hardwareId: row.hardwareId, needsReconnect: row.needsReconnect, version };
  },
  // Both writes only touch the login that was loaded: if a parent reconnected
  // (or disconnected) meanwhile, the row changed and the old refresh's result is dropped.
  async saveRefreshToken(householdId, refreshToken, version) {
    const encryptedRefreshToken = encryptSecret(refreshToken, sessionSecret(), RING_TOKEN_PURPOSE);
    const saved = await db.update(ringConnectionsTable)
      .set({ encryptedRefreshToken, updatedAt: new Date() })
      .where(sameLogin(householdId, version))
      .returning({ householdId: ringConnectionsTable.householdId });
    if (saved.length > 0) return;
    // The row changed since this refresh loaded it. A reconnect or disconnect means
    // this token is stale: drop it. But when two servers share the database (Railway
    // runs the old and new one side by side during a deploy) both can send the same
    // refresh token; Ring takes the first, refuses the second, and the second may mark
    // the login "needs reconnect" before the first saves. Ring has just handed this
    // server a working token, so that mark is wrong: put the new token in its place.
    // Only over the very login this refresh loaded (marking leaves the sealed token
    // alone; a reconnect replaces it), so a reconnect is never overwritten.
    if (!isLoginVersion(version)) return;
    await db.update(ringConnectionsTable)
      .set({ encryptedRefreshToken, needsReconnect: false, updatedAt: new Date() })
      .where(and(
        eq(ringConnectionsTable.householdId, householdId),
        eq(ringConnectionsTable.needsReconnect, true),
        eq(ringConnectionsTable.encryptedRefreshToken, version.sealed),
      ));
  },
  async markNeedsReconnect(householdId, version) {
    await db.update(ringConnectionsTable)
      .set({ needsReconnect: true, updatedAt: new Date() })
      .where(sameLogin(householdId, version));
  },
};

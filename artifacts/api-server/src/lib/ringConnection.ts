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

function sameLogin(householdId: number, version: unknown) {
  const byHousehold = eq(ringConnectionsTable.householdId, householdId);
  return version instanceof Date ? and(byHousehold, eq(ringConnectionsTable.updatedAt, version))! : byHousehold;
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
    if (!refreshToken) return { refreshToken: "", hardwareId: row.hardwareId, needsReconnect: true, version: row.updatedAt };
    return { refreshToken, hardwareId: row.hardwareId, needsReconnect: row.needsReconnect, version: row.updatedAt };
  },
  // Both writes only touch the login that was loaded: if a parent reconnected
  // (or disconnected) meanwhile, the row changed and the old refresh's result is dropped.
  async saveRefreshToken(householdId, refreshToken, version) {
    await db.update(ringConnectionsTable)
      .set({ encryptedRefreshToken: encryptSecret(refreshToken, sessionSecret(), RING_TOKEN_PURPOSE), updatedAt: new Date() })
      .where(sameLogin(householdId, version));
  },
  async markNeedsReconnect(householdId, version) {
    await db.update(ringConnectionsTable)
      .set({ needsReconnect: true, updatedAt: new Date() })
      .where(sameLogin(householdId, version));
  },
};

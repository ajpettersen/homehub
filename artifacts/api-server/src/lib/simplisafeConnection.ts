import { db, simplisafeConnectionsTable } from "@workspace/db";
import { nullIfMissingTable, readStoredLogin } from "./dbErrors";
import { and, eq } from "drizzle-orm";
import { SIMPLISAFE_TOKEN_PURPOSE, decryptSecret, encryptSecret } from "./hatchCrypto";
import type { SimplisafeTokenStore } from "./simplisafeClient";

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret) throw new Error("SESSION_SECRET is required to store a SimpliSafe login");
  return secret;
}

export interface SimplisafeConnectionInfo {
  needsReconnect: boolean;
  updatedAt: Date;
}

/** What Settings shows. Never includes the token. */
export async function getSimplisafeConnectionInfo(householdId: number): Promise<SimplisafeConnectionInfo | null> {
  // Before the migration that adds this table: not connected, not an error.
  const [row] = (await nullIfMissingTable(db.select({
    needsReconnect: simplisafeConnectionsTable.needsReconnect,
    updatedAt: simplisafeConnectionsTable.updatedAt,
  }).from(simplisafeConnectionsTable).where(eq(simplisafeConnectionsTable.householdId, householdId)).limit(1))) ?? [];
  return row ?? null;
}

export async function saveSimplisafeConnection(householdId: number, details: { refreshToken: string; userId: string; connectedBy: string }): Promise<void> {
  const values = {
    encryptedRefreshToken: encryptSecret(details.refreshToken, sessionSecret(), SIMPLISAFE_TOKEN_PURPOSE),
    simplisafeUserId: details.userId,
    needsReconnect: false,
    connectedBy: details.connectedBy,
    updatedAt: new Date(),
  };
  await db.insert(simplisafeConnectionsTable)
    .values({ householdId, ...values })
    .onConflictDoUpdate({ target: simplisafeConnectionsTable.householdId, set: values });
}

/** Removes the stored login and returns its refresh token (if it still decrypts), so the caller can revoke it at SimpliSafe. */
export async function deleteSimplisafeConnection(householdId: number): Promise<string | null> {
  const [row] = await db.delete(simplisafeConnectionsTable)
    .where(eq(simplisafeConnectionsTable.householdId, householdId))
    .returning({ encryptedRefreshToken: simplisafeConnectionsTable.encryptedRefreshToken });
  return row ? decryptSecret(row.encryptedRefreshToken, sessionSecret(), SIMPLISAFE_TOKEN_PURPOSE) : null;
}

/** The currently stored refresh token, to revoke when it is replaced. */
export async function storedSimplisafeRefreshToken(householdId: number): Promise<string | null> {
  const [row] = await db.select({ encryptedRefreshToken: simplisafeConnectionsTable.encryptedRefreshToken })
    .from(simplisafeConnectionsTable).where(eq(simplisafeConnectionsTable.householdId, householdId)).limit(1);
  return row ? decryptSecret(row.encryptedRefreshToken, sessionSecret(), SIMPLISAFE_TOKEN_PURPOSE) : null;
}

function sameLogin(householdId: number, version: unknown) {
  const byHousehold = eq(simplisafeConnectionsTable.householdId, householdId);
  return version instanceof Date ? and(byHousehold, eq(simplisafeConnectionsTable.updatedAt, version))! : byHousehold;
}

/** The database-backed token store the SimpliSafe session uses. */
export const simplisafeTokenStore: SimplisafeTokenStore = {
  async load(householdId) {
  // Before the migration that adds this table: not connected, not an error.
  const [row] = (await readStoredLogin(db.select({
      encryptedRefreshToken: simplisafeConnectionsTable.encryptedRefreshToken,
      simplisafeUserId: simplisafeConnectionsTable.simplisafeUserId,
      needsReconnect: simplisafeConnectionsTable.needsReconnect,
      updatedAt: simplisafeConnectionsTable.updatedAt,
    }).from(simplisafeConnectionsTable).where(eq(simplisafeConnectionsTable.householdId, householdId)).limit(1))) ?? [];
    if (!row) return null;
    const refreshToken = decryptSecret(row.encryptedRefreshToken, sessionSecret(), SIMPLISAFE_TOKEN_PURPOSE);
    // A token that won't decrypt (SESSION_SECRET changed) is as good as revoked.
    if (!refreshToken) return { refreshToken: "", userId: row.simplisafeUserId, needsReconnect: true, version: row.updatedAt };
    return { refreshToken, userId: row.simplisafeUserId, needsReconnect: row.needsReconnect, version: row.updatedAt };
  },
  // Both writes only touch the login that was loaded: if a parent reconnected
  // (or disconnected) meanwhile, the row changed and the old refresh's result is dropped.
  async saveRefreshToken(householdId, refreshToken, version) {
    await db.update(simplisafeConnectionsTable)
      .set({ encryptedRefreshToken: encryptSecret(refreshToken, sessionSecret(), SIMPLISAFE_TOKEN_PURPOSE), updatedAt: new Date() })
      .where(sameLogin(householdId, version));
  },
  async markNeedsReconnect(householdId, version) {
    await db.update(simplisafeConnectionsTable)
      .set({ needsReconnect: true, updatedAt: new Date() })
      .where(sameLogin(householdId, version));
  },
};

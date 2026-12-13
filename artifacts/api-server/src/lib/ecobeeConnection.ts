import { db, ecobeeConnectionsTable } from "@workspace/db";
import { nullIfMissingTable, readStoredLogin } from "./dbErrors";
import { and, eq } from "drizzle-orm";
import { ECOBEE_TOKEN_PURPOSE, decryptSecret, encryptSecret } from "./hatchCrypto";
import type { EcobeeTokenStore } from "./ecobeeClient";

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret) throw new Error("SESSION_SECRET is required to store an ecobee login");
  return secret;
}

export interface EcobeeConnectionInfo {
  needsReconnect: boolean;
  allowChanges: boolean;
  updatedAt: Date;
}

/** What Settings shows. Never includes the token. */
export async function getEcobeeConnectionInfo(householdId: number): Promise<EcobeeConnectionInfo | null> {
  // Before the migration that adds this table: not connected, not an error.
  const [row] = (await nullIfMissingTable(db.select({
    needsReconnect: ecobeeConnectionsTable.needsReconnect,
    allowChanges: ecobeeConnectionsTable.allowChanges,
    updatedAt: ecobeeConnectionsTable.updatedAt,
  }).from(ecobeeConnectionsTable).where(eq(ecobeeConnectionsTable.householdId, householdId)).limit(1))) ?? [];
  return row ?? null;
}

export async function saveEcobeeConnection(householdId: number, details: { refreshToken: string; connectedBy: string; allowChanges: boolean }): Promise<void> {
  const values = {
    encryptedRefreshToken: encryptSecret(details.refreshToken, sessionSecret(), ECOBEE_TOKEN_PURPOSE),
    needsReconnect: false,
    allowChanges: details.allowChanges,
    connectedBy: details.connectedBy,
    updatedAt: new Date(),
  };
  await db.insert(ecobeeConnectionsTable)
    .values({ householdId, ...values })
    .onConflictDoUpdate({ target: ecobeeConnectionsTable.householdId, set: values });
}

export async function deleteEcobeeConnection(householdId: number): Promise<void> {
  await db.delete(ecobeeConnectionsTable).where(eq(ecobeeConnectionsTable.householdId, householdId));
}

function sameLogin(householdId: number, version: unknown) {
  const byHousehold = eq(ecobeeConnectionsTable.householdId, householdId);
  return version instanceof Date ? and(byHousehold, eq(ecobeeConnectionsTable.updatedAt, version))! : byHousehold;
}

/** The database-backed token store the ecobee session uses. */
export const ecobeeTokenStore: EcobeeTokenStore = {
  async load(householdId) {
  // Before the migration that adds this table: not connected, not an error.
  const [row] = (await readStoredLogin(db.select({
      encryptedRefreshToken: ecobeeConnectionsTable.encryptedRefreshToken,
      needsReconnect: ecobeeConnectionsTable.needsReconnect,
      allowChanges: ecobeeConnectionsTable.allowChanges,
      updatedAt: ecobeeConnectionsTable.updatedAt,
    }).from(ecobeeConnectionsTable).where(eq(ecobeeConnectionsTable.householdId, householdId)).limit(1))) ?? [];
    if (!row) return null;
    const refreshToken = decryptSecret(row.encryptedRefreshToken, sessionSecret(), ECOBEE_TOKEN_PURPOSE);
    // A token that won't decrypt (SESSION_SECRET changed) is as good as revoked.
    if (!refreshToken) return { refreshToken: "", needsReconnect: true, version: row.updatedAt };
    return { refreshToken, needsReconnect: row.needsReconnect, allowChanges: row.allowChanges, version: row.updatedAt };
  },
  // Both writes only touch the login that was loaded: if a parent reconnected
  // (or disconnected) meanwhile, the row changed and the old refresh's result is dropped.
  async saveRefreshToken(householdId, refreshToken, version) {
    await db.update(ecobeeConnectionsTable)
      .set({ encryptedRefreshToken: encryptSecret(refreshToken, sessionSecret(), ECOBEE_TOKEN_PURPOSE), updatedAt: new Date() })
      .where(sameLogin(householdId, version));
  },
  async markNeedsReconnect(householdId, version) {
    await db.update(ecobeeConnectionsTable)
      .set({ needsReconnect: true, updatedAt: new Date() })
      .where(sameLogin(householdId, version));
  },
};

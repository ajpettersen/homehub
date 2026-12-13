import { db, honeywellConnectionsTable } from "@workspace/db";
import { nullIfMissingTable, readStoredLogin } from "./dbErrors";
import { and, eq } from "drizzle-orm";
import { HONEYWELL_TOKEN_PURPOSE, decryptSecret, encryptSecret } from "./hatchCrypto";
import type { HoneywellTokenStore } from "./honeywellClient";

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret) throw new Error("SESSION_SECRET is required to store a Honeywell login");
  return secret;
}

export interface HoneywellConnectionInfo {
  needsReconnect: boolean;
  updatedAt: Date;
}

/** What Settings shows. Never includes the token. */
export async function getHoneywellConnectionInfo(householdId: number): Promise<HoneywellConnectionInfo | null> {
  // Before the migration that adds this table: not connected, not an error.
  const [row] = (await nullIfMissingTable(db.select({
    needsReconnect: honeywellConnectionsTable.needsReconnect,
    updatedAt: honeywellConnectionsTable.updatedAt,
  }).from(honeywellConnectionsTable).where(eq(honeywellConnectionsTable.householdId, householdId)).limit(1))) ?? [];
  return row ?? null;
}

export async function saveHoneywellConnection(householdId: number, details: { refreshToken: string; connectedBy: string }): Promise<void> {
  const values = {
    encryptedRefreshToken: encryptSecret(details.refreshToken, sessionSecret(), HONEYWELL_TOKEN_PURPOSE),
    needsReconnect: false,
    connectedBy: details.connectedBy,
    updatedAt: new Date(),
  };
  await db.insert(honeywellConnectionsTable)
    .values({ householdId, ...values })
    .onConflictDoUpdate({ target: honeywellConnectionsTable.householdId, set: values });
}

export async function deleteHoneywellConnection(householdId: number): Promise<void> {
  await db.delete(honeywellConnectionsTable).where(eq(honeywellConnectionsTable.householdId, householdId));
}

function sameLogin(householdId: number, version: unknown) {
  const byHousehold = eq(honeywellConnectionsTable.householdId, householdId);
  return version instanceof Date ? and(byHousehold, eq(honeywellConnectionsTable.updatedAt, version))! : byHousehold;
}

/** The database-backed token store the Honeywell session uses. */
export const honeywellTokenStore: HoneywellTokenStore = {
  async load(householdId) {
  // Before the migration that adds this table: not connected, not an error.
  const [row] = (await readStoredLogin(db.select({
      encryptedRefreshToken: honeywellConnectionsTable.encryptedRefreshToken,
      needsReconnect: honeywellConnectionsTable.needsReconnect,
      updatedAt: honeywellConnectionsTable.updatedAt,
    }).from(honeywellConnectionsTable).where(eq(honeywellConnectionsTable.householdId, householdId)).limit(1))) ?? [];
    if (!row) return null;
    const refreshToken = decryptSecret(row.encryptedRefreshToken, sessionSecret(), HONEYWELL_TOKEN_PURPOSE);
    // A token that won't decrypt (SESSION_SECRET changed) is as good as revoked.
    if (!refreshToken) return { refreshToken: "", needsReconnect: true, version: row.updatedAt };
    return { refreshToken, needsReconnect: row.needsReconnect, version: row.updatedAt };
  },
  // Both writes only touch the login that was loaded: if a parent reconnected
  // (or disconnected) meanwhile, the row changed and the old refresh's result is dropped.
  async saveRefreshToken(householdId, refreshToken, version) {
    await db.update(honeywellConnectionsTable)
      .set({ encryptedRefreshToken: encryptSecret(refreshToken, sessionSecret(), HONEYWELL_TOKEN_PURPOSE), updatedAt: new Date() })
      .where(sameLogin(householdId, version));
  },
  async markNeedsReconnect(householdId, version) {
    await db.update(honeywellConnectionsTable)
      .set({ needsReconnect: true, updatedAt: new Date() })
      .where(sameLogin(householdId, version));
  },
};

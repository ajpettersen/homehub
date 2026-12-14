import { db, sonosConnectionsTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { SONOS_TOKEN_PURPOSE, decryptSecret, encryptSecret } from "./hatchCrypto";
import type { SonosTokenStore } from "./sonosClient";

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret) throw new Error("SESSION_SECRET is required to store a Sonos login");
  return secret;
}

export interface SonosConnectionInfo {
  sonosHouseholdId: string;
  needsReconnect: boolean;
  updatedAt: Date;
}

/** What Settings shows. Never includes the token. */
export async function getSonosConnectionInfo(householdId: number): Promise<SonosConnectionInfo | null> {
  const [row] = await db.select({
    sonosHouseholdId: sonosConnectionsTable.sonosHouseholdId,
    needsReconnect: sonosConnectionsTable.needsReconnect,
    updatedAt: sonosConnectionsTable.updatedAt,
  }).from(sonosConnectionsTable).where(eq(sonosConnectionsTable.householdId, householdId)).limit(1);
  return row ?? null;
}

export async function saveSonosConnection(householdId: number, details: {
  sonosHouseholdId: string;
  refreshToken: string;
  connectedBy: string;
}): Promise<void> {
  const values = {
    sonosHouseholdId: details.sonosHouseholdId,
    encryptedRefreshToken: encryptSecret(details.refreshToken, sessionSecret(), SONOS_TOKEN_PURPOSE),
    needsReconnect: false,
    connectedBy: details.connectedBy,
    updatedAt: new Date(),
  };
  await db.insert(sonosConnectionsTable)
    .values({ householdId, ...values })
    .onConflictDoUpdate({ target: sonosConnectionsTable.householdId, set: values });
}

export async function deleteSonosConnection(householdId: number): Promise<void> {
  await db.delete(sonosConnectionsTable).where(eq(sonosConnectionsTable.householdId, householdId));
}

/** The database-backed token store the Sonos session uses. */
export const sonosTokenStore: SonosTokenStore = {
  async load(householdId) {
    const [row] = await db.select({
      encryptedRefreshToken: sonosConnectionsTable.encryptedRefreshToken,
      sonosHouseholdId: sonosConnectionsTable.sonosHouseholdId,
      needsReconnect: sonosConnectionsTable.needsReconnect,
    }).from(sonosConnectionsTable).where(eq(sonosConnectionsTable.householdId, householdId)).limit(1);
    if (!row) return null;
    const refreshToken = decryptSecret(row.encryptedRefreshToken, sessionSecret(), SONOS_TOKEN_PURPOSE);
    // A token that won't decrypt (SESSION_SECRET changed) is as good as revoked.
    if (!refreshToken) {
      // Record it, so Settings says "reconnect" too, not only the screen.
      if (!row.needsReconnect) await sonosTokenStore.markNeedsReconnect(householdId);
      return { refreshToken: "", sonosHouseholdId: row.sonosHouseholdId, needsReconnect: true };
    }
    return { refreshToken, sonosHouseholdId: row.sonosHouseholdId, needsReconnect: row.needsReconnect };
  },
  async saveRefreshToken(householdId, refreshToken) {
    await db.update(sonosConnectionsTable)
      .set({ encryptedRefreshToken: encryptSecret(refreshToken, sessionSecret(), SONOS_TOKEN_PURPOSE), updatedAt: new Date() })
      .where(eq(sonosConnectionsTable.householdId, householdId));
  },
  async saveSonosHouseholdId(householdId, sonosHouseholdId, replacing) {
    // Only over the system it read: a parent who reconnected meanwhile keeps what they chose.
    await db.update(sonosConnectionsTable)
      .set({ sonosHouseholdId, updatedAt: new Date() })
      .where(and(eq(sonosConnectionsTable.householdId, householdId), eq(sonosConnectionsTable.sonosHouseholdId, replacing)));
  },
  async markNeedsReconnect(householdId) {
    await db.update(sonosConnectionsTable)
      .set({ needsReconnect: true, updatedAt: new Date() })
      .where(eq(sonosConnectionsTable.householdId, householdId));
  },
};

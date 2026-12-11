import { db, spotifyConnectionsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { SPOTIFY_TOKEN_PURPOSE, decryptSecret, encryptSecret } from "./hatchCrypto";
import type { SpotifyTokenStore } from "./spotifyClient";

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret) throw new Error("SESSION_SECRET is required to store a Spotify login");
  return secret;
}

export interface SpotifyConnectionInfo {
  displayName: string | null;
  spotifyUserId: string;
  needsReconnect: boolean;
  /** Spotify's granted scopes, space-separated, as saved at connect time. */
  scopes: string;
  updatedAt: Date;
}

/** What Settings shows. Never includes the token. */
export async function getSpotifyConnectionInfo(householdId: number): Promise<SpotifyConnectionInfo | null> {
  const [row] = await db.select({
    displayName: spotifyConnectionsTable.displayName,
    spotifyUserId: spotifyConnectionsTable.spotifyUserId,
    needsReconnect: spotifyConnectionsTable.needsReconnect,
    scopes: spotifyConnectionsTable.scopes,
    updatedAt: spotifyConnectionsTable.updatedAt,
  }).from(spotifyConnectionsTable).where(eq(spotifyConnectionsTable.householdId, householdId)).limit(1);
  return row ?? null;
}

export async function saveSpotifyConnection(householdId: number, details: {
  spotifyUserId: string;
  displayName: string | null;
  refreshToken: string;
  scopes: string;
  connectedBy: string;
}): Promise<void> {
  const values = {
    spotifyUserId: details.spotifyUserId,
    displayName: details.displayName,
    encryptedRefreshToken: encryptSecret(details.refreshToken, sessionSecret(), SPOTIFY_TOKEN_PURPOSE),
    scopes: details.scopes,
    needsReconnect: false,
    connectedBy: details.connectedBy,
    updatedAt: new Date(),
  };
  await db.insert(spotifyConnectionsTable)
    .values({ householdId, ...values })
    .onConflictDoUpdate({ target: spotifyConnectionsTable.householdId, set: values });
}

export async function deleteSpotifyConnection(householdId: number): Promise<void> {
  await db.delete(spotifyConnectionsTable).where(eq(spotifyConnectionsTable.householdId, householdId));
}

/** The database-backed token store the Spotify session uses. */
export const spotifyTokenStore: SpotifyTokenStore = {
  async load(householdId) {
    const [row] = await db.select({
      encryptedRefreshToken: spotifyConnectionsTable.encryptedRefreshToken,
      needsReconnect: spotifyConnectionsTable.needsReconnect,
      spotifyUserId: spotifyConnectionsTable.spotifyUserId,
    }).from(spotifyConnectionsTable).where(eq(spotifyConnectionsTable.householdId, householdId)).limit(1);
    if (!row) return null;
    const refreshToken = decryptSecret(row.encryptedRefreshToken, sessionSecret(), SPOTIFY_TOKEN_PURPOSE);
    // A token that won't decrypt (SESSION_SECRET changed) is as good as revoked.
    if (!refreshToken) return { refreshToken: "", needsReconnect: true, spotifyUserId: row.spotifyUserId };
    return { refreshToken, needsReconnect: row.needsReconnect, spotifyUserId: row.spotifyUserId };
  },
  async saveRefreshToken(householdId, refreshToken) {
    await db.update(spotifyConnectionsTable)
      .set({ encryptedRefreshToken: encryptSecret(refreshToken, sessionSecret(), SPOTIFY_TOKEN_PURPOSE), updatedAt: new Date() })
      .where(eq(spotifyConnectionsTable.householdId, householdId));
  },
  async markNeedsReconnect(householdId) {
    await db.update(spotifyConnectionsTable)
      .set({ needsReconnect: true, updatedAt: new Date() })
      .where(eq(spotifyConnectionsTable.householdId, householdId));
  },
};

import { alexaConnectionsTable, db } from "@workspace/db";
import { eq } from "drizzle-orm";
import { ALEXA_LOGIN_PURPOSE, decryptSecret, encryptSecret } from "./hatchCrypto";
import type { AlexaLogin, AlexaStore } from "./alexaClient";

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret) throw new Error("SESSION_SECRET is required to store an Alexa sign-in");
  return secret;
}

function parseLogin(plain: string | null): AlexaLogin | null {
  if (!plain) return null;
  try {
    const value = JSON.parse(plain) as Partial<AlexaLogin>;
    if (typeof value.refreshToken !== "string" || typeof value.deviceSerial !== "string" || typeof value.cookie !== "string"
      || typeof value.csrf !== "string" || typeof value.cookieAt !== "number") return null;
    return value as AlexaLogin;
  } catch {
    return null;
  }
}

/** What Settings shows. Never includes the login. */
export async function getAlexaConnectionInfo(householdId: number): Promise<{ needsReconnect: boolean; updatedAt: Date } | null> {
  const [row] = await db.select({ needsReconnect: alexaConnectionsTable.needsReconnect, updatedAt: alexaConnectionsTable.updatedAt })
    .from(alexaConnectionsTable).where(eq(alexaConnectionsTable.householdId, householdId)).limit(1);
  return row ?? null;
}

export async function saveAlexaConnection(householdId: number, login: AlexaLogin, connectedBy: string): Promise<void> {
  const values = {
    encryptedLogin: encryptSecret(JSON.stringify(login), sessionSecret(), ALEXA_LOGIN_PURPOSE),
    needsReconnect: false,
    connectedBy,
    updatedAt: new Date(),
  };
  await db.insert(alexaConnectionsTable).values({ householdId, ...values })
    .onConflictDoUpdate({ target: alexaConnectionsTable.householdId, set: values });
}

export async function deleteAlexaConnection(householdId: number): Promise<void> {
  await db.delete(alexaConnectionsTable).where(eq(alexaConnectionsTable.householdId, householdId));
}

/** The database-backed store the Alexa session uses. */
export const alexaStore: AlexaStore = {
  async load(householdId) {
    const [row] = await db.select({ encryptedLogin: alexaConnectionsTable.encryptedLogin, needsReconnect: alexaConnectionsTable.needsReconnect })
      .from(alexaConnectionsTable).where(eq(alexaConnectionsTable.householdId, householdId)).limit(1);
    if (!row) return null;
    const login = parseLogin(decryptSecret(row.encryptedLogin, sessionSecret(), ALEXA_LOGIN_PURPOSE));
    // A login that won't decrypt (SESSION_SECRET changed) is as good as signed out.
    if (!login && !row.needsReconnect) await alexaStore.markNeedsReconnect(householdId);
    return { login, needsReconnect: row.needsReconnect || !login };
  },
  async save(householdId, login) {
    await db.update(alexaConnectionsTable)
      .set({ encryptedLogin: encryptSecret(JSON.stringify(login), sessionSecret(), ALEXA_LOGIN_PURPOSE), updatedAt: new Date() })
      .where(eq(alexaConnectionsTable.householdId, householdId));
  },
  async markNeedsReconnect(householdId) {
    await db.update(alexaConnectionsTable).set({ needsReconnect: true, updatedAt: new Date() })
      .where(eq(alexaConnectionsTable.householdId, householdId));
  },
};

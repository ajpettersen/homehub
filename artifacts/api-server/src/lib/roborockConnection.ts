// The stored Roborock login (roborock_connections, migration 0139). One sealed
// JSON blob per household, encrypted with the purpose "roborock-login-v1"; see
// lib/roborockClient.ts for what's in it. Never a password, a code or a map.

import { db, roborockConnectionsTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { isMissingTable, nullIfMissingTable, readStoredLogin } from "./dbErrors";
import { ROBOROCK_LOGIN_PURPOSE, decryptSecret, encryptSecret } from "./hatchCrypto";
import { parseStoredLogin, type RoborockLogin } from "./roborockClient";

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret) throw new Error("SESSION_SECRET is required to store a Roborock login");
  return secret;
}

export interface RoborockConnectionInfo {
  needsReconnect: boolean;
  updatedAt: Date;
  /** Names and whether HomeHub can talk to each one; never ids or keys. */
  vacuums: Array<{ name: string; model: string | null; supported: boolean }>;
}

/** False until migration 0139 is applied. */
export async function roborockReady(): Promise<boolean> {
  try {
    await db.select({ householdId: roborockConnectionsTable.householdId }).from(roborockConnectionsTable).limit(1);
    return true;
  } catch (err) {
    if (isMissingTable(err)) return false;
    throw err;
  }
}

/** What Settings shows. Never the login. */
export async function getRoborockConnectionInfo(householdId: number): Promise<RoborockConnectionInfo | null> {
  const [row] = (await nullIfMissingTable(db.select({
    encryptedLogin: roborockConnectionsTable.encryptedLogin,
    needsReconnect: roborockConnectionsTable.needsReconnect,
    updatedAt: roborockConnectionsTable.updatedAt,
  }).from(roborockConnectionsTable).where(eq(roborockConnectionsTable.householdId, householdId)).limit(1))) ?? [];
  if (!row) return null;
  const login = openLogin(row.encryptedLogin);
  return {
    needsReconnect: row.needsReconnect || !login,
    updatedAt: row.updatedAt,
    vacuums: (login?.vacuums ?? []).map(vacuum => ({ name: vacuum.name, model: vacuum.model, supported: vacuum.pv === "1.0" })),
  };
}

function openLogin(sealed: string): RoborockLogin | null {
  const text = decryptSecret(sealed, sessionSecret(), ROBOROCK_LOGIN_PURPOSE);
  return text ? parseStoredLogin(text) : null;
}

function seal(login: RoborockLogin): string {
  return encryptSecret(JSON.stringify(login), sessionSecret(), ROBOROCK_LOGIN_PURPOSE);
}

export async function saveRoborockConnection(householdId: number, login: RoborockLogin, connectedBy: string): Promise<void> {
  const values = { encryptedLogin: seal(login), needsReconnect: false, connectedBy, updatedAt: new Date() };
  await db.insert(roborockConnectionsTable)
    .values({ householdId, ...values })
    .onConflictDoUpdate({ target: roborockConnectionsTable.householdId, set: values });
}

export async function deleteRoborockConnection(householdId: number): Promise<void> {
  await db.delete(roborockConnectionsTable).where(eq(roborockConnectionsTable.householdId, householdId));
}

export interface StoredRoborockLogin {
  /** null when it won't open (SESSION_SECRET changed): as good as refused. */
  login: RoborockLogin | null;
  needsReconnect: boolean;
  version: Date;
}

export interface RoborockLoginStore {
  load(householdId: number): Promise<StoredRoborockLogin | null>;
  /** Saves a re-read home (room names) over the login that was loaded, only if it's still that one. */
  update(householdId: number, login: RoborockLogin, version: Date): Promise<void>;
  markNeedsReconnect(householdId: number, version: Date): Promise<void>;
}

// Writes only touch the login that was loaded: if a parent reconnected (or
// disconnected) meanwhile, the row changed and the old result is dropped.
function sameLogin(householdId: number, version: Date) {
  return and(eq(roborockConnectionsTable.householdId, householdId), eq(roborockConnectionsTable.updatedAt, version))!;
}

export const roborockLoginStore: RoborockLoginStore = {
  async load(householdId) {
    const [row] = (await readStoredLogin(db.select({
      encryptedLogin: roborockConnectionsTable.encryptedLogin,
      needsReconnect: roborockConnectionsTable.needsReconnect,
      updatedAt: roborockConnectionsTable.updatedAt,
    }).from(roborockConnectionsTable).where(eq(roborockConnectionsTable.householdId, householdId)).limit(1))) ?? [];
    if (!row) return null;
    const login = openLogin(row.encryptedLogin);
    return { login, needsReconnect: row.needsReconnect || !login, version: row.updatedAt };
  },
  async update(householdId, login, version) {
    await db.update(roborockConnectionsTable)
      .set({ encryptedLogin: seal(login), updatedAt: new Date() })
      .where(sameLogin(householdId, version));
  },
  async markNeedsReconnect(householdId, version) {
    await db.update(roborockConnectionsTable)
      .set({ needsReconnect: true, updatedAt: new Date() })
      .where(sameLogin(householdId, version));
  },
};

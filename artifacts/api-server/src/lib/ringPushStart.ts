// Starts Ring's push listener (lib/ringPushListener.ts) with its real
// dependencies: the households that use it (a working Ring login and at least
// one camera allowed on the wall screen), Google's push service
// (lib/ringPushClient.ts), Ring's token PATCH (lib/ringClient.ts) and a
// Postgres advisory lock so only one server listens at a time.

import { db, newDatabaseClient, ringCamerasTable, ringConnectionsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { RING_TOKEN_PURPOSE, decryptSecret } from "./hatchCrypto";
import { tellRingPushToken, type RingTokenStore } from "./ringClient";
import { McsConnection, registerForPush } from "./ringPushClient";
import { ringPushEnabled, startRingPush, type PushDeps, type PushHousehold, type PushLock, type PushLog } from "./ringPushListener";

type LockClient = ReturnType<typeof newDatabaseClient>;

/**
 * The lock's own connection: never one of the pool's, kept alive at the TCP
 * level, and no connect or query waits more than 10 seconds, so a connection
 * that hangs reads as lost instead of holding the listener up.
 */
const LOCK_CLIENT = { keepAlive: true, keepAliveInitialDelayMillis: 30_000, connectionTimeoutMillis: 10_000, query_timeout: 10_000 };

/** The real lock: pg_try_advisory_lock on a connection of its own, kept for as long as it's held. */
export function postgresPushLock(makeClient: () => LockClient = () => newDatabaseClient(LOCK_CLIENT)): PushLock {
  let client: LockClient | null = null;
  let lostHandler: () => void = () => undefined;
  const drop = () => {
    const held = client;
    client = null;
    // Ending the connection is what releases a session lock.
    void held?.end().catch(() => undefined);
  };
  return {
    async acquire() {
      if (client) return true;
      const candidate = makeClient();
      // A connection that drops emits "error"; unhandled, that would crash the server. The listener stays for
      // the connection's whole life, so even a late error after it was ended is handled.
      candidate.on("error", () => {
        if (client === candidate) {
          drop();
          lostHandler();
        }
      });
      let got = false;
      try {
        await candidate.connect();
        const result = await candidate.query("SELECT pg_try_advisory_lock(hashtext('homehub-ring-push')) AS got");
        got = (result.rows[0] as { got?: unknown } | undefined)?.got === true;
      } catch {
        got = false;
      }
      if (!got) {
        void candidate.end().catch(() => undefined);
        return false;
      }
      client = candidate;
      return true;
    },
    async healthy() {
      const held = client;
      if (!held) return false;
      try {
        await held.query("SELECT 1");
        return true;
      } catch {
        if (client === held) drop();
        return false;
      }
    },
    release() {
      drop();
    },
    onLost(handler) {
      lostHandler = handler;
    },
  };
}

/**
 * The households push is for: a Ring login that works (not marked "needs
 * reconnecting", and its token still opens with this server's secret, so a
 * changed SESSION_SECRET can't send the listener round registering with
 * Google) and at least one camera allowed on the wall screen. Nobody else's
 * alerts are asked for: with no camera on the wall screen there are no
 * Google calls and no PATCH to Ring. The stamp is the login row's time, so a
 * reconnect (from any server) is noticed.
 */
export async function pushHouseholds(): Promise<PushHousehold[]> {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret) return [];
  const [logins, onWall] = await Promise.all([
    db.select({
      householdId: ringConnectionsTable.householdId,
      sealed: ringConnectionsTable.encryptedRefreshToken,
      updatedAt: ringConnectionsTable.updatedAt,
    }).from(ringConnectionsTable).where(eq(ringConnectionsTable.needsReconnect, false)),
    db.selectDistinct({ householdId: ringCamerasTable.householdId }).from(ringCamerasTable).where(eq(ringCamerasTable.onWallScreen, true)),
  ]);
  const withCamera = new Set(onWall.map(row => row.householdId));
  return logins
    .filter(row => withCamera.has(row.householdId) && !!decryptSecret(row.sealed, secret, RING_TOKEN_PURPOSE))
    .map(row => ({ householdId: row.householdId, stamp: String(row.updatedAt.getTime()) }));
}

export function defaultPushDeps(store: RingTokenStore): PushDeps {
  return {
    households: pushHouseholds,
    register: () => registerForPush(),
    connect: (credentials, handlers, memory) => new McsConnection(credentials, handlers, memory),
    tellRing: (householdId, token) => tellRingPushToken(householdId, store, token),
    lock: postgresPushLock(),
    now: Date.now,
  };
}

/** At startup (src/index.ts). Does nothing unless push is enabled here (see lib/ringPushListener.ts). */
export function startRingPushIfEnabled(logger: PushLog, store: RingTokenStore): void {
  if (!ringPushEnabled()) {
    logger.info({ event: "off" }, "Ring push");
    return;
  }
  startRingPush(logger, defaultPushDeps(store));
}

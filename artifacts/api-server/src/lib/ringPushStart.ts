// Starts Ring's push listener (lib/ringPushListener.ts) with its real
// dependencies: the households with a working Ring login, Google's push
// service (lib/ringPushClient.ts), Ring's token PATCH (lib/ringClient.ts) and
// a Postgres advisory lock so only one server listens at a time.

import { db, pool, ringConnectionsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { tellRingPushToken, type RingTokenStore } from "./ringClient";
import { McsConnection, registerForPush } from "./ringPushClient";
import { ringPushEnabled, startRingPush, type PushDeps, type PushLock, type PushLog } from "./ringPushListener";

/** The real lock: pg_try_advisory_lock on a connection kept for as long as it's held. */
export function postgresPushLock(): PushLock {
  const connect = () => pool.connect();
  type Client = Awaited<ReturnType<typeof connect>>;
  let client: Client | null = null;
  let lostHandler: () => void = () => undefined;
  const drop = (destroy: boolean) => {
    const held = client;
    client = null;
    // Destroying the connection is what releases a session lock.
    try { held?.release(destroy); } catch { /* already gone */ }
  };
  return {
    async acquire() {
      if (client) return true;
      const candidate = await connect();
      let got = false;
      // An idle connection that drops emits "error"; unhandled, that would crash the server.
      const onError = () => {
        if (client === candidate) {
          drop(true);
          lostHandler();
        }
      };
      candidate.on("error", onError);
      try {
        const result = await candidate.query("SELECT pg_try_advisory_lock(hashtext('homehub-ring-push')) AS got");
        got = (result.rows[0] as { got?: unknown } | undefined)?.got === true;
      } catch {
        got = false;
      }
      if (!got) {
        candidate.removeListener("error", onError);
        candidate.release();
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
        if (client === held) drop(true);
        return false;
      }
    },
    release() {
      drop(true);
    },
    onLost(handler) {
      lostHandler = handler;
    },
  };
}

async function connectedHouseholds(): Promise<number[]> {
  const rows = await db.select({ householdId: ringConnectionsTable.householdId }).from(ringConnectionsTable).where(eq(ringConnectionsTable.needsReconnect, false));
  return rows.map(row => row.householdId);
}

export function defaultPushDeps(store: RingTokenStore): PushDeps {
  return {
    households: connectedHouseholds,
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

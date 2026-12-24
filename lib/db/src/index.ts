import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import type { Client as PgClient, ClientConfig } from "pg";
import * as schema from "./schema";

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });
export const db = drizzle(pool, { schema });

/**
 * A connection of its own, outside the pool, for something that keeps a
 * session open for a long time (the Ring push listener's advisory lock), so
 * it never holds one of the pool's connections. The caller connects it,
 * listens for its "error" event for as long as it exists, and ends it.
 */
export function newDatabaseClient(options: Omit<ClientConfig, "connectionString"> = {}): PgClient {
  return new pg.Client({ connectionString: process.env.DATABASE_URL, ...options });
}

export * from "./schema";

import { sql } from "drizzle-orm";

/**
 * A double-clicked "Add" sends the same create twice, often less than a
 * second apart. Creates that guard against that take this lock first (held
 * until their transaction ends, so the second waits for the first to commit),
 * then look for an identical row made within DUPLICATE_WINDOW_MS and hand
 * that back instead of inserting another.
 */
export const DUPLICATE_WINDOW_MS = 10_000;

type Locker = { execute: (query: ReturnType<typeof sql>) => Promise<unknown> };

export async function lockCreate(tx: Locker, kind: string, scopeId: number, name: string): Promise<void> {
  const key = `${kind}:${scopeId}:${name.trim().toLowerCase()}`;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
}

export function duplicateWindowStart(now = Date.now()): Date {
  return new Date(now - DUPLICATE_WINDOW_MS);
}

/** Text fields count as the same when both are empty or equal. */
export function sameText(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? "") === (b ?? "");
}

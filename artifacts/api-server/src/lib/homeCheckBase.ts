// Home check: what the visit code (lib/homeChecks.ts) and the walk-through
// code (lib/homeCheckPlans.ts) share: who is asking, what can be said back,
// and finding a home inside the asker's household.
import { and, eq } from "drizzle-orm";
import { db, propertiesTable } from "@workspace/db";
import { isMissingTable } from "./dbErrors";

export interface CheckScope {
  clerkId: string;
  householdId: number;
  propertyIds: number[];
}

export type CheckLog = { info: (fields: object, message: string) => void; warn: (fields: object, message: string) => void };

/** Migration 0133 hasn't been applied yet. */
export class HomeChecksNeedMigration extends Error {
  constructor() { super("home_checks is missing"); this.name = "HomeChecksNeedMigration"; }
}

/** Something the person can be told, with the status to answer. */
export class HomeCheckError extends Error {
  constructor(readonly status: 400 | 404 | 409 | 413 | 429 | 503, message: string) { super(message); this.name = "HomeCheckError"; }
}

export async function migrated<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (isMissingTable(err)) throw new HomeChecksNeedMigration();
    throw err;
  }
}

export async function findProperty(scope: CheckScope, propertyId: number) {
  if (!scope.propertyIds.includes(propertyId)) throw new HomeCheckError(404, "That home isn't one of yours.");
  const [home] = await db.select({ id: propertiesTable.id, name: propertiesTable.name, type: propertiesTable.type, address: propertiesTable.address })
    .from(propertiesTable)
    .where(and(eq(propertiesTable.id, propertyId), eq(propertiesTable.householdId, scope.householdId)));
  if (!home) throw new HomeCheckError(404, "That home isn't one of yours.");
  return home;
}

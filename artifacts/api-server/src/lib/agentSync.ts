/**
 * What the owner's assistant needs to sync (migration 0112):
 *
 * - External ids: the assistant's own id for a workout or maintenance task
 *   (`agent_external_ids`, unique per household), so it can look one up and
 *   never make a duplicate.
 * - Changes: workouts, maintenance tasks, to-do lists and items changed since
 *   a time, plus what was deleted (`agent_deletions`, ids only), one ordered
 *   stream paged with a cursor.
 *
 * Until 0112 is applied the tables and columns are missing: everything here
 * throws AgentSyncNeedsMigration (routes answer 503), and reading an external
 * id quietly gives none, so the app's own pages keep working.
 */
import type { Request } from "express";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { isApprovedLinkedAdultScope } from "../middlewares/requireApprovedHousehold";
import type { PropertyAuthorizationScope } from "./propertyAuthorization";

type Executor = Pick<typeof db, "execute">;

export class AgentSyncNeedsMigration extends Error {
  constructor() { super("AGENT_SYNC_NEEDS_MIGRATION"); }
}
export class ExternalIdTaken extends Error {
  constructor() { super("EXTERNAL_ID_TAKEN"); }
}

export const EXTERNAL_ID_MAX = 200;
export type ExternalKind = "workout" | "maintenance_task";

function pgCode(err: unknown): string | undefined {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = e?.code ?? e?.cause?.code;
  return typeof code === "string" ? code : undefined;
}

/** Missing table (42P01) or column (42703): 0112 hasn't been applied. */
export function isMissingSchema(err: unknown): boolean {
  const code = pgCode(err);
  return code === "42P01" || code === "42703";
}

function rethrow(err: unknown): never {
  if (isMissingSchema(err)) throw new AgentSyncNeedsMigration();
  if (pgCode(err) === "23505") throw new ExternalIdTaken();
  throw err;
}

/**
 * An external id from a request body: `undefined` when not given, `null` to
 * clear it (as is empty text), the trimmed text, or false when it can't be
 * one (not text, over 200 characters, or with control characters).
 */
export function cleanExternalId(value: unknown): string | null | undefined | false {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return null;
  // eslint-disable-next-line no-control-regex
  if (trimmed.length > EXTERNAL_ID_MAX || /[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  return trimmed;
}

/**
 * Who may set, change or clear an external id: the assistant's key, or a
 * parent. A kid's or cleaner's login could otherwise claim or clear one and
 * send the assistant's next sync to the wrong row or make a duplicate.
 */
export function mayWriteExternalIds(req: Request, scope: PropertyAuthorizationScope): boolean {
  return req.homehubAgent === true || isApprovedLinkedAdultScope(scope);
}
export const EXTERNAL_ID_FORBIDDEN = "Only a parent (or the assistant's API key) can set externalId";

export const EXTERNAL_ID_RULE = `externalId must be text of 1 to ${EXTERNAL_ID_MAX} characters (or null to remove it)`;

function column(kind: ExternalKind) {
  return kind === "workout" ? sql.raw(`"workout_id"`) : sql.raw(`"maintenance_task_id"`);
}

/** The external ids of these rows. Empty before 0112 is applied. */
export async function externalIdsFor(kind: ExternalKind, ids: number[], exec: Executor = db): Promise<Map<number, string>> {
  const result = new Map<number, string>();
  if (!ids.length) return result;
  try {
    const rows = await exec.execute(sql`
      SELECT ${column(kind)} AS id, "external_id" FROM "agent_external_ids"
      WHERE "kind" = ${kind} AND ${column(kind)} IN (${sql.join(ids.map(id => sql`${id}`), sql`, `)})
    `);
    for (const row of rows.rows as Array<{ id: number; external_id: string }>) result.set(Number(row.id), row.external_id);
  } catch (err) {
    if (!isMissingSchema(err)) throw err;
  }
  return result;
}

/** The row with this external id in the household, if any. */
export async function findByExternalId(householdId: number, kind: ExternalKind, externalId: string, exec: Executor = db): Promise<number | null> {
  try {
    const rows = await exec.execute(sql`
      SELECT ${column(kind)} AS id FROM "agent_external_ids"
      WHERE "household_id" = ${householdId} AND "kind" = ${kind} AND "external_id" = ${externalId}
      LIMIT 1
    `);
    const row = rows.rows[0] as { id: number } | undefined;
    return row ? Number(row.id) : null;
  } catch (err) {
    rethrow(err);
  }
}

/**
 * Sets (or with null, removes) a row's external id. Run it in the same
 * transaction as the row's own write, so a taken id undoes both.
 */
export async function setExternalId(
  exec: Executor,
  householdId: number,
  kind: ExternalKind,
  recordId: number,
  externalId: string | null,
): Promise<void> {
  try {
    await exec.execute(sql`DELETE FROM "agent_external_ids" WHERE ${column(kind)} = ${recordId}`);
    if (externalId === null) return;
    await exec.execute(sql`
      INSERT INTO "agent_external_ids" ("household_id", "kind", "external_id", ${column(kind)})
      VALUES (${householdId}, ${kind}, ${externalId}, ${recordId})
    `);
  } catch (err) {
    rethrow(err);
  }
}

// ---------------------------------------------------------------------------
// Changes since a time.

export const CHANGES_MAX_DAYS = 90;
export const CHANGES_DEFAULT_LIMIT = 100;
export const CHANGES_MAX_LIMIT = 500;

export type ChangeKind = "workout" | "maintenance_task" | "todo_list" | "todo_item" | "deleted";
export interface ChangeRow { kind: ChangeKind; id: number; changedAt: string }
export interface DeletionRow { id: number; kind: Exclude<ChangeKind, "deleted">; recordId: number; externalId: string | null; deletedAt: string }
interface Cursor { t: string; k: string; i: number }

export function encodeCursor(row: ChangeRow): string {
  return Buffer.from(JSON.stringify({ t: row.changedAt, k: row.kind, i: row.id })).toString("base64url");
}

export function decodeCursor(value: unknown): Cursor | null | "bad" {
  if (value === undefined || value === "") return null;
  if (typeof value !== "string" || value.length > 200) return "bad";
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Cursor;
    const kinds = ["workout", "maintenance_task", "todo_list", "todo_item", "deleted"];
    if (typeof parsed?.t !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/.test(parsed.t)) return "bad";
    if (!kinds.includes(parsed.k) || !Number.isSafeInteger(parsed.i) || parsed.i < 0) return "bad";
    return parsed;
  } catch {
    return "bad";
  }
}

/** `since` as a Date: an ISO time with a zone, no more than 90 days back. */
export function parseSince(value: unknown, now = Date.now()): Date | "missing" | "bad" | "too_old" {
  if (value === undefined || value === "") return "missing";
  if (typeof value !== "string" || value.length > 40) return "bad";
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/.test(value)) return "bad";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "bad";
  if (now - date.valueOf() > CHANGES_MAX_DAYS * 24 * 60 * 60_000) return "too_old";
  return date;
}

const UTC_TEXT = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;

/**
 * One page of changes after `since` (and after `cursor`, if given), oldest
 * first, ordered by (time, kind, id). Scoped to the household and to the
 * properties the account may see.
 */
export async function listChanges(input: {
  householdId: number;
  propertyIds: number[];
  since: Date;
  cursor: Cursor | null;
  limit: number;
}, exec: Executor = db): Promise<{ rows: ChangeRow[]; hasMore: boolean }> {
  const props = input.propertyIds.length ? input.propertyIds : [0];
  const propList = sql.join(props.map(id => sql`${id}`), sql`, `);
  const since = input.since.toISOString();
  const after = input.cursor
    ? sql`AND (changed_at, kind, id) > (${input.cursor.t}::timestamptz, ${input.cursor.k}, ${input.cursor.i}::bigint)`
    : sql``;
  try {
    const result = await exec.execute(sql`
      SELECT kind, id, to_char(changed_at AT TIME ZONE 'UTC', ${sql.raw(UTC_TEXT)}) AS changed_at FROM (
        SELECT 'workout'::text AS kind, w.id::bigint AS id, w.updated_at AS changed_at
          FROM workouts w JOIN family_members fm ON fm.id = w.member_id
          WHERE fm.household_id = ${input.householdId} AND w.updated_at > ${since}::timestamptz
        UNION ALL
        SELECT 'maintenance_task', t.id::bigint, t.updated_at
          FROM maintenance_tasks t
          WHERE t.property_id IN (${propList}) AND t.updated_at > ${since}::timestamptz
        UNION ALL
        SELECT 'todo_list', l.id::bigint, l.updated_at
          FROM todo_lists l
          WHERE l.household_id = ${input.householdId} AND (l.property_id IS NULL OR l.property_id IN (${propList}))
            AND l.updated_at > ${since}::timestamptz
        UNION ALL
        SELECT 'todo_item', i.id::bigint, i.updated_at
          FROM todo_items i JOIN todo_lists l ON l.id = i.list_id
          WHERE l.household_id = ${input.householdId} AND (l.property_id IS NULL OR l.property_id IN (${propList}))
            AND i.updated_at > ${since}::timestamptz
        UNION ALL
        SELECT 'deleted', d.id, d.deleted_at
          FROM agent_deletions d
          WHERE d.household_id = ${input.householdId} AND d.deleted_at > ${since}::timestamptz
      ) AS changes
      WHERE true ${after}
      ORDER BY changed_at, kind, id
      LIMIT ${input.limit + 1}
    `);
    const rows = (result.rows as Array<{ kind: ChangeKind; id: string | number; changed_at: string }>).map(row => ({
      kind: row.kind,
      id: Number(row.id),
      changedAt: row.changed_at,
    }));
    return { rows: rows.slice(0, input.limit), hasMore: rows.length > input.limit };
  } catch (err) {
    rethrow(err);
  }
}

export async function loadDeletions(householdId: number, ids: number[], exec: Executor = db): Promise<DeletionRow[]> {
  if (!ids.length) return [];
  try {
    const result = await exec.execute(sql`
      SELECT id, kind, record_id, external_id, to_char(deleted_at AT TIME ZONE 'UTC', ${sql.raw(UTC_TEXT)}) AS deleted_at
      FROM agent_deletions
      WHERE household_id = ${householdId} AND id IN (${sql.join(ids.map(id => sql`${id}`), sql`, `)})
      ORDER BY deleted_at, id
    `);
    return (result.rows as Array<{ id: string; kind: DeletionRow["kind"]; record_id: number; external_id: string | null; deleted_at: string }>).map(row => ({
      id: Number(row.id), kind: row.kind, recordId: Number(row.record_id), externalId: row.external_id, deletedAt: row.deleted_at,
    }));
  } catch (err) {
    rethrow(err);
  }
}

const lastPrune = new Map<number, number>();
/** Drops deletion records older than 90 days, at most hourly per household. Never throws. */
export async function pruneDeletions(householdId: number, now = Date.now(), exec: Executor = db): Promise<void> {
  if ((lastPrune.get(householdId) ?? 0) > now - 60 * 60_000) return;
  lastPrune.set(householdId, now);
  try {
    await exec.execute(sql`
      DELETE FROM agent_deletions
      WHERE household_id = ${householdId} AND deleted_at < now() - make_interval(days => ${CHANGES_MAX_DAYS})
    `);
  } catch {
    // Pruning can wait for the next hour.
  }
}

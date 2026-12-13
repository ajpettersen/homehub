// House projects (Tasks → Projects & to-dos; migration 0102).
//
// Every household gets one ready-made "House projects" to-do list, made the
// first time the Tasks page asks for its lists and never again
// (todo_project_lists has one row per household). Any to-do item can have
// steps (a checklist) and notes; the page shows an item with steps as a
// project with a progress count. Nothing here changes todo_lists or
// todo_items, so before the migration runs every reader here answers "no
// projects" and the page works as it did.
//
// The wall screen's voice model may read the House projects list only
// (houseProjectsForVoice): titles, steps left and due dates. Never notes,
// owners, or any other list (adults' personal to-dos stay out).

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  db,
  familyMembersTable,
  todoItemNotesTable,
  todoItemStepsTable,
  todoItemsTable,
  todoListsTable,
  todoProjectListsTable,
} from "@workspace/db";
import { isMissingTable } from "./dbErrors";

type Db = typeof db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type Executor = Db | Tx;

export const HOUSE_PROJECTS_NAME = "House projects";
export const STEP_MAX_LENGTH = 200;
export const STEPS_PER_ITEM_MAX = 50;
export const NOTES_MAX_LENGTH = 4000;
/** Open projects the voice read lists. */
export const VOICE_PROJECTS_MAX = 15;

/** The migration hasn't been applied: steps and notes can't be saved yet. */
export class ProjectsNeedMigration extends Error {
  constructor() {
    super("Migration 0102 hasn't been applied");
    this.name = "ProjectsNeedMigration";
  }
}

async function orMigration<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (isMissingTable(err)) throw new ProjectsNeedMigration();
    throw err;
  }
}

/** The household's House projects list id, without making one. null when there is none (or before the migration). */
export async function houseProjectsListId(householdId: number, exec: Executor = db): Promise<number | null> {
  try {
    const [row] = await exec.select({ listId: todoProjectListsTable.listId })
      .from(todoProjectListsTable)
      .where(eq(todoProjectListsTable.householdId, householdId))
      .limit(1);
    return row?.listId ?? null;
  } catch (err) {
    if (isMissingTable(err)) return null;
    throw err;
  }
}

/**
 * The household's House projects list id, making the list the first time.
 * A per-household advisory lock plus the one-row-per-household key mean two
 * requests at once still make exactly one list. null before the migration.
 */
export async function ensureHouseProjectsList(householdId: number, exec: Executor = db): Promise<number | null> {
  // Outside the transaction first: a missing table would abort it.
  try {
    const [row] = await exec.select({ listId: todoProjectListsTable.listId })
      .from(todoProjectListsTable)
      .where(eq(todoProjectListsTable.householdId, householdId))
      .limit(1);
    if (row) return row.listId;
  } catch (err) {
    if (isMissingTable(err)) return null;
    throw err;
  }
  return exec.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"house_projects:" + householdId}))`);
    const [found] = await tx.select({ listId: todoProjectListsTable.listId })
      .from(todoProjectListsTable)
      .where(eq(todoProjectListsTable.householdId, householdId))
      .limit(1);
    if (found) return found.listId;
    const [list] = await tx.insert(todoListsTable)
      .values({ householdId, name: HOUSE_PROJECTS_NAME })
      .returning({ id: todoListsTable.id });
    await tx.insert(todoProjectListsTable).values({ householdId, listId: list.id });
    return list.id;
  });
}

export interface StepCount { total: number; done: number; hasNotes: boolean }

/** Step progress and whether there are notes, per item. Empty before the migration. */
export async function projectCounts(itemIds: number[], exec: Executor = db): Promise<Map<number, StepCount>> {
  const counts = new Map<number, StepCount>();
  if (itemIds.length === 0) return counts;
  try {
    const steps = await exec.select({
      itemId: todoItemStepsTable.itemId,
      total: sql<number>`count(*)::int`,
      done: sql<number>`count(case when ${todoItemStepsTable.completed} then 1 end)::int`,
    }).from(todoItemStepsTable)
      .where(inArray(todoItemStepsTable.itemId, itemIds))
      .groupBy(todoItemStepsTable.itemId);
    const notes = await exec.select({ itemId: todoItemNotesTable.itemId })
      .from(todoItemNotesTable)
      .where(inArray(todoItemNotesTable.itemId, itemIds));
    for (const row of steps) counts.set(row.itemId, { total: row.total, done: row.done, hasNotes: false });
    for (const row of notes) {
      const current = counts.get(row.itemId) ?? { total: 0, done: 0, hasNotes: false };
      counts.set(row.itemId, { ...current, hasNotes: true });
    }
  } catch (err) {
    if (!isMissingTable(err)) throw err;
  }
  return counts;
}

export interface StepRow { id: number; itemId: number; content: string; completed: boolean; sortOrder: number }

const STEP_COLUMNS = {
  id: todoItemStepsTable.id,
  itemId: todoItemStepsTable.itemId,
  content: todoItemStepsTable.content,
  completed: todoItemStepsTable.completed,
  sortOrder: todoItemStepsTable.sortOrder,
};

/** An item's notes and steps; `available` is false before the migration. Callers check access to the item first. */
export async function loadProject(itemId: number, exec: Executor = db): Promise<{ available: boolean; notes: string | null; steps: StepRow[] }> {
  try {
    const steps = await exec.select(STEP_COLUMNS).from(todoItemStepsTable)
      .where(eq(todoItemStepsTable.itemId, itemId))
      .orderBy(asc(todoItemStepsTable.sortOrder), asc(todoItemStepsTable.id));
    const [note] = await exec.select({ notes: todoItemNotesTable.notes }).from(todoItemNotesTable)
      .where(eq(todoItemNotesTable.itemId, itemId)).limit(1);
    return { available: true, notes: note?.notes ?? null, steps };
  } catch (err) {
    if (isMissingTable(err)) return { available: false, notes: null, steps: [] };
    throw err;
  }
}

/** Step text: one line, trimmed. null when empty or too long. */
export function cleanStep(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!text || text.length > STEP_MAX_LENGTH) return null;
  return text;
}

/** Notes: kept as typed (line breaks allowed), trimmed. "" clears them; undefined means invalid. */
export function cleanNotes(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  if (text.length > NOTES_MAX_LENGTH) return undefined;
  return text === "" ? null : text;
}

/** Saves (or clears) an item's notes. */
export async function saveNotes(itemId: number, notes: string | null, exec: Executor = db): Promise<void> {
  await orMigration((async () => {
    if (notes === null) {
      await exec.delete(todoItemNotesTable).where(eq(todoItemNotesTable.itemId, itemId));
      return;
    }
    await exec.insert(todoItemNotesTable).values({ itemId, notes })
      .onConflictDoUpdate({ target: todoItemNotesTable.itemId, set: { notes, updatedAt: new Date() } });
  })());
}

/** Adds a step at the end. "too_many" past STEPS_PER_ITEM_MAX. */
export async function addStep(itemId: number, content: string, exec: Executor = db): Promise<StepRow | "too_many"> {
  return orMigration(exec.transaction(async tx => {
    // One add at a time per item, so the count and the order can't race.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"todo_steps:" + itemId}))`);
    const [{ total, last }] = await tx.select({
      total: sql<number>`count(*)::int`,
      last: sql<number>`coalesce(max(${todoItemStepsTable.sortOrder}), 0)::int`,
    }).from(todoItemStepsTable).where(eq(todoItemStepsTable.itemId, itemId));
    if (total >= STEPS_PER_ITEM_MAX) return "too_many" as const;
    const [step] = await tx.insert(todoItemStepsTable)
      .values({ itemId, content, sortOrder: last + 1 })
      .returning(STEP_COLUMNS);
    return step;
  }));
}

/**
 * Who may reach a list: its household, and its property when it has one.
 * `role` "cleaner" (a cleaner account) never reaches the House projects list.
 */
export interface ListScope { householdId: number; propertyIds: number[]; role?: string }

function canReach(list: { householdId: number; propertyId: number | null }, scope: ListScope): boolean {
  return list.householdId === scope.householdId && (list.propertyId === null || scope.propertyIds.includes(list.propertyId));
}

/**
 * True when this list is the House projects list and the person is a cleaner:
 * the owner chose to keep projects (and their notes) from cleaner accounts
 * (2026-12-13). Every to-do route checks it; their other lists are unaffected.
 */
export async function hiddenFromScope(listId: number, scope: ListScope, exec: Executor = db): Promise<boolean> {
  if (scope.role !== "cleaner") return false;
  return (await houseProjectsListId(scope.householdId, exec)) === listId;
}

/** The item, when it's on a list the person can reach (the same rule as the item routes); otherwise null. */
export async function resolveAccessibleItem(itemId: number, scope: ListScope, exec: Executor = db): Promise<{ id: number; listId: number } | null> {
  const [row] = await exec
    .select({ id: todoItemsTable.id, listId: todoItemsTable.listId, householdId: todoListsTable.householdId, propertyId: todoListsTable.propertyId })
    .from(todoItemsTable)
    .innerJoin(todoListsTable, eq(todoItemsTable.listId, todoListsTable.id))
    .where(eq(todoItemsTable.id, itemId))
    .limit(1);
  if (!row || !canReach(row, scope) || (await hiddenFromScope(row.listId, scope, exec))) return null;
  return { id: row.id, listId: row.listId };
}

/** The step, when its item is on a list the person can reach; otherwise null. */
export async function resolveAccessibleStep(stepId: number, scope: ListScope, exec: Executor = db): Promise<StepRow | null> {
  const [row] = await orMigration(exec.select({
    step: STEP_COLUMNS,
    listId: todoListsTable.id,
    householdId: todoListsTable.householdId,
    propertyId: todoListsTable.propertyId,
  }).from(todoItemStepsTable)
    .innerJoin(todoItemsTable, eq(todoItemStepsTable.itemId, todoItemsTable.id))
    .innerJoin(todoListsTable, eq(todoItemsTable.listId, todoListsTable.id))
    .where(eq(todoItemStepsTable.id, stepId))
    .limit(1));
  if (!row || !canReach(row, scope) || (await hiddenFromScope(row.listId, scope, exec))) return null;
  return row.step;
}

export async function updateStep(stepId: number, changes: { content?: string; completed?: boolean }, exec: Executor = db): Promise<StepRow | null> {
  const [step] = await orMigration(exec.update(todoItemStepsTable)
    .set(changes)
    .where(eq(todoItemStepsTable.id, stepId))
    .returning(STEP_COLUMNS));
  return step ?? null;
}

/** Moves a step one place up or down among its item's steps. */
export async function moveStep(stepId: number, direction: "up" | "down", exec: Executor = db): Promise<void> {
  await orMigration(exec.transaction(async tx => {
    const [step] = await tx.select(STEP_COLUMNS).from(todoItemStepsTable).where(eq(todoItemStepsTable.id, stepId)).limit(1);
    if (!step) return;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"todo_steps:" + step.itemId}))`);
    const steps = await tx.select(STEP_COLUMNS).from(todoItemStepsTable)
      .where(eq(todoItemStepsTable.itemId, step.itemId))
      .orderBy(asc(todoItemStepsTable.sortOrder), asc(todoItemStepsTable.id));
    const index = steps.findIndex(row => row.id === stepId);
    const other = direction === "up" ? index - 1 : index + 1;
    if (index < 0 || other < 0 || other >= steps.length) return;
    [steps[index], steps[other]] = [steps[other], steps[index]];
    // Renumber the whole item so equal sort orders can't stall a move.
    for (const [position, row] of steps.entries()) {
      if (row.sortOrder !== position + 1) {
        await tx.update(todoItemStepsTable).set({ sortOrder: position + 1 }).where(eq(todoItemStepsTable.id, row.id));
      }
    }
  }));
}

export async function deleteStep(stepId: number, exec: Executor = db): Promise<void> {
  await orMigration(exec.delete(todoItemStepsTable).where(eq(todoItemStepsTable.id, stepId)));
}

/** True when the family member is a parent in this household (a project's owner must be an adult). */
export async function isHouseholdAdult(memberId: number, householdId: number, exec: Executor = db): Promise<boolean> {
  const [member] = await exec.select({ id: familyMembersTable.id }).from(familyMembersTable)
    .where(and(eq(familyMembersTable.id, memberId), eq(familyMembersTable.householdId, householdId), eq(familyMembersTable.role, "parent")))
    .limit(1);
  return Boolean(member);
}

// ---------------------------------------------------------------------------
// The voice read (household_info topic "projects")

export interface VoiceProjectRow {
  title: string;
  dueDate: string | null;
  steps: Array<{ text: string; done: boolean }>;
}

/**
 * Open projects on the household's House projects list only: title, due date
 * and steps. Never notes, owners or any other list. Named columns only.
 * Does not make the list. Empty before the migration.
 */
export async function houseProjectsForVoice(householdId: number, exec: Executor = db): Promise<{ open: VoiceProjectRow[]; doneCount: number }> {
  const listId = await houseProjectsListId(householdId, exec);
  if (listId === null) return { open: [], doneCount: 0 };
  const items = await exec.select({
    id: todoItemsTable.id,
    title: todoItemsTable.content,
    dueDate: todoItemsTable.dueDate,
  }).from(todoItemsTable)
    .innerJoin(todoListsTable, eq(todoItemsTable.listId, todoListsTable.id))
    .where(and(eq(todoItemsTable.listId, listId), eq(todoListsTable.householdId, householdId), eq(todoItemsTable.completed, false)))
    .orderBy(sql`${todoItemsTable.dueDate} asc nulls last`, asc(todoItemsTable.id))
    .limit(VOICE_PROJECTS_MAX);
  const [{ doneCount }] = await exec.select({ doneCount: sql<number>`count(*)::int` })
    .from(todoItemsTable)
    .innerJoin(todoListsTable, eq(todoItemsTable.listId, todoListsTable.id))
    .where(and(eq(todoItemsTable.listId, listId), eq(todoListsTable.householdId, householdId), eq(todoItemsTable.completed, true)));
  const open = items;
  const steps = open.length === 0 ? [] : await exec.select({
    itemId: todoItemStepsTable.itemId,
    text: todoItemStepsTable.content,
    done: todoItemStepsTable.completed,
  }).from(todoItemStepsTable)
    .where(inArray(todoItemStepsTable.itemId, open.map(item => item.id)))
    .orderBy(asc(todoItemStepsTable.sortOrder), asc(todoItemStepsTable.id))
    .catch(err => { if (isMissingTable(err)) return []; throw err; });
  return {
    open: open.map(item => ({
      title: item.title,
      dueDate: item.dueDate ?? null,
      steps: steps.filter(step => step.itemId === item.id).map(step => ({ text: step.text, done: step.done })),
    })),
    doneCount,
  };
}

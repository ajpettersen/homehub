// Maintenance supplies: what the household keeps on hand for upkeep
// (filters, softener salt, batteries), linked to the tasks that use them.
// Marking a linked task done asks "how many now?"; at or below the low point
// the supply goes on the shopping list (never ordered). Migration 0108.
//
// Access: supplies belong to the household. A supply with a property is seen
// by anyone who can see that property; one without a property is the whole
// household's and is seen by family accounts only (a cleaner's scope is
// limited to the places they clean). Adding, editing, deleting and linking
// are for family accounts; a cleaner who marks a linked task done can still
// say how many are left, since they're the one holding the box.
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  db,
  groceryItemsTable,
  groceryListsTable,
  maintenanceSuppliesTable,
  maintenanceSupplyDismissalsTable,
  maintenanceTasksTable,
  maintenanceTaskSuppliesTable,
  propertiesTable,
  type MaintenanceSupply,
} from "@workspace/db";
import { isMissingTable } from "./dbErrors";
import { storeForNewItem } from "./groceryStoreMemory";

type Db = typeof db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type Executor = Db | Tx;

export interface SupplyScope {
  householdId: number;
  propertyIds: number[];
  role: "family" | "cleaner";
}

export const SUPPLY_LIMITS = {
  name: 120,
  partNumber: 120,
  unit: 30,
  buyLink: 500,
  quantity: 9999,
  uses: 99,
  perHousehold: 200,
} as const;

/** The migration hasn't been applied yet. Routes answer 503 with a plain message. */
export class SuppliesNeedMigration extends Error {
  constructor() {
    super("Supplies aren't switched on yet.");
    this.name = "SuppliesNeedMigration";
  }
}

async function migrated<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (isMissingTable(err)) throw new SuppliesNeedMigration();
    throw err;
  }
}

/**
 * A read that comes back empty before the migration. Inside a transaction it
 * runs in a savepoint, so the missing table doesn't abort the caller's work.
 */
async function readOr<T>(ex: Executor, fallback: T, read: (q: Executor) => Promise<T>): Promise<T> {
  try {
    return ex === db ? await read(ex) : await (ex as Tx).transaction(savepoint => read(savepoint));
  } catch (err) {
    if (isMissingTable(err)) return fallback;
    throw err;
  }
}

// ── input cleaning (pure) ─────────────────────────────────────────────────────

export interface SupplyInput {
  name: string;
  partNumber: string | null;
  quantity: number;
  unit: string;
  lowPoint: number | null;
  buyLink: string | null;
  propertyId: number | null;
}

const plainText = (value: unknown, max: number): string | null => {
  if (typeof value !== "string") return null;
  // One line, no control characters.
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : null;
};

const wholeNumber = (value: unknown, max: number): number | null | "bad" => {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "string" ? Number(value.trim()) : value;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > max) return "bad";
  return n;
};

/** Only an http(s) link to a public-looking host; anything else is refused rather than stored. */
export function cleanBuyLink(value: unknown): string | null | "bad" {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || value.length > SUPPLY_LIMITS.buyLink) return "bad";
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return "bad";
    if (url.username || url.password) return "bad";
    if (!url.hostname.includes(".")) return "bad";
    const normalised = url.toString();
    return normalised.length > SUPPLY_LIMITS.buyLink ? "bad" : normalised;
  } catch {
    return "bad";
  }
}

/**
 * A supply as typed in the form, checked. `partial` is for edits: missing
 * fields stay as they are. Returns an error sentence for the person on failure.
 */
export function cleanSupplyInput(
  raw: unknown,
  partial: boolean,
): { ok: true; value: Partial<SupplyInput> } | { ok: false; error: string } {
  const body = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const value: Partial<SupplyInput> = {};
  const has = (key: string) => Object.prototype.hasOwnProperty.call(body, key);

  if (!partial || has("name")) {
    const name = plainText(body.name, SUPPLY_LIMITS.name);
    if (!name) return { ok: false, error: "Give the supply a name." };
    value.name = name;
  }
  if (has("partNumber")) value.partNumber = plainText(body.partNumber, SUPPLY_LIMITS.partNumber);
  if (!partial || has("quantity")) {
    const quantity = wholeNumber(body.quantity, SUPPLY_LIMITS.quantity);
    if (quantity === "bad") return { ok: false, error: `How many on hand should be a whole number from 0 to ${SUPPLY_LIMITS.quantity}.` };
    value.quantity = quantity ?? 0;
  }
  if (has("unit")) value.unit = plainText(body.unit, SUPPLY_LIMITS.unit) ?? "";
  if (has("lowPoint")) {
    const lowPoint = wholeNumber(body.lowPoint, SUPPLY_LIMITS.quantity);
    if (lowPoint === "bad") return { ok: false, error: `The low point should be a whole number from 0 to ${SUPPLY_LIMITS.quantity}.` };
    value.lowPoint = lowPoint;
  }
  if (has("buyLink")) {
    const link = cleanBuyLink(body.buyLink);
    if (link === "bad") return { ok: false, error: "The store link should be a web address starting with https://." };
    value.buyLink = link;
  }
  if (has("propertyId")) {
    if (body.propertyId === null || body.propertyId === "") value.propertyId = null;
    else {
      const id = Number(body.propertyId);
      if (!Number.isInteger(id)) return { ok: false, error: "Pick a place for this supply." };
      value.propertyId = id;
    }
  }
  return { ok: true, value };
}

/** A count typed in the done dialog: a whole number 0–9999, or null for skip. */
export function cleanSupplyCount(value: unknown): number | null | "bad" {
  return wholeNumber(value, SUPPLY_LIMITS.quantity);
}

/** Low (at or below the low point) or out (none left). */
export function supplyStatus(supply: Pick<MaintenanceSupply, "quantity" | "lowPoint">): "out" | "low" | "ok" {
  if (supply.quantity <= 0) return "out";
  if (supply.lowPoint !== null && supply.quantity <= supply.lowPoint) return "low";
  return "ok";
}

/** What the done dialog prefills: what's left after this task, never below 0. */
export function countAfterUse(quantity: number, uses: number): number {
  return Math.max(0, quantity - uses);
}

/** The count at or below the low point (and lowered by this completion) puts it on the shopping list. */
export function shouldGoOnShoppingList(previous: number, next: number, lowPoint: number | null): boolean {
  return lowPoint !== null && next <= lowPoint && next < previous;
}

// ── suggestions (pure) ────────────────────────────────────────────────────────

export interface SupplySuggestion {
  name: string;
  unit: string;
  uses: number;
}

/**
 * A supply a task obviously uses, from its title, for the one-tap "track
 * supplies for this" prompt. Only the plain cases: filters, softener salt,
 * batteries, bulbs. Anything else gets no suggestion.
 */
export function suggestSupplyForTask(title: string): SupplySuggestion | null {
  const t = title.toLowerCase();
  if (/\bsalt\b/.test(t)) return { name: "Water softener salt", unit: "bags", uses: 1 };
  if (/filter/.test(t)) {
    if (/(fridge|refrigerator|ice maker)/.test(t)) return { name: "Fridge water filter", unit: "filters", uses: 1 };
    if (/(range hood|hood|vent hood)/.test(t)) return null; // washed, not replaced
    if (/(clean|wash|rinse)\b/.test(t) && !/(replace|change|swap)/.test(t)) return null;
    if (/(water|whole[- ]house|sediment|well)/.test(t)) return { name: "Water filter cartridge", unit: "cartridges", uses: 1 };
    if (/humidifier/.test(t)) return { name: "Humidifier filter", unit: "filters", uses: 1 };
    if (/(furnace|hvac|air|ac\b|a\/c|return)/.test(t)) return { name: "Furnace filter", unit: "filters", uses: 1 };
    return { name: "Filter", unit: "filters", uses: 1 };
  }
  if (/batter(y|ies)/.test(t)) {
    if (/(smoke|co\b|carbon monoxide|detector|alarm)/.test(t)) return { name: "9V batteries", unit: "batteries", uses: 1 };
    return { name: "Batteries", unit: "batteries", uses: 1 };
  }
  if (/\b(bulbs?|light bulb)\b/.test(t)) return { name: "Light bulbs", unit: "bulbs", uses: 1 };
  return null;
}

// ── reads ─────────────────────────────────────────────────────────────────────

/** Which supplies this account may see: its properties, plus household-wide ones for family. */
function visibleTo(scope: SupplyScope) {
  const propertyMatch = scope.propertyIds.length
    ? inArray(maintenanceSuppliesTable.propertyId, scope.propertyIds)
    : sql`false`;
  return and(
    eq(maintenanceSuppliesTable.householdId, scope.householdId),
    scope.role === "family" ? or(isNull(maintenanceSuppliesTable.propertyId), propertyMatch) : propertyMatch,
  );
}

export function supplyJson(supply: MaintenanceSupply) {
  return {
    id: String(supply.id),
    propertyId: supply.propertyId === null ? null : String(supply.propertyId),
    name: supply.name,
    partNumber: supply.partNumber,
    quantity: supply.quantity,
    unit: supply.unit,
    lowPoint: supply.lowPoint,
    buyLink: supply.buyLink,
    status: supplyStatus(supply),
    updatedAt: supply.updatedAt.toISOString(),
  };
}

/** Everything the Supplies section needs: supplies, which task uses which, and dismissed suggestions. */
export async function loadSupplies(scope: SupplyScope, ex: Executor = db) {
  return migrated((async () => {
    const supplies = await ex.select().from(maintenanceSuppliesTable)
      .where(visibleTo(scope))
      .orderBy(asc(maintenanceSuppliesTable.name), asc(maintenanceSuppliesTable.id));
    const tasks = scope.propertyIds.length
      ? await ex.select({ id: maintenanceTasksTable.id, title: maintenanceTasksTable.title, propertyId: maintenanceTasksTable.propertyId })
        .from(maintenanceTasksTable)
        .where(inArray(maintenanceTasksTable.propertyId, scope.propertyIds))
      : [];
    const taskIds = tasks.map(task => task.id);
    const supplyIds = new Set(supplies.map(s => s.id));
    const links = taskIds.length
      ? (await ex.select().from(maintenanceTaskSuppliesTable)
        .where(inArray(maintenanceTaskSuppliesTable.taskId, taskIds)))
        .filter(link => supplyIds.has(link.supplyId))
      : [];
    const dismissed = taskIds.length
      ? await ex.select({ taskId: maintenanceSupplyDismissalsTable.taskId }).from(maintenanceSupplyDismissalsTable)
        .where(inArray(maintenanceSupplyDismissalsTable.taskId, taskIds))
      : [];
    // "Track supplies for this": tasks with an obvious supply, not linked or
    // dismissed. Family accounts only (they're the ones who can link). A
    // supply already kept with the same name is offered instead of a new one.
    const linkedTasks = new Set(links.map(link => link.taskId));
    const dismissedTasks = new Set(dismissed.map(row => row.taskId));
    const suggestions = scope.role !== "family" ? [] : tasks.flatMap(task => {
      if (linkedTasks.has(task.id) || dismissedTasks.has(task.id)) return [];
      const suggestion = suggestSupplyForTask(task.title);
      if (!suggestion) return [];
      const existing = supplies.find(supply =>
        supply.name.toLowerCase() === suggestion.name.toLowerCase()
        && (supply.propertyId === null || supply.propertyId === task.propertyId));
      return [{ taskId: String(task.id), ...suggestion, existingSupplyId: existing ? String(existing.id) : null }];
    });
    return {
      supplies: supplies.map(supplyJson),
      links: links.map(link => ({ taskId: String(link.taskId), supplyId: String(link.supplyId), uses: link.uses })),
      dismissedTaskIds: dismissed.map(row => String(row.taskId)),
      suggestions,
      canEdit: scope.role === "family",
    };
  })());
}

export async function findVisibleSupply(scope: SupplyScope, id: number, ex: Executor = db): Promise<MaintenanceSupply | null> {
  const [supply] = await migrated(ex.select().from(maintenanceSuppliesTable)
    .where(and(eq(maintenanceSuppliesTable.id, id), visibleTo(scope))).limit(1));
  return supply ?? null;
}

async function findVisibleTask(scope: SupplyScope, id: number, ex: Executor) {
  if (!scope.propertyIds.length) return null;
  const [task] = await ex.select({ id: maintenanceTasksTable.id, propertyId: maintenanceTasksTable.propertyId })
    .from(maintenanceTasksTable)
    .where(and(eq(maintenanceTasksTable.id, id), inArray(maintenanceTasksTable.propertyId, scope.propertyIds)))
    .limit(1);
  return task ?? null;
}

// ── writes ────────────────────────────────────────────────────────────────────

export class SupplyError extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404 | 409) {
    super(message);
    this.name = "SupplyError";
  }
}

function requireFamily(scope: SupplyScope) {
  if (scope.role !== "family") throw new SupplyError("Only family accounts can change supplies.", 403);
}

function checkProperty(scope: SupplyScope, propertyId: number | null | undefined) {
  if (propertyId === null || propertyId === undefined) return;
  if (!scope.propertyIds.includes(propertyId)) throw new SupplyError("That place isn't part of this household.", 403);
}

export async function createSupply(scope: SupplyScope, input: Partial<SupplyInput>, ex: Executor = db) {
  requireFamily(scope);
  checkProperty(scope, input.propertyId);
  return migrated((async () => {
    const [{ count }] = await ex.select({ count: sql<number>`count(*)::int` }).from(maintenanceSuppliesTable)
      .where(eq(maintenanceSuppliesTable.householdId, scope.householdId));
    if (count >= SUPPLY_LIMITS.perHousehold) throw new SupplyError(`That's the most supplies HomeHub keeps (${SUPPLY_LIMITS.perHousehold}).`, 409);
    const [saved] = await ex.insert(maintenanceSuppliesTable).values({
      householdId: scope.householdId,
      propertyId: input.propertyId ?? null,
      name: input.name!,
      partNumber: input.partNumber ?? null,
      quantity: input.quantity ?? 0,
      unit: input.unit ?? "",
      lowPoint: input.lowPoint === undefined ? 1 : input.lowPoint,
      buyLink: input.buyLink ?? null,
    }).returning();
    return saved;
  })());
}

export async function updateSupply(scope: SupplyScope, id: number, input: Partial<SupplyInput>, ex: Executor = db) {
  requireFamily(scope);
  checkProperty(scope, input.propertyId);
  return migrated((async () => {
    const existing = await findVisibleSupply(scope, id, ex);
    if (!existing) throw new SupplyError("That supply isn't here any more.", 404);
    const [saved] = await ex.update(maintenanceSuppliesTable)
      .set({ ...input, updatedAt: new Date() })
      .where(eq(maintenanceSuppliesTable.id, id))
      .returning();
    // A supply moved to one place can't stay linked to another place's task.
    if (input.propertyId !== undefined && input.propertyId !== null) {
      const links = await ex.select({ taskId: maintenanceTaskSuppliesTable.taskId, propertyId: maintenanceTasksTable.propertyId })
        .from(maintenanceTaskSuppliesTable)
        .innerJoin(maintenanceTasksTable, eq(maintenanceTasksTable.id, maintenanceTaskSuppliesTable.taskId))
        .where(eq(maintenanceTaskSuppliesTable.supplyId, id));
      const stale = links.filter(link => link.propertyId !== input.propertyId).map(link => link.taskId);
      if (stale.length) await ex.delete(maintenanceTaskSuppliesTable).where(inArray(maintenanceTaskSuppliesTable.taskId, stale));
    }
    return saved;
  })());
}

export async function deleteSupply(scope: SupplyScope, id: number, ex: Executor = db) {
  requireFamily(scope);
  return migrated((async () => {
    const existing = await findVisibleSupply(scope, id, ex);
    if (!existing) throw new SupplyError("That supply isn't here any more.", 404);
    await ex.delete(maintenanceSuppliesTable).where(eq(maintenanceSuppliesTable.id, id));
  })());
}

/** Link a task to a supply (or unlink with supplyId null). The supply must be the task's place's or the household's. */
export async function setTaskSupply(
  scope: SupplyScope,
  taskId: number,
  supplyId: number | null,
  uses: number,
  ex: Executor = db,
) {
  requireFamily(scope);
  if (!Number.isInteger(uses) || uses < 1 || uses > SUPPLY_LIMITS.uses) {
    throw new SupplyError(`Uses each time should be 1 to ${SUPPLY_LIMITS.uses}.`, 400);
  }
  return migrated((async () => {
    const task = await findVisibleTask(scope, taskId, ex);
    if (!task) throw new SupplyError("That task isn't here any more.", 404);
    if (supplyId === null) {
      await ex.delete(maintenanceTaskSuppliesTable).where(eq(maintenanceTaskSuppliesTable.taskId, taskId));
      return null;
    }
    const supply = await findVisibleSupply(scope, supplyId, ex);
    if (!supply) throw new SupplyError("That supply isn't here any more.", 404);
    if (supply.propertyId !== null && supply.propertyId !== task.propertyId) {
      throw new SupplyError("That supply belongs to another place.", 400);
    }
    await ex.insert(maintenanceTaskSuppliesTable).values({ taskId, supplyId, uses })
      .onConflictDoUpdate({ target: maintenanceTaskSuppliesTable.taskId, set: { supplyId, uses } });
    return { taskId: String(taskId), supplyId: String(supplyId), uses };
  })());
}

export async function dismissSuggestion(scope: SupplyScope, taskId: number, ex: Executor = db) {
  requireFamily(scope);
  return migrated((async () => {
    const task = await findVisibleTask(scope, taskId, ex);
    if (!task) throw new SupplyError("That task isn't here any more.", 404);
    await ex.insert(maintenanceSupplyDismissalsTable).values({ taskId }).onConflictDoNothing();
  })());
}

// ── the shopping list ─────────────────────────────────────────────────────────

/** The name that goes on the shopping list: the supply's name, plus its size or part number if the name lacks it. */
export function shoppingName(supply: Pick<MaintenanceSupply, "name" | "partNumber">): string {
  const part = supply.partNumber?.trim();
  if (!part || supply.name.toLowerCase().includes(part.toLowerCase())) return supply.name;
  return `${supply.name} (${part})`.slice(0, 200);
}

export interface ShoppingAdd {
  listId: number;
  listName: string;
  /** False when it was already on the list, unchecked. */
  added: boolean;
  itemName: string;
}

/**
 * Puts a supply on the household's shopping list (household section): a list
 * at the supply's place with "grocer" or "shopping" in its name (Groceries,
 * Weekly Shopping), else its oldest, else the
 * same at the household's other places, else a new "Shopping List" at the
 * place. Any of the household's lists, not only the account's: a cleaner who
 * uses the cabin's last filter should put it where the family shops from.
 * Already on the list (unchecked) means nothing changes; checked off earlier
 * means it comes back. Nothing is ever ordered.
 */
export async function addSupplyToShoppingList(
  scope: SupplyScope,
  supply: Pick<MaintenanceSupply, "name" | "partNumber">,
  propertyId: number,
  ex: Executor = db,
): Promise<ShoppingAdd | null> {
  const householdPlaces = (await ex.select({ id: propertiesTable.id }).from(propertiesTable)
    .where(eq(propertiesTable.householdId, scope.householdId))).map(row => row.id);
  if (!householdPlaces.includes(propertyId)) return null;
  const lists = await ex.select({
    id: groceryListsTable.id,
    name: groceryListsTable.name,
    propertyId: groceryListsTable.propertyId,
    storeId: groceryListsTable.storeId,
  }).from(groceryListsTable)
    .where(inArray(groceryListsTable.propertyId, householdPlaces))
    .orderBy(asc(groceryListsTable.id));
  const preferred = (candidates: typeof lists) =>
    candidates.find(list => /(grocer|shopping)/i.test(list.name)) ?? candidates[0];
  let list = preferred(lists.filter(l => l.propertyId === propertyId)) ?? preferred(lists);
  if (!list) {
    [list] = await ex.insert(groceryListsTable).values({ name: "Shopping List", propertyId })
      .returning({ id: groceryListsTable.id, name: groceryListsTable.name, propertyId: groceryListsTable.propertyId, storeId: groceryListsTable.storeId });
  }
  const itemName = shoppingName(supply);
  const key = itemName.trim().toLowerCase();
  const store = await storeForNewItem(scope.householdId, itemName, list.storeId, ex);
  // Two supplies' completions at once can't both add it. Two-key form, so it
  // never collides with other features' single-number locks.
  await ex.execute(sql`SELECT pg_advisory_xact_lock(hashtext('maintenance-supply-list'), ${list.id})`);
  const [existing] = await ex.select().from(groceryItemsTable)
    .where(and(eq(groceryItemsTable.listId, list.id), sql`lower(btrim(${groceryItemsTable.name})) = ${key}`))
    .limit(1);
  if (existing && !existing.checked) return { listId: list.id, listName: list.name, added: false, itemName: existing.name };
  if (existing) {
    await ex.update(groceryItemsTable).set({ checked: false }).where(eq(groceryItemsTable.id, existing.id));
  } else {
    await ex.insert(groceryItemsTable).values({
      listId: list.id,
      name: itemName,
      quantity: null,
      category: "household",
      addedBy: "Maintenance supplies",
      storeId: store.storeId,
    });
  }
  return { listId: list.id, listName: list.name, added: true, itemName };
}

// ── marking a task done ───────────────────────────────────────────────────────

export interface SupplyUpdate {
  supply: ReturnType<typeof supplyJson>;
  previous: number;
  shoppingList: ShoppingAdd | null;
}

/** The supply a task uses, for the done dialog's "you have about N". Null before the migration. */
export async function supplyForTask(scope: SupplyScope, taskId: number, ex: Executor = db) {
  return readOr(ex, null, async q => {
    const [row] = await q.select({ supply: maintenanceSuppliesTable, uses: maintenanceTaskSuppliesTable.uses })
      .from(maintenanceTaskSuppliesTable)
      .innerJoin(maintenanceSuppliesTable, eq(maintenanceSuppliesTable.id, maintenanceTaskSuppliesTable.supplyId))
      .where(and(eq(maintenanceTaskSuppliesTable.taskId, taskId), visibleTo(scope)))
      .limit(1);
    return row ?? null;
  });
}

/**
 * After a task is marked done with "how many now?" answered: sets the count
 * on the supply the task uses (the link decides which, never the browser),
 * and when it's at or below the low point puts it on the shopping list.
 * Null when the task uses no supply (or before the migration).
 */
export async function recordSupplyCount(
  scope: SupplyScope,
  task: { id: number; propertyId: number },
  count: number,
  ex: Executor = db,
): Promise<SupplyUpdate | null> {
  const run = async (tx: Tx): Promise<SupplyUpdate | null> => {
    // Not supplyForTask: its missing-table catch would leave this
    // transaction aborted. A missing table throws to the catch below instead.
    const [linked] = await tx.select({ supplyId: maintenanceTaskSuppliesTable.supplyId })
      .from(maintenanceTaskSuppliesTable)
      .innerJoin(maintenanceSuppliesTable, eq(maintenanceSuppliesTable.id, maintenanceTaskSuppliesTable.supplyId))
      .where(and(eq(maintenanceTaskSuppliesTable.taskId, task.id), visibleTo(scope)))
      .limit(1);
    if (!linked) return null;
    const [locked] = await tx.select().from(maintenanceSuppliesTable)
      .where(eq(maintenanceSuppliesTable.id, linked.supplyId)).for("update").limit(1);
    if (!locked) return null;
    const [saved] = await tx.update(maintenanceSuppliesTable)
      .set({ quantity: count, updatedAt: new Date() })
      .where(eq(maintenanceSuppliesTable.id, locked.id))
      .returning();
    const shoppingList = shouldGoOnShoppingList(locked.quantity, count, locked.lowPoint)
      ? await addSupplyToShoppingList(scope, saved, saved.propertyId ?? task.propertyId, tx)
      : null;
    return { supply: supplyJson(saved), previous: locked.quantity, shoppingList };
  };
  try {
    return ex === db ? await db.transaction(run) : await (ex as Tx).transaction(run);
  } catch (err) {
    if (isMissingTable(err)) return null;
    throw err;
  }
}

/** For the AI assistant's snapshot: name, count and place. Empty before the migration. */
export async function suppliesForAssistant(scope: SupplyScope, ex: Executor = db) {
  return readOr(ex, [], q => q.select({
      name: maintenanceSuppliesTable.name,
      partNumber: maintenanceSuppliesTable.partNumber,
      quantity: maintenanceSuppliesTable.quantity,
      unit: maintenanceSuppliesTable.unit,
      lowPoint: maintenanceSuppliesTable.lowPoint,
      propertyName: propertiesTable.name,
    }).from(maintenanceSuppliesTable)
      .leftJoin(propertiesTable, eq(propertiesTable.id, maintenanceSuppliesTable.propertyId))
      .where(visibleTo(scope))
      .orderBy(asc(maintenanceSuppliesTable.name))
      .limit(60));
}

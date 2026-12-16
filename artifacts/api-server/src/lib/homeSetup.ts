/**
 * Quick setup for home maintenance and kids' chores (`/home-setup`): saved
 * answers, the proposed list, and adding a reviewed list in one go. The
 * rules (questions, catalogue, "already have it") live in homeSetupAnswers,
 * homeSetupCatalog and homeSetupMatch, which need no database.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  choresTable,
  db,
  familyMembersTable,
  homeSetupAnswersTable,
  kidRoutinesTable,
  kioskSettingsTable,
  maintenanceTasksTable,
  propertiesTable,
} from "@workspace/db";
import { KIDS_BY_AGE } from "./chorePoints";
import { parseRoutineInput, saveRoutine, type Executor } from "./kidRoutines";
import { canonicalizeMaintenanceTitle } from "./maintenanceCanonicalization";
import { getMaintenanceCatalogItem, inferMaintenanceCatalogKey } from "./maintenanceCatalog";
import { addMaintenanceDays, isDateOnly } from "./maintenanceDates";
import {
  ageOn,
  cleanHomeAnswers,
  cleanName,
  cleanKidsAnswers,
  climateFromLatitude,
  defaultHomeAnswers,
  type HomeAnswers,
  type KidsAnswers,
} from "./homeSetupAnswers";
import {
  CHORE_CATALOG,
  CHORE_KEYS,
  choresFor,
  proposeChores,
  proposeMaintenance,
  proposeRoutines,
  type HouseFacts,
  type Kid,
} from "./homeSetupCatalog";
import { findExisting } from "./homeSetupMatch";

export class HomeSetupNeedsMigration extends Error {}
/** A request the parent can fix: said back to them as is. */
export class HomeSetupInputError extends Error {}

function missingTable(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "42P01" || e?.cause?.code === "42P01";
}

async function orNeedsMigration<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (missingTable(err)) throw new HomeSetupNeedsMigration("Migration 0096 hasn't been applied");
    throw err;
  }
}

export const homePart = (propertyId: number) => `home:${propertyId}`;
export const KIDS_PART = "kids";

interface Household { householdId: number; propertyIds: number[] }

async function climateGuess(householdId: number) {
  const row = await db.select({ latitude: kioskSettingsTable.latitude }).from(kioskSettingsTable)
    .where(eq(kioskSettingsTable.householdId, householdId)).limit(1)
    .then(rows => rows[0] ?? null)
    .catch(() => null); // before the weather columns exist: no guess
  return climateFromLatitude(row?.latitude ?? null);
}

async function properties(scope: Household) {
  if (!scope.propertyIds.length) return [];
  return db.select({ id: propertiesTable.id, name: propertiesTable.name, type: propertiesTable.type })
    .from(propertiesTable).where(inArray(propertiesTable.id, scope.propertyIds))
    .orderBy(propertiesTable.createdAt, propertiesTable.id);
}

async function members(householdId: number) {
  return db.select({ id: familyMembersTable.id, name: familyMembersTable.name, role: familyMembersTable.role, birthDate: familyMembersTable.birthDate })
    .from(familyMembersTable).where(eq(familyMembersTable.householdId, householdId)).orderBy(...KIDS_BY_AGE);
}

async function savedRows(householdId: number) {
  return orNeedsMigration(() => db.select().from(homeSetupAnswersTable).where(eq(homeSetupAnswersTable.householdId, householdId)));
}

/** Everything the questions need, with saved answers or sensible starting ones. */
export async function readHomeSetup(scope: Household, today: string) {
  const [homes, people, climate] = await Promise.all([properties(scope), members(scope.householdId), climateGuess(scope.householdId)]);
  let rows: Awaited<ReturnType<typeof savedRows>> = [];
  let ready = true;
  try {
    rows = await savedRows(scope.householdId);
  } catch (err) {
    if (!(err instanceof HomeSetupNeedsMigration)) throw err;
    ready = false;
  }
  const row = (part: string) => rows.find(r => r.part === part);
  const kids: Kid[] = people.filter(p => p.role === "child").map(p => ({ id: p.id, name: p.name, age: ageOn(p.birthDate, today) }));
  const homeAnswers = homes.map(home => {
    const saved = row(homePart(home.id));
    const fallback = defaultHomeAnswers(home.type, climate);
    return {
      id: home.id,
      name: home.name,
      type: home.type,
      answers: saved ? cleanHomeAnswers(saved.answers, fallback) : fallback,
      saved: !!saved,
      addedAt: saved?.addedAt?.toISOString() ?? null,
    };
  });
  const kidsRow = row(KIDS_PART);
  const kidsAnswers = cleanKidsAnswers(kidsRow?.answers ?? {}, kids.map(kid => kid.id), CHORE_KEYS);
  for (const kid of kids) {
    if (kidsAnswers.kids[String(kid.id)].age === null) kidsAnswers.kids[String(kid.id)].age = kid.age;
  }
  const facts = houseFacts(people, homeAnswers.map(home => home.answers));
  return {
    ready,
    today,
    climateGuessed: climate.guessed,
    homes: homeAnswers,
    kids,
    kidsAnswers,
    kidsSaved: !!kidsRow,
    kidsAddedAt: kidsRow?.addedAt?.toISOString() ?? null,
    houseFacts: facts,
    choreCatalog: CHORE_CATALOG.map(chore => ({
      key: chore.key, title: chore.title, frequency: chore.frequency, minAge: chore.minAge,
      offered: choresFor(18, facts).some(offered => offered.key === chore.key),
    })),
  };
}

function houseFacts(people: { role: string }[], homes: HomeAnswers[]): HouseFacts {
  return {
    pets: people.some(person => person.role === "pet"),
    lawn: homes.some(home => home.outside.includes("lawn")),
    snow: homes.some(home => home.outside.includes("snow") || home.winters === "cold"),
  };
}

async function ownedProperty(scope: Household, propertyId: unknown, ex: Executor = db) {
  const id = Number(propertyId);
  if (!Number.isInteger(id) || !scope.propertyIds.includes(id)) throw new HomeSetupInputError("Pick one of your homes.");
  const [home] = await ex.select({ id: propertiesTable.id, type: propertiesTable.type }).from(propertiesTable).where(eq(propertiesTable.id, id)).limit(1);
  if (!home) throw new HomeSetupInputError("Pick one of your homes.");
  return home;
}

async function cleanHome(scope: Household & { householdId: number }, propertyId: unknown, raw: unknown) {
  const home = await ownedProperty(scope, propertyId);
  return { home, answers: cleanHomeAnswers(raw, defaultHomeAnswers(home.type, await climateGuess(scope.householdId))) };
}

async function kidsOf(householdId: number, today: string) {
  const people = await members(householdId);
  return {
    people,
    kids: people.filter(p => p.role === "child").map(p => ({ id: p.id, name: p.name, age: ageOn(p.birthDate, today) })),
  };
}

async function homeAnswersForFacts(scope: Household): Promise<HomeAnswers[]> {
  const homes = await properties(scope);
  const climate = await climateGuess(scope.householdId);
  let rows: Awaited<ReturnType<typeof savedRows>> = [];
  try {
    rows = await savedRows(scope.householdId);
  } catch (err) {
    if (!(err instanceof HomeSetupNeedsMigration)) throw err;
  }
  return homes.map(home => {
    const saved = rows.find(r => r.part === homePart(home.id));
    const fallback = defaultHomeAnswers(home.type, climate);
    return saved ? cleanHomeAnswers(saved.answers, fallback) : fallback;
  });
}

/** Saves one part's answers as the parent leaves a screen. */
export async function saveAnswers(scope: Household, by: string, body: { part?: unknown; propertyId?: unknown; answers?: unknown }, today: string) {
  let part: string;
  let answers: HomeAnswers | KidsAnswers;
  if (body.part === "home") {
    const cleaned = await cleanHome(scope, body.propertyId, body.answers);
    part = homePart(cleaned.home.id);
    answers = cleaned.answers;
  } else if (body.part === "kids") {
    const { kids } = await kidsOf(scope.householdId, today);
    part = KIDS_PART;
    answers = cleanKidsAnswers(body.answers, kids.map(kid => kid.id), CHORE_KEYS);
  } else {
    throw new HomeSetupInputError("Say which part these answers are for.");
  }
  await orNeedsMigration(() => db.insert(homeSetupAnswersTable)
    .values({ householdId: scope.householdId, part, answers, updatedBy: by })
    .onConflictDoUpdate({
      target: [homeSetupAnswersTable.householdId, homeSetupAnswersTable.part],
      set: { answers, updatedBy: by, updatedAt: new Date() },
    }));
  return answers;
}

/**
 * "Do you have another place to look after?": the household's cabin, made if
 * there isn't one yet. Two taps (or two parents at once) still give one
 * cabin: it runs under a per-household lock and reuses any existing cabin.
 */
export async function addOtherPlace(scope: Household, body: { name?: unknown }, ex: Executor = db) {
  const name = cleanName(body.name, 60) || "Cabin";
  return ex.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('home-setup-place'), ${scope.householdId})`);
    const [existing] = await tx.select({ id: propertiesTable.id, name: propertiesTable.name }).from(propertiesTable)
      .where(and(eq(propertiesTable.householdId, scope.householdId), eq(propertiesTable.type, "cabin")))
      .orderBy(propertiesTable.createdAt, propertiesTable.id).limit(1);
    if (existing) return { id: existing.id, name: existing.name, created: false };
    const [created] = await tx.insert(propertiesTable)
      .values({ householdId: scope.householdId, name, type: "cabin", icon: "mountain" })
      .returning({ id: propertiesTable.id, name: propertiesTable.name });
    return { id: created.id, name: created.name, created: true };
  });
}

/** The proposed list for these answers (nothing is saved). */
export async function previewHomeSetup(scope: Household, body: { part?: unknown; propertyId?: unknown; answers?: unknown }, today: string) {
  if (body.part === "home") {
    const { home, answers } = await cleanHome(scope, body.propertyId, body.answers);
    const existing = await db.select({ title: maintenanceTasksTable.title }).from(maintenanceTasksTable)
      .where(eq(maintenanceTasksTable.propertyId, home.id));
    return { maintenance: proposeMaintenance(answers, today, existing.map(task => task.title)) };
  }
  if (body.part === "kids") {
    const { people, kids } = await kidsOf(scope.householdId, today);
    const answers = cleanKidsAnswers(body.answers, kids.map(kid => kid.id), CHORE_KEYS);
    const facts = houseFacts(people, await homeAnswersForFacts(scope));
    const [chores, routines] = await Promise.all([existingChores(kids.map(kid => kid.id), scope.propertyIds), existingRoutines(scope.householdId)]);
    return {
      chores: proposeChores(kids, answers, facts, today, chores),
      routines: proposeRoutines(kids, answers, routines),
    };
  }
  throw new HomeSetupInputError("Say which part to set up.");
}

async function existingChores(kidIds: number[], propertyIds: number[], ex: Pick<typeof db, "select"> = db) {
  if (!propertyIds.length) return [];
  const rows = await ex.select({ title: choresTable.title, assigneeId: choresTable.assigneeId, upForGrabs: choresTable.upForGrabs })
    .from(choresTable).where(inArray(choresTable.propertyId, propertyIds));
  // A kid's own chores, and the family's unassigned ones (not "up for grabs" postings).
  return rows.filter(row => row.assigneeId === null ? !row.upForGrabs : kidIds.includes(row.assigneeId));
}

async function existingRoutines(householdId: number, ex: Pick<typeof db, "select"> = db) {
  return ex.select({ name: kidRoutinesTable.name, memberId: kidRoutinesTable.memberId })
    .from(kidRoutinesTable).where(eq(kidRoutinesTable.householdId, householdId));
}

// ── Adding ───────────────────────────────────────────────────────────────

export const ADD_LIMITS = { maintenance: 150, chores: 200, routines: 20 } as const;
const MAINTENANCE_CATEGORIES = new Set(["filter", "water", "seasonal", "appliance", "yard", "other", "cleaning", "vehicle"]);
const CHORE_FREQUENCIES = new Set(["daily", "weekly", "biweekly", "monthly"]);
const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** One line of plain text (control characters become spaces). */
function text(raw: unknown): string {
  return typeof raw === "string" ? raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";
}

function list(raw: unknown, max: number, what: string): unknown[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new HomeSetupInputError(`${what} must be a list.`);
  if (raw.length > max) throw new HomeSetupInputError(`Add at most ${max} ${what} at a time.`);
  return raw;
}

/** A date the parent may pick: from yesterday to four years out. */
function dueDate(raw: unknown, today: string): string {
  if (!isDateOnly(raw) || raw < addMaintenanceDays(today, -1) || raw > addMaintenanceDays(today, 4 * 366)) {
    throw new HomeSetupInputError("A due date is missing or too far off.");
  }
  return raw;
}

interface MaintenanceInput { title: string; description: string | null; category: string; frequencyDays: number; nextDueDate: string }
interface ChoreInput { title: string; memberId: number; frequency: string; points: number; rewardCents: number; dueDate: string }

function parseMaintenance(raw: unknown, today: string): MaintenanceInput {
  const item = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const title = text(item.title);
  if (!title || title.length > 120) throw new HomeSetupInputError("Each task needs a name (up to 120 characters).");
  const description = text(item.description);
  if (description.length > 300) throw new HomeSetupInputError("A note is too long.");
  const category = typeof item.category === "string" && MAINTENANCE_CATEGORIES.has(item.category) ? item.category : null;
  if (!category) throw new HomeSetupInputError("A task has an unknown kind.");
  const frequencyDays = Number(item.frequencyDays);
  if (!Number.isInteger(frequencyDays) || frequencyDays < 1 || frequencyDays > 3650) throw new HomeSetupInputError("How often must be from 1 day to 10 years.");
  return { title, description: description || null, category, frequencyDays, nextDueDate: dueDate(item.nextDueDate, today) };
}

function parseChore(raw: unknown, today: string): ChoreInput {
  const item = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const title = text(item.title);
  if (!title || title.length > 120) throw new HomeSetupInputError("Each chore needs a name (up to 120 characters).");
  const memberId = Number(item.memberId);
  if (!Number.isInteger(memberId) || memberId <= 0) throw new HomeSetupInputError("Each chore needs a kid.");
  const frequency = typeof item.frequency === "string" && CHORE_FREQUENCIES.has(item.frequency) ? item.frequency : null;
  if (!frequency) throw new HomeSetupInputError("A chore has an unknown repeat.");
  const points = Number(item.points ?? 0);
  if (!Number.isInteger(points) || points < 0 || points > 1000) throw new HomeSetupInputError("Stars are a whole number from 0 to 1000.");
  const rewardCents = Number(item.rewardCents ?? 0);
  if (!Number.isInteger(rewardCents) || rewardCents < 0 || rewardCents > 10_000) throw new HomeSetupInputError("Pay is from $0 to $100.");
  return { title, memberId, frequency, points, rewardCents, dueDate: dueDate(item.dueDate, today) };
}

export interface AddResult {
  added: { maintenance: number; chores: number; routines: number };
  /** Titles skipped because something like them was already there. */
  skipped: string[];
}

/**
 * Adds a reviewed list in one transaction: everything or nothing. The same
 * `requestId` again (a retry after a lost response) returns the first
 * result without adding anything; anything that looks like an existing item
 * (or an earlier one in the same list) is skipped, checked again here with
 * the property locked, so two parents adding at once can't double up.
 */
export async function addHomeSetup(
  scope: Household,
  by: string,
  body: { part?: unknown; propertyId?: unknown; requestId?: unknown; maintenance?: unknown; chores?: unknown; routines?: unknown },
  today: string,
  ex: Executor = db,
): Promise<AddResult & { repeated: boolean }> {
  const requestId = typeof body.requestId === "string" && REQUEST_ID.test(body.requestId) ? body.requestId : null;
  if (!requestId) throw new HomeSetupInputError("Missing request id.");
  let part: string;
  let propertyId: number | null = null;
  let maintenance: MaintenanceInput[] = [];
  let chores: ChoreInput[] = [];
  let routines: ReturnType<typeof parseRoutineInput>[] = [];
  if (body.part === "home") {
    propertyId = (await ownedProperty(scope, body.propertyId, ex)).id;
    part = homePart(propertyId);
    maintenance = list(body.maintenance, ADD_LIMITS.maintenance, "tasks").map(item => parseMaintenance(item, today));
  } else if (body.part === "kids") {
    part = KIDS_PART;
    if (!scope.propertyIds.length) throw new HomeSetupInputError("Add a home in Settings first.");
    chores = list(body.chores, ADD_LIMITS.chores, "chores").map(item => parseChore(item, today));
    routines = list(body.routines, ADD_LIMITS.routines, "routines").map(item => parseRoutineInput(item));
    const bad = routines.find(routine => !routine.ok);
    if (bad && !bad.ok) throw new HomeSetupInputError(bad.error);
  } else {
    throw new HomeSetupInputError("Say which part to add.");
  }

  return orNeedsMigration(() => ex.transaction(async tx => {
    await tx.insert(homeSetupAnswersTable).values({ householdId: scope.householdId, part, updatedBy: by }).onConflictDoNothing();
    const [row] = await tx.select().from(homeSetupAnswersTable)
      .where(and(eq(homeSetupAnswersTable.householdId, scope.householdId), eq(homeSetupAnswersTable.part, part)))
      .for("update");
    if (row?.lastAddRequestId === requestId && row.lastAddResult) {
      return { ...(row.lastAddResult as AddResult), repeated: true };
    }

    const result: AddResult = { added: { maintenance: 0, chores: 0, routines: 0 }, skipped: [] };

    if (propertyId !== null) {
      // The same lock the one-at-a-time add takes, so they can't race.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${propertyId})`);
      const current = await tx.select({ title: maintenanceTasksTable.title, canonicalKey: maintenanceTasksTable.canonicalKey })
        .from(maintenanceTasksTable).where(eq(maintenanceTasksTable.propertyId, propertyId));
      const titles = current.map(task => task.title);
      const canonical = new Set(current.map(task => canonicalizeMaintenanceTitle(task.title)));
      const keys = new Set(current.map(task => task.canonicalKey ?? inferMaintenanceCatalogKey(task.title)).filter(Boolean));
      for (const item of maintenance) {
        const inferred = inferMaintenanceCatalogKey(item.title);
        const catalogItem = inferred ? getMaintenanceCatalogItem(inferred) : undefined;
        if (findExisting(item, titles) || canonical.has(canonicalizeMaintenanceTitle(item.title)) || (inferred && keys.has(inferred))) {
          result.skipped.push(item.title);
          continue;
        }
        await tx.insert(maintenanceTasksTable).values({
          title: item.title,
          // The app's controlled catalogue owns a key's title and repeat, so
          // only an untouched catalogue job carries one.
          canonicalKey: catalogItem && catalogItem.title === item.title && catalogItem.frequencyDays === item.frequencyDays ? catalogItem.key : null,
          description: item.description,
          propertyId,
          category: item.category,
          frequencyDays: item.frequencyDays,
          scheduleType: "recurring",
          isCompleted: false,
          isCleanerTask: false,
          startDate: item.nextDueDate,
          nextDueDate: item.nextDueDate,
        });
        titles.push(item.title);
        canonical.add(canonicalizeMaintenanceTitle(item.title));
        if (inferred) keys.add(inferred);
        result.added.maintenance += 1;
      }
    }

    if (part === KIDS_PART) {
      const kidRows = await tx.select({ id: familyMembersTable.id }).from(familyMembersTable)
        .where(and(eq(familyMembersTable.householdId, scope.householdId), eq(familyMembersTable.role, "child")));
      const kidIds = kidRows.map(kid => kid.id);
      if (chores.some(chore => !kidIds.includes(chore.memberId))) throw new HomeSetupInputError("A chore is for someone who isn't one of your kids.");
      // Chores live on the main home (the first house), like the rest of the family's.
      const homes = scope.propertyIds.length === 0 ? [] : await tx.select({ id: propertiesTable.id, type: propertiesTable.type }).from(propertiesTable)
        .where(inArray(propertiesTable.id, scope.propertyIds)).orderBy(propertiesTable.createdAt, propertiesTable.id);
      const choreHomeRow = homes.find(home => home.type === "house") ?? homes[0];
      if (!choreHomeRow && chores.length > 0) throw new HomeSetupInputError("Add a home first: chores belong to a home.");
      const choreHome = choreHomeRow?.id ?? 0;
      const current = await existingChores(kidIds, scope.propertyIds, tx);
      for (const chore of chores) {
        const theirs = current.filter(row => row.assigneeId === chore.memberId || row.assigneeId === null).map(row => row.title);
        if (findExisting(chore, theirs)) {
          result.skipped.push(chore.title);
          continue;
        }
        await tx.insert(choresTable).values({
          title: chore.title,
          assigneeId: chore.memberId,
          propertyId: choreHome,
          frequency: chore.frequency,
          dueDate: chore.dueDate,
          points: chore.points,
          rewardCents: chore.rewardCents,
          bundleItems: [],
          status: "open",
        });
        current.push({ title: chore.title, assigneeId: chore.memberId, upForGrabs: false });
        result.added.chores += 1;
      }
      const currentRoutines = await existingRoutines(scope.householdId, tx);
      for (const parsed of routines) {
        if (!parsed.ok) continue;
        const routine = parsed.value;
        if (findExisting({ title: routine.name }, currentRoutines.filter(r => r.memberId === routine.memberId).map(r => r.name))) {
          result.skipped.push(routine.name);
          continue;
        }
        const saved = await saveRoutine(tx, { householdId: scope.householdId, input: routine, by });
        if (saved.kind === "noKid") throw new HomeSetupInputError("A routine is for someone who isn't one of your kids.");
        if (saved.kind !== "ok") throw new HomeSetupInputError("That's more routines than a family can have. Remove some first.");
        currentRoutines.push({ name: routine.name, memberId: routine.memberId });
        result.added.routines += 1;
      }
    }

    await tx.update(homeSetupAnswersTable)
      .set({ lastAddRequestId: requestId, lastAddResult: result, addedAt: new Date(), updatedBy: by })
      .where(and(eq(homeSetupAnswersTable.householdId, scope.householdId), eq(homeSetupAnswersTable.part, part)));
    return { ...result, repeated: false };
  }));
}

import { babysitterInfoTable, db, familyMembersTable, peopleTable } from "@workspace/db";
import { and, eq, inArray, isNotNull } from "drizzle-orm";

// Babysitter info: instructions and phone numbers parents write in the app,
// shown on the wall screen's Babysitter tab only while a parent has it on.
// The wall screen has no sign-in, so `kioskBabysitterView` is the whole of
// what it can see: the sections a parent filled in, and name + label + phone
// for the contacts a parent picked. Never addresses, emails or notes.

export const BABYSITTER_SECTIONS = [
  { key: "bedtime", title: "Bedtimes" },
  { key: "routine", title: "Routines" },
  { key: "food", title: "Meals & snacks" },
  { key: "allergies", title: "Allergies" },
  { key: "medications", title: "Medications" },
  { key: "rules", title: "House rules" },
  { key: "wifi", title: "Wi-Fi" },
  { key: "where", title: "Where things are" },
  { key: "emergency", title: "In an emergency" },
] as const;
export type BabysitterSectionKey = typeof BABYSITTER_SECTIONS[number]["key"];

export const SECTION_MAX_CHARS = 800;
export const MAX_CONTACTS = 12;
export const CONTACT_LABEL_MAX = 30;
/** "On until…" can be at most this far ahead; longer means "on until I turn it off". */
export const SHOW_UNTIL_MAX_MS = 7 * 24 * 60 * 60_000;
export const POISON_CONTROL_PHONE = "1-800-222-1222";

export type ShownMode = "off" | "on" | "until";
export interface BabysitterSection { key: BabysitterSectionKey; text: string }
export interface BabysitterContactPick { personId: number; label: string }
export interface BabysitterInfo {
  sections: BabysitterSection[];
  contacts: BabysitterContactPick[];
  show911: boolean;
  showPoisonControl: boolean;
  shownMode: ShownMode;
  shownUntil: Date | null;
}

export const EMPTY_BABYSITTER_INFO: BabysitterInfo = {
  sections: [], contacts: [], show911: true, showPoisonControl: true, shownMode: "off", shownUntil: null,
};

const SECTION_KEYS = new Set<string>(BABYSITTER_SECTIONS.map(section => section.key));

export class BabysitterInputError extends Error {}

/** Instruction sections from the app. Unknown keys and blank text are dropped; too-long text is refused. */
export function parseSections(value: unknown): BabysitterSection[] {
  if (!Array.isArray(value)) throw new BabysitterInputError("sections must be a list");
  const byKey = new Map<BabysitterSectionKey, string>();
  for (const item of value) {
    if (!item || typeof item !== "object") throw new BabysitterInputError("each section needs a key and text");
    const { key, text } = item as { key?: unknown; text?: unknown };
    if (typeof key !== "string" || !SECTION_KEYS.has(key)) continue;
    if (typeof text !== "string") throw new BabysitterInputError("section text must be text");
    const trimmed = text.replace(/\r\n/g, "\n").trim();
    if (trimmed.length > SECTION_MAX_CHARS) throw new BabysitterInputError(`Each section can be at most ${SECTION_MAX_CHARS} characters.`);
    if (trimmed) byKey.set(key as BabysitterSectionKey, trimmed);
  }
  // Stored (and shown) in the fixed order above, whatever order they came in.
  return BABYSITTER_SECTIONS.filter(section => byKey.has(section.key)).map(section => ({ key: section.key, text: byKey.get(section.key)! }));
}

/** Contacts to show: People ids plus an optional label like "Mom" or "Next door". */
export function parseContacts(value: unknown): BabysitterContactPick[] {
  if (!Array.isArray(value)) throw new BabysitterInputError("contacts must be a list");
  const seen = new Set<number>();
  const result: BabysitterContactPick[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") throw new BabysitterInputError("each contact needs a person");
    const { personId, label } = item as { personId?: unknown; label?: unknown };
    const id = typeof personId === "string" ? Number(personId) : personId;
    if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) throw new BabysitterInputError("each contact needs a person");
    if (label !== undefined && label !== null && typeof label !== "string") throw new BabysitterInputError("contact labels must be text");
    const cleanLabel = typeof label === "string" ? label.trim() : "";
    if (cleanLabel.length > CONTACT_LABEL_MAX) throw new BabysitterInputError(`Labels can be at most ${CONTACT_LABEL_MAX} characters.`);
    if (seen.has(id)) continue;
    seen.add(id);
    result.push({ personId: id, label: cleanLabel });
  }
  if (result.length > MAX_CONTACTS) throw new BabysitterInputError(`Pick at most ${MAX_CONTACTS} people.`);
  return result;
}

/** "On" (no end picked) ends at this hour, household time (AJ, 2026-12-15). */
export const SITTER_CLEARS_AT_HOUR = 22;

function localParts(at: number, timeZone: string): { y: number; m: number; d: number; h: number; min: number; s: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(at));
  const get = (type: string) => Number(parts.find(part => part.type === type)?.value);
  return { y: get("year"), m: get("month"), d: get("day"), h: get("hour"), min: get("minute"), s: get("second") };
}

/** The household's next 10 PM after `now` (today's, or tomorrow's once it's past). */
export function nextSitterClear(now: number, timeZone: string): Date {
  let zone = timeZone;
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); } catch { zone = "UTC"; }
  const local = localParts(now, zone);
  const day = new Date(Date.UTC(local.y, local.m - 1, local.d + (local.h >= SITTER_CLEARS_AT_HOUR ? 1 : 0), SITTER_CLEARS_AT_HOUR));
  // Wall-clock 22:00 on that day, turned into an instant: correct the guess by the zone's offset (twice, for DST edges).
  let guess = day.getTime();
  for (let i = 0; i < 2; i += 1) {
    const seen = localParts(guess, zone);
    const seenUtc = Date.UTC(seen.y, seen.m - 1, seen.d, seen.h, seen.min, seen.s);
    guess += day.getTime() - seenUtc;
  }
  return new Date(guess);
}

/**
 * "Show on the wall screen": off, on, or on until a time (soon, in the future).
 * "On" without an end lasts until the household's next 10 PM, when sitter
 * mode and tonight's notes clear by themselves (stored as mode "on" with that
 * time; an older "on" row with no time stays on until turned off).
 */
export function parseShown(body: { mode?: unknown; until?: unknown }, now = Date.now(), timeZone = "UTC"): { shownMode: ShownMode; shownUntil: Date | null } {
  if (body.mode === "off") return { shownMode: "off", shownUntil: null };
  if (body.mode === "on") return { shownMode: "on", shownUntil: nextSitterClear(now, timeZone) };
  if (body.mode === "until") {
    const until = typeof body.until === "string" ? new Date(body.until) : null;
    if (!until || Number.isNaN(until.getTime())) throw new BabysitterInputError("Pick when it should turn off.");
    if (until.getTime() <= now) throw new BabysitterInputError("That time has already passed.");
    if (until.getTime() - now > SHOW_UNTIL_MAX_MS) throw new BabysitterInputError("Pick a time within the next week, or leave it on.");
    return { shownMode: "until", shownUntil: until };
  }
  throw new BabysitterInputError("mode must be off, on or until");
}

export function isShown(info: Pick<BabysitterInfo, "shownMode" | "shownUntil">, now = Date.now()): boolean {
  if (info.shownMode === "on") return !info.shownUntil || info.shownUntil.getTime() > now;
  return info.shownMode === "until" && !!info.shownUntil && info.shownUntil.getTime() > now;
}

/** A phone number as a tel: link wants it: digits, a leading +, and nothing else. Null if it isn't one. */
export function telNumber(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const trimmed = phone.trim();
  // Drop an extension ("x12", "ext. 4"): a tel: link can't dial it reliably.
  const main = trimmed.split(/\s*(?:x|ext\.?|extension)\s*\d+\s*$/i)[0];
  const digits = main.replace(/[^\d]/g, "");
  if (digits.length < 3 || digits.length > 15) return null;
  return `${main.trim().startsWith("+") ? "+" : ""}${digits}`;
}

function rowToInfo(row: typeof babysitterInfoTable.$inferSelect | undefined): BabysitterInfo {
  if (!row) return { ...EMPTY_BABYSITTER_INFO };
  let sections: BabysitterSection[] = [];
  let contacts: BabysitterContactPick[] = [];
  // Stored values went through the same parsers; a bad row just shows less.
  try { sections = parseSections(row.sections); } catch { sections = []; }
  try { contacts = parseContacts(row.contacts); } catch { contacts = []; }
  return {
    sections,
    contacts,
    show911: row.show911,
    showPoisonControl: row.showPoisonControl,
    shownMode: row.shownMode === "on" || row.shownMode === "until" ? row.shownMode : "off",
    shownUntil: row.shownUntil ?? null,
  };
}

export function isMissingTable(err: unknown): boolean {
  const code = (err as { code?: string; cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code;
  return code === "42P01" || code === "42703";
}

export async function loadBabysitterInfo(householdId: number): Promise<BabysitterInfo> {
  const [row] = await db.select().from(babysitterInfoTable).where(eq(babysitterInfoTable.householdId, householdId)).limit(1);
  return rowToInfo(row);
}

export async function saveBabysitterInfo(householdId: number, values: Partial<Omit<BabysitterInfo, "shownMode" | "shownUntil">> & Partial<Pick<BabysitterInfo, "shownMode" | "shownUntil">>): Promise<BabysitterInfo> {
  const updatedAt = new Date();
  const set = { ...values, updatedAt };
  const [row] = await db.insert(babysitterInfoTable)
    .values({ householdId, ...set })
    .onConflictDoUpdate({ target: babysitterInfoTable.householdId, set })
    .returning();
  return rowToInfo(row);
}

export interface KioskBabysitterContact { key: string; name: string; label: string; phone: string; tel: string; kind: "emergency" | "poison" | "parent" | "person" }

/** A parent's own number: a People → Family entry with a phone whose name matches a parent's (survey ask, 2026-12-15). */
export interface ParentPhone { personId: number; name: string; phone: string }

const firstWord = (name: string) => name.trim().split(/\s+/)[0]?.toLowerCase() ?? "";

/**
 * The parents' numbers for the Sitter tab: People entries in the Family group
 * whose full name or first name is a parent's, oldest-first by parent. Only
 * parents (never kids, grandparents typed as People, or anyone else), one
 * entry per parent, and only entries with a number that dials.
 */
function surname(name: string): string | null {
  const words = name.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return words.length > 1 ? words[words.length - 1] : null;
}
function surnamesAgree(a: string, b: string): boolean {
  const left = surname(a); const right = surname(b);
  return !left || !right || left === right;
}

export function matchParentPhones(
  parents: Array<{ id: number; name: string }>,
  familyPeople: Array<{ id: number; name: string; phone: string | null }>,
): ParentPhone[] {
  const out: ParentPhone[] = [];
  const used = new Set<number>();
  for (const parent of parents) {
    const full = parent.name.trim().toLowerCase();
    const first = firstWord(parent.name);
    if (!first) continue;
    const person = familyPeople.find(found => !used.has(found.id) && telNumber(found.phone) && found.name.trim().toLowerCase() === full)
      // First name only when the surnames don't disagree ("Emily" or "Emily Pettersen" for "Emily Pettersen", never
      // a grandmother "Emily Larson"), so a relative isn't labelled "Parent".
      ?? familyPeople.find(found => !used.has(found.id) && telNumber(found.phone) && firstWord(found.name) === first && surnamesAgree(parent.name, found.name));
    if (!person) continue;
    used.add(person.id);
    out.push({ personId: person.id, name: person.name.trim(), phone: person.phone!.trim() });
  }
  return out;
}
export interface KioskBabysitterView {
  on: boolean;
  until: string | null;
  sections: Array<{ key: string; title: string; text: string }>;
  contacts: KioskBabysitterContact[];
}

/** Everything the wall screen gets. Off means nothing at all. */
export function kioskBabysitterView(
  info: BabysitterInfo,
  people: Array<{ id: number; name: string; phone: string | null }>,
  now = Date.now(),
  parentPhones: ParentPhone[] = [],
): KioskBabysitterView {
  if (!isShown(info, now)) return { on: false, until: null, sections: [], contacts: [] };
  const byId = new Map(people.map(person => [person.id, person]));
  const contacts: KioskBabysitterContact[] = [];
  if (info.show911) contacts.push({ key: "911", name: "911", label: "Emergency", phone: "911", tel: "911", kind: "emergency" });
  // Right after 911, so it's on the first page however many people are picked.
  if (info.showPoisonControl) {
    contacts.push({ key: "poison", name: "Poison Control", label: "Swallowed something?", phone: POISON_CONTROL_PHONE, tel: "18002221222", kind: "poison" });
  }
  // Mom's and Dad's numbers next, whether or not a parent picked them.
  const shownIds = new Set<number>();
  for (const [index, parent] of parentPhones.entries()) {
    const tel = telNumber(parent.phone);
    if (!tel) continue;
    shownIds.add(parent.personId);
    contacts.push({ key: `p${index}`, name: parent.name, label: "Parent", phone: parent.phone, tel, kind: "parent" });
  }
  for (const [index, pick] of info.contacts.entries()) {
    if (shownIds.has(pick.personId)) continue;
    const person = byId.get(pick.personId);
    const tel = telNumber(person?.phone);
    if (!person || !tel) continue;
    contacts.push({ key: `c${index}`, name: person.name, label: pick.label, phone: person.phone!.trim(), tel, kind: "person" });
  }
  const titles = new Map<string, string>(BABYSITTER_SECTIONS.map(section => [section.key, section.title]));
  return {
    on: true,
    // "until" mode's time, or 10 PM for plain "on" (older "on" rows have none).
    until: info.shownUntil ? info.shownUntil.toISOString() : null,
    sections: info.sections.map(section => ({ key: section.key, title: titles.get(section.key) ?? section.key, text: section.text })),
    contacts,
  };
}

/** Whether a parent picked this person for the wall screen's Babysitter tab (false before migration 0069). */
export async function isBabysitterContact(householdId: number, personId: number): Promise<boolean> {
  try {
    return (await loadBabysitterInfo(householdId)).contacts.some(contact => contact.personId === personId);
  } catch (err) {
    if (isMissingTable(err)) return false;
    throw err;
  }
}

/** The wall screen's view for one household: only the picked people, only from its own properties. */
export async function loadKioskBabysitter(householdId: number, propertyIds: number[], now = Date.now(), loaded?: BabysitterInfo): Promise<KioskBabysitterView> {
  const info = loaded ?? await loadBabysitterInfo(householdId);
  if (!isShown(info, now)) return kioskBabysitterView(info, [], now);
  const ids = info.contacts.map(contact => contact.personId);
  const [people, parentPhones] = await Promise.all([
    ids.length === 0 || propertyIds.length === 0 ? [] : db
      .select({ id: peopleTable.id, name: peopleTable.name, phone: peopleTable.phone })
      .from(peopleTable)
      .where(and(inArray(peopleTable.id, ids), inArray(peopleTable.propertyId, propertyIds))),
    loadParentPhones(householdId, propertyIds).catch(() => []),
  ]);
  return kioskBabysitterView(info, people, now, parentPhones);
}

/** The parents' own numbers from People → Family (only the household's own properties). Name and phone only. */
export async function loadParentPhones(householdId: number, propertyIds: number[]): Promise<ParentPhone[]> {
  if (propertyIds.length === 0) return [];
  const [parents, familyPeople] = await Promise.all([
    db.select({ id: familyMembersTable.id, name: familyMembersTable.name }).from(familyMembersTable)
      .where(and(eq(familyMembersTable.householdId, householdId), eq(familyMembersTable.role, "parent")))
      .orderBy(familyMembersTable.id),
    db.select({ id: peopleTable.id, name: peopleTable.name, phone: peopleTable.phone }).from(peopleTable)
      .where(and(inArray(peopleTable.propertyId, propertyIds), eq(peopleTable.category, "family"), isNotNull(peopleTable.phone)))
      .orderBy(peopleTable.id)
      .limit(50),
  ]);
  return matchParentPhones(parents, familyPeople);
}

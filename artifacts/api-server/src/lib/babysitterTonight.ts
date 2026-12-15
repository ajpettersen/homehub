import { babysitterInfoTable, babysitterTonightTable, db, familyMembersTable } from "@workspace/db";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { KIDS_BY_AGE } from "./chorePoints";
import {
  BabysitterInputError, isMissingTable, isShown, loadBabysitterInfo, loadKioskBabysitter,
  type BabysitterInfo, type KioskBabysitterView,
} from "./babysitterInfo";

// Sitter mode check-in (AJ, 2026-12-15): what's different tonight, asked for
// the moment a parent turns sitter mode on. Tonight's notes show on the wall
// screen's Sitter tab only while sitter mode is on, and are wiped when it goes
// off: turned off by hand, turned on afresh, or found past its "until" on any
// read. The last values used are kept separately, only to prefill the next
// check-in; they never reach the wall screen. Never log any of the text.

export const TONIGHT_TEXT_MAX = 300;
export const MAX_KIDS = 12;

/** Screen-time chips, from a fixed list (the text next to them is free). */
export const SCREEN_CHOICES = [
  { key: "none", label: "No screens" },
  { key: "one_show", label: "1 show" },
  { key: "until_8", label: "Until 8 PM" },
] as const;
export type ScreenChoice = typeof SCREEN_CHOICES[number]["key"];
const SCREEN_KEYS = new Set<string>(SCREEN_CHOICES.map(choice => choice.key));

/** One kid's bedtime: a wall-clock "HH:MM", or flexible. Neither means "not said". */
export interface TonightBedtime { memberId: number; time: string | null; flexible: boolean }
export interface SitterTonight {
  bedtimes: TonightBedtime[];
  screenChoice: ScreenChoice | null;
  screenNote: string;
  food: string;
  where: string;
  homeAt: string | null;
  notes: string;
}
export type TonightField = "screenNote" | "food" | "where" | "notes";
const TEXT_FIELDS: TonightField[] = ["screenNote", "food", "where", "notes"];

export const EMPTY_TONIGHT: SitterTonight = {
  bedtimes: [], screenChoice: null, screenNote: "", food: "", where: "", homeAt: null, notes: "",
};

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function cleanText(value: unknown, what: string): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new BabysitterInputError(`${what} must be text`);
  // Plain text: no control characters other than new lines, at most three lines in a row.
  const text = value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (text.length > TONIGHT_TEXT_MAX) throw new BabysitterInputError(`Each note can be at most ${TONIGHT_TEXT_MAX} characters.`);
  return text;
}

function cleanTime(value: unknown, what: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !TIME_RE.test(value.trim())) throw new BabysitterInputError(`${what} must be a time like 20:30`);
  return value.trim();
}

function cleanBedtimes(value: unknown, kidIds: ReadonlySet<number> | null): TonightBedtime[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new BabysitterInputError("bedtimes must be a list");
  if (value.length > MAX_KIDS * 2) throw new BabysitterInputError("Too many bedtimes.");
  const byId = new Map<number, TonightBedtime>();
  for (const item of value) {
    if (!item || typeof item !== "object") throw new BabysitterInputError("each bedtime needs a kid");
    const { memberId, time, flexible } = item as { memberId?: unknown; time?: unknown; flexible?: unknown };
    const id = typeof memberId === "string" ? Number(memberId) : memberId;
    if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) throw new BabysitterInputError("each bedtime needs a kid");
    if (flexible !== undefined && typeof flexible !== "boolean") throw new BabysitterInputError("flexible must be true or false");
    const cleanFlexible = flexible === true;
    const cleanAt = cleanFlexible ? null : cleanTime(time, "A bedtime");
    // Only the household's own children (a kid removed since the form opened is just dropped).
    if (kidIds && !kidIds.has(id)) continue;
    if (!cleanFlexible && !cleanAt) continue;
    byId.set(id, { memberId: id, time: cleanAt, flexible: cleanFlexible });
  }
  if (byId.size > MAX_KIDS) throw new BabysitterInputError("Too many bedtimes.");
  return [...byId.values()];
}

/**
 * Tonight's notes from the app or the owner's key. Fields that are left out
 * keep `base`'s value, so a later call can change just one; "" or null clears
 * one. Bedtimes are only kept for `kidIds` (the household's children).
 */
export function parseTonight(body: Record<string, unknown>, kidIds: ReadonlySet<number> | null, base: SitterTonight = EMPTY_TONIGHT): SitterTonight {
  const next: SitterTonight = { ...base, bedtimes: [...base.bedtimes] };
  if (body.bedtimes !== undefined) next.bedtimes = cleanBedtimes(body.bedtimes, kidIds);
  if (body.screenChoice !== undefined) {
    const choice = body.screenChoice;
    if (choice === null || choice === "") next.screenChoice = null;
    else if (typeof choice === "string" && SCREEN_KEYS.has(choice)) next.screenChoice = choice as ScreenChoice;
    else throw new BabysitterInputError(`screenChoice must be one of ${[...SCREEN_KEYS].join(", ")}, or null`);
  }
  for (const key of TEXT_FIELDS) {
    if (body[key] !== undefined) next[key] = cleanText(body[key], key);
  }
  if (body.homeAt !== undefined) next.homeAt = cleanTime(body.homeAt, "Home time");
  return next;
}

export function isEmptyTonight(tonight: SitterTonight): boolean {
  return tonight.bedtimes.length === 0 && !tonight.screenChoice && !tonight.homeAt && TEXT_FIELDS.every(key => !tonight[key]);
}

/** A stored value back into shape. It went through the parser when saved; a bad row just reads as empty. */
export function storedTonight(value: unknown): SitterTonight | null {
  if (!value || typeof value !== "object") return null;
  try {
    const tonight = parseTonight(value as Record<string, unknown>, null);
    return isEmptyTonight(tonight) ? null : tonight;
  } catch {
    return null;
  }
}

/** "20:30" → "8:30 PM", "23:00" → "11 PM". */
export function formatClock(time: string): string {
  const [hours, minutes] = time.split(":").map(Number);
  const suffix = hours >= 12 ? "PM" : "AM";
  const hour = hours % 12 === 0 ? 12 : hours % 12;
  return minutes === 0 ? `${hour} ${suffix}` : `${hour}:${String(minutes).padStart(2, "0")} ${suffix}`;
}

export interface KioskTonight {
  bedtimes: Array<{ name: string; time: string }>;
  screens: string | null;
  food: string | null;
  where: string | null;
  homeAt: string | null;
  notes: string | null;
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

/**
 * What the wall screen shows: nothing unless sitter mode is on and there are
 * notes. Kids by first name, in the order given (oldest first), and only kids
 * still in the household.
 */
export function kioskTonightView(
  info: Pick<BabysitterInfo, "shownMode" | "shownUntil">,
  tonight: SitterTonight | null,
  kids: Array<{ id: number; name: string }>,
  now = Date.now(),
): KioskTonight | null {
  if (!tonight || !isShown(info, now)) return null;
  const byId = new Map(tonight.bedtimes.map(bedtime => [bedtime.memberId, bedtime]));
  const bedtimes = kids.flatMap(kid => {
    const bedtime = byId.get(kid.id);
    if (!bedtime) return [];
    return [{ name: firstName(kid.name), time: bedtime.flexible || !bedtime.time ? "Flexible" : formatClock(bedtime.time) }];
  });
  const chip = SCREEN_CHOICES.find(choice => choice.key === tonight.screenChoice)?.label ?? null;
  const screens = [chip, tonight.screenNote].filter(Boolean).join(" · ") || null;
  const view: KioskTonight = {
    bedtimes,
    screens,
    food: tonight.food || null,
    where: tonight.where || null,
    homeAt: tonight.homeAt ? formatClock(tonight.homeAt) : null,
    notes: tonight.notes || null,
  };
  const empty = !view.bedtimes.length && !view.screens && !view.food && !view.where && !view.homeAt && !view.notes;
  return empty ? null : view;
}

/** The household's children, oldest first. */
export async function loadKids(householdId: number): Promise<Array<{ id: number; name: string }>> {
  return db.select({ id: familyMembersTable.id, name: familyMembersTable.name }).from(familyMembersTable)
    .where(and(eq(familyMembersTable.householdId, householdId), eq(familyMembersTable.role, "child")))
    .orderBy(...KIDS_BY_AGE);
}

export interface TonightState { ready: boolean; tonight: SitterTonight | null; defaults: SitterTonight | null }

/**
 * Tonight's notes and the defaults, for one household. If sitter mode is no
 * longer on (its "until" passed), tonight's notes are wiped here and now.
 * Before migration 0125 this reads as "not ready" with nothing in it.
 */
export async function loadTonight(householdId: number, info: Pick<BabysitterInfo, "shownMode" | "shownUntil">, now = Date.now()): Promise<TonightState> {
  try {
    const [row] = await db.select().from(babysitterTonightTable).where(eq(babysitterTonightTable.householdId, householdId)).limit(1);
    const defaults = storedTonight(row?.defaults);
    if (row?.tonight != null && !isShown(info, now)) {
      // Only if it's still off in the database: a parent may have saved new
      // notes and turned it on since `info` was read.
      await clearTonight(householdId, { onlyIfOff: true });
      return { ready: true, tonight: null, defaults };
    }
    return { ready: true, tonight: storedTonight(row?.tonight), defaults };
  } catch (err) {
    if (isMissingTable(err)) return { ready: false, tonight: null, defaults: null };
    throw err;
  }
}

/** Wipe tonight's notes (the defaults stay). Quietly nothing before migration 0125. */
export async function clearTonight(householdId: number, options: { onlyIfOff?: boolean } = {}): Promise<void> {
  // The expiry wipe re-checks sitter mode in the same statement, so it never
  // races a parent's "Save & turn on".
  const stillOff = sql`NOT EXISTS (SELECT 1 FROM ${babysitterInfoTable} WHERE ${babysitterInfoTable.householdId} = ${householdId}
    AND ((${babysitterInfoTable.shownMode} = 'on' AND (${babysitterInfoTable.shownUntil} IS NULL OR ${babysitterInfoTable.shownUntil} > now()))
      OR (${babysitterInfoTable.shownMode} = 'until' AND ${babysitterInfoTable.shownUntil} > now())))`;
  try {
    await db.update(babysitterTonightTable).set({ tonight: null, updatedAt: new Date() })
      .where(and(eq(babysitterTonightTable.householdId, householdId), isNotNull(babysitterTonightTable.tonight), options.onlyIfOff ? stillOff : undefined));
  } catch (err) {
    if (!isMissingTable(err)) throw err;
  }
}

/** Save tonight's notes; non-empty ones also become the next check-in's defaults. */
export async function saveTonight(householdId: number, tonight: SitterTonight): Promise<void> {
  const empty = isEmptyTonight(tonight);
  const set = empty
    ? { tonight: null, updatedAt: new Date() }
    : { tonight, defaults: tonight, updatedAt: new Date() };
  await db.insert(babysitterTonightTable)
    .values({ householdId, ...set })
    .onConflictDoUpdate({ target: babysitterTonightTable.householdId, set });
}

/** The wall screen's whole Sitter tab: the permanent parts plus tonight's notes, all empty while it's off. */
export async function loadKioskSitterTab(householdId: number, propertyIds: number[], now = Date.now()): Promise<KioskBabysitterView & { tonight: KioskTonight | null }> {
  const info = await loadBabysitterInfo(householdId);
  // Read tonight's notes even while it's off: that read is what wipes notes
  // left from an "until" that has passed.
  const [view, { tonight }] = await Promise.all([loadKioskBabysitter(householdId, propertyIds, now, info), loadTonight(householdId, info, now)]);
  if (!view.on || !tonight) return { ...view, tonight: null };
  return { ...view, tonight: kioskTonightView(info, tonight, await loadKids(householdId), now) };
}

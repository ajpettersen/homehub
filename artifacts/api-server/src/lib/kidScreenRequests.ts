/**
 * Things a kid adds at the wall screen (which has no sign-in): their own
 * reminder for today or tomorrow, and a grocery request that joins a real
 * list only when a parent approves it in the app. The kid picks their name;
 * the server checks that the name is a child of this household, that the text
 * is short plain words, that OpenAI moderation passes (failing closed: when it
 * can't answer, nothing is saved and the screen hears "try again in a bit",
 * never "different words"), and the daily caps.
 */
import { and, count, eq, gte, inArray, sql } from "drizzle-orm";
import {
  db,
  familyMembersTable,
  groceryItemsTable,
  groceryListsTable,
  groceryRequestsTable,
  kioskRemindersTable,
} from "@workspace/db";
import { openai } from "@workspace/integrations-openai-ai-server";
import { addMaintenanceDays } from "./maintenanceDates";
import { MAX_REMINDERS, parseReminderInput } from "./reminders";
import { countLiveReminders } from "../routes/reminders";
import { SCREEN_REQUEST_LIMITS, VOICE_REMINDER_LIMITS, takeVoiceSlot, voiceSlotFree, type LimitRule } from "./voiceLimits";
import { isFlagged, type VoiceAiClient } from "./voiceAi";
import { REMINDER_DAYS_AHEAD } from "./voiceCommands";
import { householdOfProperty, storeForNewItem } from "./groceryStoreMemory";
import { groceryItemKey } from "./groceryItemKey";
import { markGroceryAskerIn, type VoiceAskerSource } from "./voiceAskerMarks";

type Db = typeof db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Executor = Db | Tx;

export const GROCERY_REQUEST_MAX = 60;
export const KID_REMINDER_MAX = 60;
/** Grocery requests the wall screen may make per household in 24 hours. */
export const GROCERY_REQUESTS_PER_DAY = 15;
/** Waiting grocery requests per household before a parent has to look. */
export const GROCERY_PENDING_MAX = 30;
/** First half of the advisory lock key that serialises one household's grocery requests. */
const GROCERY_LOCK_KEY = 64_001;

/**
 * Short plain words only: no links, markup, control characters or emoji
 * runs; spaces collapsed. Returns null when it isn't acceptable.
 */
export function cleanScreenText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!text || text.length > max) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f<>{}[\]\\`|^~]/.test(text)) return null;
  if (/(https?:|www\.|@)/i.test(text)) return null;
  // Anything shaped like a domain ("discord.gg", "site.io/x").
  if (/[\p{L}\p{N}]\.[a-z]{2,}(\/|\b)/iu.test(text)) return null;
  // Letters (any language), digits, spaces and everyday punctuation.
  if (!/^[\p{L}\p{N} .,'’!?&()%+\-/:#*"]+$/u.test(text)) return null;
  if (!/[\p{L}\p{N}]/u.test(text)) return null;
  return text;
}

/** True when moderation flags the text. Throws when moderation can't answer. */
export type Moderator = (texts: string[]) => Promise<boolean>;

/**
 * OpenAI moderation (free). A failure throws: the caller saves nothing and
 * says "try again in a bit" (as the message board does, lib/kioskNotes.ts),
 * rather than blaming the kid's words.
 */
export const moderateScreenText: Moderator = texts => {
  const client: Pick<VoiceAiClient, "moderations"> = {
    moderations: { create: (body, options) => openai.moderations.create(body, options) },
  };
  // Only moderation is used here; the Responses half is never called.
  return isFlagged(client as VoiceAiClient, texts);
};

/** Moderation's answer, or null when it couldn't give one. */
function moderated(moderate: Moderator, texts: string[]): Promise<boolean | null> {
  // Through a promise first, so even an error thrown before moderation starts is "couldn't answer".
  return Promise.resolve().then(() => moderate(texts)).then(flagged => flagged === true, () => null);
}

const CANT_CHECK = "The screen can't check words right now. Try again in a little while.";

async function findKid(ex: Executor, householdId: number, memberId: number, anyRole = false) {
  // anyRole: a parent or a child (voice asks); otherwise children only.
  const [kid] = await ex.select({ id: familyMembersTable.id, name: familyMembersTable.name })
    .from(familyMembersTable)
    .where(and(
      eq(familyMembersTable.id, memberId),
      eq(familyMembersTable.householdId, householdId),
      // People only: never a pet, even by voice.
      anyRole ? inArray(familyMembersTable.role, ["parent", "child"]) : eq(familyMembersTable.role, "child"),
    )).limit(1);
  return kid ?? null;
}

export type KidReminderResult =
  | { ok: true; id: number; onDate: string; title: string }
  | { ok: false; status: number; error: string };

/** How far ahead a kid can set a reminder: today and the next six days, the same as voice. */
export const KID_REMINDER_DAYS_AHEAD = REMINDER_DAYS_AHEAD;

/**
 * Which day a kid picked, as days from today: 0 = today, 1 = tomorrow, up to
 * KID_REMINDER_DAYS_AHEAD. "today" / "tomorrow" are still accepted from
 * screens that haven't reloaded since the week picker arrived.
 */
export function kidReminderDayOffset(day: unknown): number | null {
  if (day === "today") return 0;
  if (day === "tomorrow") return 1;
  if (typeof day === "number" && Number.isInteger(day) && day >= 0 && day <= KID_REMINDER_DAYS_AHEAD) return day;
  return null;
}

/** A kid's own one-off reminder for a day in the coming week, said by the screen at `time`. */
export async function addKidReminder(
  args: { householdId: number; memberId: number; title: unknown; day: unknown; time: unknown; today: string },
  moderate: Moderator = moderateScreenText,
  limits: LimitRule[] = SCREEN_REQUEST_LIMITS,
  ex: Executor = db,
  daily: LimitRule[] = VOICE_REMINDER_LIMITS,
): Promise<KidReminderResult> {
  const offset = kidReminderDayOffset(args.day);
  if (offset === null) return { ok: false, status: 400, error: "Pick a day this week." };
  const title = cleanScreenText(args.title, KID_REMINDER_MAX);
  if (!title) return { ok: false, status: 400, error: `Use plain words, up to ${KID_REMINDER_MAX} letters.` };
  const onDate = addMaintenanceDays(args.today, offset);
  const parsed = parseReminderInput({ title, time: args.time, onDate, days: 0, familyMemberId: args.memberId }, null);
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };
  // Every attempt counts against the screen's limits, before the
  // (paid-account) moderation call, so a screen can't loop it.
  if (!takeVoiceSlot(limits, args.householdId)) {
    return { ok: false, status: 429, error: "Slow down a little and try again in a minute." };
  }
  // The day's allowance (shared with voice, 10 a day) is checked now but only
  // used once moderation has answered: a moderation outage doesn't eat it.
  if (!voiceSlotFree(daily, args.householdId)) {
    return { ok: false, status: 429, error: "That's enough new reminders for today. A parent can add more in the app." };
  }
  // Moderation is the slow part (a call to OpenAI): the database checks run
  // alongside it rather than one after another. Nothing is saved until all
  // of them pass.
  const [flagged, kid, live] = await Promise.all([
    moderated(moderate, [title]),
    findKid(ex, args.householdId, args.memberId),
    countLiveReminders(args.householdId, args.today, ex),
  ]);
  if (!kid) return { ok: false, status: 404, error: "Pick your name again." };
  if (flagged === null) return { ok: false, status: 503, error: CANT_CHECK };
  // A flagged try uses the allowance too, so words can't be probed for free.
  if (!takeVoiceSlot(daily, args.householdId)) {
    return { ok: false, status: 429, error: "That's enough new reminders for today. A parent can add more in the app." };
  }
  if (flagged) return { ok: false, status: 422, error: "That one can't go on the screen. Try different words." };
  if (live >= MAX_REMINDERS) {
    return { ok: false, status: 409, error: "The reminder list is full. Ask a parent to clear some." };
  }
  const [created] = await ex.insert(kioskRemindersTable)
    .values({ ...parsed.value, householdId: args.householdId, source: "screen" })
    .returning({ id: kioskRemindersTable.id });
  return { ok: true, id: created.id, onDate, title };
}

export type GroceryRequestResult =
  | { ok: true; id: number; text: string }
  | { ok: false; status: number; error: string };

/** A kid asks for something on the grocery list. Nothing joins a list until a parent approves it. */
export async function requestGroceryItem(
  // anyMember: by voice a parent may ask too (typed asks stay kids only).
  // memberId null: said at the wall screen without a name (voice only); filed as from "Wall screen".
  // askerSource: how voice knew the asker (lib/voiceAskerMarks.ts), saved with the ask.
  args: { householdId: number; memberId: number | null; text: unknown; anyMember?: boolean; askerSource?: VoiceAskerSource },
  moderate: Moderator = moderateScreenText,
  ex: Executor = db,
  limits: LimitRule[] = SCREEN_REQUEST_LIMITS,
): Promise<GroceryRequestResult> {
  const text = cleanScreenText(args.text, GROCERY_REQUEST_MAX);
  if (!text) return { ok: false, status: 400, error: `Use plain words, up to ${GROCERY_REQUEST_MAX} letters.` };
  if (!takeVoiceSlot(limits, args.householdId)) {
    return { ok: false, status: 429, error: "Slow down a little and try again in a minute." };
  }
  // The kid lookup runs alongside moderation (the slow, paid call).
  const asker = args.memberId;
  const [flagged, kid] = await Promise.all([
    moderated(moderate, [text]),
    asker === null ? Promise.resolve(null) : findKid(ex, args.householdId, asker, args.anyMember === true),
  ]);
  if (asker !== null && !kid) return { ok: false, status: 404, error: "Pick your name again." };
  // Moderation couldn't answer: nothing saved, so the day's asks aren't used.
  if (flagged === null) return { ok: false, status: 503, error: CANT_CHECK };
  if (flagged) return { ok: false, status: 422, error: "That one can't go on the list. Try different words." };
  // Count and insert under a per-household lock, so requests sent at once
  // can't all pass the caps.
  const outcome = await ex.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${GROCERY_LOCK_KEY}, ${args.householdId})`);
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [recent] = await tx.select({ n: count() }).from(groceryRequestsTable).where(and(
      eq(groceryRequestsTable.householdId, args.householdId),
      gte(groceryRequestsTable.createdAt, since),
    ));
    if ((recent?.n ?? 0) >= GROCERY_REQUESTS_PER_DAY) return "daily" as const;
    const [pending] = await tx.select({ n: count() }).from(groceryRequestsTable).where(and(
      eq(groceryRequestsTable.householdId, args.householdId),
      eq(groceryRequestsTable.status, "pending"),
    ));
    if ((pending?.n ?? 0) >= GROCERY_PENDING_MAX) return "pending" as const;
    const [row] = await tx.insert(groceryRequestsTable).values({
      householdId: args.householdId,
      memberId: kid?.id ?? null,
      text,
      status: "pending",
    }).returning({ id: groceryRequestsTable.id });
    if (args.askerSource && kid) await markGroceryAskerIn(tx, args.householdId, row.id, args.askerSource);
    return row;
  });
  if (outcome === "daily") return { ok: false, status: 429, error: "That's enough grocery asks for today. Try again tomorrow." };
  if (outcome === "pending") return { ok: false, status: 409, error: "Lots are already waiting. Ask a parent to look at those first." };
  const created = outcome;
  return { ok: true, id: created.id, text };
}

/** A parent approves a request into one of the household's lists (`propertyIds` scopes the list). */
export async function approveGroceryRequest(args: {
  householdId: number; propertyIds: number[]; requestId: number; listId: number; decidedBy: string; addedBy: string;
}, ex: Executor = db) {
  return ex.transaction(async tx => {
    // One approval at a time per household: approving also takes the matching
    // asks below, and two parents approving two of them at once mustn't deadlock.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${GROCERY_LOCK_KEY}, ${args.householdId})`);
    const [request] = await tx.select().from(groceryRequestsTable).where(and(
      eq(groceryRequestsTable.id, args.requestId),
      eq(groceryRequestsTable.householdId, args.householdId),
    )).limit(1).for("update");
    if (!request) return { kind: "missing" } as const;
    if (request.status !== "pending") return { kind: "notPending", status: request.status } as const;
    if (!args.propertyIds.length) return { kind: "noList" } as const;
    const [list] = await tx.select({ id: groceryListsTable.id, storeId: groceryListsTable.storeId, propertyId: groceryListsTable.propertyId }).from(groceryListsTable).where(and(
      eq(groceryListsTable.id, args.listId),
      inArray(groceryListsTable.propertyId, args.propertyIds),
    )).limit(1);
    if (!list) return { kind: "noList" } as const;
    // Filed under the store the household usually buys it at, else the list's.
    const usual = await storeForNewItem(await householdOfProperty(list.propertyId, tx), request.text, list.storeId ?? null, tx);
    await tx.insert(groceryItemsTable).values({
      listId: list.id,
      name: request.text,
      category: usual.categoryKey,
      checked: false,
      addedBy: args.addedBy,
      storeId: usual.storeId,
    });
    const decidedAt = new Date();
    const [updated] = await tx.update(groceryRequestsTable).set({
      status: "approved", listId: list.id, decidedAt, decidedBy: args.decidedBy,
    }).where(eq(groceryRequestsTable.id, request.id)).returning();
    // A brother's identical ask ("Takis", "takis!") is now on the list too: it's
    // approved with this one, onto the same list, without a second line.
    const key = groceryItemKey(request.text);
    const waiting = await tx.select({ id: groceryRequestsTable.id, text: groceryRequestsTable.text })
      .from(groceryRequestsTable)
      .where(and(
        eq(groceryRequestsTable.householdId, args.householdId),
        eq(groceryRequestsTable.status, "pending"),
      ))
      .for("update");
    const sameIds = waiting.filter(row => groceryItemKey(row.text) === key).map(row => row.id);
    if (sameIds.length > 0) {
      await tx.update(groceryRequestsTable).set({
        status: "approved", listId: list.id, decidedAt, decidedBy: args.decidedBy,
      }).where(inArray(groceryRequestsTable.id, sameIds));
    }
    return { kind: "ok", request: updated, alsoApproved: sameIds.length } as const;
  });
}

export async function declineGroceryRequest(args: { householdId: number; requestId: number; decidedBy: string }, ex: Executor = db) {
  const [updated] = await ex.update(groceryRequestsTable).set({
    status: "declined", decidedAt: new Date(), decidedBy: args.decidedBy,
  }).where(and(
    eq(groceryRequestsTable.id, args.requestId),
    eq(groceryRequestsTable.householdId, args.householdId),
    eq(groceryRequestsTable.status, "pending"),
  )).returning();
  return updated ? { kind: "ok", request: updated } as const : { kind: "notPending" } as const;
}

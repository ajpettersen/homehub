/**
 * Things a kid adds at the wall screen (which has no sign-in): their own
 * reminder for today or tomorrow, and a grocery request that joins a real
 * list only when a parent approves it in the app. The kid picks their name;
 * the server checks that the name is a child of this household, that the text
 * is short plain words, that OpenAI moderation passes (failing closed), and
 * the daily caps.
 */
import { and, count, eq, gte, inArray } from "drizzle-orm";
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
import { VOICE_REMINDER_LIMITS, takeVoiceSlot } from "./voiceLimits";
import { isFlagged, type VoiceAiClient } from "./voiceAi";

type Db = typeof db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Executor = Db | Tx;

export const GROCERY_REQUEST_MAX = 60;
export const KID_REMINDER_MAX = 60;
/** Grocery requests the wall screen may make per household in 24 hours. */
export const GROCERY_REQUESTS_PER_DAY = 15;
/** Waiting grocery requests per household before a parent has to look. */
export const GROCERY_PENDING_MAX = 30;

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
  if (/(https?:|www\.|\.(com|net|org|io|ly)\b|@)/i.test(text)) return null;
  // Letters (any language), digits, spaces and everyday punctuation.
  if (!/^[\p{L}\p{N} .,'’!?&()%+\-/:#*"]+$/u.test(text)) return null;
  if (!/[\p{L}\p{N}]/u.test(text)) return null;
  return text;
}

export type Moderator = (texts: string[]) => Promise<boolean>;

/** OpenAI moderation (free). Any failure counts as flagged: nothing unchecked is saved. */
export const moderateScreenText: Moderator = async texts => {
  try {
    const client: Pick<VoiceAiClient, "moderations"> = {
      moderations: { create: (body, options) => openai.moderations.create(body, options) },
    };
    // Only moderation is used here; the Responses half is never called.
    return await isFlagged(client as VoiceAiClient, texts);
  } catch {
    return true;
  }
};

async function findKid(ex: Executor, householdId: number, memberId: number) {
  const [kid] = await ex.select({ id: familyMembersTable.id, name: familyMembersTable.name })
    .from(familyMembersTable)
    .where(and(
      eq(familyMembersTable.id, memberId),
      eq(familyMembersTable.householdId, householdId),
      eq(familyMembersTable.role, "child"),
    )).limit(1);
  return kid ?? null;
}

export type KidReminderResult =
  | { ok: true; id: number; onDate: string; title: string }
  | { ok: false; status: number; error: string };

/** A kid's own one-off reminder for today or tomorrow, said by the screen at `time`. */
export async function addKidReminder(
  args: { householdId: number; memberId: number; title: unknown; day: unknown; time: unknown; today: string },
  moderate: Moderator = moderateScreenText,
): Promise<KidReminderResult> {
  if (args.day !== "today" && args.day !== "tomorrow") return { ok: false, status: 400, error: "Pick today or tomorrow." };
  const title = cleanScreenText(args.title, KID_REMINDER_MAX);
  if (!title) return { ok: false, status: 400, error: `Use plain words, up to ${KID_REMINDER_MAX} letters.` };
  const kid = await findKid(db, args.householdId, args.memberId);
  if (!kid) return { ok: false, status: 404, error: "Pick your name again." };
  const onDate = args.day === "tomorrow" ? addMaintenanceDays(args.today, 1) : args.today;
  const parsed = parseReminderInput({ title, time: args.time, onDate, days: 0, familyMemberId: kid.id }, null);
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };
  if (await moderate([title])) return { ok: false, status: 422, error: "That one can't go on the screen. Try different words." };
  // Shares voice's daily allowance: the screen adds at most 10 reminders a day.
  if (!takeVoiceSlot(VOICE_REMINDER_LIMITS, args.householdId)) {
    return { ok: false, status: 429, error: "That's enough new reminders for today. A parent can add more in the app." };
  }
  if (await countLiveReminders(args.householdId, args.today) >= MAX_REMINDERS) {
    return { ok: false, status: 409, error: "The reminder list is full. Ask a parent to clear some." };
  }
  const [created] = await db.insert(kioskRemindersTable)
    .values({ ...parsed.value, householdId: args.householdId, source: "screen" })
    .returning({ id: kioskRemindersTable.id });
  return { ok: true, id: created.id, onDate, title };
}

export type GroceryRequestResult =
  | { ok: true; id: number; text: string }
  | { ok: false; status: number; error: string };

/** A kid asks for something on the grocery list. Nothing joins a list until a parent approves it. */
export async function requestGroceryItem(
  args: { householdId: number; memberId: number; text: unknown },
  moderate: Moderator = moderateScreenText,
  ex: Executor = db,
): Promise<GroceryRequestResult> {
  const text = cleanScreenText(args.text, GROCERY_REQUEST_MAX);
  if (!text) return { ok: false, status: 400, error: `Use plain words, up to ${GROCERY_REQUEST_MAX} letters.` };
  const kid = await findKid(ex, args.householdId, args.memberId);
  if (!kid) return { ok: false, status: 404, error: "Pick your name again." };
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [recent] = await ex.select({ n: count() }).from(groceryRequestsTable).where(and(
    eq(groceryRequestsTable.householdId, args.householdId),
    gte(groceryRequestsTable.createdAt, since),
  ));
  if ((recent?.n ?? 0) >= GROCERY_REQUESTS_PER_DAY) {
    return { ok: false, status: 429, error: "That's enough grocery asks for today. Try again tomorrow." };
  }
  const [pending] = await ex.select({ n: count() }).from(groceryRequestsTable).where(and(
    eq(groceryRequestsTable.householdId, args.householdId),
    eq(groceryRequestsTable.status, "pending"),
  ));
  if ((pending?.n ?? 0) >= GROCERY_PENDING_MAX) {
    return { ok: false, status: 409, error: "Lots are already waiting. Ask a parent to look at those first." };
  }
  if (await moderate([text])) return { ok: false, status: 422, error: "That one can't go on the list. Try different words." };
  const [created] = await ex.insert(groceryRequestsTable).values({
    householdId: args.householdId,
    memberId: kid.id,
    text,
    status: "pending",
  }).returning({ id: groceryRequestsTable.id });
  return { ok: true, id: created.id, text };
}

/** A parent approves a request into one of the household's lists (`propertyIds` scopes the list). */
export async function approveGroceryRequest(args: {
  householdId: number; propertyIds: number[]; requestId: number; listId: number; decidedBy: string; addedBy: string;
}, ex: Executor = db) {
  return ex.transaction(async tx => {
    const [request] = await tx.select().from(groceryRequestsTable).where(and(
      eq(groceryRequestsTable.id, args.requestId),
      eq(groceryRequestsTable.householdId, args.householdId),
    )).limit(1).for("update");
    if (!request) return { kind: "missing" } as const;
    if (request.status !== "pending") return { kind: "notPending", status: request.status } as const;
    if (!args.propertyIds.length) return { kind: "noList" } as const;
    const [list] = await tx.select({ id: groceryListsTable.id, storeId: groceryListsTable.storeId }).from(groceryListsTable).where(and(
      eq(groceryListsTable.id, args.listId),
      inArray(groceryListsTable.propertyId, args.propertyIds),
    )).limit(1);
    if (!list) return { kind: "noList" } as const;
    await tx.insert(groceryItemsTable).values({
      listId: list.id,
      name: request.text,
      checked: false,
      addedBy: args.addedBy,
      storeId: list.storeId ?? null,
    });
    const [updated] = await tx.update(groceryRequestsTable).set({
      status: "approved", listId: list.id, decidedAt: new Date(), decidedBy: args.decidedBy,
    }).where(eq(groceryRequestsTable.id, request.id)).returning();
    return { kind: "ok", request: updated } as const;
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

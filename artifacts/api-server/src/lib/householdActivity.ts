/**
 * Home → Activity: a household's recent "who did what" (migration 0080).
 *
 * Every write goes through `recordActivity`, which never throws: a feed
 * problem must never stop the chore, list or plan it describes. Rows are
 * short structured facts (a kind, a count, a title the household already
 * stored elsewhere), never transcripts or anything a kid typed that wasn't
 * saved anyway. Money, points and kids' requests are for adults only.
 *
 * The feed is read only through the signed-in /api/activity routes, never
 * from /api/kiosk (the wall screen has no sign-in).
 */
import { and, eq, lt, notInArray, sql } from "drizzle-orm";
import { db, householdActivityTable, userCredentialsTable, userProfilesTable } from "@workspace/db";
import { batteryRowText } from "./ringBatteryRules";

// Failures are reported by error name only, through the app's logger
// (routes/activity.ts connects it); this module stays free of it so tests
// can load it.
let reportError: (what: string, name: string | undefined) => void = () => {};
export function onActivityError(report: (what: string, name: string | undefined) => void) {
  reportError = report;
}

type Db = typeof db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Executor = Db | Tx;

export const ACTIVITY_KINDS = [
  "chore.done", "chore.approved", "chore.grabbed",
  // A wall-screen Done taken back with its Undo button (routes/kiosk.ts).
  "chore.undone",
  // Up-for-grabs (lib/choreGrabs.ts, migration 0145): a kid dropped their copy at the wall screen, a copy
  // ran out after 24 hours, a parent posted a finished one again.
  "chore.dropped", "chore.expired", "chore.reposted",
  "points.given", "points.taken", "reward.approved",
  "wallet.added", "wallet.taken",
  // Spend, Invest and Give (lib/walletBuckets.ts, migration 0131).
  "money.split", "money.spend_moved", "money.undone", "money.ask", "money.moved", "money.donated", "money.interest", "money.stars",
  // Opened Invest money into Give, and a year's tax taken from Spend (migration 0146, lib/walletYearTax.ts).
  "money.invest_given", "money.tax",
  "grocery.added", "meal.planned", "recipe.saved",
  "reminder.voice", "reminder.kid",
  "request.grocery", "request.reward",
  "camera.viewed",
  "thermostat.low", "thermostat.high", "thermostat.offline", "thermostat.ok",
  // A setpoint changed at the wall screen with the exit PIN (routes/kioskThermostatChange.ts).
  "thermostat.changed",
  // The wall tablet's battery heat (lib/tabletHeatStore.ts).
  "tablet.hot", "tablet.ok",
  // Written only by lib/connectionHealth.ts: one row per break, deleted on reconnect.
  "connection.broken",
  // Written only by lib/ringBatteryWatch.ts: one row per Ring camera while its battery is low, deleted once it's charged.
  "ring.battery-low",
  // Changes the owner's assistant made with the API key (lib/agentActivity.ts).
  "harper.workouts", "harper.maintenance", "harper.todos", "harper.other",
  // A parent changed a Hatch alarm in Kids → Alarms (routes/hatch.ts).
  "alarm.changed",
  // The Roborock vacuum, from Home, by voice at the wall screen, or its pop-up's buttons (lib/vacuums.ts).
  "vacuum.started", "vacuum.paused", "vacuum.resumed", "vacuum.sent_home",
  // A parent marked a kid as staying home from school today, or took it back (routes/homeToday.ts).
  "kid.home_today",
  // Maintenance marked done at the wall screen, and its Undo (routes/kioskMaintenance.ts).
  "maintenance.done", "maintenance.undone",
  // A kid did a kids' maintenance job; it waits for a parent (lib/maintenanceKidJobs.ts).
  "maintenance.kid_job",
  // Homie learned a new wording at the wall screen (lib/voiceLearned.ts): a count only, never the words.
  "voice.learned",
  // A kid finished their workout on the gym screen, all its sets (routes/kioskGymKids.ts, migration 0151).
  "workout.kid_done",
] as const;
export type ActivityKind = typeof ACTIVITY_KINDS[number];

/** Money, points and kids' asks: shown to parents only. */
const ADULTS_ONLY = new Set<ActivityKind>([
  // What dropping or running out of a bonus chore cost in stars.
  "chore.dropped", "chore.expired",
  "chore.approved", "points.given", "points.taken", "reward.approved",
  "wallet.added", "wallet.taken", "request.grocery", "request.reward",
  "money.split", "money.spend_moved", "money.undone", "money.ask", "money.moved", "money.donated", "money.interest", "money.stars",
  "money.invest_given", "money.tax",
  // Who looked at a camera, and when, is for parents.
  "camera.viewed",
  // Whether a house is cold, hot or not reporting can say it's empty.
  "thermostat.low", "thermostat.high", "thermostat.offline", "thermostat.ok", "thermostat.changed",
  // Like the thermostats: parents' to look after.
  "tablet.hot", "tablet.ok",
  // Which services the house uses and that one is down: parents' business.
  "connection.broken",
  // Which cameras the house has, and that one may be dead.
  "ring.battery-low",
  // Workouts are adults' own; anything else the key changed could be too.
  "harper.workouts", "harper.other",
  // When the kids wake up and go to bed is for parents.
  "alarm.changed",
  // When the vacuum runs says when the house is empty or busy, like the thermostats.
  "vacuum.started", "vacuum.paused", "vacuum.resumed", "vacuum.sent_home",
  // A kid home from school says who's in the house today, like the thermostats.
  "kid.home_today",
  // Stars waiting for a parent's yes, like a kid's ask.
  "maintenance.kid_job",
  // What was fixed or looked after at which home, from the wall screen: parents' business, like the house's other upkeep.
  "maintenance.done", "maintenance.undone",
  // What the family says to the wall screen is in Settings → Voice, for the admins who can see it there.
  "voice.learned",
]);

/** Where a tap on the item goes in the app. */
export const ACTIVITY_LINKS: Record<ActivityKind, string> = {
  "chore.done": "/chores",
  "chore.approved": "/chores",
  "chore.grabbed": "/chores",
  "chore.undone": "/chores",
  "chore.dropped": "/kids?view=points",
  "chore.expired": "/kids?view=points",
  "chore.reposted": "/chores",
  "points.given": "/kids?view=points",
  "points.taken": "/kids?view=points",
  "reward.approved": "/kids?view=points",
  "wallet.added": "/kids?view=wallet",
  "wallet.taken": "/kids?view=wallet",
  "money.split": "/kids?view=wallet",
  "money.undone": "/kids?view=wallet",
  "money.spend_moved": "/kids?view=wallet",
  "money.ask": "/kids?view=wallet",
  "money.moved": "/kids?view=wallet",
  "money.donated": "/kids?view=wallet",
  "money.interest": "/kids?view=wallet",
  "money.stars": "/kids?view=wallet",
  "money.invest_given": "/kids?view=wallet",
  "money.tax": "/kids?view=wallet",
  "grocery.added": "/meals?view=shopping",
  "meal.planned": "/meals?view=meal-plan",
  "recipe.saved": "/meals?view=cookbook",
  "reminder.voice": "/settings?section=reminders",
  "reminder.kid": "/settings?section=reminders",
  "request.grocery": "/meals?view=shopping",
  "request.reward": "/kids?view=points",
  "camera.viewed": "/settings?section=ring",
  "thermostat.low": "/settings?section=thermostats",
  "thermostat.high": "/settings?section=thermostats",
  "thermostat.offline": "/settings?section=thermostats",
  "thermostat.ok": "/settings?section=thermostats",
  "thermostat.changed": "/",
  "tablet.hot": "/",
  "tablet.ok": "/",
  // The real row links to that connection's Settings card (lib/connectionHealth.ts).
  "connection.broken": "/settings",
  "ring.battery-low": "/",
  "harper.workouts": "/workouts",
  "harper.maintenance": "/tasks?view=maintenance",
  "harper.todos": "/tasks?view=todos",
  "harper.other": "/",
  "alarm.changed": "/kids?view=alarms",
  "vacuum.started": "/",
  "vacuum.paused": "/",
  "vacuum.resumed": "/",
  "vacuum.sent_home": "/",
  "kid.home_today": "/kids",
  "maintenance.done": "/tasks?view=maintenance",
  "maintenance.undone": "/tasks?view=maintenance",
  // Approved where paid chores are (Kids → Chores).
  "maintenance.kid_job": "/kids",
  "voice.learned": "/settings?section=voice-learned",
  "workout.kid_done": "/kids?view=routines",
};

/**
 * A row's link: the kind's page, plus which shopping list for groceries, so
 * Kitchen opens the list the items went to (a household can have several).
 */
export function activityLink(input: Pick<ActivityInput, "kind" | "groupKey">): string {
  const base = ACTIVITY_LINKS[input.kind];
  if (input.kind === "grocery.added") {
    const list = /^list:(\d{1,12})$/.exec(input.groupKey ?? "")?.[1];
    if (list) return `${base}&list=${list}`;
  }
  return base;
}

/** Kept until what they're about is dealt with, however long that takes (never pruned, always on Home's scan). */
export const LASTING_KINDS = ["connection.broken", "ring.battery-low"] as const satisfies readonly ActivityKind[];

/** Repeats by the same person with the same key within this window become one item. */
export const GROUP_WINDOW_MINUTES = 30;
export const KEEP_DAYS = 30;

/** Who did it: a family member when known, else a short label ("Wall screen"). */
export interface ActivityActor { memberId: number | null; label: string | null }
export const WALL_SCREEN: ActivityActor = { memberId: null, label: "Wall screen" };
/** The wall screen's voice, for what it did by itself (learning a wording). */
export const HOMIE: ActivityActor = { memberId: null, label: "Homie" };
/** A grocery ask's `detail` when Homie guessed the asker from their voice (Kitchen says "(by voice)"). */
export const ACTIVITY_GUESSED_BY_VOICE = "by voice";

export interface ActivityInput {
  householdId: number;
  kind: ActivityKind;
  actor: ActivityActor;
  /** Whom it was about, when that's someone else (a parent gave Brody points). */
  subjectMemberId?: number | null;
  count?: number;
  target?: string | null;
  detail?: string | null;
  /** Same key within the window → one row with a bigger count. */
  groupKey?: string | null;
}

function clip(text: string | null | undefined, max: number): string | null {
  if (!text) return null;
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return null;
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

/**
 * Records one thing someone did. Never throws; a failure is logged by name
 * only. Call it after the action has committed, with the default `db`. Given
 * a transaction, it writes inside a savepoint so a feed error can't abort
 * the caller's transaction.
 */
export async function recordActivity(input: ActivityInput, ex: Executor = db): Promise<void> {
  if (ex !== db) {
    try {
      await (ex as Tx).transaction(savepoint => writeActivity(input, savepoint));
    } catch (err) {
      reportError("Couldn't record household activity", (err as Error)?.name);
    }
    return;
  }
  await writeActivity(input, ex);
}

async function writeActivity(input: ActivityInput, ex: Executor): Promise<void> {
  try {
    const count = Math.max(1, Math.floor(input.count ?? 1));
    if (input.groupKey) {
      const key = `${input.kind}:${input.actor.memberId ?? input.actor.label ?? "?"}:${input.groupKey}`.slice(0, 200);
      const merged = await ex.update(householdActivityTable).set({
        count: sql`${householdActivityTable.count} + ${count}`,
        updatedAt: new Date(),
      }).where(sql`${householdActivityTable.id} = (
        SELECT id FROM household_activity
        WHERE household_id = ${input.householdId} AND group_key = ${key}
          AND updated_at > now() - make_interval(mins => ${GROUP_WINDOW_MINUTES})
        ORDER BY updated_at DESC LIMIT 1
      )`).returning({ id: householdActivityTable.id });
      if (merged.length) return;
      await insert(input, count, key, ex);
      return;
    }
    await insert(input, count, null, ex);
  } catch (err) {
    reportError("Couldn't record household activity", (err as Error)?.name);
  }
}

async function insert(input: ActivityInput, count: number, groupKey: string | null, ex: Executor) {
  await ex.insert(householdActivityTable).values({
    householdId: input.householdId,
    kind: input.kind,
    actorMemberId: input.actor.memberId,
    actorLabel: input.actor.memberId ? null : clip(input.actor.label, 40),
    subjectMemberId: input.subjectMemberId ?? null,
    count,
    target: clip(input.target, 120),
    detail: clip(input.detail, 120),
    link: activityLink(input),
    audience: ADULTS_ONLY.has(input.kind) ? "adults" : "everyone",
    groupKey,
  });
}

/**
 * Who a signed-in account is in the feed: the family member it's linked to
 * (any role, so a kid's own account shows as that kid), else its display
 * name, else "Someone".
 */
export async function actorForAccount(householdId: number, clerkId: string): Promise<ActivityActor> {
  try {
    const [row] = await db.select({
      memberId: userProfilesTable.linkedFamilyMemberId,
      name: userCredentialsTable.displayName,
    }).from(userProfilesTable)
      .leftJoin(userCredentialsTable, eq(userCredentialsTable.clerkId, userProfilesTable.clerkId))
      .where(and(eq(userProfilesTable.clerkId, clerkId), eq(userProfilesTable.householdId, householdId)))
      .limit(1);
    if (row?.memberId) return { memberId: row.memberId, label: null };
    const first = row?.name?.trim().split(/\s+/)[0];
    return { memberId: null, label: first || "Someone" };
  } catch {
    return { memberId: null, label: "Someone" };
  }
}

/** Records for a signed-in account (looks up who they are first). Never throws. */
export async function recordForAccount(
  scope: { householdId: number; clerkId: string },
  input: Omit<ActivityInput, "householdId" | "actor">,
): Promise<void> {
  const actor = await actorForAccount(scope.householdId, scope.clerkId);
  await recordActivity({ ...input, householdId: scope.householdId, actor });
}

/** "2026-12-14" → "Mon, Dec 14"; anything else as it is. */
function dayLabel(value: string | null): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return new Date(`${value}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}

function money(cents: number): string {
  return `$${(Math.abs(cents) / 100).toFixed(Math.abs(cents) % 100 === 0 ? 0 : 2)}`;
}

/**
 * The words after the person's name: "added 3 items to Groceries". The
 * screen shows the name (in their colour) first.
 */
export function activityText(item: {
  kind: string; count: number; target: string | null; detail: string | null; subjectName: string | null;
}): string {
  const n = item.count;
  const t = item.target ? `“${item.target}”` : null;
  const who = item.subjectName ?? "a kid";
  switch (item.kind) {
    case "chore.done": return (n > 1 ? `did ${n} chores` : `did ${t ?? "a chore"}`) + (item.detail ? ` · ${item.detail}` : "");
    case "chore.approved": return n > 1 ? `approved ${n} chores` : `approved ${t ?? "a chore"} for ${who}${item.detail ? ` · ${item.detail}` : ""}`;
    case "chore.undone": return (n > 1 ? `undid ${n} chores` : `undid ${t ?? "a chore"}`) + (item.detail ? ` · ${item.detail}` : "");
    // detail: "at the wall screen" (anyone there can tap a kid's name).
    case "chore.grabbed": return `took the bonus chore ${t ?? ""}`.trim() + (item.detail ? ` · ${item.detail}` : "");
    // detail: "free" or "−5 stars" (lib/choreGrabs.ts grabCostDetail).
    case "chore.dropped": return `dropped the bonus chore ${t ?? ""}`.trim() + (item.detail ? ` · ${item.detail}` : "");
    case "chore.expired": return `didn't finish the bonus chore ${t ?? ""} in 24 hours`.replace("  ", " ") + (item.detail ? ` · ${item.detail}` : "");
    case "chore.reposted": return `posted the bonus chore ${t ?? ""} again`.replace("  ", " ");
    case "points.given": return `gave ${who} ${n} ${n === 1 ? "star" : "stars"}${t ? ` for ${t}` : ""}`;
    case "points.taken": return `took ${n} ${n === 1 ? "star" : "stars"} from ${who}${t ? ` for ${t}` : ""}`;
    case "reward.approved": return `approved ${who}'s reward ${t ?? ""}`.trim();
    case "wallet.added": return `added ${money(n)} to ${who}'s wallet${t ? ` · ${item.target}` : ""}`;
    case "wallet.taken": return `took ${money(n)} from ${who}'s wallet${t ? ` · ${item.target}` : ""}`;
    // count is cents; target says where it went ("Spend $5 · Invest $5") or to whom.
    case "money.split": return `split ${money(n)} into buckets${item.target ? ` · ${item.target}` : ""}`;
    case "money.undone": return `undid ${item.target === "move" ? "moving" : "splitting"} ${money(n)}${item.detail ? ` · ${item.detail}` : ""}`;
    case "money.spend_moved": return `moved ${money(n)} out of ${item.subjectName ? `${item.subjectName}'s` : "their"} Spend${t ? ` into ${t}` : ""}`;
    case "money.ask": return `asked to move ${money(n)} from Invest to Spend`;
    case "money.moved": return `moved ${money(n)} from ${who}'s Invest to Spend${item.detail ? ` · ${item.detail}` : ""}`;
    case "money.invest_given": return `moved ${money(n)} from ${item.subjectName ? `${item.subjectName}'s` : "their"} Invest to Give`;
    // count is the bill in cents, target the year.
    case "money.tax": return `paid ${money(n)} in ${item.target ?? "yearly"} taxes from Spend`;
    case "money.donated": return `gave ${money(n)} from ${who}'s Give${t ? ` to ${t}` : ""}`;
    case "money.interest": return `paid ${money(n)} interest to ${who}'s Invest`;
    case "money.stars": return `turned ${item.target ?? "stars"} into ${money(n)}`;
    case "grocery.added": return `added ${n === 1 && t ? t : `${n} ${n === 1 ? "item" : "items"}`} to ${item.detail ?? "the grocery list"}`;
    case "meal.planned": return n > 1 ? `made ${n} changes to the meal plan` : `put ${t ?? "a meal"} on the meal plan${item.detail ? ` for ${item.detail}` : ""}`;
    case "recipe.saved": return n > 1 ? `saved ${n} recipes to the cookbook` : `saved ${t ?? "a recipe"} to the cookbook`;
    case "reminder.voice":
    case "reminder.kid": return `added a reminder: ${t ?? "(untitled)"}${item.detail ? ` for ${dayLabel(item.detail)}` : ""}`;
    case "request.grocery": return (n > 1 ? `asked for ${n} things from the store` : `asked for ${t ?? "something"} from the store`)
      + (item.detail === ACTIVITY_GUESSED_BY_VOICE ? " (name guessed by voice)" : "");
    case "request.reward": return `asked for the reward ${t ?? ""}`.trim();
    case "camera.viewed": return n > 1 ? `looked at the ${item.target ?? "a"} camera ${n} times` : `looked at the ${item.target ?? "a"} camera`;
    // The actor is "Thermostat"; target is "Cabin · Living room", detail "48°F".
    case "thermostat.low": return `${item.target ?? "a thermostat"} is down to ${item.detail ?? "a low temperature"}`;
    case "thermostat.high": return `${item.target ?? "a thermostat"} is up to ${item.detail ?? "a high temperature"}`;
    case "thermostat.offline": return item.detail === "sign-in"
      ? `can't reach ${item.target ?? "the thermostats"}: reconnect in Settings → Connections → Thermostats`
      : `${item.target ?? "a thermostat"} hasn't reported for hours`;
    case "thermostat.changed": return item.detail === "schedule"
      ? `put ${item.target ?? "a thermostat"} back on its schedule`
      : `changed ${item.target ?? "a thermostat"} to ${item.detail ?? "a new temperature"}`;
    case "thermostat.ok": return `${item.target ?? "a thermostat"} is back to normal${item.detail ? ` (${item.detail})` : ""}`;
    // The actor is "Wall tablet"; detail is the battery's temperature ("115°F").
    case "tablet.hot": return `is running hot${item.detail ? ` (battery ${item.detail})` : ""}: check the airflow behind the frame`;
    case "tablet.ok": return `has cooled down${item.detail ? ` (battery ${item.detail})` : ""}`;
    // The actor is the service ("Spotify"); detail is the problem.
    case "connection.broken": return CONNECTION_TEXT[item.detail ?? ""] ?? "needs a parent to look at it";
    // The actor is the camera ("Front Door"); target is "camera" unless its name says so, detail "15" or "dead:15".
    case "ring.battery-low": return batteryRowText(item.target, item.detail);
    // The actor is the owner; the change came through his assistant's API key.
    case "harper.workouts": return harperText(n, "workouts");
    case "harper.maintenance": return harperText(n, "maintenance");
    case "harper.todos": return harperText(n, "to-dos");
    case "harper.other": return harperText(n, "HomeHub");
    // target "Holden's wake-up" (or "wake-up on My Restore"), detail "to 6:45 AM" / "off" / "on" / "to Weekdays".
    case "alarm.changed": {
      const what = item.target ?? "an alarm";
      if (n > 1) return `changed ${what} ${n} times`;
      if (item.detail === "off" || item.detail === "on") return `turned ${what} ${item.detail}`;
      return `changed ${what}${item.detail ? ` ${item.detail}` : ""}`;
    }
    // target is the rooms ("the kitchen and hallway"); detail the vacuum's name when there's more than one.
    case "vacuum.started": {
      const which = item.detail ?? "the vacuum";
      if (n > 1) return `started ${which} ${n} times`;
      return item.target ? `started ${which} in ${item.target}` : `started ${which}`;
    }
    case "vacuum.paused": return n > 1 ? `paused ${item.detail ?? "the vacuum"} ${n} times` : `paused ${item.detail ?? "the vacuum"}`;
    case "vacuum.resumed": return n > 1 ? `resumed ${item.detail ?? "the vacuum"} ${n} times` : `resumed ${item.detail ?? "the vacuum"}`;
    case "vacuum.sent_home": return n > 1 ? `sent ${item.detail ?? "the vacuum"} home ${n} times` : `sent ${item.detail ?? "the vacuum"} home`;
    // detail "on" (home today) or "off" (taken back); the date is always that day's.
    case "kid.home_today": return item.detail === "off" ? `said ${who} is going to school today after all` : `said ${who} is home from school today`;
    // The actor is "Wall screen"; target the task's title, detail the home's name.
    case "maintenance.done": return (n > 1 ? `marked ${n} home tasks done` : `marked ${t ?? "a home task"} done`) + (item.detail ? ` · ${item.detail}` : "");
    case "maintenance.undone": return (n > 1 ? `undid ${n} home tasks` : `undid marking ${t ?? "a home task"} done`) + (item.detail ? ` · ${item.detail}` : "");
    // The actor is the kid; it waits for a parent's approval in Kids → Chores.
    case "maintenance.kid_job": return (n > 1 ? `did ${n} home jobs for stars` : `did ${t ? `the home job ${t}` : "a home job"} for stars`)
      + (item.detail ? ` · ${item.detail}` : "");
    // A count only: the words are in Settings → Voice → What Homie learned, where the link goes.
    case "voice.learned": return n > 1 ? `learned ${n} new phrases at the wall screen` : "learned a new phrase at the wall screen";
    // The actor is the kid; target the workout's name (a routine a parent named), detail "at the gym screen".
    case "workout.kid_done": return (n > 1 ? `finished ${n} workouts` : `finished the workout ${t ?? ""}`.trim()) + (item.detail ? ` · ${item.detail}` : "");
    default: return "did something";
  }
}

function harperText(n: number, area: string): string {
  return n > 1 ? `made ${n} changes to ${area} via Harper` : `made a change to ${area} via Harper`;
}

const CONNECTION_TEXT: Record<string, string> = {
  reconnect: "needs you to sign in again",
  update: "needs a fresh sign-in for Play on this computer",
  offline: "hasn't checked in for a while",
  failing: "keeps failing to load",
};

const lastPrune = new Map<number, number>();
/** Drops items older than KEEP_DAYS, at most hourly per household. Never throws. */
export async function pruneActivity(householdId: number, now = Date.now()): Promise<void> {
  if ((lastPrune.get(householdId) ?? 0) > now - 60 * 60 * 1000) return;
  lastPrune.set(householdId, now);
  try {
    await db.delete(householdActivityTable).where(and(
      eq(householdActivityTable.householdId, householdId),
      // A break, or a low camera battery, stays listed until it's fixed, however long that takes.
      notInArray(householdActivityTable.kind, [...LASTING_KINDS]),
      lt(householdActivityTable.updatedAt, new Date(now - KEEP_DAYS * 24 * 60 * 60 * 1000)),
    ));
  } catch (err) {
    reportError("Couldn't prune household activity", (err as Error)?.name);
  }
}


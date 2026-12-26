// Phone alerts for parents: the rules, with no database or network, so
// test:parent-alerts can check them. lib/parentAlerts.ts loads what's
// happening, asks these rules who gets what, and sends it through the
// existing web push.
//
// - Who: phones and computers with push turned on whose account is an
//   approved family account linked to a parent (the audience of Activity's
//   adults-only items). Never cleaners, kids or unlinked accounts.
// - What: a switch per kind per parent; defaults on for broken connections,
//   tablet heat and thermostats, off for the doorbell and kids' asks.
// - When: never during the parent's quiet hours (default 22:00–06:30 on the
//   household's clock), except a thermostat alert being raised. Most alerts
//   wait out quiet hours while they're still true; a doorbell ring doesn't.
// - Once: each alert goes to each device once (notification_delivery's
//   dedupe key). "Back to normal" goes only to devices that were told about
//   the problem. Kids' asks are grouped: at most one push per kind per device
//   every 30 minutes, covering what came in since the last one.
// - Words: plain, no secrets, no third-party account names, no kid-typed text.
// - Get-ready ideas from the calendar (lib/calendarSuggestions.ts): one
//   grouped push per device when there are new open ideas for tomorrow, from
//   4 PM on the parent's clock until their quiet hours start; one missed that
//   evening goes the next morning (after quiet hours, before 10 AM) while the
//   event is still ahead. Counts only, never an event title: the lock screen
//   shows it, and "Cabin trip" there says the house will be empty.
// - Ring camera batteries (lib/ringBatteryWatch.ts): one push per camera per
//   low spell (20% or less until it's back to 40%), held by quiet hours.
// - The 3D printer (lib/printerRules.ts): finished, failed and needs help,
//   once each per print, held by quiet hours. Never the print's name.
// - Coming back (lib/comeBackRules.ts): something still happening is pushed
//   again on its interval, with the same switch: a thermostat alert every
//   4 hours (at once when 5°F worse), the hot tablet every hour, and waiting
//   things (kids' asks, a broken connection, a low camera battery, a home
//   due for its check) once a day from 9 AM on the parent's clock. Once one
//   has come back, only its come-backs are sent (a phone added later never
//   gets the first push and the repeat).

import { homeNameForAlert, REMIND_PUSH_FROM, REMIND_PUSH_UNTIL } from "./homeCheckReminderRules";
import { batteryAlertWords } from "./ringBatteryRules";
import { inQuietWindow, localDay, localTime } from "./parentClock";
import { comeBackZone, dailyComeBack, dailyMarkTime, dailyPushUntil, daysBetween, zonedTime } from "./comeBackRules";

export { inQuietWindow, localDay, localTime };

export const PARENT_ALERT_KINDS = ["connections", "tabletHeat", "thermostats", "doorbell", "kidsAsks", "calendarIdeas", "homeChecks", "ringBattery", "printer"] as const;
export type ParentAlertKind = (typeof PARENT_ALERT_KINDS)[number];

export interface ParentAlertPrefs {
  connections: boolean;
  tabletHeat: boolean;
  thermostats: boolean;
  doorbell: boolean;
  kidsAsks: boolean;
  /** Get-ready ideas from the calendar (migration 0130's column; on by default). */
  calendarIdeas: boolean;
  /** A home is due for its photo check-up (migration 0136's column; on by default). */
  homeChecks: boolean;
  /** A Ring camera's battery is low (migration 0138's column; on by default). */
  ringBattery: boolean;
  /** The 3D printer finished, failed or needs help (migration 0158's column; on by default). */
  printer: boolean;
  quietHours: boolean;
  /** "HH:MM", the parent's local clock. */
  quietStart: string;
  quietEnd: string;
  /** The browser's zone when they last saved; null = the household's. */
  timezone: string | null;
}

export const DEFAULT_PARENT_ALERT_PREFS: Readonly<ParentAlertPrefs> = Object.freeze({
  connections: true,
  tabletHeat: true,
  thermostats: true,
  doorbell: false,
  kidsAsks: false,
  calendarIdeas: true,
  homeChecks: true,
  ringBattery: true,
  printer: true,
  quietHours: true,
  quietStart: "22:00",
  quietEnd: "06:30",
  timezone: null,
});

export const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function prefsOrDefaults(row: Partial<ParentAlertPrefs> | null | undefined): ParentAlertPrefs {
  const prefs = { ...DEFAULT_PARENT_ALERT_PREFS };
  if (!row) return prefs;
  for (const kind of PARENT_ALERT_KINDS) if (typeof row[kind] === "boolean") prefs[kind] = row[kind]!;
  if (typeof row.quietHours === "boolean") prefs.quietHours = row.quietHours;
  if (typeof row.quietStart === "string" && TIME_PATTERN.test(row.quietStart)) prefs.quietStart = row.quietStart;
  if (typeof row.quietEnd === "string" && TIME_PATTERN.test(row.quietEnd)) prefs.quietEnd = row.quietEnd;
  if (typeof row.timezone === "string" && validTimezone(row.timezone)) prefs.timezone = row.timezone;
  return prefs;
}

export function validTimezone(value: string): boolean {
  if (value.length < 1 || value.length > 100) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}

export function isQuietNow(prefs: ParentAlertPrefs, now: Date, householdZone: string): boolean {
  if (!prefs.quietHours) return false;
  return inQuietWindow(localTime(now, prefs.timezone ?? householdZone), prefs.quietStart, prefs.quietEnd);
}

/**
 * Whether a timed come-back (lib/comeBackRules.ts) waits now: the parent's
 * quiet hours on their own clock, and always on an unknown one (a household
 * zone reads "UTC" until someone sets it), as the daily ones do. Only the
 * 5° rule gets past this.
 */
export function timedQuiet(prefs: ParentAlertPrefs, now: Date, householdZone: string | undefined): boolean {
  const zone = comeBackZone(prefs, householdZone);
  if (!zone) return true;
  return isQuietNow({ ...prefs, timezone: zone }, now, zone);
}

/** Who may get parent alerts: approved family accounts linked to a parent of the same household. */
export function isParentAudience(account: { role: string | null; householdId: number | null; memberRole: string | null; memberHouseholdId: number | null }): boolean {
  return account.role === "family"
    && account.householdId !== null
    && account.memberRole === "parent"
    && account.memberHouseholdId === account.householdId;
}

// ── alerts ───────────────────────────────────────────────────────────────────

/** Kept in notification_delivery.kind, so a kind's last push can be found. */
export type DeliveryKind =
  | "parent.connection"
  | "parent.tablet-hot" | "parent.tablet-ok"
  | "parent.thermostat" | "parent.thermostat-ok"
  | "parent.doorbell"
  | "parent.kids-grocery" | "parent.kids-reward" | "parent.kids-money"
  | "parent.calendar-ideas"
  | "parent.home-check"
  | "parent.ring-battery"
  | "parent.printer-done" | "parent.printer-failed" | "parent.printer-help";

export interface ParentAlert {
  kind: ParentAlertKind;
  householdId: number;
  deliveryKind: DeliveryKind;
  /** Unique per event: with the device it's the dedupe key. */
  key: string;
  entityId: number;
  title: string;
  body: string;
  /** A page in the signed-in app (public/sw.js only opens its own pages). */
  url: string;
  /** Same tag replaces the older notification on the phone ("back to normal" replaces the alert). */
  tag: string;
  /** Sent during quiet hours too (a thermostat alert being raised). */
  ignoresQuiet?: boolean;
  /** Only between these times ("HH:MM", from and until) on the parent's own clock; outside them it waits. */
  between?: readonly [string, string];
  /** "Back to normal": only to devices that got this alert's key. */
  follows?: string;
  /** Only this account's devices: a timed come-back is per parent (lib/comeBackRules.ts). */
  forAccount?: string;
  /** Sent instead of the alert with this key (its first push): that one isn't planned for the device any more. */
  supersedes?: string;
  /** Replaces `supersedes` only on a device that got it; otherwise this one isn't sent and the first push goes instead. */
  supersedesIfSent?: boolean;
  /** Not to these accounts' devices: it already came back to them (home_item_returns), so its first push is stale. */
  skipAccounts?: readonly string[];
  /**
   * Comes back once a day while still true: from the parent's daily
   * come-back time (9 AM, or when their quiet hours end) until 8 PM, never
   * on the day it started (`since`, or `sinceDay` on the household's clock).
   * The day is added to `key`.
   */
  daily?: { since: number; sinceDay?: string; everyDays?: number };
  urgent?: boolean;
  ttlSeconds: number;
}

/** One waiting kid's ask (grocery or reward). */
/** byVoice: a grocery ask whose asker Homie guessed from a taught voice (lib/voiceAskerMarks.ts). */
export interface KidAsk { id: number; householdId: number; name: string | null; createdAt: number; byVoice?: boolean }

/** An open get-ready idea (calendar_suggestions), as the push needs it: no words. */
export interface CalendarIdeaRow {
  id: number;
  householdId: number;
  /** The day before the event (YYYY-MM-DD). */
  dueDate: string;
  eventDate: string;
  /** A timed event's start (ms); null for all-day. */
  eventAt: number | null;
}

/** From this time on the parent's clock, the evening before. */
export const IDEAS_EVENING_FROM = "16:00";
/** A push missed in the evening still goes the next morning before this. */
export const IDEAS_MORNING_UNTIL = "10:00";
/** A timed event must still be this far off for a morning push. */
export const IDEAS_MORNING_LEAD_MS = 60 * 60_000;
export const IDEAS_COOLDOWN_MS = 30 * 60_000;


/**
 * Whether an idea may be pushed now, on the parent's clock: the evening
 * before (from 4 PM), or the morning of (before 10 AM, the event still ahead).
 * Quiet hours are the planner's job.
 */
export function ideaPushableNow(idea: CalendarIdeaRow, now: number, zone: string): boolean {
  const at = new Date(now);
  const today = localDay(at, zone);
  const time = localTime(at, zone);
  if (idea.dueDate === today) return time >= IDEAS_EVENING_FROM && idea.eventDate > today;
  if (idea.eventDate === today && idea.dueDate < today) {
    if (time >= IDEAS_MORNING_UNTIL) return false;
    return idea.eventAt === null || idea.eventAt - now >= IDEAS_MORNING_LEAD_MS;
  }
  return false;
}

/** The words: a count, never what the event or the idea is. */
export function calendarIdeasMessage(count: number, evening: boolean): { title: string; body: string } {
  return {
    title: evening ? "Get ready for tomorrow" : "Get ready for today",
    body: count === 1
      ? "1 idea from your calendar. Tap to add it or skip it on Home."
      : `${count} ideas from your calendar. Tap to add them or skip them on Home.`,
  };
}

export interface Device {
  subscriptionId: number;
  householdId: number;
  memberId: number;
  /** The account the device is signed in as (a come-back is per account). */
  clerkId?: string;
  prefs: ParentAlertPrefs;
  quiet: boolean;
}

export const KIDS_ASK_COOLDOWN_MS = 30 * 60_000;
/** Asks older than this never start a push (no backlog of old asks the day it's turned on). */
export const KIDS_ASK_MAX_AGE_MS = 12 * 60 * 60_000;
/** "Back to normal" is still worth sending for this long (a cabin that warmed up overnight, told in the morning). */
export const CLEAR_MAX_AGE_MS = 12 * 60 * 60_000;
/** A ring older than this is not worth a push. */
export const DOORBELL_MAX_AGE_MS = 3 * 60_000;
/** At most this many pushes per device per run; the rest wait for the next minute. */
export const MAX_PER_DEVICE_PER_RUN = 4;

export function dedupeKey(alertKey: string, subscriptionId: number): string {
  return `parent:${alertKey}:web:${subscriptionId}`;
}

export interface PlannedAlert {
  device: Device;
  alert: ParentAlert;
  dedupeKey: string;
  /** How many morning come-backs this one push covers (connections, batteries). */
  groupCount?: number;
}

export interface PlanInput {
  alerts: ParentAlert[];
  /** Kids' asks still waiting, per kind (the last 12 hours: what a first push may cover). */
  kidAsks: { grocery: KidAsk[]; reward: KidAsk[]; money?: KidAsk[] };
  /** Every ask still waiting from the last 30 days, per kind: what comes back each morning. */
  waitingAsks?: { grocery: KidAsk[]; reward: KidAsk[]; money?: KidAsk[] };
  /** Open get-ready ideas for events still ahead. */
  calendarIdeas?: CalendarIdeaRow[];
  /** Each household's clock, for parents who never saved their own zone. */
  zones?: ReadonlyMap<number, string>;
  devices: Device[];
  /** Dedupe keys already sent (for "back to normal" and to skip repeats early). */
  sent: ReadonlySet<string>;
  /** First pushes' dedupe keys whose come-back (`…:again:…`) was sent to that device (againSentFrom), so "back to normal" follows those too. */
  againSent?: ReadonlySet<string>;
  /** Per device and kind: the last push of that kind (time and the newest ask id it covered). */
  lastKidsPush: ReadonlyMap<string, { at: number; entityId: number }>;
  now: number;
}

export function lastKidsPushKey(subscriptionId: number, kind: DeliveryKind): string {
  return `${subscriptionId}|${kind}`;
}

/** A daily come-back's dedupe key for this device right now (`key` plus the parent's day), or null when it isn't time. */
export function dailyAlertKey(alert: ParentAlert, device: Device, now: number, zones?: ReadonlyMap<number, string>): string | null {
  if (!alert.daily) return alert.key;
  const zone = comeBackZone(device.prefs, zones?.get(device.householdId));
  if (!zone) return null;
  const at = new Date(now);
  const today = localDay(at, zone);
  const sinceDay = alert.daily.sinceDay ?? localDay(new Date(alert.daily.since), zone);
  const back = dailyComeBack(sinceDay, now, device.prefs, zone);
  if (!back || back.day !== today || localTime(at, zone) >= dailyPushUntil(device.prefs)) return null;
  if (alert.daily.everyDays && daysBetween(sinceDay, today) % alert.daily.everyDays !== 0) return null;
  return `${alert.key}:${today}`;
}

/**
 * Sent come-back keys (`parent:<first>:again:<at>:web:<device>`) as the first
 * push's key for that device, so "back to normal" goes to a phone that only
 * ever got a repeat.
 */
export function againSentFrom(keys: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const key of keys) {
    const match = /^parent:(.+):again:\d+:web:(\d+)$/.exec(key);
    if (match) out.add(`parent:${match[1]}:web:${match[2]}`);
  }
  return out;
}

/** The same alert, not for these accounts (a come-back already reached them). */
export function withoutAccounts(alert: ParentAlert, clerkIds: readonly string[]): ParentAlert {
  return clerkIds.length === 0 ? alert : { ...alert, skipAccounts: [...(alert.skipAccounts ?? []), ...clerkIds] };
}

/** When today's daily come-back is (or was) on this parent's clock. */
function dailyMarkAt(device: Device, now: number, zones?: ReadonlyMap<number, string>): number | null {
  const zone = comeBackZone(device.prefs, zones?.get(device.householdId));
  return zone ? zonedTime(localDay(new Date(now), zone), dailyMarkTime(device.prefs), zone) : null;
}

/** Morning come-backs grouped into one push per kind (several broken connections, several low batteries). */
const GROUPED_AGAIN: Partial<Record<ParentAlertKind, { tag: string; url: string; words: (count: number) => { title: string; body: string } }>> = {
  connections: { tag: "conn-still", url: "/settings", words: count => ({ title: `${count} connections still need you`, body: "Tap to see which and fix them in Settings." }) },
  ringBattery: { tag: "ring-battery-still", url: "/", words: count => ({ title: `${count} camera batteries still low`, body: "Tap to see which on Home." }) },
};

/** Whether a daily come-back has happened at least once for this device's parent (so it replaces the first push). */
function cameBack(alert: ParentAlert, device: Device, now: number, zones?: ReadonlyMap<number, string>): boolean {
  if (!alert.daily) return true;
  const zone = comeBackZone(device.prefs, zones?.get(device.householdId));
  if (!zone) return false;
  return dailyComeBack(alert.daily.sinceDay ?? localDay(new Date(alert.daily.since), zone), now, device.prefs, zone) !== null;
}

/** The asks of one kind that come back to this device's parent today, and the key their push would have. */
export function kidsComingBack(asks: KidAsk[], device: Device, now: number, zones: ReadonlyMap<number, string> | undefined, tag: string): { asks: KidAsk[]; key: string } | null {
  const zone = comeBackZone(device.prefs, zones?.get(device.householdId));
  if (!zone) return null;
  const at = new Date(now);
  const today = localDay(at, zone);
  if (localTime(at, zone) >= dailyPushUntil(device.prefs)) return null;
  const back = asks.filter(ask => ask.householdId === device.householdId
    && dailyComeBack(localDay(new Date(ask.createdAt), zone), now, device.prefs, zone)?.day === today);
  return back.length > 0 ? { asks: back, key: `${tag}-again:${device.householdId}:${today}` } : null;
}

function firstName(name: string | null): string | null {
  const first = (name ?? "").trim().split(/\s+/)[0] ?? "";
  return first ? first.slice(0, 30) : null;
}

/** The words for a grouped kids' push. Never what the kid typed or asked for. */
export function kidsAskMessage(kind: "grocery" | "reward" | "money", asks: KidAsk[]): { title: string; body: string } {
  // A name Homie only guessed by voice says so, as Kitchen does ("Holden (by voice)"), unless
  // that person also asked under their own name in this batch.
  const plain = new Set(asks.filter(ask => !ask.byVoice).map(ask => firstName(ask.name) ?? "The wall screen"));
  const names = [...new Set(asks.map(ask => {
    const name = firstName(ask.name) ?? "The wall screen";
    return ask.byVoice && ask.name && !plain.has(name) ? `${name} (by voice)` : name;
  }))];
  if (kind === "grocery") {
    const title = asks.length === 1 ? "Grocery ask" : `${asks.length} grocery asks`;
    const body = asks.length === 1
      ? `${names[0]} asked for something on the grocery list. Add it or decline it in Kitchen.`
      : `${listNames(names)} asked for things on the grocery list. Add or decline them in Kitchen.`;
    return { title, body };
  }
  if (kind === "money") {
    // Never the amount: a lock screen is read by anyone nearby.
    const title = asks.length === 1 ? "Invest ask" : `${asks.length} Invest asks`;
    const body = asks.length === 1
      ? `${names[0]} asked to move Invest money to Spend. Approve or decline it in Kids.`
      : `${listNames(names)} asked to move Invest money to Spend. Approve or decline them in Kids.`;
    return { title, body };
  }
  const title = asks.length === 1 ? "Reward ask" : `${asks.length} reward asks`;
  const body = asks.length === 1
    ? `${names[0]} asked for a reward with their stars. Approve or decline it in Kids.`
    : `${listNames(names)} asked for rewards with their stars. Approve or decline them in Kids.`;
  return { title, body };
}

/** "Grocery ask still waiting", "2 reward asks still waiting". */
export function stillWaitingTitle(kind: "grocery" | "reward" | "money", count: number): string {
  const noun = kind === "grocery" ? "grocery ask" : kind === "money" ? "Invest ask" : "reward ask";
  return count === 1 ? `${noun[0]!.toUpperCase()}${noun.slice(1)} still waiting` : `${count} ${noun}s still waiting`;
}

function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "Someone";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

const KIDS_KINDS = [
  { ask: "grocery", deliveryKind: "parent.kids-grocery", url: "/meals?view=shopping", tag: "kids-grocery" },
  { ask: "reward", deliveryKind: "parent.kids-reward", url: "/kids?view=points", tag: "kids-reward" },
  { ask: "money", deliveryKind: "parent.kids-money", url: "/kids?view=wallet", tag: "kids-money" },
] as const;

/**
 * Who gets what this run. Pure: the caller loaded the devices (already only
 * parents), their prefs, what's happening and what was sent.
 */
export function planParentAlerts(input: PlanInput): PlannedAlert[] {
  const planned: PlannedAlert[] = [];
  for (const device of input.devices) {
    const mine: PlannedAlert[] = [];
    const applicable = input.alerts.filter(alert => alert.householdId === device.householdId
      && (!alert.forAccount || alert.forAccount === device.clerkId)
      && !(device.clerkId && alert.skipAccounts?.includes(device.clerkId)));
    // Once something has come back, only its come-backs are sent.
    const firstSent = (alert: ParentAlert) => !alert.supersedesIfSent || input.sent.has(dedupeKey(alert.supersedes!, device.subscriptionId));
    const superseded = new Set(applicable.flatMap(alert =>
      alert.supersedes && firstSent(alert) && cameBack(alert, device, input.now, input.zones) ? [alert.supersedes] : []));
    for (const listed of applicable) {
      if (superseded.has(listed.key)) continue;
      if (listed.supersedes && !firstSent(listed)) continue;
      const dailyKey = dailyAlertKey(listed, device, input.now, input.zones);
      if (dailyKey === null) continue;
      const alert = dailyKey === listed.key ? listed : { ...listed, key: dailyKey };
      if (!device.prefs[alert.kind]) continue;
      if (device.quiet && !alert.ignoresQuiet) continue;
      if (alert.between) {
        // Daytime only means on a clock we know: the parent's saved zone, else the household's. With
        // neither (a household's zone reads "UTC" until someone sets one) 9 AM UTC is the middle of
        // the night here, so it isn't sent; Home's row still says so.
        const household = input.zones?.get(device.householdId);
        const zone = device.prefs.timezone ?? (household && household !== "UTC" ? household : null);
        if (!zone) continue;
        const time = localTime(new Date(input.now), zone);
        if (time < alert.between[0] || time >= alert.between[1]) continue;
      }
      const key = dedupeKey(alert.key, device.subscriptionId);
      if (input.sent.has(key)) continue;
      if (alert.follows) {
        const followed = dedupeKey(alert.follows, device.subscriptionId);
        if (!input.sent.has(followed) && !input.againSent?.has(followed)) continue;
      }
      const grouped = alert.daily ? GROUPED_AGAIN[alert.kind] : undefined;
      const twin = grouped ? mine.find(entry => entry.dedupeKey === key) : undefined;
      if (twin && grouped) {
        // Another of the same kind this morning: one push saying how many.
        const count = (twin.groupCount ?? 1) + 1;
        twin.groupCount = count;
        twin.alert = { ...twin.alert, ...grouped.words(count), tag: grouped.tag, url: grouped.url };
        continue;
      }
      mine.push({ device, alert, dedupeKey: key });
    }
    if (device.prefs.kidsAsks && !device.quiet) {
      for (const kind of KIDS_KINDS) {
        // Still waiting from an earlier day: one push per kind each morning (none while a new-asks push goes).
        const again = kidsComingBack(input.waitingAsks?.[kind.ask] ?? [], device, input.now, input.zones, kind.tag);
        const last = input.lastKidsPush.get(lastKidsPushKey(device.subscriptionId, kind.deliveryKind));
        const pushAgain = () => {
          if (!again || input.sent.has(dedupeKey(again.key, device.subscriptionId))) return;
          // A push of this kind since this morning's come-back time already told them today.
          const markAt = dailyMarkAt(device, input.now, input.zones);
          if (last && markAt !== null && last.at >= markAt) return;
          const words = kidsAskMessage(kind.ask, again.asks);
          mine.push({
            device,
            dedupeKey: dedupeKey(again.key, device.subscriptionId),
            alert: {
              kind: "kidsAsks",
              householdId: device.householdId,
              deliveryKind: kind.deliveryKind,
              key: again.key,
              // Never below the last push's: asks pushed since must not count as new again.
              entityId: Math.max(last?.entityId ?? 0, ...again.asks.map(ask => ask.id)),
              title: stillWaitingTitle(kind.ask, again.asks.length),
              body: words.body,
              url: kind.url,
              tag: kind.tag,
              ttlSeconds: 6 * 60 * 60,
            },
          });
        };
        // One push of a kind per 30 minutes, "still waiting" included.
        if (last && input.now - last.at < KIDS_ASK_COOLDOWN_MS) continue;
        const asks = (input.kidAsks[kind.ask] ?? []).filter(ask =>
          ask.householdId === device.householdId
          && input.now - ask.createdAt <= KIDS_ASK_MAX_AGE_MS
          && (!last || ask.id > last.entityId));
        if (asks.length === 0) { pushAgain(); continue; }
        const newest = Math.max(...asks.map(ask => ask.id));
        const alertKey = `${kind.tag}:${device.householdId}:${newest}`;
        const key = dedupeKey(alertKey, device.subscriptionId);
        if (input.sent.has(key)) continue;
        // After 9 AM this push holds off "still waiting", so the older waiting asks go in it too.
        const older = again && !input.sent.has(dedupeKey(again.key, device.subscriptionId))
          ? again.asks.filter(ask => !asks.some(other => other.id === ask.id)) : [];
        const words = kidsAskMessage(kind.ask, [...asks, ...older]);
        mine.push({
          device,
          dedupeKey: key,
          alert: {
            kind: "kidsAsks",
            householdId: device.householdId,
            deliveryKind: kind.deliveryKind,
            key: alertKey,
            entityId: newest,
            ...words,
            url: kind.url,
            tag: kind.tag,
            ttlSeconds: 6 * 60 * 60,
          },
        });
      }
    }
    if (device.prefs.calendarIdeas && !device.quiet && input.calendarIdeas?.length) {
      const zone = device.prefs.timezone ?? input.zones?.get(device.householdId) ?? "UTC";
      const last = input.lastKidsPush.get(lastKidsPushKey(device.subscriptionId, "parent.calendar-ideas"));
      const ideas = (last && input.now - last.at < IDEAS_COOLDOWN_MS) ? [] : input.calendarIdeas.filter(idea =>
        idea.householdId === device.householdId
        && (!last || idea.id > last.entityId)
        && ideaPushableNow(idea, input.now, zone));
      if (ideas.length > 0) {
        const newest = Math.max(...ideas.map(idea => idea.id));
        const alertKey = `ideas:${device.householdId}:${newest}`;
        const key = dedupeKey(alertKey, device.subscriptionId);
        if (!input.sent.has(key)) {
          const evening = ideas.some(idea => idea.dueDate === localDay(new Date(input.now), zone));
          mine.push({
            device,
            dedupeKey: key,
            alert: {
              kind: "calendarIdeas",
              householdId: device.householdId,
              deliveryKind: "parent.calendar-ideas",
              key: alertKey,
              entityId: newest,
              ...calendarIdeasMessage(ideas.length, evening),
              url: "/",
              tag: "calendar-ideas",
              ttlSeconds: 4 * 60 * 60,
            },
          });
        }
      }
    }
    // Most important first, then cap so a first run can't flood a phone.
    mine.sort((a, b) => rank(a.alert) - rank(b.alert));
    planned.push(...mine.slice(0, MAX_PER_DEVICE_PER_RUN));
  }
  return planned;
}

function rank(alert: ParentAlert): number {
  if (alert.kind === "thermostats" && !alert.follows) return 0;
  if (alert.kind === "doorbell") return 1;
  if (alert.kind === "tabletHeat" && !alert.follows) return 2;
  if (alert.kind === "connections") return 3;
  return 4;
}

// ── the words for each alert ─────────────────────────────────────────────────

const PROBLEM_WORDS: Record<string, (label: string) => string> = {
  reconnect: label => `${label} needs you to sign in again.`,
  offline: label => `${label} hasn't checked in for a while.`,
  failing: label => `${label} keeps failing to load.`,
};

/** A broken connection, from its Home → Activity row (one per break). "update" isn't broken, so it's left out. */
export function connectionAlert(row: { id: number; householdId: number; label: string; problem: string; link: string | null }): ParentAlert | null {
  const words = PROBLEM_WORDS[row.problem];
  if (!words) return null;
  const label = row.label.replace(/\s+/g, " ").trim().slice(0, 40) || "A connection";
  return {
    kind: "connections",
    householdId: row.householdId,
    deliveryKind: "parent.connection",
    key: `conn:${row.householdId}:${row.id}`,
    entityId: row.id,
    title: "HomeHub needs you",
    body: `${words(label)} Tap to fix it in Settings.`,
    url: safeLink(row.link) ?? "/settings",
    tag: `conn-${row.id}`,
    ttlSeconds: 12 * 60 * 60,
  };
}

/** Only HomeHub's own pages, as stored by the server. */
export function safeLink(link: string | null): string | null {
  if (!link || !link.startsWith("/") || link.startsWith("//") || link.length > 200) return null;
  return /^\/[A-Za-z0-9/_\-?=&%.]*$/.test(link) ? link : null;
}

const degrees = (value: number | null) => (value === null ? null : `${Math.round(value)}°F`);

export function tabletHotAlert(householdId: number, startedAt: number, temperatureF: number | null): ParentAlert {
  const reading = degrees(temperatureF);
  return {
    kind: "tabletHeat",
    householdId,
    deliveryKind: "parent.tablet-hot",
    key: `tablet-hot:${householdId}:${startedAt}`,
    entityId: householdId,
    title: "Wall tablet is hot",
    body: `${reading ? `Its battery is at ${reading}. ` : ""}Check it isn't overheating in its frame.`,
    url: "/",
    tag: "tablet-heat",
    ttlSeconds: 6 * 60 * 60,
  };
}

export function tabletOkAlert(householdId: number, startedAt: number, clearedAt: number, temperatureF: number | null): ParentAlert {
  const reading = degrees(temperatureF);
  return {
    kind: "tabletHeat",
    householdId,
    deliveryKind: "parent.tablet-ok",
    key: `tablet-ok:${householdId}:${clearedAt}`,
    entityId: householdId,
    title: "Wall tablet cooled down",
    body: reading ? `Its battery is back to ${reading}.` : "Its battery is back to normal.",
    url: "/",
    tag: "tablet-heat",
    follows: `tablet-hot:${householdId}:${startedAt}`,
    ttlSeconds: 6 * 60 * 60,
  };
}

export interface ThermostatAlertRow {
  id: number;
  householdId: number;
  kind: "low" | "high" | "offline";
  name: string;
  place: string;
  temperatureF: number | null;
  limitF: number | null;
}

function thermostatLabel(row: Pick<ThermostatAlertRow, "name" | "place">): string {
  const name = row.name.replace(/\s+/g, " ").trim().slice(0, 40);
  const place = row.place.replace(/\s+/g, " ").trim().slice(0, 30);
  return [place, name].filter(Boolean).join(" · ") || "A thermostat";
}

export function thermostatRaisedAlert(row: ThermostatAlertRow): ParentAlert {
  const label = thermostatLabel(row);
  const reading = degrees(row.temperatureF);
  const limit = degrees(row.limitF);
  const title = row.kind === "low" ? `${row.place || "Home"} is cold` : row.kind === "high" ? `${row.place || "Home"} is hot` : "Thermostat not reporting";
  const body = row.kind === "offline"
    ? `${label} hasn't reported for hours. The heat may be off, or it lost its connection.`
    : `${label} is ${reading ?? "outside its limit"}${limit ? `, ${row.kind === "low" ? "below" : "above"} your ${limit} limit` : ""}.`;
  return {
    kind: "thermostats",
    householdId: row.householdId,
    deliveryKind: "parent.thermostat",
    key: `thermo:${row.householdId}:${row.id}`,
    entityId: row.id,
    title: title.slice(0, 60),
    body,
    url: "/",
    tag: `thermo-${row.id}`,
    ignoresQuiet: true,
    urgent: true,
    ttlSeconds: 12 * 60 * 60,
  };
}

export function thermostatClearedAlert(row: ThermostatAlertRow, nowTemperatureF: number | null): ParentAlert {
  const label = thermostatLabel(row);
  const reading = degrees(nowTemperatureF);
  return {
    kind: "thermostats",
    householdId: row.householdId,
    deliveryKind: "parent.thermostat-ok",
    key: `thermo-ok:${row.householdId}:${row.id}`,
    entityId: row.id,
    title: "Thermostat back to normal",
    body: row.kind === "offline"
      ? `${label} is reporting again${reading ? ` (${reading})` : ""}.`
      : `${label} is back inside your limits${reading ? ` (${reading})` : ""}.`,
    url: "/",
    tag: `thermo-${row.id}`,
    follows: `thermo:${row.householdId}:${row.id}`,
    ttlSeconds: 6 * 60 * 60,
  };
}

/** A doorbell ring. `deviceKey` is a hash of Ring's id, never the id. */
export function doorbellAlert(householdId: number, ring: { deviceKey: string; name: string; at: number }): ParentAlert {
  const name = ring.name.replace(/\s+/g, " ").trim().slice(0, 40);
  return {
    kind: "doorbell",
    householdId,
    deliveryKind: "parent.doorbell",
    key: `ding:${householdId}:${ring.deviceKey}:${ring.at}`,
    entityId: householdId,
    title: "Someone's at the door",
    body: name ? `${name} rang.` : "The doorbell rang.",
    url: "/",
    tag: "doorbell",
    urgent: true,
    ttlSeconds: 120,
  };
}

/**
 * A home's photo check-up came due (lib/homeCheckReminders.ts). One per home
 * and due day, in the daytime only. The home's name is the household's own
 * word for it ("Cabin"); nothing about what a check found.
 */
export function homeCheckDueAlert(row: { householdId: number; propertyId: number; name: string; dueDay: string }): ParentAlert {
  const name = homeNameForAlert(row.name);
  return {
    kind: "homeChecks",
    householdId: row.householdId,
    deliveryKind: "parent.home-check",
    key: `home-check:${row.propertyId}:${row.dueDay}`,
    entityId: row.propertyId,
    title: "Time for a home check",
    body: `${name || "One of your homes"} is due for its photo check-up. Tap to start.`,
    url: `/home-check/start/${row.propertyId}`,
    tag: homeCheckPushTag(row.propertyId),
    between: [REMIND_PUSH_FROM, REMIND_PUSH_UNTIL],
    ttlSeconds: 12 * 60 * 60,
  };
}

/**
 * A Ring camera's battery is low, from its Home → Activity row (one row per
 * low spell, lib/ringBatteryWatch.ts), so one push per spell. Not urgent: it
 * waits out quiet hours. The camera's name and the percent, nothing else.
 */
export function ringBatteryAlert(row: { id: number; householdId: number; name: string; detail: string | null }): ParentAlert {
  return {
    kind: "ringBattery",
    householdId: row.householdId,
    deliveryKind: "parent.ring-battery",
    key: `ring-battery:${row.householdId}:${row.id}`,
    entityId: row.id,
    ...batteryAlertWords(row.name, row.detail),
    url: "/",
    tag: `ring-battery-${row.id}`,
    ttlSeconds: 12 * 60 * 60,
  };
}

const PRINTER_WORDS = {
  done: { title: "3D print finished", body: "The 3D printer is done." },
  failed: { title: "3D print stopped", body: "The print didn't finish. Check the printer." },
  help: { title: "3D printer needs help", body: "The print is paused until someone checks the printer." },
} as const;
const PRINTER_HELP_WORDS: Record<string, string> = {
  filament: "It ran out of filament, so the print is paused.",
  cover: "Its cover is open, so the print is paused.",
  jam: "The nozzle may be clogged, so the print is paused.",
  heat: "It has a temperature problem, so the print is paused.",
};

/**
 * The 3D printer: finished, failed or needs help, once each per print. A
 * print is named by when HomeHub first saw it going (`jobStartedAt`), so a
 * tablet restart, a reconnect or a repeated reading is the same key. Fixed
 * words only: never the print's name.
 */
export function printerAlert(row: { householdId: number; jobStartedAt: number; what: "done" | "failed" | "help"; problem?: string | null }): ParentAlert {
  const words = PRINTER_WORDS[row.what];
  const help = row.what === "help" && row.problem && Object.hasOwn(PRINTER_HELP_WORDS, row.problem) ? PRINTER_HELP_WORDS[row.problem] : null;
  return {
    kind: "printer",
    householdId: row.householdId,
    deliveryKind: `parent.printer-${row.what}`,
    key: `printer:${row.householdId}:${row.jobStartedAt}:${row.what}`,
    entityId: row.householdId,
    title: words.title,
    body: help ?? words.body,
    url: "/",
    // One tag, so "finished" replaces "needs help" on the phone.
    tag: "printer",
    ttlSeconds: 6 * 60 * 60,
  };
}

/**
 * The tag the push about a Home → Activity row wears (the builders above),
 * so reading the row in the app can close that push on this phone
 * (public/sw.js). Null when it has none. Kids' asks share one per kind,
 * since their pushes are grouped.
 */
export function activityPushTag(row: { id: number; kind: string }, thermostatAlertId: number | null = null): string | null {
  switch (row.kind) {
    case "thermostat.low":
    case "thermostat.high":
    case "thermostat.offline": return thermostatAlertId === null ? null : `thermo-${thermostatAlertId}`;
    case "tablet.hot":
    case "tablet.ok": return "tablet-heat";
    // Its own push, and the morning's grouped one (several at once); public/sw.js closes either.
    case "connection.broken": return `conn-${row.id} conn-still`;
    case "ring.battery-low": return `ring-battery-${row.id} ring-battery-still`;
    case "request.grocery": return "kids-grocery";
    case "request.reward": return "kids-reward";
    case "money.ask": return "kids-money";
    default: return null;
  }
}

/** A home due for its check: the tag of its push (homeCheckDueAlert). */
export const homeCheckPushTag = (propertyId: number) => `home-check-${propertyId}`;

// ── coming back (lib/comeBackRules.ts) ─────────────────────────────────────────

/** A thermostat alert that came back to one parent (home_item_returns): the reading then, the same tag, and it replaces the first push. */
export function thermostatAgainAlert(row: ThermostatAlertRow, back: { clerkId: string; at: number; readingF: number | null; worse?: boolean }): ParentAlert {
  const first = thermostatRaisedAlert({ ...row, temperatureF: back.readingF ?? row.temperatureF });
  const place = row.place || "Home";
  const title = row.kind === "low" ? `${place} is still cold` : row.kind === "high" ? `${place} is still hot` : "Thermostat still not reporting";
  // Only the 5°-worse kind gets through quiet hours; a plain 4-hour one waits (a phone added late, a retried send).
  return { ...first, title: title.slice(0, 60), key: `${first.key}:again:${back.at}`, forAccount: back.clerkId, supersedes: first.key, ignoresQuiet: back.worse === true };
}

/** The wall tablet still hot, come back to one parent. Held by quiet hours like its first push. */
export function tabletAgainAlert(householdId: number, startedAt: number, temperatureF: number | null, back: { clerkId: string; at: number }): ParentAlert {
  const first = tabletHotAlert(householdId, startedAt, temperatureF);
  return { ...first, title: "Wall tablet is still hot", key: `${first.key}:again:${back.at}`, forAccount: back.clerkId, supersedes: first.key };
}

/** A connection still broken: again each morning. One key per household, so several make one push (the planner counts them). */
export function connectionAgainAlert(row: { id: number; householdId: number; label: string; problem: string; link: string | null; since: number }): ParentAlert | null {
  const first = connectionAlert(row);
  if (!first) return null;
  return { ...first, title: "HomeHub still needs you", key: `conn-again:${row.householdId}`, supersedes: first.key, daily: { since: row.since } };
}

/** A Ring camera battery still low: again each morning, one push for all of them. */
export function ringBatteryAgainAlert(row: { id: number; householdId: number; name: string; detail: string | null; since: number }): ParentAlert {
  const first = ringBatteryAlert(row);
  return { ...first, key: `ring-battery-again:${row.householdId}`, supersedes: first.key, daily: { since: row.since } };
}

/** A home still due for its check: back on Home each morning, but pushed at most once a week (the first push came on the day it was due). */
export function homeCheckAgainAlert(row: { householdId: number; propertyId: number; name: string; dueDay: string }): ParentAlert {
  const first = homeCheckDueAlert(row);
  return { ...first, key: `home-check-again:${row.propertyId}:${row.dueDay}`, supersedes: first.key, supersedesIfSent: true, between: undefined, daily: { since: 0, sinceDay: row.dueDay, everyDays: 7 } };
}

/** What a push carries: kept small (web push allows about 4 KB; these are well under 512 bytes). */
export function pushPayload(alert: ParentAlert): { title: string; body: string; url: string; tag: string } {
  return { title: alert.title.slice(0, 60), body: alert.body.slice(0, 180), url: alert.url, tag: alert.tag.slice(0, 40) };
}

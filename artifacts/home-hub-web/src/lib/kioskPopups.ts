import { DEPARTURE_SOON_MIN, clockText, nextLeaveBy, type LeaveByEvent } from "../components/kiosk/departureTimes.ts";
import { openSpanAt, routineClock, routineMinutes, routineWindow, type RoutineDay, type RoutineOpenedBy, type RoutineSpan } from "./routineWindow.ts";

// ── Wall screen pop-ups and Home's small pills ──────────────────────────────
//
// Home stays a calm glance: anything time-bound arrives as a pop-up that
// chimes once, can be closed, and goes away by itself (components/kiosk/
// KioskPopups.tsx draws them and remembers what was said). The game pop-up
// (lib/kioskGameChant.ts, lib/kioskGameHype.ts) is silent: the chant and the
// hype are its sound, and it stays up until the game starts. Afterwards a few
// things keep a small pill on Home's clock until they're over: a thermostat
// that needs a look, a routine that's open, a "leave by" time, a game about
// to start.
//
// The vacuum (GET /api/kiosk/vacuum) pops up when it starts cleaning, by
// voice, the app or its own schedule, with Pause, Resume and Send home on the
// card, and keeps a pill while it's going.
//
// A 3D print finishing (GET /api/kiosk/printer) is one pop-up and nothing
// else: no print name, no progress, no pill.
//
// Everything here is pure (a summary and the screen's clock in, lines out),
// so test/kiosk-popups.test.mjs can check it.

export type PopupKind = "thermostat" | "routine" | "leave" | "rain" | "doorbell" | "game" | "vacuum" | "printer";
export type PopupTone = "amber" | "red" | "sky" | "primary";

export interface PopupItem {
  /** Unique and stable while it's the same thing ("routine:Morning:07:30:2026-12-14"). */
  key: string;
  kind: PopupKind;
  tone: PopupTone;
  title: string;
  detail?: string;
  /** Said once after the chime; none means a chime only. */
  speak?: string;
  /** A doorbell allowed on the wall screen: a tap opens its live view (and nothing else). */
  cameraKey?: string;
  /** A soft note instead of the chime, and no line (motion at a camera: quieter than someone at the door). */
  soft?: boolean;
  /** No chime and no line when it comes up: it brings its own sound (the game-time chant). */
  silent?: boolean;
  /** How long it stays up by itself; POPUP_SHOW_MS unless set (the game's stays until the start). */
  showMs?: number;
  /** After every other pop-up, so it never keeps one that matters off the screen (the sample show's card, until it plays). */
  last?: boolean;
  /** The family news's card (lib/kioskNewsShow.ts): a game's card with a news button and picture. */
  news?: true;
  /** The vacuum's opaque key (an HMAC, never Roborock's id): its card's buttons act on that vacuum. */
  vacuumKey?: string;
}

/**
 * Things someone must see now, which a full-screen show would hide: someone at
 * the door (not motion), a thermostat alert, time to leave. Their keys.
 */
export function urgentPopupKeys(items: readonly PopupItem[]): string[] {
  return items.filter(item => (item.kind === "doorbell" && !item.soft) || item.kind === "thermostat" || item.kind === "leave").map(item => item.key);
}

export interface HomePill {
  key: string;
  kind: "thermostat" | "routine" | "leave" | "game" | "vacuum";
  tone: PopupTone;
  /** Short: "48°", "Morning · 2 left", "Hockey 3:40". */
  text: string;
  /** For screen readers: the whole sentence. */
  label: string;
  /** The pop-up that says the same thing: the pill waits while that's up. */
  popupKey?: string;
  /** The family news (lib/kioskNewsShow.ts), which takes the game's place. */
  news?: true;
}

/**
 * Which pop-ups come first when more are up than fit (two show): someone at
 * the door, then a thermostat alert, then leaving and a game about to start
 * (in the order given: leaving first, as before), then motion at a camera,
 * then the rest (a routine, rain) in the order given. Stable within each.
 * The game card stays ahead of motion because its X and its "Hype us up!"
 * Stop are how the chant and the hype stop, and a hype whose card is pushed
 * out of the two shown stops (hypeCardHidden): a busy driveway mustn't end
 * the family's hype, but someone at the door with a thermostat alert may.
 */
export function popupOrder(items: PopupItem[]): PopupItem[] {
  const rank = (item: PopupItem) =>
    item.last ? 5 : item.kind === "doorbell" ? (item.soft ? 3 : 0)
      : item.kind === "thermostat" ? 1
        : item.kind === "leave" || item.kind === "game" ? 2
          : 4;
  return items
    .map((item, index) => ({ item, index, rank: rank(item) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(entry => entry.item);
}

/** A 3D print that just finished: once per print, a chime and fixed words, gone by itself. */
export function printerPopups(finished: { id: string } | null): PopupItem[] {
  return finished ? [{ key: `printer:${finished.id}`, kind: "printer", tone: "primary", title: "The 3D print is done" }] : [];
}

/** No chimes or speech from 10 pm to 6 am (the night clock is up then anyway). */
export function isQuietHour(now: Date): boolean {
  const hour = now.getHours();
  return hour >= 22 || hour < 6;
}

/** A pop-up goes away by itself after this long; what it said stays as a pill where there is one. */
export const POPUP_SHOW_MS = 5 * 60_000;
/** A routine's pop-up only comes up in the first minutes of its window (not when the screen is opened mid-routine). */
export const ROUTINE_POPUP_WITHIN_MIN = 15;
/** "Leave by" pops up this many minutes before (a pill from an hour before). */
export const LEAVE_POPUP_WITHIN_MIN = 15;
/** Rain or snow starting within this many hours, while the server says rain is near (weather.radar). */
export const RAIN_LOOKAHEAD_HOURS = 3;

// ── What the screen remembers about each pop-up ─────────────────────────────

export interface PopupMemory {
  seen: number; last: number; said: boolean; closed: boolean;
  /** The pop-up's own time up (PopupItem.showMs), when it has one. */
  showMs?: number;
}
export type PopupMemoryMap = Record<string, PopupMemory>;

/** Whether a remembered pop-up is still up: not closed, and inside its time. */
export function popupShowing(entry: PopupMemory | undefined, now: number): boolean {
  return !!entry && !entry.closed && now - entry.seen <= (entry.showMs ?? POPUP_SHOW_MS);
}

/**
 * A closed pop-up brought back (Home's game pill): up again from now for its
 * full time, already said (no second chime). Null when there's nothing to bring back.
 */
export function popupMemoryReopened(memory: PopupMemoryMap, key: string, now: number): PopupMemoryMap | null {
  const entry = memory[key];
  if (!entry || popupShowing(entry, now)) return null;
  return { ...memory, [key]: { ...entry, seen: now, last: now, said: true, closed: false } };
}

/**
 * A key that has been gone this long is forgotten, so the same thing coming
 * back (an alert that cleared and was raised again) pops up and chimes anew.
 * A reload or a missed refresh takes far less.
 */
export const POPUP_FORGET_MS = 3 * 60_000;

/**
 * The memory after a look at what's active now. A pop-up whose thing is over
 * is simply no longer in `items`, so it is gone from the screen at once; its
 * entry is kept a little while only so a brief gap doesn't repeat it.
 * Returns null when nothing worth saving changed.
 */
export function popupMemoryAfter(memory: PopupMemoryMap, items: Array<{ key: string; showMs?: number }>, now: number): PopupMemoryMap | null {
  const active = new Set(items.map(item => item.key));
  let changed = false;
  const next: PopupMemoryMap = {};
  for (const [key, entry] of Object.entries(memory)) {
    if (active.has(key)) continue;
    if (now - entry.last > POPUP_FORGET_MS) { changed = true; continue; }
    next[key] = entry;
  }
  for (const item of items) {
    const old = memory[item.key];
    // Gone longer than the forget time but not yet swept (the screen was asleep): new again.
    const entry = old && now - old.last <= POPUP_FORGET_MS ? old : undefined;
    const showMs = item.showMs ?? POPUP_SHOW_MS;
    const own = item.showMs !== undefined ? { showMs: item.showMs } : {};
    const fresh: PopupMemory = entry
      ? { seen: entry.seen, last: now, said: entry.said, closed: entry.closed || now - entry.seen > showMs, ...own }
      : { seen: now, last: now, said: false, closed: false, ...own };
    // Only save when something that matters changed (not every tick's `last`, unless it's getting old:
    // well inside POPUP_FORGET_MS, so a thing still going is never taken for one that came back).
    if (!entry || entry.closed !== fresh.closed || entry.showMs !== fresh.showMs || now - entry.last > 30_000) changed = true;
    next[item.key] = fresh;
  }
  return changed ? next : null;
}

// ── Thermostats ─────────────────────────────────────────────────────────────

export interface ThermostatAlertLike { name: string; place: string; kind: "low" | "high" | "offline"; temperature: number | null; unit: "F" | "C" }
export interface ThermostatsLike { alerts: ThermostatAlertLike[]; needsParent?: boolean }

const ALERT_ORDER = ["low", "high", "offline"] as const;
export const THERMOSTAT_SIGN_IN_TEXT = "Thermostats need a parent to reconnect them in HomeHub";

function degrees(value: number | null): string {
  return value === null || !Number.isFinite(value) ? "–" : `${Math.round(value)}°`;
}

function sortedAlerts(data: ThermostatsLike): ThermostatAlertLike[] {
  return [...(data.alerts ?? [])].sort((a, b) => ALERT_ORDER.indexOf(a.kind) - ALERT_ORDER.indexOf(b.kind));
}

function alertKey(alert: ThermostatAlertLike): string {
  return `thermostat:${alert.place}:${alert.name}:${alert.kind}`;
}

export function thermostatPopups(data: ThermostatsLike | null | undefined): PopupItem[] {
  if (!data) return [];
  const items: PopupItem[] = sortedAlerts(data).map(alert => {
    const where = `${alert.place} · ${alert.name}`;
    const said = `${alert.place} ${alert.name}`.toLowerCase();
    if (alert.kind === "offline") {
      return { key: alertKey(alert), kind: "thermostat", tone: "amber", title: `${where} isn't reporting`, detail: "Tap to see the thermostats", speak: `Heads up: the ${said} thermostat isn't reporting.` };
    }
    const temp = degrees(alert.temperature);
    const word = alert.kind === "low" ? "down" : "up";
    return {
      key: alertKey(alert), kind: "thermostat", tone: "red",
      title: `${where} is ${word} to ${temp}`,
      detail: alert.kind === "low" ? "Colder than it should be" : "Warmer than it should be",
      speak: alert.temperature === null ? `Heads up: check the ${said} thermostat.` : `Heads up: the ${said} is ${word} to ${Math.round(alert.temperature)} degrees.`,
    };
  });
  if (data.needsParent) items.push({ key: "thermostat:sign-in", kind: "thermostat", tone: "amber", title: THERMOSTAT_SIGN_IN_TEXT });
  return items;
}

export function thermostatPill(data: ThermostatsLike | null | undefined): HomePill | null {
  if (!data) return null;
  const [first] = sortedAlerts(data);
  if (first) {
    const more = data.alerts.length - 1 + (data.needsParent ? 1 : 0);
    const text = first.kind === "offline" ? first.place : degrees(first.temperature);
    return {
      key: "pill:thermostat", kind: "thermostat", tone: first.kind === "offline" ? "amber" : "red",
      text: more > 0 ? `${text} +${more}` : text,
      label: first.kind === "offline" ? `${first.place} · ${first.name} isn't reporting` : `${first.place} · ${first.name} is ${degrees(first.temperature)}`,
      popupKey: alertKey(first),
    };
  }
  if (data.needsParent) return { key: "pill:thermostat", kind: "thermostat", tone: "amber", text: "Sign in", label: THERMOSTAT_SIGN_IN_TEXT, popupKey: "thermostat:sign-in" };
  return null;
}

// ── Kids' routines (summary.routines) ───────────────────────────────────────
//
// When a routine is open is lib/routineWindow.ts's rule (the server checks
// ticks with the same one): on a day off a morning routine opens only with
// the first kid's Hatch wake-up or a kid's Start, never at its set time, and
// one a kid started never pops up (they're already at the screen).

/** `startedAt`: when a kid tapped Start today (a morning routine on a day off), else null or missing. */
export interface RoutineLike { name: string; kidName: string; startsAt: string; endsAt: string; finished: boolean; done: number; total: number; startedAt?: string | null }

/** Older callers and tests: a school day with no Hatch wake-up, which is each routine's set window. */
const SET_WINDOWS: RoutineDay = { schoolDay: true, hatchWake: null };

function isRoutine(value: unknown): value is RoutineLike {
  const r = value as RoutineLike;
  return !!r && typeof r.name === "string" && typeof r.kidName === "string" && typeof r.startsAt === "string" && typeof r.endsAt === "string";
}

export interface OpenRoutineGroup {
  name: string;
  /** When it opened today and when it closes ("HH:MM"): the set window, or the Hatch's or Start's. */
  startsAt: string;
  endsAt: string;
  /** What opened it: its set time, the first Hatch wake-up, or a kid's Start. */
  by: RoutineOpenedBy;
  kids: RoutineLike[];
}

/** Routines open now, grouped by name (one group per routine, every kid in it), soonest-ending first. */
export function openRoutineGroups(routines: unknown, now: Date, day: RoutineDay = SET_WINDOWS): OpenRoutineGroup[] {
  const list = Array.isArray(routines) ? routines.filter(isRoutine) : [];
  const minute = now.getHours() * 60 + now.getMinutes();
  const groups = new Map<string, Array<{ routine: RoutineLike; span: RoutineSpan }>>();
  for (const routine of list) {
    const span = openSpanAt(routineWindow(routine, day), minute);
    if (!span) continue;
    groups.set(routine.name, [...(groups.get(routine.name) ?? []), { routine, span }]);
  }
  return [...groups.entries()]
    .map(([name, members]) => {
      const first = members.reduce((a, b) => b.span.start < a.span.start ? b : a);
      return {
        name,
        kids: members.map(member => member.routine),
        startsAt: routineClock(first.span.start),
        endsAt: routineClock(Math.max(...members.map(member => member.span.end))),
        by: first.span.by,
      };
    })
    .filter(group => !group.kids.every(kid => kid.finished))
    .sort((a, b) => a.endsAt.localeCompare(b.endsAt));
}

function routineName(name: string): string {
  return /routine/i.test(name) ? name : `${name} routine`;
}

/** The key a routine's pop-up is remembered by: by when it opened, so a Hatch opening on a day off is its own. */
function routineKey(group: OpenRoutineGroup, today: string): string {
  return `routine:${group.name}:${group.startsAt}:${today}`;
}

export function routinePopups(routines: unknown, now: Date, today: string, day: RoutineDay = SET_WINDOWS): PopupItem[] {
  const minute = now.getHours() * 60 + now.getMinutes();
  return openRoutineGroups(routines, now, day)
    // Opened by a kid's Start: they're at the screen already, so no pop-up or chime.
    .filter(group => group.by !== "start")
    .filter(group => minute - (routineMinutes(group.startsAt) ?? 0) < ROUTINE_POPUP_WITHIN_MIN)
    .map(group => ({
      key: routineKey(group, today),
      kind: "routine" as const,
      tone: "primary" as const,
      title: `Time for the ${routineName(group.name).toLowerCase()}`,
      detail: `${group.kids.map(kid => kid.kidName).join(" · ")} · until ${clockText(group.endsAt)}`,
      speak: `Time for the ${routineName(group.name).toLowerCase()}.`,
    }));
}

export function routinePill(routines: unknown, now: Date, today: string, day: RoutineDay = SET_WINDOWS): HomePill | null {
  const [group] = openRoutineGroups(routines, now, day);
  if (!group) return null;
  const going = group.kids.filter(kid => !kid.finished);
  // Who's still going, by first name (the survey: "2 left" didn't say who): "Holden", "Holden & Brody", "Holden +2".
  const firsts = going.map(kid => kid.kidName.trim().split(/\s+/)[0]);
  const who = firsts.length <= 1 ? firsts[0] ?? "" : firsts.length === 2 ? `${firsts[0]} & ${firsts[1]}` : `${firsts[0]} +${firsts.length - 1}`;
  return {
    key: "pill:routine", kind: "routine", tone: "primary",
    text: `${group.name} · ${who}`,
    label: `${routineName(group.name)}: ${firsts.join(", ")} still going`,
    popupKey: routineKey(group, today),
  };
}

// ── Leave by (calendar events with a travel time) ───────────────────────────

function leaveKey(leave: { title: string; leaveAt: Date }): string {
  return `leave:${leave.title}:${leave.leaveAt.getTime()}`;
}

function leaveClock(leaveAt: Date): string {
  return clockText(`${String(leaveAt.getHours()).padStart(2, "0")}:${String(leaveAt.getMinutes()).padStart(2, "0")}`);
}

export function leavePopups(events: LeaveByEvent[] | undefined, now: Date): PopupItem[] {
  const leave = nextLeaveBy(events ?? [], now);
  if (!leave || leave.minutesLeft > LEAVE_POPUP_WITHIN_MIN) return [];
  return [{
    key: leaveKey(leave), kind: "leave", tone: leave.minutesLeft <= DEPARTURE_SOON_MIN ? "amber" : "primary",
    title: leave.minutesLeft === 0 ? `Time to leave for ${leave.title}` : `Leave by ${leaveClock(leave.leaveAt)} for ${leave.title}`,
    detail: leave.minutesLeft > 0 ? `in ${leave.minutesLeft} min` : undefined,
    speak: `Leave in ${leave.minutesLeft} minutes for ${leave.title}.`,
  }];
}

export function leavePill(events: LeaveByEvent[] | undefined, now: Date): HomePill | null {
  const leave = nextLeaveBy(events ?? [], now);
  if (!leave) return null;
  return {
    key: "pill:leave", kind: "leave", tone: leave.minutesLeft <= DEPARTURE_SOON_MIN ? "amber" : "primary",
    text: leave.minutesLeft === 0 ? `Leave now · ${leave.title}` : `Leave ${leaveClock(leave.leaveAt)} · ${leave.title}`,
    label: `Leave by ${leaveClock(leave.leaveAt)} for ${leave.title}`,
    popupKey: leaveKey(leave),
  };
}

// ── Rain or snow on the way ─────────────────────────────────────────────────

export interface WeatherLike { radar?: boolean; hourly?: Array<{ time: string; code: number }> }

/** Open-Meteo's weather codes: what falls, if anything. */
export function precipitation(code: number): "rain" | "snow" | "storm" | null {
  if (code >= 95) return "storm";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if (code >= 51) return "rain";
  return null;
}

function localHourKey(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:00`;
}

/** The first hour rain or snow starts within the lookahead, or null (also when it's already falling). */
export function rainArriving(weather: WeatherLike | null | undefined, now: Date): { kind: "rain" | "snow" | "storm"; at: Date; minutes: number } | null {
  if (!weather?.radar || !Array.isArray(weather.hourly)) return null;
  const hours = new Map(weather.hourly.map(hour => [hour.time, hour.code]));
  const thisHour = new Date(now); thisHour.setMinutes(0, 0, 0);
  const current = hours.get(localHourKey(thisHour));
  if (current !== undefined && precipitation(current)) return null;
  for (let ahead = 1; ahead <= RAIN_LOOKAHEAD_HOURS; ahead++) {
    const at = new Date(thisHour.getTime() + ahead * 3_600_000);
    const code = hours.get(localHourKey(at));
    const kind = code === undefined ? null : precipitation(code);
    if (kind) return { kind, at, minutes: Math.max(1, Math.round((at.getTime() - now.getTime()) / 60_000)) };
  }
  return null;
}

const RAIN_WORD = { rain: "Rain", snow: "Snow", storm: "Storms" } as const;

export function rainPopups(weather: WeatherLike | null | undefined, now: Date): PopupItem[] {
  const coming = rainArriving(weather, now);
  if (!coming) return [];
  const word = RAIN_WORD[coming.kind];
  // The forecast is by the hour, so "about": round to 10 minutes within the hour, else say the hour.
  // Under 50 minutes as "in about 30 min"; later (or "about 60 min") as the hour.
  const soon = coming.minutes < 50;
  const rounded = Math.max(10, Math.round(coming.minutes / 10) * 10);
  const hour = coming.at.getHours();
  const atText = `${hour % 12 || 12} ${hour < 12 ? "AM" : "PM"}`;
  return [{
    key: `rain:${localHourKey(coming.at)}`, kind: "rain", tone: "sky",
    title: soon ? `${word} in about ${rounded} min` : `${word} around ${atText}`,
    detail: coming.kind === "storm" ? "Thunderstorms on the way" : `${word === "Snow" ? "Snow" : "Rain"} on the way`,
    speak: soon ? `Heads up: ${word.toLowerCase()} in about ${rounded} minutes.` : `Heads up: ${word.toLowerCase()} around ${atText}.`,
  }];
}

// ── Someone at the door, motion at a camera (GET /api/kiosk/ring/doorbell) ──

export interface DoorbellLike { id: string; at: string; cameraKey: string | null; name: string | null }

/** One pop-up the server says to show: a ring at an allowed doorbell, or motion at an allowed camera. */
export interface DoorEventLike { id: string; kind: "ring" | "motion"; at: string; cameraKey: string | null; name: string | null }
/** Everything the server says is happening at the doors now (newer servers): ring first, then motion, newest first. */
export interface DoorStateLike { events: DoorEventLike[] }

/** "the front door" / "the door": the family's name for an allowed doorbell, else no name at all. */
function doorPlace(name: string | null): string {
  const clean = (name ?? "").trim().replace(/^the\s+/i, "").replace(/\s*\b(ring\s+)?(video\s+)?doorbell\b\s*/i, " ").replace(/\s+/g, " ").trim().toLowerCase();
  if (!clean) return "the door";
  return /door|porch|gate|entry|step/.test(clean) ? `the ${clean}` : `the ${clean} door`;
}

/** "the driveway" / "the sport court": the family's name for an allowed camera, without "camera" or "Ring". */
function cameraPlace(name: string | null): string {
  const clean = (name ?? "").trim().replace(/^the\s+/i, "").replace(/\b(ring|video|camera|cam)\b/gi, " ").replace(/\s+/g, " ").trim().toLowerCase();
  return clean ? `the ${clean}` : "a camera";
}

function ringPopup(ring: { id: string; cameraKey: string | null; name: string | null }): PopupItem {
  const place = doorPlace(ring.name);
  return {
    key: `doorbell:${ring.id}`, kind: "doorbell", tone: "amber",
    title: `Someone's at ${place}`,
    detail: ring.cameraKey ? "Tap to see who it is" : undefined,
    speak: `Someone's at ${place}.`,
    ...(ring.cameraKey ? { cameraKey: ring.cameraKey } : {}),
  };
}

/**
 * A ring from the last couple of minutes, and motion from the last minute at
 * a camera a parent set to pop up on motion (the server sends each only that
 * long, at most one motion per camera every 2 minutes, so they go away by
 * themselves). A tap opens that camera's live view (only allowed cameras have
 * a key). Motion is quieter: a soft note, no line, a calm colour. Takes the
 * newer answer ({ events }) or an older server's single ring.
 */
export function doorbellPopups(door: DoorStateLike | DoorbellLike | null | undefined): PopupItem[] {
  if (!door) return [];
  if (!("events" in door)) return typeof door.id === "string" ? [ringPopup(door)] : [];
  const items: PopupItem[] = [];
  for (const event of Array.isArray(door.events) ? door.events : []) {
    if (!event || typeof event.id !== "string") continue;
    if (event.kind === "ring") items.push(ringPopup(event));
    else if (event.kind === "motion" && event.cameraKey) {
      items.push({
        key: `motion:${event.id}`, kind: "doorbell", tone: "sky",
        title: `Motion at ${cameraPlace(event.name)}`,
        detail: "Tap to see the camera",
        soft: true,
        cameraKey: event.cameraKey,
      });
    }
  }
  // Someone at the door first.
  return items.sort((a, b) => Number(!!a.soft) - Number(!!b.soft));
}

// ── The vacuum (GET /api/kiosk/vacuum) ──────────────────────────────────────
//
// Only vacuums that are going come from the server (cleaning, paused part-way,
// on the way back, washing or emptying or charging in the middle of a clean,
// or needing help), with what the card's buttons can do now. A vacuum that's
// done (docked, charging after the clean) simply isn't in the answer, so its
// pop-up and pill go at once. Room and vacuum names are Roborock's, cleaned
// by the server; nothing here is spoken (the pop-up chimes only).

export type WallVacuumPhase = "cleaning" | "paused" | "returning" | "washing" | "emptying" | "charging" | "stuck";
export type WallVacuumAction = "pause" | "resume" | "home";
export interface WallVacuumLike {
  key: string;
  /** Roborock's name for it, only when the household has more than one; null means "the vacuum". */
  name: string | null;
  phase: WallVacuumPhase;
  battery: number | null;
  /** The rooms it was asked to clean (names only), while that's what it's doing. */
  rooms: string[];
  /** What's wrong, in plain words ("its main brush is jammed"), when it needs help. */
  help: string | null;
  can: WallVacuumAction[];
}
export interface WallVacuumsLike { vacuums: WallVacuumLike[] }

/** "the Kitchen", "the Kitchen and Hallway", "the Kitchen, Hallway and Office" (Roborock's names, as the app card says them). */
export function vacuumRoomList(rooms: string[]): string {
  if (rooms.length === 0) return "";
  if (rooms.length === 1) return `the ${rooms[0]}`;
  return `the ${rooms.slice(0, -1).join(", ")} and ${rooms[rooms.length - 1]}`;
}

function vacuumWho(vacuum: WallVacuumLike): string {
  return vacuum.name ?? "The vacuum";
}

/** The card's sentence: "The vacuum is cleaning the Kitchen and Hallway", "Rosie is paused". */
export function vacuumSentence(vacuum: WallVacuumLike): string {
  const who = vacuumWho(vacuum);
  switch (vacuum.phase) {
    case "cleaning": return vacuum.rooms.length ? `${who} is cleaning ${vacuumRoomList(vacuum.rooms)}` : `${who} is cleaning`;
    case "paused": return `${who} is paused`;
    case "returning": return `${who} is going back to the dock`;
    case "washing": return `${who} is washing its mop`;
    case "emptying": return `${who} is emptying its bin`;
    case "charging": return `${who} is charging to finish the clean`;
    case "stuck": return `${who} needs help`;
  }
}

function vacuumBattery(vacuum: WallVacuumLike): string | undefined {
  return vacuum.battery === null || !Number.isFinite(vacuum.battery) ? undefined : `Battery ${Math.round(vacuum.battery)}%`;
}

function capital(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

/**
 * The key its pop-up is remembered by: one while it's going (cleaning, paused,
 * on its way back: the same pop-up, its words changing), and its own when it
 * needs help, so that pops up (and chimes) anew.
 */
export function vacuumPopupKey(vacuum: Pick<WallVacuumLike, "key" | "phase">): string {
  return vacuum.phase === "stuck" ? `vacuum:${vacuum.key}:help` : `vacuum:${vacuum.key}`;
}

export function vacuumPopups(answer: WallVacuumsLike | null | undefined): PopupItem[] {
  if (!answer || !Array.isArray(answer.vacuums)) return [];
  // One that needs help first (only two pop-ups show at once).
  const list = [...answer.vacuums].sort((a, b) => Number(b.phase === "stuck") - Number(a.phase === "stuck"));
  return list.map(vacuum => {
    const battery = vacuumBattery(vacuum);
    const stuck = vacuum.phase === "stuck";
    const detail = stuck
      ? [capital(vacuum.help ?? "it needs a hand"), battery].filter(Boolean).join(" · ")
      : battery;
    return {
      key: vacuumPopupKey(vacuum), kind: "vacuum" as const, tone: stuck ? "amber" as const : "primary" as const,
      title: vacuumSentence(vacuum),
      ...(detail ? { detail } : {}),
      vacuumKey: vacuum.key,
    };
  });
}

const VACUUM_PILL_WORD: Record<WallVacuumPhase, string> = {
  cleaning: "cleaning", paused: "paused", returning: "going home", washing: "cleaning", emptying: "cleaning", charging: "charging", stuck: "needs help",
};

/** One small pill while a vacuum is going ("Vacuum · cleaning", "Rosie · paused", "Vacuum · needs help +1"). */
export function vacuumPill(answer: WallVacuumsLike | null | undefined): HomePill | null {
  const list = answer && Array.isArray(answer.vacuums) ? answer.vacuums : [];
  // One that needs help first.
  const first = list.find(vacuum => vacuum.phase === "stuck") ?? list[0];
  if (!first) return null;
  const more = list.length - 1;
  const text = `${first.name ?? "Vacuum"} · ${VACUUM_PILL_WORD[first.phase]}`;
  return {
    key: "pill:vacuum", kind: "vacuum", tone: first.phase === "stuck" ? "amber" : "primary",
    text: more > 0 ? `${text} +${more}` : text,
    label: vacuumSentence(first),
    popupKey: vacuumPopupKey(first),
  };
}

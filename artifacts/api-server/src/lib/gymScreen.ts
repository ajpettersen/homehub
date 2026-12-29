import type { NextFunction, Request, Response } from "express";
import { eq, sql } from "drizzle-orm";
import { db, kioskGymSettingsTable } from "@workspace/db";
import { getKioskScope } from "./kioskAccess";
import { hashPassword, verifyPassword } from "./passwords";
import type { PlaybackPlace } from "./musicControl";
import { GYM_IDLE_MS, gymIdleAt } from "./gymHours";

// The gym screen's lock and its music rooms (migration 0148,
// kiosk_gym_settings). A household admin sets both on the screen's row in
// Settings → Wall screen → Screens.
//
// The lock guards the workouts only (AJ, 2026-12-23: music is open to anyone
// at the screen). A 4-digit PIN per screen, stored as a scrypt hash; no PIN,
// no lock. With one set, the workouts start locked, and while they're locked
// the SERVER sends no workout data and takes no check-off
// (requireGymUnlocked below), not just the page hiding them. The music routes
// read the screen's settings through withGymSettings, which never checks the
// lock. The right PIN opens a window for that screen id that closes 10
// minutes after the last touch (a "still here" call or any workout command;
// polling never keeps it open), and never between 6 and 10 AM Central (owner,
// 2026-12-29; lib/gymHours.ts). "Lock" closes it at once. Unlocks live in
// memory and, since migration 0162, in the screen's row (`unlocked_until`), so
// a deploy doesn't lock the workouts mid-workout; wrong tries are memory only.
//
// Its own PIN and its own miss counter, per screen: never the household's
// exit PIN (lib/kioskExitPin.ts) or its lock, so a kid hammering the gym
// screen can't lock the kitchen's Exit, Give stars or thermostat PIN.
// Never log the PIN, its hash, or anything that tells it.

export const GYM_PIN_MAX_MISSES = 5;
export const GYM_PIN_LOCK_MS = 15 * 60_000;
/** An unlock lasts this long after the last touch, outside the morning hours; fixed (no setting). */
export const GYM_UNLOCK_MS = GYM_IDLE_MS;
/** Most Sonos rooms one gym screen plays in together (migration 0148 holds the same limit). */
export const GYM_MAX_ROOMS = 8;

export class GymSettingsNeedMigration extends Error {}

export interface GymSettings {
  pinHash: string | null;
  place: PlaybackPlace | null;
  /** Until when the stored unlock lasts (migration 0162): read only by a server that hasn't seen this screen yet. */
  unlockedUntil?: number | null;
}

export function gymPinProblem(pin: unknown): string | null {
  if (typeof pin !== "string" || !/^\d{4}$/.test(pin)) return "Use 4 digits.";
  return null;
}

function errorCode(err: unknown): string | undefined {
  return (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
}

function missingTable(err: unknown): boolean {
  return errorCode(err) === "42P01";
}

// Named columns, never the whole row: the voice columns (0152, lib/gymVoice.ts) may not be there yet.
const SETTINGS_COLUMNS = {
  screenId: kioskGymSettingsTable.screenId,
  pinHash: kioskGymSettingsTable.pinHash,
  musicRoomIds: kioskGymSettingsTable.musicRoomIds,
  musicRoomNames: kioskGymSettingsTable.musicRoomNames,
};

function toPlace(row: { musicRoomIds: string[] | null; musicRoomNames: string[] | null }): PlaybackPlace | null {
  const roomIds = (row.musicRoomIds ?? []).filter(id => typeof id === "string" && id.length > 0).slice(0, GYM_MAX_ROOMS);
  if (!roomIds.length) return null;
  return { roomIds, roomNames: roomIds.map((_, index) => row.musicRoomNames?.[index] || "the gym") };
}

/**
 * The screen's settings. Null with no row, and before 0148 is applied (the
 * screen then works as it always did: unlocked, no music). Other database
 * errors throw, so a lock that can't be read is never taken as no lock.
 */
export async function readGymSettings(screenId: string, householdId: number): Promise<GymSettings | null> {
  try {
    const [row] = await db.select({ ...SETTINGS_COLUMNS, unlockedUntil: sql<string | null>`to_jsonb(${kioskGymSettingsTable}) ->> 'unlocked_until'` })
      .from(kioskGymSettingsTable)
      .where(sql`${kioskGymSettingsTable.screenId} = ${screenId} AND ${kioskGymSettingsTable.householdId} = ${householdId}`)
      .limit(1);
    return row ? { pinHash: row.pinHash, place: toPlace(row), unlockedUntil: row.unlockedUntil ? Date.parse(row.unlockedUntil) : null } : null;
  } catch (err) {
    if (missingTable(err)) return null;
    throw err;
  }
}

/** Every screen's gym settings in the household, for Settings (never the hash). */
export async function listGymSettings(householdId: number): Promise<Map<string, { pinSet: boolean; place: PlaybackPlace | null }>> {
  try {
    const rows = await db.select(SETTINGS_COLUMNS).from(kioskGymSettingsTable).where(eq(kioskGymSettingsTable.householdId, householdId));
    return new Map(rows.map(row => [row.screenId, { pinSet: !!row.pinHash, place: toPlace(row) }]));
  } catch (err) {
    if (missingTable(err)) throw new GymSettingsNeedMigration();
    throw err;
  }
}

/**
 * Sets or clears one field of a workout screen's row (made if needed), only
 * for a screen of this household that is a workout screen and not removed:
 * false when there is none. Throws GymSettingsNeedMigration before 0148.
 */
async function saveField(householdId: number, screenId: string, field: "pin" | "place", value: { pinHash: string | null } | { place: PlaybackPlace | null }): Promise<boolean> {
  const pinHash = "pinHash" in value ? value.pinHash : null;
  const place = "place" in value ? value.place : null;
  // Each id and name its own parameter (never a hand-built array literal); none at all is NULL.
  const array = (items: string[] | null) => items?.length ? sql`ARRAY[${sql.join(items.map(item => sql`${item}`), sql`, `)}]::text[]` : sql`NULL::text[]`;
  const roomIds = array(place ? place.roomIds.slice(0, GYM_MAX_ROOMS) : null);
  const roomNames = array(place ? place.roomIds.slice(0, GYM_MAX_ROOMS).map((_, index) => (place.roomNames[index] || "the gym").slice(0, 100)) : null);
  try {
    // One statement: the screen check and the write can't be split by a removal in between.
    const result = field === "pin"
      ? await db.execute(sql`
          INSERT INTO kiosk_gym_settings (screen_id, household_id, pin_hash, updated_at)
          SELECT id, household_id, ${pinHash}, now() FROM kiosk_screens
          WHERE id = ${screenId} AND household_id = ${householdId} AND removed_at IS NULL AND role = 'workout'
          ON CONFLICT (screen_id) DO UPDATE SET pin_hash = EXCLUDED.pin_hash, updated_at = now()
          RETURNING screen_id`)
      : await db.execute(sql`
          INSERT INTO kiosk_gym_settings (screen_id, household_id, music_room_ids, music_room_names, updated_at)
          SELECT id, household_id, ${roomIds}, ${roomNames}, now() FROM kiosk_screens
          WHERE id = ${screenId} AND household_id = ${householdId} AND removed_at IS NULL AND role = 'workout'
          ON CONFLICT (screen_id) DO UPDATE SET music_room_ids = EXCLUDED.music_room_ids,
            music_room_names = EXCLUDED.music_room_names, updated_at = now()
          RETURNING screen_id`);
    return result.rows.length > 0;
  } catch (err) {
    if (missingTable(err)) throw new GymSettingsNeedMigration();
    throw err;
  }
}

/** Sets (4 digits) or clears (null) a workout screen's unlock PIN. Either way the screen locks again now. */
export async function saveGymPin(householdId: number, screenId: string, pin: string | null): Promise<boolean> {
  const saved = await saveField(householdId, screenId, "pin", { pinHash: pin === null ? null : await hashPassword(pin) });
  if (saved) forgetGymScreen(screenId);
  return saved;
}

/** Sets (the Sonos rooms, already checked against Sonos's list) or clears where a workout screen plays music. */
export async function saveGymMusicPlace(householdId: number, screenId: string, place: PlaybackPlace | null): Promise<boolean> {
  return saveField(householdId, screenId, "place", { place });
}

// ── In memory: unlocks and wrong tries, per screen ───────────────────────────

/** An open unlock: until when, and for which stored PIN (a new or cleared PIN ends it). */
const unlocks = new Map<string, { until: number; pinHash: string }>();
/** Screens whose unlock this server has opened or closed itself: their stored one is never read again. */
const known = new Set<string>();
/** When each screen's unlock was last stored, so a run of touches is one write a minute. */
const storedAt = new Map<string, number>();
const STORE_EVERY_MS = 60_000;

/**
 * Keeps the unlock in the screen's row, for after a restart: only while the row still has the PIN it was opened with
 * (a new or removed PIN clears it in the same update, 0162's trigger), and a touch only while nothing has locked it.
 * Null closes it. Never throws: before 0162, or on a database hiccup, memory still holds.
 */
function storeUnlock(screenId: string, open: { until: number; pinHash: string; touch: boolean } | null): Promise<void> {
  // One at a time, so a "Lock" can't be overtaken by the unlock before it.
  const stored = storing.then(async () => {
    await db.execute(open
      ? sql`UPDATE kiosk_gym_settings SET unlocked_until = ${new Date(open.until).toISOString()}::timestamptz
          WHERE screen_id = ${screenId} AND pin_hash = ${open.pinHash}${open.touch ? sql` AND unlocked_until IS NOT NULL` : sql``}`
      : sql`UPDATE kiosk_gym_settings SET unlocked_until = NULL WHERE screen_id = ${screenId}`);
  }).catch(() => undefined);
  storing = stored;
  return stored;
}
let storing: Promise<unknown> = Promise.resolve();
/** For tests: once every unlock so far is stored. */
export const unlocksStored = () => storing;

/** Closes an unlock here at once, then in the row (the promise). */
function closeUnlock(screenId: string): Promise<void> {
  unlocks.delete(screenId);
  storedAt.delete(screenId);
  known.add(screenId);
  return storeUnlock(screenId, null);
}
const misses = new Map<string, { count: number; lockedUntil: number }>();

/**
 * The screen's PIN changed, or it was removed (its row is deleted then,
 * lib/kioskScreens.ts): it's locked and its misses go. A role change only
 * locks it (lockGymScreen): its PIN and misses are kept.
 */
export function forgetGymScreen(screenId: string): void {
  void closeUnlock(screenId);
  misses.delete(screenId);
}

/** For tests: forget every unlock and miss. */
export function forgetGymLocks(): void {
  unlocks.clear();
  known.clear();
  storedAt.clear();
  misses.clear();
}

export interface GymLockState {
  pinSet: boolean;
  locked: boolean;
  /** How long the unlock still lasts without a touch, when unlocked with a PIN. */
  remainingMs: number | null;
}

export function gymLockState(screenId: string, settings: GymSettings | null, now = Date.now()): GymLockState {
  if (!settings?.pinHash) return { pinSet: false, locked: false, remainingMs: null };
  if (!known.has(screenId)) {
    // The first look since a restart: an unlock still running in the row goes on.
    known.add(screenId);
    if (settings.unlockedUntil && settings.unlockedUntil > now) unlocks.set(screenId, { until: settings.unlockedUntil, pinHash: settings.pinHash });
  }
  const open = unlocks.get(screenId);
  if (!open || open.until <= now || open.pinHash !== settings.pinHash) {
    if (open) unlocks.delete(screenId);
    return { pinSet: true, locked: true, remainingMs: null };
  }
  return { pinSet: true, locked: false, remainingMs: open.until - now };
}

/** Someone touched the screen (or used it): an open unlock lasts another 10 minutes, or past the morning hours. Never opens one. */
export function touchGymUnlock(screenId: string, settings: GymSettings | null, now = Date.now()): GymLockState {
  const state = gymLockState(screenId, settings, now);
  const open = unlocks.get(screenId);
  if (state.pinSet && !state.locked && open) {
    open.until = gymIdleAt(now);
    if (now - (storedAt.get(screenId) ?? 0) >= STORE_EVERY_MS) {
      storedAt.set(screenId, now);
      void storeUnlock(screenId, { ...open, touch: true });
    }
    return { ...state, remainingMs: open.until - now };
  }
  return state;
}

/** "Lock" on the screen: closed at once; the promise is the row's, for after a restart. */
export function lockGymScreen(screenId: string): Promise<void> {
  return closeUnlock(screenId);
}

export function gymPinLocked(screenId: string, now = Date.now()): boolean {
  const entry = misses.get(screenId);
  return !!entry && entry.lockedUntil > now;
}

function recordMiss(screenId: string, now: number): void {
  const entry = misses.get(screenId) ?? { count: 0, lockedUntil: 0 };
  if (entry.lockedUntil && entry.lockedUntil <= now) { entry.count = 0; entry.lockedUntil = 0; }
  entry.count += 1;
  if (entry.count >= GYM_PIN_MAX_MISSES) entry.lockedUntil = now + GYM_PIN_LOCK_MS;
  misses.set(screenId, entry);
}

/** Takes back the miss counted up front when there was no PIN to get wrong. */
function forgiveMiss(screenId: string): void {
  const entry = misses.get(screenId);
  if (entry && !entry.lockedUntil) entry.count = Math.max(0, entry.count - 1);
}

export type GymUnlockResult = "ok" | "wrong" | "locked" | "not_set";

/**
 * Checks a PIN typed at the gym screen. Right: the screen is unlocked for
 * GYM_UNLOCK_MS (or the morning). 5 misses lock it for 15 minutes. As the exit PIN: the miss
 * is counted before anything is awaited, and taken back only when it's right,
 * so a burst of requests at once can't all get past the lock.
 */
export async function unlockGymScreen(
  screenId: string,
  householdId: number,
  pin: unknown,
  readSettings: typeof readGymSettings = readGymSettings,
  now: () => number = Date.now,
): Promise<GymUnlockResult> {
  if (gymPinLocked(screenId, now())) return "locked";
  recordMiss(screenId, now());
  const settings = await readSettings(screenId, householdId);
  const stored = settings?.pinHash ?? null;
  if (!stored) { forgiveMiss(screenId); return "not_set"; }
  if (typeof pin === "string" && /^\d{4}$/.test(pin) && await verifyPassword(pin, stored)) {
    misses.delete(screenId);
    const at = now();
    const until = gymIdleAt(at);
    unlocks.set(screenId, { until, pinHash: stored });
    known.add(screenId);
    storedAt.set(screenId, at);
    void storeUnlock(screenId, { until, pinHash: stored, touch: false });
    return "ok";
  }
  return gymPinLocked(screenId, now()) ? "locked" : "wrong";
}

const SETTINGS_KEY = "homeHubGymSettings";

/**
 * After requireWorkoutScreen on the gym's music routes: reads the screen's
 * settings (its music room) for gymSettingsOf, and never checks the lock.
 */
export async function withGymSettings(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const scope = getKioskScope(res);
    if (!scope.screen) {
      res.status(403).json({ code: "screen_role", error: "This screen is set up for something else." });
      return;
    }
    res.locals[SETTINGS_KEY] = await readGymSettings(scope.screen.id, scope.householdId);
    next();
  } catch (err) {
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to read the gym screen's settings");
    res.status(500).json({ error: "Internal server error" });
  }
}

/**
 * After requireWorkoutScreen on every gym route that shows or does something
 * with the workouts (or their people's photos): a locked screen gets 423 and
 * nothing else. A command (anything but GET or HEAD) counts as a touch and
 * keeps the unlock open; polling never does.
 */
export async function requireGymUnlocked(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const scope = getKioskScope(res);
    // A workout screen always has a row; without one there's nothing to unlock.
    if (!scope.screen) {
      res.status(403).json({ code: "screen_role", error: "This screen is set up for something else." });
      return;
    }
    const settings = await readGymSettings(scope.screen.id, scope.householdId);
    // Express runs a GET route for HEAD too, so HEAD is a read: neither may
    // keep the unlock open.
    const reading = req.method === "GET" || req.method === "HEAD";
    const state = reading ? gymLockState(scope.screen.id, settings) : touchGymUnlock(scope.screen.id, settings);
    if (state.locked) {
      res.setHeader("Cache-Control", "no-store");
      res.status(423).json({ code: "locked", error: "This screen is locked." });
      return;
    }
    res.locals[SETTINGS_KEY] = settings;
    next();
  } catch (err) {
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to check the gym screen's lock");
    res.status(500).json({ error: "Internal server error" });
  }
}

/** The settings requireGymUnlocked or withGymSettings read for this request. */
export function gymSettingsOf(res: Response): GymSettings | null {
  return (res.locals[SETTINGS_KEY] as GymSettings | null | undefined) ?? null;
}

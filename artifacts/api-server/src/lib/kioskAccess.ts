import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { db, householdsTable, propertiesTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { createKioskScreen, findKioskScreen, lookUpKioskScreen } from "./kioskScreens";

// The wall screen has no keyboard to sign in with, so it is "paired" once with
// a secret key (KIOSK_PAIRING_KEY, set in Railway). Pairing hands the browser a
// signed cookie that lasts a year. Changing the key un-pairs every screen.
//
// This deliberately does not use the visitor's IP address: behind Railway's
// edge the address the server sees is not reliably the visitor's.

export type KioskRole = "home" | "workout";

export interface KioskScreen {
  id: string;
  name: string;
  role: KioskRole;
  memberIds: number[];
}

export interface KioskScope {
  householdId: number;
  householdName: string;
  propertyIds: number[];
  /** Null for a screen paired before screens had ids (it counts as "home"). */
  screen: KioskScreen | null;
  role: KioskRole;
}

export const KIOSK_COOKIE_NAME = "homehub_kiosk";
export const KIOSK_COOKIE_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;
const MIN_KEY_LENGTH = 16;
const KIOSK_SCOPE_KEY = "homeHubKioskScope";

export function getPairingKey(): string | null {
  const key = process.env.KIOSK_PAIRING_KEY?.trim();
  return key && key.length >= MIN_KEY_LENGTH ? key : null;
}

function sign(key: string, expiresAt: number): string {
  return createHmac("sha256", key).update(`kiosk:${expiresAt}`).digest("base64url");
}

function signScreen(key: string, screenId: string, expiresAt: number): string {
  return createHmac("sha256", key).update(`kiosk:screen:${screenId}:${expiresAt}`).digest("base64url");
}

export const SCREEN_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

/**
 * A pairing cookie. With a screen id ("s.<id>.<expiry>.<signature>") the
 * screen's role is looked up in kiosk_screens; without one (the old
 * "<expiry>.<signature>", from before 0106) it's the home screen. Both are
 * signed with KIOSK_PAIRING_KEY, so changing the key un-pairs every screen.
 */
export function createKioskCookieValue(key: string, screenId: string | null = null, now = Date.now()): string {
  const expiresAt = now + KIOSK_COOKIE_MAX_AGE_MS;
  if (screenId === null) return `${expiresAt}.${sign(key, expiresAt)}`;
  if (!SCREEN_ID_PATTERN.test(screenId)) throw new Error("Bad screen id");
  return `s.${screenId}.${expiresAt}.${signScreen(key, screenId, expiresAt)}`;
}

function safeEqual(a: string, b: string): boolean {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
}

function validExpiry(expiry: string | undefined, now: number): number | null {
  if (!expiry || !/^\d{1,16}$/.test(expiry)) return null;
  const expiresAt = Number(expiry);
  return expiresAt > now ? expiresAt : null;
}

/** The screen id in a valid pairing cookie ("" for an old cookie without one), or null when it isn't valid. */
/**
 * The screen id an old-style cookie (from before screens had ids) is given:
 * derived from the cookie itself, so it's the same row however often it's
 * asked for, and that row's role and removal apply to the old cookie too.
 */
export function legacyScreenId(key: string, legacyCookie: string): string {
  return createHmac("sha256", key).update(`kiosk:legacy-screen:${legacyCookie}`).digest("base64url").slice(0, 24);
}

export function readKioskCookie(key: string, value: string | undefined, now = Date.now()): { screenId: string | null } | null {
  if (!value) return null;
  const parts = value.split(".");
  if (parts.length === 2) {
    const [expiry, signature] = parts;
    const expiresAt = validExpiry(expiry, now);
    if (expiresAt === null || !signature) return null;
    return safeEqual(signature, sign(key, expiresAt)) ? { screenId: null } : null;
  }
  if (parts.length === 4 && parts[0] === "s") {
    const [, screenId, expiry, signature] = parts;
    const expiresAt = validExpiry(expiry, now);
    if (expiresAt === null || !signature || !SCREEN_ID_PATTERN.test(screenId)) return null;
    return safeEqual(signature, signScreen(key, screenId, expiresAt)) ? { screenId } : null;
  }
  return null;
}

export function isValidKioskCookie(key: string, value: string | undefined, now = Date.now()): boolean {
  return readKioskCookie(key, value, now) !== null;
}

export function keyMatches(provided: unknown, key: string): boolean {
  return typeof provided === "string" && provided.length <= 200 && safeEqual(provided.trim(), key);
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const separator = part.indexOf("=");
    if (separator > 0 && part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim();
  }
  return undefined;
}

// Wrong-key attempts are limited across all visitors rather than per address
// (addresses aren't reliable here). Ten misses locks pairing for ten minutes,
// which makes guessing a 16+ character key hopeless.
const FAILURE_WINDOW_MS = 10 * 60_000;
const MAX_FAILURES = 10;
let failures: number[] = [];

export function pairingLocked(now = Date.now()): boolean {
  failures = failures.filter(at => now - at < FAILURE_WINDOW_MS);
  return failures.length >= MAX_FAILURES;
}

export function recordPairingFailure(now = Date.now()): void {
  failures.push(now);
}

/** The household the wall screen shows: KIOSK_HOUSEHOLD_ID, or the only one there is. */
export async function resolveKioskHousehold(): Promise<{ id: number; name: string } | null> {
  const configured = Number(process.env.KIOSK_HOUSEHOLD_ID);
  if (Number.isInteger(configured) && configured > 0) {
    const [household] = await db.select().from(householdsTable).where(eq(householdsTable.id, configured)).limit(1);
    return household ? { id: household.id, name: household.name } : null;
  }
  const households = await db.select().from(householdsTable).limit(2);
  return households.length === 1 ? { id: households[0].id, name: households[0].name } : null;
}

export const KIOSK_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/api/kiosk",
  maxAge: KIOSK_COOKIE_MAX_AGE_MS,
};

export type KioskScopeCheck =
  | { ok: true; scope: KioskScope }
  | { ok: false; status: 401 | 403 | 503; body: { code: string; error: string; role?: KioskRole } };

/**
 * Pairing plus the screen's role, from a request's Cookie header. The role
 * comes only from kiosk_screens (an admin picks it in Settings), never from
 * the request: a "workout" screen can't reach the home screen's routes, and
 * the home screen can't reach the workout screen's (adults' workouts stay off
 * the kitchen screen). Used by the route middleware below and by the voice
 * stream's WebSocket (routes/kioskLiveTranscribe.ts), which isn't an Express
 * route.
 */
export async function kioskScopeFor(cookieHeader: string | undefined, allowed: readonly KioskRole[]): Promise<KioskScopeCheck> {
  const key = getPairingKey();
  if (!key) {
    return { ok: false, status: 503, body: { code: "not_configured", error: "The wall screen isn't set up yet. Add KIOSK_PAIRING_KEY (16+ characters) in Railway." } };
  }
  const notPaired = { ok: false, status: 401, body: { code: "needs_pairing", error: "This screen isn't paired yet." } } as const;
  const rawCookie = readCookie(cookieHeader, KIOSK_COOKIE_NAME);
  const cookie = readKioskCookie(key, rawCookie);
  if (!cookie) return notPaired;
  const household = await resolveKioskHousehold();
  if (!household) {
    return { ok: false, status: 503, body: { code: "no_household", error: "Couldn't tell which household this screen belongs to. Set KIOSK_HOUSEHOLD_ID." } };
  }
  let screen: KioskScreen | null = null;
  if (cookie.screenId !== null) {
    screen = await findKioskScreen(cookie.screenId, household.id);
    // Removed in Settings (or another household's): paired no longer.
    if (!screen) return notPaired;
  } else if (rawCookie) {
    // An old-style cookie follows the row it was given (its role, or its
    // removal), even if the browser never kept the new cookie.
    const found = await lookUpKioskScreen(legacyScreenId(key, rawCookie), household.id);
    if (found === "removed") return notPaired;
    screen = found;
  }
  const role: KioskRole = screen?.role ?? "home";
  if (!allowed.includes(role)) {
    return { ok: false, status: 403, body: { code: "screen_role", role, error: "This screen is set up for something else." } };
  }
  const properties = await db.select({ id: propertiesTable.id }).from(propertiesTable)
    .where(eq(propertiesTable.householdId, household.id));
  return {
    ok: true,
    scope: {
      householdId: household.id,
      householdName: household.name,
      propertyIds: properties.map(property => property.id),
      screen,
      role,
    },
  };
}

function requireKioskScreen(allowed: readonly KioskRole[]) {
  return async function kioskScreenGate(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const check = await kioskScopeFor(req.headers.cookie, allowed);
      if (!check.ok) {
        res.status(check.status).json(check.body);
        return;
      }
      res.locals[KIOSK_SCOPE_KEY] = check.scope;
      next();
    } catch (err) {
      req.log.error({ err }, "Failed to authorize kiosk request");
      res.status(500).json({ error: "Internal server error" });
    }
  };
}

/**
 * The cookie for a browser being paired (by key or a parent's sign-in): the
 * screen it already is, else a new "home" screen. Old-style (no id) when
 * migration 0106 isn't applied or the household isn't known. Throws
 * TooManyScreens at the cap.
 */
export async function pairingCookieFor(key: string, householdId: number | null, currentCookie: string | undefined): Promise<string> {
  if (householdId === null) return createKioskCookieValue(key);
  const current = readKioskCookie(key, currentCookie);
  if (current?.screenId) {
    const existing = await findKioskScreen(current.screenId, householdId);
    if (existing) return createKioskCookieValue(key, existing.id);
  }
  const screen = await createKioskScreen(householdId);
  return createKioskCookieValue(key, screen?.id ?? null);
}

/** The roles every home (kitchen) wall-screen route allows. */
export const HOME_SCREEN_ONLY: readonly KioskRole[] = ["home"];
/** Every home (kitchen) wall-screen route. */
export const requireKioskPairing = requireKioskScreen(HOME_SCREEN_ONLY);
/** The gym screen's own routes. */
export const requireWorkoutScreen = requireKioskScreen(["workout"]);
/** Routes any paired screen may use (which screen am I, crash reports). */
export const requireAnyKioskScreen = requireKioskScreen(["home", "workout"]);

export function getKioskScope(res: Response): KioskScope {
  const scope = res.locals[KIOSK_SCOPE_KEY] as KioskScope | undefined;
  if (!scope) throw new Error("Kiosk pairing middleware was not applied");
  return scope;
}

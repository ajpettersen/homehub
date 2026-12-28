/**
 * The owner's assistant ("Harper") signs in with an API key instead of the
 * website: `Authorization: Bearer <key>`, where the key is the Railway
 * variable HOMEHUB_AGENT_API_KEY. A request with the right key acts as the
 * account named by HOMEHUB_AGENT_ACCOUNT_EMAIL, exactly like that account's
 * own cookie session (the owner's choice, 2026-12-15), except for the few
 * routes in AGENT_DENY_LIST.
 *
 * Off unless both variables are set, the key is at least 32 characters (12
 * or more different ones, so a typed or repeated string isn't accepted), and
 * the email belongs to an approved household admin linked to a parent. Off
 * means a Bearer request is refused (401); cookie sign-in never changes.
 *
 * The key is compared as SHA-256 digests with timingSafeEqual, so neither
 * its content nor its length shows in the timing. It is never logged: the
 * access log keeps only method, path and status (lib/requestLogging.ts), the
 * logger redacts the Authorization header (lib/logger.ts), and this file's
 * own line has method, route pattern and status only.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { and, eq } from "drizzle-orm";
import { db, userCredentialsTable } from "@workspace/db";
import { getPropertyAuthorizationScope } from "./propertyAuthorization";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** True when this request signed in with the assistant's API key. */
      homehubAgent?: boolean;
    }
  }
}

export const AGENT_KEY_MIN_LENGTH = 32;
export const AGENT_KEY_MIN_DISTINCT = 12;
/** Longer than any sane key; hashing a 16 KB header is still cheap, but there's no reason to. */
const AGENT_KEY_MAX_LENGTH = 512;
/** Who the feed says made a change with the key. */
export const AGENT_NAME = "Harper";

export interface AgentConfig { keyDigest: Buffer; accountEmail: string }

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/** The key's digest and the account's email, or null when the feature is off. */
export function readAgentConfig(env: NodeJS.ProcessEnv = process.env): AgentConfig | null {
  const key = env.HOMEHUB_AGENT_API_KEY?.trim() ?? "";
  const accountEmail = env.HOMEHUB_AGENT_ACCOUNT_EMAIL?.trim().toLowerCase() ?? "";
  if (key.length < AGENT_KEY_MIN_LENGTH || key.length > AGENT_KEY_MAX_LENGTH) return null;
  // A typed or repeated key ("aaaa…") isn't a key: `openssl rand -hex 32` has 16 or so distinct characters.
  if (new Set(key).size < AGENT_KEY_MIN_DISTINCT) return null;
  if (!accountEmail || !accountEmail.includes("@")) return null;
  return { keyDigest: digest(key), accountEmail };
}

/** Constant time whatever the lengths: both sides are 32-byte digests. */
export function agentKeyMatches(presented: string, keyDigest: Buffer): boolean {
  return timingSafeEqual(digest(presented), keyDigest);
}

/**
 * The key from an Authorization header: "Bearer <key>" (scheme in any case).
 * `undefined` when there is no Bearer header at all; `null` when there is one
 * but it can't be a key.
 */
export function bearerToken(header: string | undefined): string | null | undefined {
  if (header === undefined) return undefined;
  const match = /^\s*bearer\s+(\S+)\s*$/i.exec(header);
  if (!match) return /^\s*bearer\b/i.test(header) ? null : undefined;
  const token = match[1];
  return token.length > AGENT_KEY_MAX_LENGTH ? null : token;
}

// ---------------------------------------------------------------------------
// What the key may never do. The owner gave the key his own access
// (2026-12-15: "Harper should have access to the backend of the app in the
// same way I do"), so this list keeps only what isn't using the app but would
// let a leaked key take over or lock out the family: signing in or out,
// sessions and passwords, and the wall screen's pairing and exit PIN (the key
// is a person, not a screen), plus changing a thermostat, which the owner
// kept from Harper. Checked before any route runs, on the path as
// Express would route it (any case, trailing slash, percent-encoding).
// `test/agent-auth.test.ts` walks every route in src/routes and fails if a
// route about sign-in or access isn't covered here or explicitly allowed.

export interface DenyRule {
  path: string;
  prefix?: boolean;
  /** With prefix: only paths under `path` that end with this ("/admin/users/:id/password-link"). */
  suffix?: string;
  methods?: string[];
  why: string;
}

const WRITES = ["POST", "PUT", "PATCH", "DELETE"];

export const AGENT_DENY_LIST: DenyRule[] = [
  { path: "/auth", prefix: true, why: "signing in or out, sessions, sign-up, changing a password and password-setup links" },
  { path: "/admin/users", prefix: true, suffix: "/password-link", why: "a password-setup link sets someone's password, the owner's included" },
  { path: "/kiosk", prefix: true, why: "the wall screen's own routes, signed in by its pairing cookie, never a person" },
  { path: "/household/kiosk-pair", why: "pairing a wall screen" },
  { path: "/household/kiosk-screens", prefix: true, methods: WRITES, why: "changing or un-pairing a paired screen" },
  { path: "/household/kiosk-exit-pin", why: "the wall screen's exit PIN, which also gates giving stars there" },
  // The owner's own exception to his access (2026-12-15). This is the only route
  // that changes a thermostat (setpoints and "back to the schedule", resume: true).
  { path: "/thermostats/change", why: "owner: Harper must not change thermostats (2026-12-15)" },
  // Owner (2026-12-24): Harper may read both parents' logged weights, never add, change or delete one.
  { path: "/workout-sessions", prefix: true, suffix: "/weights", methods: WRITES, why: "owner: Harper reads the parents' weights but never writes them (2026-12-24)" },
  // A share link lets anyone hear the kids' names and plans: a parent decides that, never the key (2026-12-28).
  { path: "/saved-shows", prefix: true, suffix: "/share", methods: WRITES, why: "making or ending a link anyone can open to a saved show" },
];

/** True when this rule covers the (normalized) path and method. */
export function denyRuleMatches(rule: DenyRule, verb: string, clean: string): boolean {
  let hit: boolean;
  if (rule.suffix !== undefined) {
    hit = clean.startsWith(`${rule.path}/`) && clean.endsWith(rule.suffix) && clean.length > rule.path.length + rule.suffix.length + 1;
  } else {
    hit = clean === rule.path || (rule.prefix === true && clean.startsWith(`${rule.path}/`));
  }
  return hit && (!rule.methods || rule.methods.includes(verb));
}

/**
 * The path Express would route: decoded, lower case, no trailing slash, no
 * repeated slashes. `null` when it can't be decoded (refused).
 */
export function normalizeAgentPath(path: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path.split("?")[0]);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const clean = decoded.toLowerCase().replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  return clean || "/";
}

/** The deny rule that refuses this request, if any. `path` is relative to /api. */
export function agentDenyRule(method: string, path: string): DenyRule | "undecodable" | null {
  const clean = normalizeAgentPath(path);
  if (clean === null) return "undecodable";
  const verb = method.toUpperCase() === "HEAD" ? "GET" : method.toUpperCase();
  return AGENT_DENY_LIST.find(rule => denyRuleMatches(rule, verb, clean)) ?? null;
}

// ---------------------------------------------------------------------------
// Limits, in memory like lib/signInLimits.ts (a restart clears them). Wrong
// keys are counted across everyone, never per address (see CLAUDE.md, "Don't
// gate it by visitor IP address"): after 20 wrong keys in 15 minutes, wrong
// keys get 429 for the rest of that window (the right key still works). A
// right key may make 120 requests a minute and 5,000 a day.

const FAILURE_WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 20;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;
export const AGENT_LIMITS = { perMinute: 120, perDay: 5_000, maxFailures: MAX_FAILURES };

let failures: number[] = [];
let minuteUses: number[] = [];
let dayUses: number[] = [];

export function agentKeyLocked(now = Date.now()): boolean {
  failures = failures.filter(at => now - at < FAILURE_WINDOW_MS);
  return failures.length >= MAX_FAILURES;
}

export function recordAgentKeyFailure(now = Date.now()): void {
  failures.push(now);
}

/** Counts one request with the right key; false when over a limit. */
export function agentRequestAllowed(now = Date.now()): boolean {
  minuteUses = minuteUses.filter(at => now - at < MINUTE_MS);
  dayUses = dayUses.filter(at => now - at < DAY_MS);
  if (minuteUses.length >= AGENT_LIMITS.perMinute || dayUses.length >= AGENT_LIMITS.perDay) return false;
  minuteUses.push(now);
  dayUses.push(now);
  return true;
}

// Paid AI calls with the key (every POST under /ai: chat, planners, photo
// reads, read-aloud; plus the workout coach) get their own budget on top of the above, so a runaway
// assistant can't run up the OpenAI bill: most /ai routes have no daily cap
// of their own (only photo reads do, PHOTO_AI_LIMITS in routes/ai.ts, and those
// still apply). Only the key's requests count; people in the app are unchanged.
export const AGENT_AI_LIMITS = { perMinute: 6, perDay: 60 };
let aiMinuteUses: number[] = [];
let aiDayUses: number[] = [];

/** Paid model calls outside /ai, with no daily cap of their own. */
const PAID_OUTSIDE_AI = new Set(["/workout-coach/conversations"]);

/** A home check's first look and its review, and a walk-through's list (routes/homeChecks.ts), each start paid model work. */
const HOME_CHECK_PAID = /^\/home-check(s\/[^/]+\/(questions|review)|-plans\/[^/]+\/make)$/;

/** True for a request that calls a paid model: any POST under /ai, or one in PAID_OUTSIDE_AI. `clean` is normalized. */
export function isPaidAiRequest(verb: string, clean: string): boolean {
  return verb === "POST" && (clean === "/ai" || clean.startsWith("/ai/") || PAID_OUTSIDE_AI.has(clean) || HOME_CHECK_PAID.test(clean));
}

/** Counts one paid AI call with the key; false when over its budget. */
export function agentAiAllowed(now = Date.now()): boolean {
  aiMinuteUses = aiMinuteUses.filter(at => now - at < MINUTE_MS);
  aiDayUses = aiDayUses.filter(at => now - at < DAY_MS);
  if (aiMinuteUses.length >= AGENT_AI_LIMITS.perMinute || aiDayUses.length >= AGENT_AI_LIMITS.perDay) return false;
  aiMinuteUses.push(now);
  aiDayUses.push(now);
  return true;
}

/** Test hook. */
export function resetAgentLimits(): void {
  failures = [];
  minuteUses = [];
  dayUses = [];
  aiMinuteUses = [];
  aiDayUses = [];
  accountCache = null;
}

// ---------------------------------------------------------------------------
// Which account the key acts as: never guessed. The email must belong to an
// account that is, right now, an approved family member of a household, its
// admin, and linked to a parent. Looked up at most once a minute.

const ACCOUNT_CACHE_MS = 60_000;
let accountCache: { email: string; clerkId: string | null; checkedAt: number } | null = null;

export async function resolveAgentAccount(email: string, now = Date.now()): Promise<string | null> {
  if (accountCache && accountCache.email === email && now - accountCache.checkedAt < ACCOUNT_CACHE_MS) {
    return accountCache.clerkId;
  }
  const [credential] = await db.select({ clerkId: userCredentialsTable.clerkId })
    .from(userCredentialsTable)
    .where(and(eq(userCredentialsTable.email, email)))
    .limit(1);
  let clerkId: string | null = null;
  if (credential) {
    const scope = await getPropertyAuthorizationScope(credential.clerkId);
    if (scope && scope.role === "family" && scope.isAdmin && scope.linkedFamilyMemberId !== null) {
      clerkId = credential.clerkId;
    }
  }
  accountCache = { email, clerkId, checkedAt: now };
  return clerkId;
}

// ---------------------------------------------------------------------------
// The middleware, mounted on /api after the cookie sign-in (app.ts).

const WRONG_KEY = "That API key isn't right.";

function refuse(res: Response, status: number, error: string): void {
  res.status(status).json({ error });
}

/** Paths with a Bearer token of their own: the Sonos relay device (routes/sonosRelayDevice.ts). */
function hasOwnBearer(path: string): boolean {
  const clean = normalizeAgentPath(path);
  return clean !== null && (clean === "/relay" || clean.startsWith("/relay/"));
}

/** "/api/workouts/:id": the route pattern, never the URL (which could carry ids). */
export function agentRoutePattern(req: Request): string {
  const route = (req.route as { path?: unknown } | undefined)?.path;
  return typeof route === "string" ? `${req.baseUrl}${route}` : "(no route)";
}

export type AgentWriteHook = (req: Request, res: Response) => void;
let onAgentWrite: AgentWriteHook = () => {};
/** Lets the activity feed hear about the key's successful writes (lib/agentActivity.ts). */
export function setAgentWriteHook(hook: AgentWriteHook): void {
  onAgentWrite = hook;
}

export function createAgentKeyAuth(options: {
  readConfig?: () => AgentConfig | null;
  resolveAccount?: (email: string) => Promise<string | null>;
} = {}) {
  const readConfig = options.readConfig ?? (() => readAgentConfig());
  const resolveAccount = options.resolveAccount ?? (email => resolveAgentAccount(email));
  return async function agentKeyAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
    const token = bearerToken(req.headers.authorization);
    if (token === undefined || hasOwnBearer(req.path)) return next();

    // From here on the request is the key's: the cookie, if any, is ignored.
    req.homehubUserId = null;
    res.on("finish", () => {
      req.log?.info({ agent: true, method: req.method, route: agentRoutePattern(req), status: res.statusCode }, "Agent API request");
      if (req.homehubAgent && res.statusCode < 400 && WRITES.includes(req.method.toUpperCase())) {
        try {
          onAgentWrite(req, res);
        } catch {
          // The feed never fails a request.
        }
      }
    });

    // One answer for off, wrong and no account, so a stranger can't tell
    // whether key sign-in is set up.
    const config = readConfig();
    if (!config) return refuse(res, 401, WRONG_KEY);
    // The key is checked first (constant time, cheap): during a lock only
    // wrong keys are refused, so a stranger's junk can't lock the right one out.
    if (token === null || !agentKeyMatches(token, config.keyDigest)) {
      if (agentKeyLocked()) {
        res.setHeader("Retry-After", "900");
        return refuse(res, 429, "Too many wrong API keys. Try again in 15 minutes.");
      }
      recordAgentKeyFailure();
      return refuse(res, 401, WRONG_KEY);
    }
    if (!agentRequestAllowed()) {
      res.setHeader("Retry-After", "60");
      return refuse(res, 429, "Too many requests with the API key. Slow down.");
    }

    let clerkId: string | null;
    try {
      clerkId = await resolveAccount(config.accountEmail);
    } catch (err) {
      req.log?.error({ errName: (err as Error)?.name }, "Couldn't look up the API key's account");
      return refuse(res, 500, "Internal server error");
    }
    if (!clerkId) return refuse(res, 401, WRONG_KEY);

    const denied = agentDenyRule(req.method, req.path);
    if (denied) return refuse(res, 403, "The API key can't do that. Use the HomeHub app.");
    const clean = normalizeAgentPath(req.path);
    if (clean !== null && isPaidAiRequest(req.method.toUpperCase(), clean) && !agentAiAllowed()) {
      res.setHeader("Retry-After", "60");
      return refuse(res, 429, "That's a lot of AI requests with the API key today. Try again later.");
    }

    req.homehubUserId = clerkId;
    req.homehubAgent = true;
    next();
  };
}

export const agentKeyAuth = createAgentKeyAuth();

/** For routes only the key may call (/api/agent/*). */
export function requireAgentKey(req: Request, res: Response, next: NextFunction): void {
  if (!req.homehubAgent) return refuse(res, 401, "This needs the API key.");
  next();
}

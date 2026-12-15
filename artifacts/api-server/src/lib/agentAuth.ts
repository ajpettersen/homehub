/**
 * The owner's assistant ("Harper") signs in with an API key instead of the
 * website: `Authorization: Bearer <key>`, where the key is the Railway
 * variable HOMEHUB_AGENT_API_KEY. A request with the right key acts as the
 * account named by HOMEHUB_AGENT_ACCOUNT_EMAIL, exactly like that account's
 * own cookie session, except for the routes in AGENT_DENY_LIST.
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
// What the key may never do. Checked before any route runs, on the path as
// Express would route it (any case, trailing slash, percent-encoding).
// `test/agent-auth.test.ts` walks every route in src/routes and fails if a
// route about sign-in or access isn't covered here or explicitly allowed.

export interface DenyRule { path: string; prefix?: boolean; methods?: string[]; why: string }

const WRITES = ["POST", "PUT", "PATCH", "DELETE"];

export const AGENT_DENY_LIST: DenyRule[] = [
  { path: "/auth", prefix: true, why: "sign-in, passwords and password-setup links" },
  { path: "/admin", prefix: true, why: "accounts, roles, admin status, join approvals, password links, deleting accounts" },
  { path: "/me", prefix: true, why: "invites, join requests and linking an account (GET /me itself is allowed)" },
  { path: "/onboarding", why: "making or joining a household" },
  { path: "/kiosk", prefix: true, why: "the wall screen has its own pairing" },
  { path: "/household/kiosk-pair", why: "pairing a wall screen" },
  { path: "/household/kiosk-exit-pin", why: "the wall screen's exit PIN" },
  { path: "/household/kiosk-screens", prefix: true, why: "pairing and removing screens" },
  { path: "/household/wake-voices", prefix: true, why: "kids' voice samples for the wall screen's wake name" },
  { path: "/household/anniversary", prefix: true, why: "the couple's anniversary, like family member changes" },
  { path: "/household/members/merge", why: "merging members moves sign-ins" },
  { path: "/family-members", prefix: true, methods: WRITES, why: "family roles decide who is a parent" },
  { path: "/relay", prefix: true, why: "the Sonos relay device's own token" },
  { path: "/sonos-relay", prefix: true, methods: WRITES, why: "pairing codes for a relay device" },
  { path: "/spotify/player/token", why: "a live Spotify token" },
  { path: "/push-tokens", prefix: true, methods: WRITES, why: "where notifications are sent" },
  { path: "/web-push", prefix: true, methods: WRITES, why: "where notifications are sent" },
  // Stored third-party logins: connecting, reconnecting or removing one.
  { path: "/spotify/connection", prefix: true, methods: WRITES, why: "a stored third-party login" },
  { path: "/sonos/connection", prefix: true, methods: WRITES, why: "a stored third-party login" },
  { path: "/ecobee/connection", prefix: true, methods: WRITES, why: "a stored third-party login" },
  { path: "/honeywell/connection", prefix: true, methods: WRITES, why: "a stored third-party login" },
  { path: "/simplisafe/connection", prefix: true, methods: WRITES, why: "a stored third-party login" },
  { path: "/ring/connection", prefix: true, methods: WRITES, why: "a stored third-party login" },
  { path: "/hatch/connection", prefix: true, methods: WRITES, why: "a stored third-party login" },
  { path: "/fantasy/account", prefix: true, methods: WRITES, why: "a stored third-party login" },
  // Beyond sign-in, things CLAUDE.md already says need the owner's yes for a
  // new channel, cost money per call, or quietly change someone's access.
  { path: "/ring", prefix: true, why: "cameras: live view, stills and which ones the wall screen shows" },
  { path: "/thermostats/change", why: "changing a thermostat needs the owner's yes for any new channel" },
  { path: "/ai", prefix: true, why: "paid AI calls, and the owner's private AI memories and chats" },
  { path: "/properties", prefix: true, methods: ["DELETE"], why: "deleting a home removes a cleaner's access to it" },
  { path: "/babysitter", prefix: true, why: "door and alarm codes" },
  { path: "/workout-health", why: "a person's own workout health stays with their own sign-in" },
  { path: "/workout-reminder", why: "a person's own reminder: where and when their phone is notified" },
  { path: "/workout-reminders", prefix: true, why: "answering a person's own workout reminder" },
  { path: "/parent-alerts", why: "a parent's own phone alerts: what reaches their phone and when" },
];

/** Exceptions to a deny rule above (exact path and method). */
const AGENT_DENY_EXCEPTIONS = new Set(["GET /me"]);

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
  if (AGENT_DENY_EXCEPTIONS.has(`${verb} ${clean}`)) return null;
  for (const rule of AGENT_DENY_LIST) {
    const hit = clean === rule.path || (rule.prefix === true && clean.startsWith(`${rule.path}/`));
    if (hit && (!rule.methods || rule.methods.includes(verb))) return rule;
  }
  return null;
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

/** Test hook. */
export function resetAgentLimits(): void {
  failures = [];
  minuteUses = [];
  dayUses = [];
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

// Which part of the app a paid AI call belongs to. Each /api request runs
// inside a scope, and whatever it awaits or starts stays in it, so the usage
// listener (lib/aiUsage.ts) can label a call without any call site saying so.
//
// The name comes from the ROUTE THAT MATCHED, as written in the code
// ("/kiosk/voice/command", "/workouts/:id/coach"), never from the address
// someone asked for: a made-up path can't become a name, a count or a row.
// It's worked out when a call is first counted (the route is known by then);
// a call made before any route matched is "other". Jobs with no request name
// themselves with withAiFeature.
import { AsyncLocalStorage } from "node:async_hooks";
import type { NextFunction, Request, Response } from "express";
import { BACKGROUND_FEATURE, cleanFeature, featureForPath } from "./aiUsageRules";

interface Scope {
  feature?: string;
  /** Only until the response is done: then the name is settled and the request let go. */
  req?: Pick<Request, "route">;
}

const scope = new AsyncLocalStorage<Scope>();

/**
 * The matched route's own pattern; null before a route matched. Not
 * `req.baseUrl`: that is the prefix as it was typed.
 */
export function routePattern(req: Pick<Request, "route">): string | null {
  const path = (req.route as { path?: unknown } | undefined)?.path;
  return typeof path === "string" ? path : null;
}

/** Works the name out from the request, if a route has matched; keeps it. */
function settle(store: Scope): string | null {
  if (store.feature) return store.feature;
  const pattern = store.req ? routePattern(store.req) : null;
  if (pattern === null) return null;
  store.feature = featureForPath(pattern);
  return store.feature;
}

/** The feature the running code belongs to; "background" outside any scope. */
export function currentAiFeature(): string {
  const store = scope.getStore();
  if (!store) return BACKGROUND_FEATURE;
  return settle(store) ?? "other";
}

/** Runs `work` (and everything it awaits) under a feature name. */
export function withAiFeature<T>(feature: string, work: () => T): T {
  return scope.run({ feature: cleanFeature(feature) }, work);
}

/**
 * Express middleware for /api: opens the request's scope. Timers, sockets and
 * database connections made during a request keep its scope for as long as
 * they live, so once the response is done the name is settled and the
 * request itself (its body may hold a password being used once) is let go.
 */
export function aiUsageScope(req: Request, res: Response, next: NextFunction): void {
  const store: Scope = { req };
  res.once("close", () => {
    store.feature = settle(store) ?? "other";
    store.req = undefined;
  });
  scope.run(store, next);
}

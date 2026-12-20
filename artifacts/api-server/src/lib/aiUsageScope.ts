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
  req?: Pick<Request, "baseUrl" | "route">;
}

const scope = new AsyncLocalStorage<Scope>();

/** The matched route's own pattern, with the router's mount in front; null before a route matched. */
export function routePattern(req: Pick<Request, "baseUrl" | "route">): string | null {
  const path = (req.route as { path?: unknown } | undefined)?.path;
  if (typeof path !== "string") return null;
  return `${typeof req.baseUrl === "string" ? req.baseUrl : ""}${path}`;
}

/** The feature the running code belongs to; "background" outside any scope. */
export function currentAiFeature(): string {
  const store = scope.getStore();
  if (!store) return BACKGROUND_FEATURE;
  if (store.feature) return store.feature;
  const pattern = store.req ? routePattern(store.req) : null;
  if (pattern === null) return "other";
  store.feature = featureForPath(pattern);
  return store.feature;
}

/** Runs `work` (and everything it awaits) under a feature name. */
export function withAiFeature<T>(feature: string, work: () => T): T {
  return scope.run({ feature: cleanFeature(feature) }, work);
}

/** Express middleware for /api: opens the request's scope. */
export function aiUsageScope(req: Request, _res: Response, next: NextFunction): void {
  scope.run({ req }, next);
}

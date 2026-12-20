// Which part of the app a paid AI call belongs to. Each /api request runs
// inside a scope named from its path (featureForPath), and whatever it awaits
// or starts stays in it, so the usage listener (lib/aiUsage.ts) can label a
// call without any call site saying so. Jobs with no request name themselves
// with withAiFeature.
import { AsyncLocalStorage } from "node:async_hooks";
import type { NextFunction, Request, Response } from "express";
import { BACKGROUND_FEATURE, cleanFeature, featureForPath } from "./aiUsageRules";

const scope = new AsyncLocalStorage<{ feature: string }>();

/** The feature the running code belongs to; "background" outside any scope. */
export function currentAiFeature(): string {
  return scope.getStore()?.feature ?? BACKGROUND_FEATURE;
}

/** Runs `work` (and everything it awaits) under a feature name. */
export function withAiFeature<T>(feature: string, work: () => T): T {
  return scope.run({ feature: cleanFeature(feature) }, work);
}

/** Express middleware for /api: names the request's scope from its path. */
export function aiUsageScope(req: Request, _res: Response, next: NextFunction): void {
  scope.run({ feature: featureForPath(req.path) }, next);
}

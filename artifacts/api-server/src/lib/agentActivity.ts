/**
 * Changes made with the assistant's API key show in Home → Activity as the
 * owner's, "via Harper", grouped per area for 30 minutes ("AJ made 4 changes
 * to workouts via Harper"), so the family can tell them from his own taps.
 * Workouts (and anything outside the three synced areas) are adults only.
 */
import type { Request, Response } from "express";
import type { PropertyAuthorizationScope } from "./propertyAuthorization";
import { recordForAccount, type ActivityKind } from "./householdActivity";
import { agentRoutePattern, setAgentWriteHook } from "./agentAuth";

export function agentActivityKind(routePattern: string): ActivityKind {
  const path = routePattern.replace(/^\/api/, "");
  if (/^\/(workouts|workout-sessions|workout-week-plan|workout-exercises|exercise-library)(\/|$)/.test(path)) return "harper.workouts";
  if (/^\/agent\/workout-sessions(\/|$)/.test(path)) return "harper.workouts";
  // Kids' gym workouts (lib/gymKidWorkoutsApi.ts).
  if (/^\/gym-kid-workouts(\/|$)/.test(path)) return "harper.workouts";
  if (/^\/(agent\/)?maintenance-tasks(\/|$)/.test(path)) return "harper.maintenance";
  if (/^\/(todo-lists|todo-items|todo-steps)(\/|$)/.test(path)) return "harper.todos";
  return "harper.other";
}

export function installAgentActivity(): void {
  setAgentWriteHook((req: Request, res: Response) => {
    const scope = res.locals.homeHubScope as PropertyAuthorizationScope | undefined;
    if (!scope) return;
    const kind = agentActivityKind(agentRoutePattern(req));
    void recordForAccount(scope, { kind, groupKey: "agent" });
  });
}

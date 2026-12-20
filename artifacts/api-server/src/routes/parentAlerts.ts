// Settings → Notifications → "What to tell me": a parent's own phone alerts
// (lib/parentAlerts.ts). Parents only (an approved family account linked to a
// parent); each person sees and changes only their own. The agent key is
// refused (AGENT_DENY_LIST).
import { Router } from "express";
import { requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import { householdZones, readParentAlertPrefs, saveParentAlertPrefs } from "../lib/parentAlerts";
import { PARENT_ALERT_KINDS, TIME_PATTERN, validTimezone, type ParentAlertPrefs } from "../lib/parentAlertRules";
import { isAiUsageOwnerHousehold } from "../lib/aiUsage";

const router = Router();

/** Whether the "AI cost running high" switch means anything for this person: an admin of the household it goes to. */
async function hearsAiCost(scope: { isAdmin: boolean; householdId: number }): Promise<boolean> {
  return scope.isAdmin && await isAiUsageOwnerHousehold(scope.householdId);
}
/** Switches added after the first ones: a page from before one leaves it out. */
const LATER_KEYS = new Set<string>(["calendarIdeas", "homeChecks", "ringBattery", "aiUsage"]);

router.get("/parent-alerts", async (req, res): Promise<void> => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  try {
    const [{ prefs, available }, zones] = await Promise.all([
      readParentAlertPrefs(scope.householdId, scope.linkedFamilyMemberId!),
      householdZones([scope.householdId]),
    ]);
    res.json({ ...prefs, available, admin: await hearsAiCost(scope), householdTimezone: zones.get(scope.householdId) ?? "UTC" });
  } catch (err) {
    req.log.error({ errorName: (err as Error)?.name }, "Couldn't read parent alert settings");
    res.status(500).json({ error: "Couldn't load your alerts. Try again." });
  }
});

router.put("/parent-alerts", async (req, res): Promise<void> => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  for (const key of [...PARENT_ALERT_KINDS, "quietHours"] as const) {
    // Added later (migrations 0130, 0136, 0138 and 0140): a page from before them leaves each as it was.
    if (LATER_KEYS.has(key) && body[key] === undefined) continue;
    if (typeof body[key] !== "boolean") {
      res.status(400).json({ error: `${key} must be true or false` });
      return;
    }
  }
  if (typeof body.quietStart !== "string" || !TIME_PATTERN.test(body.quietStart)
    || typeof body.quietEnd !== "string" || !TIME_PATTERN.test(body.quietEnd)) {
    res.status(400).json({ error: "Quiet hours must be times like 22:00" });
    return;
  }
  if (body.timezone !== null && body.timezone !== undefined && (typeof body.timezone !== "string" || !validTimezone(body.timezone))) {
    res.status(400).json({ error: "timezone must be a valid time zone" });
    return;
  }
  const leftOut = [...LATER_KEYS].some(key => typeof body[key] !== "boolean");
  // A page from before a switch existed leaves it out: keep what's stored. If that can't be read,
  // save nothing rather than switch it back on.
  const stored = leftOut ? await readParentAlertPrefs(scope.householdId, scope.linkedFamilyMemberId!).catch(() => null) : undefined;
  if (leftOut && !stored) {
    res.status(500).json({ error: "Couldn't save that. Try again." });
    return;
  }
  const before = stored?.prefs;
  const prefs: ParentAlertPrefs = {
    connections: body.connections as boolean,
    tabletHeat: body.tabletHeat as boolean,
    thermostats: body.thermostats as boolean,
    doorbell: body.doorbell as boolean,
    kidsAsks: body.kidsAsks as boolean,
    calendarIdeas: typeof body.calendarIdeas === "boolean" ? body.calendarIdeas : before?.calendarIdeas ?? true,
    homeChecks: typeof body.homeChecks === "boolean" ? body.homeChecks : before?.homeChecks ?? true,
    ringBattery: typeof body.ringBattery === "boolean" ? body.ringBattery : before?.ringBattery ?? true,
    aiUsage: typeof body.aiUsage === "boolean" ? body.aiUsage : before?.aiUsage ?? true,
    quietHours: body.quietHours as boolean,
    quietStart: body.quietStart,
    quietEnd: body.quietEnd,
    timezone: typeof body.timezone === "string" ? body.timezone : null,
  };
  try {
    const [saved, zones] = await Promise.all([
      saveParentAlertPrefs(scope.householdId, scope.linkedFamilyMemberId!, prefs),
      householdZones([scope.householdId]),
    ]);
    res.json({ ...saved, available: true, admin: await hearsAiCost(scope), householdTimezone: zones.get(scope.householdId) ?? "UTC" });
  } catch (err) {
    const code = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
    if (code === "42P01" || code === "42703") {
      res.status(503).json({ error: "These switches turn on after the next server update." });
      return;
    }
    req.log.error({ errorName: (err as Error)?.name }, "Couldn't save parent alert settings");
    res.status(500).json({ error: "Couldn't save that. Try again." });
  }
});

export default router;

import { Router, type Response } from "express";
import { and, eq } from "drizzle-orm";
import { db, familyMembersTable } from "@workspace/db";
import { getApprovedHouseholdScope, isApprovedLinkedAdultScope, requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import {
  HatchAuthError, HatchEditError, HatchRateError, daysOfWeekLabel, editHatchAlarm, forgetHatchAccount, getHatchSnapshot,
  hatchReadProblem, localNowIn, verifyHatchLogin, type HatchAlarmChange, type HatchEditProblem,
} from "../lib/hatchClient";
import { deleteHatchConnection, loadHatchAccount, saveHatchConnection } from "../lib/hatchCredentials";
import { HatchOwnersNeedMigration, hatchOwnerChoices, isHatchDeviceKey, loadHatchLightOwners, setHatchLightOwner } from "../lib/hatchLightOwners";
import { resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { recordForAccount } from "../lib/householdActivity";
import { allowHatchEdit } from "../lib/hatchEditLimits";

const router = Router();

// Hatch throttles sign-ins hard (a handful of wrong tries in a minute is enough),
// so wrong passwords are limited per household, and a throttle from Hatch pauses
// attempts for a while: every further try can extend Hatch's own lockout.
const FAILURE_WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 3;
const THROTTLE_PAUSE_MS = 15 * 60_000;
const failures = new Map<number, number[]>();
const pausedUntil = new Map<number, number>();

function recentFailures(householdId: number, now = Date.now()): number[] {
  const recent = (failures.get(householdId) ?? []).filter(at => now - at < FAILURE_WINDOW_MS);
  failures.set(householdId, recent);
  return recent;
}

function minutesLeft(until: number): number {
  return Math.max(1, Math.ceil((until - Date.now()) / 60_000));
}

/** A parent: an approved adult account linked to a family member whose role is parent (never a kid or a cleaner). */
async function isParent(scope: ReturnType<typeof getApprovedHouseholdScope>): Promise<boolean> {
  if (!isApprovedLinkedAdultScope(scope)) return false;
  const [member] = await db.select({ role: familyMembersTable.role }).from(familyMembersTable).where(and(
    eq(familyMembersTable.id, scope.linkedFamilyMemberId!),
    eq(familyMembersTable.householdId, scope.householdId),
  )).limit(1);
  return member?.role === "parent";
}

async function requireParent(res: Response) {
  const scope = getApprovedHouseholdScope(res);
  if (!(await isParent(scope))) {
    res.status(403).json({ error: "Only a parent can change the Hatch lights." });
    return null;
  }
  return scope;
}

// Mounted after requireApprovedHousehold, so everything here needs a signed-in
// member of an approved household. Only parents can connect or disconnect,
// say whose a light is, or change an alarm.
router.get("/hatch/alarms", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const found = await loadHatchAccount(scope.householdId);
    const canEdit = await isParent(scope);
    const base = { canManage: isApprovedLinkedAdultScope(scope), canEdit, connectedAs: found?.account.email ?? null, source: found?.source ?? null };
    if (!found) {
      res.json({ ...base, configured: false, unavailable: false, stale: false, devices: [], people: [] });
      return;
    }
    const [snapshot, owners, people] = await Promise.all([
      getHatchSnapshot(found.account, req.log),
      loadHatchLightOwners(scope.householdId),
      canEdit ? hatchOwnerChoices(scope.householdId) : Promise.resolve([]),
    ]);
    res.json({
      ...base,
      configured: true,
      unavailable: snapshot === null,
      // Why there's nothing to show: "sign_in" (Hatch refused the saved login), "read" (signed
      // in, but the lights couldn't be read), "busy" (Hatch asked us to slow down), "unreachable".
      problem: snapshot === null ? hatchReadProblem(found.account.key) ?? "unreachable" : null,
      stale: snapshot?.stale ?? false,
      // Each light with whose it is (Kids → Alarms → "Whose light?"), when a parent said.
      devices: (snapshot?.devices ?? []).map(device => {
        const owner = owners.get(device.id);
        return { ...device, owner: owner ? { id: owner.memberId, name: owner.name, color: owner.color } : null };
      }),
      // Who a light can belong to, for the picker (parents only).
      people,
    });
  } catch (err) {
    req.log.error({ err }, "Failed to load Hatch alarms");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/hatch/connection", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;

    const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!email || !password || email.length > 254 || password.length > 200 || !email.includes("@")) {
      res.status(400).json({ error: "Enter the email and password you use for the Hatch app." });
      return;
    }
    const pause = pausedUntil.get(scope.householdId) ?? 0;
    if (pause > Date.now()) {
      res.status(429).json({ error: `Hatch asked us to slow down. Please wait about ${minutesLeft(pause)} more minutes before trying again.` });
      return;
    }
    const wrongTries = recentFailures(scope.householdId);
    if (wrongTries.length >= MAX_FAILURES) {
      res.status(429).json({ error: `Hatch didn't accept those details ${MAX_FAILURES} times. Check them in the Hatch app, then wait about ${minutesLeft(wrongTries[0] + FAILURE_WINDOW_MS)} minutes before trying again.` });
      return;
    }

    try {
      await verifyHatchLogin(email, password);
    } catch (error) {
      if (error instanceof HatchAuthError) {
        failures.set(scope.householdId, [...recentFailures(scope.householdId), Date.now()]);
        res.status(401).json({ error: "Hatch didn't accept that email and password." });
        return;
      }
      if (error instanceof HatchRateError) {
        pausedUntil.set(scope.householdId, Date.now() + THROTTLE_PAUSE_MS);
        res.status(429).json({ error: "Hatch asked us to slow down. Please wait about 15 minutes before trying again." });
        return;
      }
      req.log.warn({ err: error }, "Couldn't reach Hatch while connecting");
      res.status(502).json({ error: "Couldn't reach Hatch. Try again in a minute." });
      return;
    }

    await saveHatchConnection(scope.householdId, email, password);
    forgetHatchAccount(`household:${scope.householdId}`);
    failures.delete(scope.householdId);
    pausedUntil.delete(scope.householdId);
    res.json({ ok: true, connectedAs: email });
  } catch (err) {
    req.log.error({ err }, "Failed to save Hatch connection");
    res.status(500).json({ error: "Couldn't save the Hatch login. Please try again." });
  }
});

router.delete("/hatch/connection", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    await deleteHatchConnection(scope.householdId);
    forgetHatchAccount(`household:${scope.householdId}`);
    res.status(204).send();
  } catch (err) {
    req.log.error({ err }, "Failed to remove Hatch connection");
    res.status(500).json({ error: "Couldn't disconnect Hatch. Please try again." });
  }
});

// ── Whose light, and changing alarms (parents only; never /api/kiosk, voice or the AI) ──

router.put("/hatch/lights/:deviceId/owner", async (req, res) => {
  try {
    const scope = await requireParent(res);
    if (!scope) return;
    const deviceId = req.params.deviceId;
    const memberId = req.body?.memberId;
    if (!isHatchDeviceKey(deviceId) || !(memberId === null || (typeof memberId === "number" && Number.isInteger(memberId) && memberId > 0))) {
      res.status(400).json({ error: "Pick someone from the family, or nobody." });
      return;
    }
    const found = await loadHatchAccount(scope.householdId);
    const snapshot = found ? await getHatchSnapshot(found.account, req.log) : null;
    if (!snapshot?.devices.some(device => device.id === deviceId)) {
      res.status(404).json({ error: "That light isn't on the connected Hatch account (any more)." });
      return;
    }
    if (!(await setHatchLightOwner(scope.householdId, deviceId, memberId))) {
      res.status(400).json({ error: "Pick someone from the family, or nobody." });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof HatchOwnersNeedMigration) {
      res.status(503).json({ error: "Saving whose light it is isn't switched on yet (database update 0127)." });
      return;
    }
    req.log.error({ errorClass: (err as Error)?.name }, "Failed to save whose Hatch light");
    res.status(500).json({ error: "Couldn't save that. Please try again." });
  }
});

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const ALARM_ID = /^[A-Za-z0-9_-]{1,40}$/;

/** What the parent sees when a change didn't go through, by problem. */
const EDIT_MESSAGES: Record<HatchEditProblem, { status: number; error: string }> = {
  in_progress: { status: 409, error: "Another alarm change is still being saved. Try again in a moment. Nothing was changed." },
  not_found: { status: 404, error: "HomeHub can't find that alarm on Hatch any more. Nothing was changed." },
  not_editable: { status: 409, error: "Can't change this one from HomeHub yet. Use the Hatch app. Nothing was changed." },
  changed: { status: 409, error: "This alarm was changed meanwhile (maybe in the Hatch app). Nothing was changed: here's how it is now." },
  needs_time_zone: { status: 400, error: "HomeHub needs your time zone to change a one-time alarm. Reload the page and try again." },
  refused: { status: 502, error: "Hatch didn't accept the change. Check the alarm in the Hatch app." },
  odd_reply: { status: 502, error: "Hatch answered in a way HomeHub doesn't recognise. Check the alarm in the Hatch app before trying again." },
  unconfirmed: { status: 502, error: "The change was sent, but HomeHub couldn't check that it took. Check the alarm in the Hatch app before trying again." },
  busy: { status: 429, error: "Hatch asked HomeHub to slow down. Try again in a few minutes." },
  sign_in: { status: 502, error: "Hatch didn't accept the saved sign-in. Sign in to Hatch again in Settings, then try again." },
  expired: { status: 502, error: "Hatch's sign-in ran out just then, so nothing was changed. Try again." },
  unreachable: { status: 502, error: "HomeHub couldn't reach Hatch. Nothing was changed. Try again in a minute." },
  no_answer: { status: 502, error: "Hatch didn't answer. The change may or may not have gone through: check the alarm in the Hatch app before trying again." },
};

/** "06:45" → "6:45 AM" */
function spokenTime(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

// Turns an alarm on or off, or changes its time or days. Body: {seen: {enabled, wakeTime, daysMask}
// (what the page showed), enabled?, wakeTime? "HH:MM", daysMask? 1–127, timezone?}. Refused with
// "changed meanwhile" when Hatch holds something else; nothing is retried.
router.patch("/hatch/lights/:deviceId/alarms/:alarmId", async (req, res) => {
  const started = Date.now();
  try {
    const scope = await requireParent(res);
    if (!scope) return;
    const { deviceId, alarmId } = req.params;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const seen = body.seen as Record<string, unknown> | undefined;
    const change: HatchAlarmChange = {};
    if (body.enabled !== undefined) change.enabled = body.enabled as boolean;
    if (body.wakeTime !== undefined) change.wakeTime = body.wakeTime as string;
    if (body.daysMask !== undefined) change.daysMask = body.daysMask as number;
    const valid = isHatchDeviceKey(deviceId) && ALARM_ID.test(alarmId)
      && !!seen && typeof seen.enabled === "boolean" && (seen.wakeTime === null || (typeof seen.wakeTime === "string" && TIME.test(seen.wakeTime)))
      && typeof seen.daysMask === "number" && Number.isInteger(seen.daysMask) && seen.daysMask >= 0 && seen.daysMask <= 127
      && (change.enabled === undefined || typeof change.enabled === "boolean")
      && (change.wakeTime === undefined || (typeof change.wakeTime === "string" && TIME.test(change.wakeTime)))
      && (change.daysMask === undefined || (typeof change.daysMask === "number" && Number.isInteger(change.daysMask) && change.daysMask >= 1 && change.daysMask <= 127))
      && Object.keys(change).length > 0
      && (body.timezone === undefined || (typeof body.timezone === "string" && body.timezone.trim() !== "" && resolveMaintenanceTimeZone(body.timezone) !== null));
    if (!valid) {
      res.status(400).json({ error: "That change doesn't look right. Pick a time and at least one day." });
      return;
    }
    // Each changed field may be its own write to Hatch, so each one counts.
    const limit = allowHatchEdit(scope.householdId, Date.now(), Object.keys(change).length);
    if (!limit.ok) {
      res.status(429).json({ error: limit.reason === "household" ? "That's a lot of alarm changes. Try again in a few minutes." : "HomeHub is changing a lot of alarms right now. Try again in a few minutes." });
      return;
    }
    const found = await loadHatchAccount(scope.householdId);
    if (!found) {
      res.status(409).json({ error: "Hatch isn't connected." });
      return;
    }
    const zone = typeof body.timezone === "string" ? resolveMaintenanceTimeZone(body.timezone) : null;
    const localNow = zone ? localNowIn(zone) : null;
    try {
      const result = await editHatchAlarm(found.account, deviceId, alarmId, {
        enabled: seen!.enabled as boolean, wakeTime: (seen!.wakeTime as string | null), daysMask: seen!.daysMask as number,
      }, change, localNow);
      req.log.info({ outcome: "saved", sent: result.sent, fields: Object.keys(change), ms: Date.now() - started }, "Hatch alarm change");
      if (result.sent > 0) {
        const owners = await loadHatchLightOwners(scope.householdId).catch(() => new Map());
        const owner = owners.get(deviceId);
        const whose = owner ? `${owner.name.trim().split(/\s+/)[0]}'s` : "the";
        const what = result.alarm.kind === "wake" ? "wake-up" : "bedtime";
        const detail = change.enabled === false ? "off"
          : change.wakeTime ? `to ${spokenTime(change.wakeTime)}`
          : change.daysMask !== undefined ? `to ${daysOfWeekLabel(change.daysMask)}`
          : "on";
        await recordForAccount(scope, {
          kind: "alarm.changed",
          subjectMemberId: owner?.memberId ?? null,
          target: owner ? `${whose} ${what}` : `${what} on ${result.deviceName}`,
          detail,
          groupKey: `hatch:${deviceId}:${alarmId}`,
        });
      }
      res.json({ ok: true, alarm: result.alarm });
    } catch (error) {
      if (!(error instanceof HatchEditError)) throw error;
      // Outcome and codes only: never the email, token, MAC address or Hatch's reply.
      req.log.warn({ outcome: error.problem, sent: error.applied, fields: Object.keys(change), ms: Date.now() - started, ...(error.details ?? {}) }, "Hatch alarm change");
      // Days, time and on/off are separate writes: if one went through before another failed,
      // "nothing was changed" would be wrong.
      const message = error.applied > 0 && !["odd_reply", "unconfirmed", "no_answer"].includes(error.problem)
        ? { status: 502, error: "Part of the change went through before Hatch stopped answering. Check the alarm in the Hatch app before trying again." }
        : EDIT_MESSAGES[error.problem];
      res.status(message.status).json({ error: message.error, problem: error.problem });
    }
  } catch (err) {
    req.log.error({ errorClass: (err as Error)?.name }, "Failed to change a Hatch alarm");
    res.status(500).json({ error: "Couldn't change the alarm. Check it in the Hatch app before trying again." });
  }
});

export default router;

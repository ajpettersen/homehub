import { Router, type Response } from "express";
import { db, familyMembersTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import { KIDS_BY_AGE } from "../lib/chorePoints";
import { getWakeSettings } from "../lib/kioskWakeSettings";
import { WAKE_VOICE_LIMITS, WakeVoicesNeedMigration, cleanTemplates, deleteWakeVoice, listWakeVoices, saveWakeVoice, takeVoiceSave } from "../lib/wakeVoices";

// Settings → Voice → Teach Homie a voice (household admins only). Only the
// numbers the browser made from each recording come here; never audio.
// Nothing in these routes logs them, or anything about whose voice it is.

const router = Router();

function requireAdmin(res: Response) {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household admin can teach the wall screen a voice." });
    return null;
  }
  return scope;
}

function memberIdOf(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** GET /api/household/wake-voices — the family, kids first, and whose voice is taught (no numbers). */
router.get("/household/wake-voices", async (req, res) => {
  try {
    const scope = requireAdmin(res);
    if (!scope) return;
    const [settings, voices, members] = await Promise.all([
      getWakeSettings(scope.householdId),
      listWakeVoices(scope.householdId),
      db.select({ id: familyMembersTable.id, name: familyMembersTable.name, role: familyMembersTable.role })
        .from(familyMembersTable)
        .where(eq(familyMembersTable.householdId, scope.householdId))
        .orderBy(sql`CASE ${familyMembersTable.role} WHEN 'child' THEN 0 WHEN 'parent' THEN 1 ELSE 2 END`, ...KIDS_BY_AGE),
    ]);
    const byMember = new Map(voices.map(voice => [voice.memberId, voice]));
    res.setHeader("Cache-Control", "no-store");
    res.json({
      wakeName: settings.wakeName,
      people: members.filter(member => member.role !== "pet").map(member => {
        const voice = byMember.get(member.id);
        return {
          memberId: member.id,
          name: member.name,
          role: member.role,
          takes: voice?.takes ?? 0,
          recordedFor: voice?.wakeName ?? null,
          updatedAt: voice?.updatedAt ?? null,
        };
      }),
      limits: { people: WAKE_VOICE_LIMITS.people, minTakes: WAKE_VOICE_LIMITS.minTakes, maxTakes: WAKE_VOICE_LIMITS.maxTakes },
    });
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Failed to list taught wake voices");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/wake-voices/:memberId {templates} — replaces that person's recordings. */
router.put("/household/wake-voices/:memberId", async (req, res) => {
  try {
    const scope = requireAdmin(res);
    if (!scope) return;
    const memberId = memberIdOf(req.params.memberId);
    const templates = cleanTemplates(req.body?.templates);
    if (!memberId || !templates) {
      res.status(400).json({ error: `Record ${WAKE_VOICE_LIMITS.minTakes} to ${WAKE_VOICE_LIMITS.maxTakes} clear takes, then save.` });
      return;
    }
    const settings = await getWakeSettings(scope.householdId);
    if (!settings.wakeName) {
      res.status(409).json({ error: "Set a wake name first: the recordings are of someone saying it." });
      return;
    }
    if (!takeVoiceSave(scope.householdId)) {
      res.status(429).json({ error: "That's a lot of recordings for one hour. Try again a bit later." });
      return;
    }
    const outcome = await saveWakeVoice(scope.householdId, memberId, settings.wakeName, templates);
    if (outcome === "not_member") {
      res.status(404).json({ error: "That person isn't in this family." });
      return;
    }
    if (outcome === "too_many_people") {
      res.status(409).json({ error: `Up to ${WAKE_VOICE_LIMITS.people} people can have a taught voice. Delete one first.` });
      return;
    }
    req.log.info({ takes: templates.length }, "Taught the wall screen a voice");
    res.json({ ok: true, takes: templates.length, recordedFor: settings.wakeName });
  } catch (err) {
    if (err instanceof WakeVoicesNeedMigration) {
      res.status(503).json({ error: "Teaching voices needs a database update (migration 0105) first." });
      return;
    }
    req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Failed to save a taught wake voice");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** DELETE /api/household/wake-voices/:memberId — removes everything kept for that voice. */
router.delete("/household/wake-voices/:memberId", async (req, res) => {
  try {
    const scope = requireAdmin(res);
    if (!scope) return;
    const memberId = memberIdOf(req.params.memberId);
    if (!memberId) {
      res.status(400).json({ error: "Which person?" });
      return;
    }
    const deleted = await deleteWakeVoice(scope.householdId, memberId);
    res.json({ ok: true, deleted });
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Failed to delete a taught wake voice");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

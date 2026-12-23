import { Router } from "express";
import { db } from "@workspace/db";
import { requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import { KidJobsNeedMigration, kidJobsFor, removeKidJob, setKidJob } from "../lib/maintenanceKidJobs";
import { parseKidJobMember, parseKidJobStars } from "../lib/maintenanceWallRules";

// Kids' maintenance jobs (Maintenance → a task → "Kids can do this";
// lib/maintenanceKidJobs.ts, migration 0147). Parents only: an approved adult
// linked to a parent record, or Harper's key acting as the owner. Only a
// parent says what a job is worth and whose it is, like a chore's stars
// (lib/choreEditRules.ts). Approving a job a kid did is the chores'
// approve route (POST /chores/:id/approve).
//
// Never under /api/kiosk, and never from voice.

const router = Router();

const NOT_READY = { error: "Kids' home jobs need a database update first (migration 0147).", code: "not_ready" };

function taskIdFrom(raw: unknown): number | null {
  const n = typeof raw === "string" && /^\d{1,10}$/.test(raw) ? Number(raw) : NaN;
  return Number.isInteger(n) && n > 0 && n <= 2_147_483_647 ? n : null;
}

router.get("/maintenance-kid-jobs", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const jobs = await kidJobsFor(db, scope.householdId);
    res.set("Cache-Control", "no-store");
    res.json({
      jobs: [...jobs.values()].map(job => ({
        taskId: String(job.taskId),
        points: job.points,
        memberId: job.memberId === null ? null : String(job.memberId),
        // A kid did it and it's waiting for a parent (Kids → Chores).
        waiting: job.choreStatus === "pending",
        waitingMemberId: job.choreStatus === "pending" && job.choreAssigneeId !== null ? String(job.choreAssigneeId) : null,
      })),
    });
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name }, "Failed to read kids' home jobs");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.put("/maintenance-kid-jobs/:taskId", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const taskId = taskIdFrom(req.params.taskId);
    if (!taskId) {
      res.status(400).json({ error: "Invalid task id" });
      return;
    }
    const points = parseKidJobStars(req.body?.points);
    if (points === null) {
      res.status(400).json({ error: "Stars should be a whole number from 0 to 1000." });
      return;
    }
    const memberId = parseKidJobMember(req.body?.memberId);
    if (memberId === "bad") {
      res.status(400).json({ error: "Invalid kid" });
      return;
    }
    const result = await setKidJob(db, {
      householdId: scope.householdId,
      taskId,
      points,
      memberId,
      by: scope.clerkId,
    });
    if (result === "missing") {
      res.status(404).json({ error: "Not found" });
      return;
    }
    if (result === "notKid") {
      res.status(400).json({ error: "Pick one of your kids, or any kid." });
      return;
    }
    if (result === "finished") {
      res.status(409).json({ error: "That task is already done for good." });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof KidJobsNeedMigration) {
      res.status(503).json(NOT_READY);
      return;
    }
    req.log.error({ errName: (err as Error)?.name }, "Failed to save a kids' home job");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/maintenance-kid-jobs/:taskId", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const taskId = taskIdFrom(req.params.taskId);
    if (!taskId) {
      res.status(400).json({ error: "Invalid task id" });
      return;
    }
    const result = await removeKidJob(db, { householdId: scope.householdId, taskId });
    if (result === "missing") {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof KidJobsNeedMigration) {
      res.status(503).json(NOT_READY);
      return;
    }
    req.log.error({ errName: (err as Error)?.name }, "Failed to remove a kids' home job");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

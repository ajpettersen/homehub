import { Router } from "express";
import { db } from "@workspace/db";
import {
  aiMemoriesTable,
  choresTable,
  familyMembersTable,
  maintenanceTasksTable,
  mealRatingsTable,
  todoItemsTable,
  todoListsTable,
  userProfilesTable,
  workoutParticipantsTable,
  workoutsTable,
} from "@workspace/db";
import { and, eq, gte } from "drizzle-orm";
import { duplicateWindowStart, lockCreate, sameText } from "../lib/recentDuplicate";
import { getPropertyAuthorizationScope, type PropertyAuthorizationScope } from "../lib/propertyAuthorization";
import { getEffectiveClerkId } from "../lib/effectiveClerkId";
import { requireApprovedLinkedAdult as requireApprovedLinkedAdultScope } from "../middlewares/requireApprovedHousehold";

/** A person's colour (HomeHub's palette is in the web app's lib/personColors.ts): #RRGGBB only. */
function isHexColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);
}

const router = Router();

const VALID_ROLES = ["parent", "child", "pet"] as const;

async function requireHouseholdScope(
  req: any,
  res: any,
  familyAdminOnly = false,
): Promise<PropertyAuthorizationScope | null> {
  const clerkId = getEffectiveClerkId(req);
  if (!clerkId) {
    res.status(401).json({ error: "Unauthorized" });
    return null;
  }
  const scope = await getPropertyAuthorizationScope(clerkId);
  if (!scope || (familyAdminOnly && (scope.role !== "family" || !scope.isAdmin))) {
    res.status(403).json({ error: familyAdminOnly ? "Family administrator access required" : "Household access required" });
    return null;
  }
  return scope;
}

async function requireApprovedLinkedAdult(
  req: any,
  res: any,
): Promise<PropertyAuthorizationScope | null> {
  const scope = await requireHouseholdScope(req, res);
  if (!scope) return null;
  res.locals.homeHubScope = scope;
  return requireApprovedLinkedAdultScope(res);
}

/** An optional birthday: "YYYY-MM-DD" (a real date, not in the future) or null. */
function parseBirthDate(value: unknown): { ok: true; value: string | null } | { ok: false } {
  if (value === null || value === "") return { ok: true, value: null };
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return { ok: false };
  const date = new Date(`${value}T12:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) return { ok: false };
  if (value < "1900-01-01" || date.getTime() > Date.now() + 24 * 60 * 60 * 1000) return { ok: false };
  return { ok: true, value };
}

function memberToJson(m: any, linkedAccount: { clerkId: string } | null = null) {
  return {
    id: String(m.id),
    name: m.name,
    role: m.role,
    color: m.color,
    photoUrl: m.photoUrl ?? null,
    birthDate: m.birthDate ?? null,
    hasLinkedAccount: linkedAccount !== null,
  };
}

router.get("/family-members", async (req, res) => {
  try {
    const scope = await requireHouseholdScope(req, res);
    if (!scope) return;
    const members = await db
      .select({ member: familyMembersTable, linkedAccount: { clerkId: userProfilesTable.clerkId } })
      .from(familyMembersTable)
      .leftJoin(userProfilesTable, and(
        eq(userProfilesTable.linkedFamilyMemberId, familyMembersTable.id),
        eq(userProfilesTable.householdId, scope.householdId),
        eq(userProfilesTable.role, "family"),
      ))
      .where(eq(familyMembersTable.householdId, scope.householdId))
      .orderBy(familyMembersTable.id);
    res.json(members.map(({ member, linkedAccount }) => memberToJson(member, linkedAccount)));
  } catch (err) {
    req.log.error({ err }, "Failed to get family members");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/family-members", async (req, res) => {
  try {
    const scope = await requireApprovedLinkedAdult(req, res);
    if (!scope) return;
    const { name, role, color, photoUrl, birthDate } = req.body ?? {};
    if (!name || typeof name !== "string" || !name.trim()) {
      res.status(400).json({ error: "name is required" });
      return;
    }
    const birthday = birthDate === undefined ? { ok: true as const, value: null } : parseBirthDate(birthDate);
    if (!birthday.ok) {
      res.status(400).json({ error: "birthDate must be a past date (YYYY-MM-DD)" });
      return;
    }
    if (!["child", "pet"].includes(role)) {
      res.status(400).json({ error: "Standalone adults cannot be created; role must be child or pet" });
      return;
    }
    if (!isHexColor(color)) {
      res.status(400).json({ error: "color must be a colour like #2D6A4F" });
      return;
    }

    const values = {
      householdId: scope.householdId,
      name: name.trim(),
      role,
      color,
      avatarInitials: name.trim().charAt(0).toUpperCase(),
      photoUrl: photoUrl ?? null,
      birthDate: birthday.value,
    };
    const { member, repeat } = await db.transaction(async (tx) => {
      await lockCreate(tx, "family-members", scope.householdId, values.name);
      const recent = await tx.select().from(familyMembersTable).where(and(
        eq(familyMembersTable.householdId, scope.householdId),
        eq(familyMembersTable.name, values.name),
        gte(familyMembersTable.createdAt, duplicateWindowStart()),
      ));
      const same = recent.find(row =>
        row.role === role && row.color === color && sameText(row.photoUrl, values.photoUrl)
        && sameText(row.birthDate, values.birthDate));
      if (same) return { member: same, repeat: true };
      const [created] = await tx.insert(familyMembersTable).values(values).returning();
      return { member: created, repeat: false };
    });

    // The same add sent twice (a double-click) gets the first one's row back.
    res.status(repeat ? 200 : 201).json(memberToJson(member));
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name, code: (err as { code?: string })?.code }, "Failed to create family member");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.put("/family-members/:id", async (req, res) => {
  try {
    const scope = await requireApprovedLinkedAdult(req, res);
    if (!scope) return;
    const id = parseInt(req.params.id);
    if (isNaN(id)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }

    const { name, role, color, photoUrl, birthDate } = req.body ?? {};
    if (role !== undefined && !VALID_ROLES.includes(role)) {
      res.status(400).json({ error: "role must be parent | child | pet" });
      return;
    }

    const updates: Record<string, unknown> = {};
    if (name !== undefined) {
      if (typeof name !== "string" || !name.trim()) {
        res.status(400).json({ error: "name must not be empty" });
        return;
      }
      updates.name = name.trim();
      updates.avatarInitials = name.trim().charAt(0).toUpperCase();
    }
    if (role !== undefined) updates.role = role;
    if (color !== undefined) {
      if (!isHexColor(color)) {
        res.status(400).json({ error: "color must be a colour like #2D6A4F" });
        return;
      }
      updates.color = color;
    }
    if (photoUrl !== undefined) updates.photoUrl = photoUrl ?? null;
    if (birthDate !== undefined) {
      const birthday = parseBirthDate(birthDate);
      if (!birthday.ok) {
        res.status(400).json({ error: "birthDate must be a past date (YYYY-MM-DD)" });
        return;
      }
      updates.birthDate = birthday.value;
    }

    const result = await db.transaction(async (tx) => {
      const [current] = await tx.select().from(familyMembersTable).where(and(
        eq(familyMembersTable.id, id),
        eq(familyMembersTable.householdId, scope.householdId),
      )).for("update").limit(1);
      if (!current) return null;

      const links = await tx.select({
        clerkId: userProfilesTable.clerkId,
        householdId: userProfilesTable.householdId,
        role: userProfilesTable.role,
      })
        .from(userProfilesTable)
        .where(eq(userProfilesTable.linkedFamilyMemberId, id))
        .for("update");
      const linked = links.find(link =>
        link.householdId === scope.householdId && link.role === "family",
      ) ?? null;

      if (role !== undefined && role !== "parent" && links.length > 0) {
        throw Object.assign(new Error("A linked adult cannot be changed to a child or pet"), { status: 409 });
      }
      // Only parents take part in workouts (validateAdultIds in
      // routes/workouts.ts), so a parent in one, login or not, stays a parent
      // until they're taken off it. The same two tables the delete checks.
      if (role !== undefined && role !== "parent" && current.role === "parent") {
        const takesPart = (await tx.select({ memberId: workoutParticipantsTable.memberId }).from(workoutParticipantsTable)
            .where(eq(workoutParticipantsTable.memberId, id)).limit(1)).length > 0
          || (await tx.select({ id: workoutsTable.id }).from(workoutsTable)
            .where(eq(workoutsTable.memberId, id)).limit(1)).length > 0;
        if (takesPart) {
          throw Object.assign(new Error("Remove them from their workouts first"), { status: 409 });
        }
      }
      if (current.role !== "parent" && role === "parent") {
        throw Object.assign(new Error("Adult profiles must be created through account approval or an invite"), { status: 400 });
      }

      const [updated] = await tx.update(familyMembersTable).set(updates).where(and(
        eq(familyMembersTable.id, id),
        eq(familyMembersTable.householdId, scope.householdId),
      )).returning();
      return { member: updated, linkedAccount: linked };
    });

    if (!result) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.json(memberToJson(result.member, result.linkedAccount));
  } catch (err) {
    if (typeof (err as any)?.status === "number") {
      res.status((err as any).status).json({ error: (err as Error).message });
      return;
    }
    req.log.error({ err }, "Failed to update family member");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/family-members/:id", async (req, res) => {
  try {
    const scope = await requireApprovedLinkedAdult(req, res);
    if (!scope) return;
    const id = parseInt(req.params.id);
    if (isNaN(id)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    const deleted = await db.transaction(async (tx) => {
      const [member] = await tx.select({ id: familyMembersTable.id }).from(familyMembersTable)
        .where(and(eq(familyMembersTable.id, id), eq(familyMembersTable.householdId, scope.householdId)))
        .for("update").limit(1);
      if (!member) return "missing";
      const [linked] = await tx.select({ id: userProfilesTable.id }).from(userProfilesTable)
        .where(eq(userProfilesTable.linkedFamilyMemberId, id)).limit(1);
      if (linked) return "linked";
      const references = await Promise.all([
        tx.select({ id: choresTable.id }).from(choresTable).where(eq(choresTable.assigneeId, id)).limit(1),
        tx.select({ id: todoListsTable.id }).from(todoListsTable).where(eq(todoListsTable.assigneeId, id)).limit(1),
        tx.select({ id: todoItemsTable.id }).from(todoItemsTable).where(eq(todoItemsTable.assigneeId, id)).limit(1),
        tx.select({ id: maintenanceTasksTable.id }).from(maintenanceTasksTable).where(eq(maintenanceTasksTable.assigneeId, id)).limit(1),
        tx.select({ id: workoutsTable.id }).from(workoutsTable).where(eq(workoutsTable.memberId, id)).limit(1),
        tx.select({ memberId: workoutParticipantsTable.memberId }).from(workoutParticipantsTable).where(eq(workoutParticipantsTable.memberId, id)).limit(1),
        tx.select({ id: mealRatingsTable.id }).from(mealRatingsTable).where(eq(mealRatingsTable.memberId, id)).limit(1),
        tx.select({ id: aiMemoriesTable.id }).from(aiMemoriesTable).where(eq(aiMemoriesTable.subjectFamilyMemberId, id)).limit(1),
      ]);
      if (references.some(rows => rows.length > 0)) return "referenced";
      await tx.delete(familyMembersTable).where(eq(familyMembersTable.id, id));
      return "deleted";
    });
    if (deleted === "linked") {
      res.status(409).json({ error: "A linked adult cannot be deleted while its approved account is active" });
      return;
    }
    if (deleted === "referenced") {
      res.status(409).json({ error: "This family member has household history. Merge or reassign it before deleting." });
      return;
    }
    if (deleted === "missing") {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.status(204).send();
  } catch (err) {
    req.log.error({ err }, "Failed to delete family member");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

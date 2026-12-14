import { Router } from "express";
import { db } from "@workspace/db";
import { todoListsTable, todoItemsTable, familyMembersTable, propertiesTable } from "@workspace/db";
import { eq, and, desc, sql } from "drizzle-orm";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import type { PropertyAuthorizationScope } from "../lib/propertyAuthorization";
import { parseBulkTodoInput } from "../lib/todoBulkValidation";
import {
  ProjectsNeedMigration,
  STEPS_PER_ITEM_MAX,
  addStep,
  cleanNotes,
  cleanStep,
  deleteStep,
  ensureHouseProjectsList,
  houseProjectsListId,
  isHouseholdAdult,
  loadProject,
  moveStep,
  projectCounts,
  saveNotes,
  updateStep,
  resolveAccessibleItem,
  resolveAccessibleStep,
  hiddenFromScope,
  type Executor,
  type StepRow,
} from "../lib/houseProjects";

/**
 * The to-do routes. `exec` is the database (a transaction in tests). Cleaner
 * accounts never reach the House projects list: not in the lists, not by id,
 * and not its items, steps or notes (lib/houseProjects.ts hiddenFromScope).
 */
export function createTodosRouter(exec: Executor = db) {
  const router = Router();

  /**
   * Confirms a family member id belongs to the scope's household.
   * Returns true when accessible, false otherwise.
   */
  async function assigneeInHousehold(
    assigneeId: number,
    scope: PropertyAuthorizationScope,
    listId?: number,
  ): Promise<boolean> {
    // A House project's owner is one of the household's adults.
    if (listId !== undefined && (await houseProjectsListId(scope.householdId, exec)) === listId) {
      return isHouseholdAdult(assigneeId, scope.householdId, exec);
    }
    const [member] = await exec
      .select({ id: familyMembersTable.id })
      .from(familyMembersTable)
      .where(and(
        eq(familyMembersTable.id, assigneeId),
        eq(familyMembersTable.householdId, scope.householdId),
      ))
      .limit(1);
    return Boolean(member);
  }

  router.get("/todo-lists", async (req, res) => {
    try {
      const scope = getApprovedHouseholdScope(res);

      // The ready-made House projects list, made the first time. A failure here
      // must not hide the household's other lists.
      // Cleaners never see it (and never cause it to be made). For them a
      // failed lookup fails the request, so the list can't slip through.
      const projectsListId = scope.role === "cleaner"
        ? await houseProjectsListId(scope.householdId, exec)
        : await ensureHouseProjectsList(scope.householdId, exec).catch((err) => {
          req.log.error({ err }, "Failed to set up the House projects list");
          return null;
        });

      const rows = await exec
        .select({
          list: todoListsTable,
          assigneeName: familyMembersTable.name,
          propertyName: propertiesTable.name,
          itemCount: sql<number>`count(${todoItemsTable.id})::int`,
          completedCount: sql<number>`count(case when ${todoItemsTable.completed} = true then 1 end)::int`,
        })
        .from(todoListsTable)
        .leftJoin(familyMembersTable, eq(todoListsTable.assigneeId, familyMembersTable.id))
        .leftJoin(propertiesTable, eq(todoListsTable.propertyId, propertiesTable.id))
        .leftJoin(todoItemsTable, eq(todoItemsTable.listId, todoListsTable.id))
        .where(eq(todoListsTable.householdId, scope.householdId))
        .groupBy(todoListsTable.id, familyMembersTable.name, propertiesTable.name)
        .orderBy(desc(todoListsTable.sortOrder), todoListsTable.id);

      const visible = rows
        .filter((r) => r.list.propertyId === null || scope.propertyIds.includes(r.list.propertyId))
        .filter((r) => !(scope.role === "cleaner" && r.list.id === projectsListId))
        // House projects always leads; the rest keep their order.
        .sort((a, b) => Number(b.list.id === projectsListId) - Number(a.list.id === projectsListId));

      res.json(
        visible.map((r) => ({
          id: String(r.list.id),
          name: r.list.name,
          kind: r.list.id === projectsListId ? "house_projects" : null,
          assigneeId: r.list.assigneeId ? String(r.list.assigneeId) : null,
          assigneeName: r.assigneeName ?? null,
          propertyId: r.list.propertyId ? String(r.list.propertyId) : null,
          propertyName: r.propertyName ?? null,
          itemCount: r.itemCount,
          completedCount: r.completedCount,
          createdAt: r.list.createdAt.toISOString(),
        })),
      );
    } catch (err) {
      req.log.error({ err }, "Failed to get todo lists");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  router.post("/todo-lists", async (req, res) => {
    try {
      const scope = getApprovedHouseholdScope(res);
      const { name, assigneeId, propertyId } = req.body;
      if (!name) {
        res.status(400).json({ error: "name required" });
        return;
      }

      let propertyIdNum: number | null = null;
      if (propertyId !== undefined && propertyId !== null) {
        propertyIdNum = Number(propertyId);
        if (!Number.isInteger(propertyIdNum)) {
          res.status(400).json({ error: "propertyId must be a valid id" });
          return;
        }
        if (!scope.propertyIds.includes(propertyIdNum)) {
          res.status(403).json({ error: "Property not accessible" });
          return;
        }
      }

      let assigneeIdNum: number | null = null;
      if (assigneeId !== undefined && assigneeId !== null) {
        assigneeIdNum = Number(assigneeId);
        if (!Number.isInteger(assigneeIdNum)) {
          res.status(400).json({ error: "assigneeId must be a valid id" });
          return;
        }
        if (!(await assigneeInHousehold(assigneeIdNum, scope))) {
          res.status(403).json({ error: "Assignee not accessible" });
          return;
        }
      }

      const [list] = await exec
        .insert(todoListsTable)
        .values({
          householdId: scope.householdId,
          name,
          assigneeId: assigneeIdNum,
          propertyId: propertyIdNum,
        })
        .returning();

      res.status(201).json({
        id: String(list.id),
        name: list.name,
        assigneeId: list.assigneeId ? String(list.assigneeId) : null,
        assigneeName: null,
        propertyId: list.propertyId ? String(list.propertyId) : null,
        propertyName: null,
        kind: null,
        itemCount: 0,
        completedCount: 0,
        createdAt: list.createdAt.toISOString(),
      });
    } catch (err) {
      req.log.error({ err }, "Failed to create todo list");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  /**
   * Resolves a todo list and confirms it belongs to the scope's household and,
   * when a property is set, that the property is authorized.
   * Returns the list when accessible, otherwise null.
   */
  async function resolveAccessibleList(
    listId: number,
    scope: PropertyAuthorizationScope,
  ): Promise<typeof todoListsTable.$inferSelect | null> {
    const [list] = await exec
      .select()
      .from(todoListsTable)
      .where(eq(todoListsTable.id, listId))
      .limit(1);
    if (!list) return null;
    if (list.householdId !== scope.householdId) return null;
    if (list.propertyId !== null && !scope.propertyIds.includes(list.propertyId)) return null;
    if (await hiddenFromScope(list.id, scope, exec)) return null;
    return list;
  }

  router.post("/todo-lists/:id/move-to-top", async (req, res) => {
    try {
      const scope = getApprovedHouseholdScope(res);
      const listId = Number(req.params.id);
      if (!Number.isInteger(listId)) {
        res.status(400).json({ error: "Invalid list id" });
        return;
      }

      const list = await resolveAccessibleList(listId, scope);
      if (!list) {
        res.status(404).json({ error: "Not found" });
        return;
      }

      // Float this list above every other list in the household. Run inside a
      // transaction holding a per-household advisory lock so concurrent moves
      // allocate distinct sort orders (a bare max+1 read/write can collide).
      await exec.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${"todo_list_order:" + scope.householdId}))`
        );

        const [{ maxOrder }] = await tx
          .select({ maxOrder: sql<number>`coalesce(max(${todoListsTable.sortOrder}), 0)::int` })
          .from(todoListsTable)
          .where(eq(todoListsTable.householdId, scope.householdId));

        await tx
          .update(todoListsTable)
          .set({ sortOrder: maxOrder + 1 })
          .where(eq(todoListsTable.id, listId));
      });

      res.status(204).send();
    } catch (err) {
      req.log.error({ err }, "Failed to move todo list to top");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  // Renames a list, or changes whose it is. The ready-made House projects
  // list keeps its name.
  router.put("/todo-lists/:id", async (req, res) => {
    try {
      const scope = getApprovedHouseholdScope(res);
      const listId = Number(req.params.id);
      if (!Number.isInteger(listId)) {
        res.status(400).json({ error: "Invalid list id" });
        return;
      }
      const { name, assigneeId } = req.body ?? {};
      const cleanName = typeof name === "string" ? name.trim() : undefined;
      if (name !== undefined && (!cleanName || cleanName.length > 200)) {
        res.status(400).json({ error: "name must be 1 to 200 characters" });
        return;
      }

      const list = await resolveAccessibleList(listId, scope);
      if (!list) {
        res.status(404).json({ error: "Not found" });
        return;
      }
      if (cleanName !== undefined && (await houseProjectsListId(scope.householdId, exec)) === listId) {
        res.status(409).json({ error: "The House projects list keeps its name." });
        return;
      }

      let assigneeIdSet: number | null | undefined;
      if (assigneeId !== undefined) {
        if (assigneeId === null) {
          assigneeIdSet = null;
        } else {
          const assigneeIdNum = Number(assigneeId);
          if (!Number.isInteger(assigneeIdNum)) {
            res.status(400).json({ error: "assigneeId must be a valid id" });
            return;
          }
          if (!(await assigneeInHousehold(assigneeIdNum, scope))) {
            res.status(403).json({ error: "Assignee not accessible" });
            return;
          }
          assigneeIdSet = assigneeIdNum;
        }
      }

      const [updated] = await exec
        .update(todoListsTable)
        .set({
          ...(cleanName !== undefined && { name: cleanName }),
          ...(assigneeIdSet !== undefined && { assigneeId: assigneeIdSet }),
        })
        .where(eq(todoListsTable.id, listId))
        .returning();
      res.json({
        id: String(updated.id),
        name: updated.name,
        assigneeId: updated.assigneeId ? String(updated.assigneeId) : null,
        propertyId: updated.propertyId ? String(updated.propertyId) : null,
        createdAt: updated.createdAt.toISOString(),
      });
    } catch (err) {
      req.log.error({ err }, "Failed to update todo list");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  router.delete("/todo-lists/:id", async (req, res) => {
    try {
      const scope = getApprovedHouseholdScope(res);
      const listId = Number(req.params.id);
      if (!Number.isInteger(listId)) {
        res.status(400).json({ error: "Invalid list id" });
        return;
      }

      const list = await resolveAccessibleList(listId, scope);
      if (!list) {
        res.status(404).json({ error: "Not found" });
        return;
      }

      if ((await houseProjectsListId(scope.householdId, exec)) === listId) {
        res.status(409).json({ error: "The House projects list can't be deleted. Delete its projects instead." });
        return;
      }

      await exec.delete(todoListsTable).where(eq(todoListsTable.id, listId));
      res.status(204).send();
    } catch (err) {
      req.log.error({ err }, "Failed to delete todo list");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  router.get("/todo-lists/:id/items", async (req, res) => {
    try {
      const scope = getApprovedHouseholdScope(res);
      const listId = Number(req.params.id);
      if (!Number.isInteger(listId)) {
        res.status(400).json({ error: "Invalid list id" });
        return;
      }

      const list = await resolveAccessibleList(listId, scope);
      if (!list) {
        res.status(404).json({ error: "Not found" });
        return;
      }

      const rows = await exec
        .select({
          item: todoItemsTable,
          assigneeName: familyMembersTable.name,
        })
        .from(todoItemsTable)
        .leftJoin(familyMembersTable, eq(todoItemsTable.assigneeId, familyMembersTable.id))
        .where(eq(todoItemsTable.listId, listId))
        .orderBy(todoItemsTable.createdAt);

      const counts = await projectCounts(rows.map((r) => r.item.id), exec);

      res.json(
        rows.map((r) => ({
          id: String(r.item.id),
          listId: String(r.item.listId),
          content: r.item.content,
          completed: r.item.completed,
          dueDate: r.item.dueDate ?? null,
          assigneeId: r.item.assigneeId ? String(r.item.assigneeId) : null,
          assigneeName: r.assigneeName ?? null,
          stepCount: counts.get(r.item.id)?.total ?? 0,
          stepsDone: counts.get(r.item.id)?.done ?? 0,
          hasNotes: counts.get(r.item.id)?.hasNotes ?? false,
          createdAt: r.item.createdAt.toISOString(),
        })),
      );
    } catch (err) {
      req.log.error({ err }, "Failed to get todo items");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  router.post("/todo-lists/:id/items", async (req, res) => {
    try {
      const scope = getApprovedHouseholdScope(res);
      const listId = Number(req.params.id);
      if (!Number.isInteger(listId)) {
        res.status(400).json({ error: "Invalid list id" });
        return;
      }
      const { content, dueDate, assigneeId } = req.body;
      if (!content) {
        res.status(400).json({ error: "content required" });
        return;
      }

      const list = await resolveAccessibleList(listId, scope);
      if (!list) {
        res.status(404).json({ error: "Not found" });
        return;
      }

      let assigneeIdNum: number | null = null;
      if (assigneeId !== undefined && assigneeId !== null) {
        assigneeIdNum = Number(assigneeId);
        if (!Number.isInteger(assigneeIdNum)) {
          res.status(400).json({ error: "assigneeId must be a valid id" });
          return;
        }
        if (!(await assigneeInHousehold(assigneeIdNum, scope, listId))) {
          res.status(403).json({ error: "Assignee not accessible" });
          return;
        }
      }

      const [item] = await exec
        .insert(todoItemsTable)
        .values({
          listId,
          content,
          dueDate: dueDate ?? null,
          assigneeId: assigneeIdNum,
        })
        .returning();

      res.status(201).json({
        id: String(item.id),
        listId: String(item.listId),
        content: item.content,
        completed: item.completed,
        dueDate: item.dueDate ?? null,
        assigneeId: item.assigneeId ? String(item.assigneeId) : null,
        assigneeName: null,
        createdAt: item.createdAt.toISOString(),
      });
    } catch (err) {
      req.log.error({ err }, "Failed to add todo item");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  router.post("/todo-lists/:id/items/bulk", async (req, res) => {
    try {
      const scope = getApprovedHouseholdScope(res);
      const listId = Number(req.params.id);
      if (!Number.isInteger(listId)) {
        res.status(400).json({ error: "Invalid list id" });
        return;
      }

      const parsed = parseBulkTodoInput(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error });
        return;
      }

      const list = await resolveAccessibleList(listId, scope);
      if (!list) {
        res.status(404).json({ error: "Not found" });
        return;
      }

      const assigneeIds = new Set<number>();
      for (const item of parsed.data.items) {
        if (item.assigneeId !== undefined && item.assigneeId !== null) {
          const assigneeId = Number(item.assigneeId);
          if (!Number.isInteger(assigneeId)) {
            res.status(400).json({ error: "assigneeId must be a valid id" });
            return;
          }
          assigneeIds.add(assigneeId);
        }
      }
      for (const assigneeId of assigneeIds) {
        if (!(await assigneeInHousehold(assigneeId, scope, listId))) {
          res.status(403).json({ error: "Assignee not accessible" });
          return;
        }
      }

      const items = await exec.transaction(async (tx) => tx
        .insert(todoItemsTable)
        .values(parsed.data.items.map((item) => ({
          listId,
          content: item.content,
          dueDate: item.dueDate ?? parsed.data.defaultDueDate,
          // Explicit per-item null clears a list-level assignment; omitted
          // assignments inherit the list's assignee, matching list behavior.
          assigneeId: item.assigneeId === undefined
            ? list.assigneeId
            : item.assigneeId === null ? null : Number(item.assigneeId),
        })))
        .returning());

      res.status(201).json({
        items: items.map((item) => ({
          id: String(item.id),
          listId: String(item.listId),
          content: item.content,
          completed: item.completed,
          dueDate: item.dueDate ?? null,
          assigneeId: item.assigneeId ? String(item.assigneeId) : null,
          assigneeName: null,
          createdAt: item.createdAt.toISOString(),
        })),
      });
    } catch (err) {
      req.log.error({ err }, "Failed to bulk add todo items");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  router.put("/todo-items/:id", async (req, res) => {
    try {
      const scope = getApprovedHouseholdScope(res);
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: "Invalid item id" });
        return;
      }
      const { content, completed, dueDate, assigneeId } = req.body;

      const [existing] = await exec
        .select({ item: todoItemsTable, list: todoListsTable })
        .from(todoItemsTable)
        .innerJoin(todoListsTable, eq(todoItemsTable.listId, todoListsTable.id))
        .where(eq(todoItemsTable.id, id))
        .limit(1);
      if (
        !existing ||
        existing.list.householdId !== scope.householdId ||
        (existing.list.propertyId !== null && !scope.propertyIds.includes(existing.list.propertyId)) ||
        (await hiddenFromScope(existing.list.id, scope, exec))
      ) {
        res.status(404).json({ error: "Not found" });
        return;
      }

      let assigneeIdSet: number | null | undefined;
      if (assigneeId !== undefined) {
        if (assigneeId === null) {
          assigneeIdSet = null;
        } else {
          const assigneeIdNum = Number(assigneeId);
          if (!Number.isInteger(assigneeIdNum)) {
            res.status(400).json({ error: "assigneeId must be a valid id" });
            return;
          }
          if (!(await assigneeInHousehold(assigneeIdNum, scope, existing.list.id))) {
            res.status(403).json({ error: "Assignee not accessible" });
            return;
          }
          assigneeIdSet = assigneeIdNum;
        }
      }

      await exec
        .update(todoItemsTable)
        .set({
          ...(content !== undefined && { content }),
          ...(completed !== undefined && { completed }),
          ...(dueDate !== undefined && { dueDate: dueDate ?? null }),
          ...(assigneeIdSet !== undefined && { assigneeId: assigneeIdSet }),
        })
        .where(eq(todoItemsTable.id, id));

      const rows = await exec
        .select({ item: todoItemsTable, assigneeName: familyMembersTable.name })
        .from(todoItemsTable)
        .leftJoin(familyMembersTable, eq(todoItemsTable.assigneeId, familyMembersTable.id))
        .where(eq(todoItemsTable.id, id));

      if (!rows.length) {
        res.status(404).json({ error: "Not found" });
        return;
      }
      const r = rows[0];

      res.json({
        id: String(r.item.id),
        listId: String(r.item.listId),
        content: r.item.content,
        completed: r.item.completed,
        dueDate: r.item.dueDate ?? null,
        assigneeId: r.item.assigneeId ? String(r.item.assigneeId) : null,
        assigneeName: r.assigneeName ?? null,
        createdAt: r.item.createdAt.toISOString(),
      });
    } catch (err) {
      req.log.error({ err }, "Failed to update todo item");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  router.delete("/todo-items/:id", async (req, res) => {
    try {
      const scope = getApprovedHouseholdScope(res);
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: "Invalid item id" });
        return;
      }

      const [existing] = await exec
        .select({ item: todoItemsTable, list: todoListsTable })
        .from(todoItemsTable)
        .innerJoin(todoListsTable, eq(todoItemsTable.listId, todoListsTable.id))
        .where(eq(todoItemsTable.id, id))
        .limit(1);
      if (
        !existing ||
        existing.list.householdId !== scope.householdId ||
        (existing.list.propertyId !== null && !scope.propertyIds.includes(existing.list.propertyId)) ||
        (await hiddenFromScope(existing.list.id, scope, exec))
      ) {
        res.status(404).json({ error: "Not found" });
        return;
      }

      await exec.delete(todoItemsTable).where(eq(todoItemsTable.id, id));
      res.status(204).send();
    } catch (err) {
      req.log.error({ err }, "Failed to delete todo item");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  // ---------------------------------------------------------------------------
  // Projects: steps and notes on a to-do item (lib/houseProjects.ts, migration
  // 0102). The same access rule as the item itself: its list is in the
  // household and, when it has a property, that property is the person's.

  const NEEDS_MIGRATION = { error: "Projects aren't set up on this server yet. Try again after the next update." };

  function stepJson(step: StepRow) {
    return { id: String(step.id), itemId: String(step.itemId), content: step.content, completed: step.completed };
  }

  async function projectJson(itemId: number) {
    const project = await loadProject(itemId, exec);
    return {
      itemId: String(itemId),
      available: project.available,
      notes: project.notes,
      steps: project.steps.map(stepJson),
    };
  }

  function parseId(value: unknown): number | null {
    const id = Number(value);
    return Number.isInteger(id) && id > 0 ? id : null;
  }

  router.get("/todo-items/:id/project", async (req, res) => {
    try {
      const scope = getApprovedHouseholdScope(res);
      const id = parseId(req.params.id);
      if (id === null) { res.status(400).json({ error: "Invalid item id" }); return; }
      if (!(await resolveAccessibleItem(id, scope, exec))) { res.status(404).json({ error: "Not found" }); return; }
      res.json(await projectJson(id));
    } catch (err) {
      req.log.error({ err }, "Failed to get todo project");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  router.put("/todo-items/:id/notes", async (req, res) => {
    try {
      const scope = getApprovedHouseholdScope(res);
      const id = parseId(req.params.id);
      if (id === null) { res.status(400).json({ error: "Invalid item id" }); return; }
      const notes = cleanNotes(req.body?.notes);
      if (notes === undefined) { res.status(400).json({ error: "Notes must be text, up to 4,000 characters." }); return; }
      if (!(await resolveAccessibleItem(id, scope, exec))) { res.status(404).json({ error: "Not found" }); return; }
      await saveNotes(id, notes, exec);
      res.json(await projectJson(id));
    } catch (err) {
      if (err instanceof ProjectsNeedMigration) { res.status(503).json(NEEDS_MIGRATION); return; }
      req.log.error({ err }, "Failed to save todo notes");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  router.post("/todo-items/:id/steps", async (req, res) => {
    try {
      const scope = getApprovedHouseholdScope(res);
      const id = parseId(req.params.id);
      if (id === null) { res.status(400).json({ error: "Invalid item id" }); return; }
      const content = cleanStep(req.body?.content);
      if (content === null) { res.status(400).json({ error: "A step needs a name, up to 200 characters." }); return; }
      if (!(await resolveAccessibleItem(id, scope, exec))) { res.status(404).json({ error: "Not found" }); return; }
      const step = await addStep(id, content, exec);
      if (step === "too_many") { res.status(400).json({ error: `A project can have up to ${STEPS_PER_ITEM_MAX} steps.` }); return; }
      res.status(201).json(stepJson(step));
    } catch (err) {
      if (err instanceof ProjectsNeedMigration) { res.status(503).json(NEEDS_MIGRATION); return; }
      req.log.error({ err }, "Failed to add todo step");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  router.put("/todo-steps/:id", async (req, res) => {
    try {
      const scope = getApprovedHouseholdScope(res);
      const id = parseId(req.params.id);
      if (id === null) { res.status(400).json({ error: "Invalid step id" }); return; }
      const { content, completed, move } = req.body ?? {};
      const changes: { content?: string; completed?: boolean } = {};
      if (content !== undefined) {
        const cleaned = cleanStep(content);
        if (cleaned === null) { res.status(400).json({ error: "A step needs a name, up to 200 characters." }); return; }
        changes.content = cleaned;
      }
      if (completed !== undefined) {
        if (typeof completed !== "boolean") { res.status(400).json({ error: "completed must be true or false" }); return; }
        changes.completed = completed;
      }
      if (move !== undefined && move !== "up" && move !== "down") { res.status(400).json({ error: "move must be up or down" }); return; }
      if (!(await resolveAccessibleStep(id, scope, exec))) { res.status(404).json({ error: "Not found" }); return; }
      if (move) await moveStep(id, move, exec);
      const step = Object.keys(changes).length ? await updateStep(id, changes, exec) : await resolveAccessibleStep(id, scope, exec);
      if (!step) { res.status(404).json({ error: "Not found" }); return; }
      res.json(stepJson(step));
    } catch (err) {
      if (err instanceof ProjectsNeedMigration) { res.status(503).json(NEEDS_MIGRATION); return; }
      req.log.error({ err }, "Failed to update todo step");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  router.delete("/todo-steps/:id", async (req, res) => {
    try {
      const scope = getApprovedHouseholdScope(res);
      const id = parseId(req.params.id);
      if (id === null) { res.status(400).json({ error: "Invalid step id" }); return; }
      if (!(await resolveAccessibleStep(id, scope, exec))) { res.status(404).json({ error: "Not found" }); return; }
      await deleteStep(id, exec);
      res.status(204).send();
    } catch (err) {
      if (err instanceof ProjectsNeedMigration) { res.status(503).json(NEEDS_MIGRATION); return; }
      req.log.error({ err }, "Failed to delete todo step");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  return router;
}

export default createTodosRouter();

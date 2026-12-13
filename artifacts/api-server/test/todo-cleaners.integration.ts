// Cleaner accounts never reach the House projects list (routes/todos.ts,
// lib/houseProjects.ts hiddenFromScope): every to-do route, called over HTTP
// as a cleaner and as an adult. Real Postgres: a throwaway schema inside a
// transaction that is rolled back, with the router built on that transaction
// (createTodosRouter(tx)), so the database the test points at is untouched.
// Requests run one at a time, since they share the transaction's connection.
// Run: pnpm --filter @workspace/api-server run test:todo-cleaners
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import path from "node:path";
import express from "express";
import { sql } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import { createTodosRouter } from "../src/routes/todos";

class Rollback extends Error {}
const schemaName = `todo_cleaners_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0102_house_projects.sql"), "utf8");

type Who = "adult" | "cleaner" | "kid";
const SCOPES: Record<Who, Record<string, unknown>> = {
  adult: { clerkId: "user_adult", householdId: 1, propertyIds: [1], role: "family", isAdmin: true, linkedFamilyMemberId: 1 },
  kid: { clerkId: "user_kid", householdId: 1, propertyIds: [1], role: "family", isAdmin: false, linkedFamilyMemberId: 2 },
  cleaner: { clerkId: "user_cleaner", householdId: 1, propertyIds: [1], role: "cleaner", isAdmin: false, linkedFamilyMemberId: null },
};

try {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`CREATE SCHEMA "${schemaName}"; SET LOCAL search_path TO "${schemaName}";`));
    await tx.execute(sql.raw(`
      CREATE TABLE households (id serial PRIMARY KEY);
      CREATE TABLE properties (id serial PRIMARY KEY, household_id integer NOT NULL REFERENCES households(id), name text NOT NULL);
      CREATE TABLE family_members (id serial PRIMARY KEY, household_id integer NOT NULL REFERENCES households(id), name text NOT NULL, role text NOT NULL DEFAULT 'child');
      CREATE TABLE todo_lists (
        id serial PRIMARY KEY,
        household_id integer NOT NULL REFERENCES households(id) ON DELETE CASCADE,
        name text NOT NULL,
        assignee_id integer REFERENCES family_members(id) ON DELETE SET NULL,
        property_id integer REFERENCES properties(id) ON DELETE SET NULL,
        sort_order integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE todo_items (
        id serial PRIMARY KEY,
        list_id integer NOT NULL REFERENCES todo_lists(id) ON DELETE CASCADE,
        content text NOT NULL,
        completed boolean NOT NULL DEFAULT false,
        due_date date,
        assignee_id integer REFERENCES family_members(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO households (id) VALUES (1);
      INSERT INTO properties (id, household_id, name) VALUES (1, 1, 'Home');
      INSERT INTO family_members (id, household_id, name, role) VALUES (1, 1, 'Mom', 'parent'), (2, 1, 'Sam', 'child');
      INSERT INTO todo_lists (id, household_id, name) VALUES (10, 1, 'Cleaning supplies');
      SELECT setval('todo_lists_id_seq', 100);
      INSERT INTO todo_items (id, list_id, content) VALUES (1, 10, 'Buy sponges');
      SELECT setval('todo_items_id_seq', 100);
    `));
    await tx.execute(sql.raw(migration));

    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      (req as unknown as { log: unknown }).log = { error: () => undefined, warn: () => undefined, info: () => undefined };
      res.locals.homeHubScope = SCOPES[(req.header("x-who") as Who) ?? "adult"];
      next();
    });
    app.use("/api", createTodosRouter(tx));
    const server = app.listen(0);
    await new Promise(resolve => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

    const call = async (who: Who, method: string, url: string, body?: unknown) => {
      const response = await fetch(`${base}${url}`, {
        method,
        headers: { "x-who": who, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : null };
    };

    try {
      // A cleaner first: no House projects list is made for them, or shown.
      let lists = await call("cleaner", "GET", "/todo-lists");
      assert.equal(lists.status, 200);
      assert.deepEqual(lists.body.map((list: { name: string }) => list.name), ["Cleaning supplies"]);
      const [{ count: madeByCleaner }] = (await tx.execute(sql.raw("SELECT count(*)::int AS count FROM todo_project_lists"))).rows as Array<{ count: number }>;
      assert.equal(madeByCleaner, 0, "a cleaner's visit doesn't make the list");

      // An adult's visit makes it, with a project, steps and notes.
      lists = await call("adult", "GET", "/todo-lists");
      const houseList = lists.body.find((list: { kind: string | null }) => list.kind === "house_projects");
      assert.ok(houseList, "the adult sees House projects");
      const projectsId = houseList.id as string;
      const project = await call("adult", "POST", `/todo-lists/${projectsId}/items`, { content: "Fix the gate", assigneeId: "1" });
      assert.equal(project.status, 201);
      const itemId = project.body.id as string;
      const step = await call("adult", "POST", `/todo-items/${itemId}/steps`, { content: "Buy hinges" });
      assert.equal(step.status, 201);
      const stepId = step.body.id as string;
      await call("adult", "POST", `/todo-items/${itemId}/steps`, { content: "Paint" });
      assert.equal((await call("adult", "PUT", `/todo-items/${itemId}/notes`, { notes: "Lockbox 4321" })).status, 200);

      // The cleaner, on every route.
      const hidden: Array<[string, string, unknown?]> = [
        ["GET", `/todo-lists/${projectsId}/items`],
        ["POST", `/todo-lists/${projectsId}/items`, { content: "Sneaky" }],
        ["POST", `/todo-lists/${projectsId}/items/bulk`, { defaultDueDate: "2026-12-20", items: [{ content: "Sneaky" }] }],
        ["POST", `/todo-lists/${projectsId}/move-to-top`],
        ["DELETE", `/todo-lists/${projectsId}`],
        ["PUT", `/todo-items/${itemId}`, { completed: true }],
        ["DELETE", `/todo-items/${itemId}`],
        ["GET", `/todo-items/${itemId}/project`],
        ["PUT", `/todo-items/${itemId}/notes`, { notes: "changed" }],
        ["POST", `/todo-items/${itemId}/steps`, { content: "Sneaky" }],
        ["PUT", `/todo-steps/${stepId}`, { completed: true }],
        ["PUT", `/todo-steps/${stepId}`, { move: "down" }],
        ["DELETE", `/todo-steps/${stepId}`],
      ];
      for (const [method, url, body] of hidden) {
        const result = await call("cleaner", method, url, body);
        assert.ok(result.status === 404 || result.status === 403, `cleaner ${method} ${url} got ${result.status}`);
        assert.ok(!JSON.stringify(result.body).includes("Lockbox"), `cleaner ${method} ${url} saw the notes`);
      }
      lists = await call("cleaner", "GET", "/todo-lists");
      assert.ok(!lists.body.some((list: { id: string }) => list.id === projectsId), "still hidden from the cleaner");

      // Nothing the cleaner tried changed anything.
      let detail = await call("adult", "GET", `/todo-items/${itemId}/project`);
      assert.equal(detail.status, 200);
      assert.equal(detail.body.notes, "Lockbox 4321");
      assert.deepEqual(detail.body.steps.map((s: { content: string; completed: boolean }) => [s.content, s.completed]), [["Buy hinges", false], ["Paint", false]]);
      let items = await call("adult", "GET", `/todo-lists/${projectsId}/items`);
      assert.deepEqual(items.body.map((item: { content: string; completed: boolean }) => [item.content, item.completed]), [["Fix the gate", false]]);

      // The cleaner keeps their other household-wide lists, steps and notes included.
      items = await call("cleaner", "GET", "/todo-lists/10/items");
      assert.equal(items.status, 200);
      assert.deepEqual(items.body.map((item: { content: string }) => item.content), ["Buy sponges"]);
      assert.equal((await call("cleaner", "POST", "/todo-lists/10/items", { content: "Buy gloves" })).status, 201);
      assert.equal((await call("cleaner", "PUT", "/todo-items/1", { completed: true })).status, 200);
      const cleanerStep = await call("cleaner", "POST", "/todo-items/1/steps", { content: "Check the closet" });
      assert.equal(cleanerStep.status, 201);
      assert.equal((await call("cleaner", "PUT", `/todo-steps/${cleanerStep.body.id}`, { completed: true })).status, 200);
      assert.equal((await call("cleaner", "PUT", "/todo-items/1/notes", { notes: "Under the sink" })).status, 200);
      assert.equal((await call("cleaner", "GET", "/todo-items/1/project")).body.notes, "Under the sink");
      assert.equal((await call("cleaner", "POST", "/todo-lists/10/move-to-top")).status, 204);

      // A kid may still tick off project steps.
      assert.equal((await call("kid", "PUT", `/todo-steps/${stepId}`, { completed: true })).status, 200);
      assert.ok((await call("kid", "GET", "/todo-lists")).body.some((list: { id: string }) => list.id === projectsId));

      // And the adult can still do everything.
      assert.equal((await call("adult", "PUT", `/todo-steps/${stepId}`, { move: "down" })).status, 200);
      detail = await call("adult", "GET", `/todo-items/${itemId}/project`);
      assert.deepEqual(detail.body.steps.map((s: { content: string; completed: boolean }) => [s.content, s.completed]), [["Paint", false], ["Buy hinges", true]]);
      assert.equal((await call("adult", "POST", `/todo-lists/${projectsId}/items/bulk`, { defaultDueDate: "2026-12-20", items: [{ content: "Clean gutters" }] })).status, 201);
      assert.equal((await call("adult", "POST", `/todo-lists/${projectsId}/move-to-top`)).status, 204);
      assert.equal((await call("adult", "DELETE", `/todo-steps/${stepId}`)).status, 204);
      assert.equal((await call("adult", "PUT", `/todo-items/${itemId}`, { completed: true })).status, 200);
      assert.equal((await call("adult", "DELETE", `/todo-items/${itemId}`)).status, 204);
      assert.equal((await call("adult", "DELETE", `/todo-lists/${projectsId}`)).status, 409, "the list itself still can't be deleted");
    } finally {
      await new Promise(resolve => server.close(resolve));
    }

    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) {
    await pool.end();
    throw err;
  }
}
await pool.end();
console.log("todo cleaner access tests passed");

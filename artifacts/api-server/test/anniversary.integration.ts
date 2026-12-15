// The anniversary routes (routes/anniversary.ts) over HTTP on the dev
// database: family reads, only a parent writes, both partners must be the
// household's parents, clearing works. Needs migration 0122.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import { inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import { familyMembersTable, householdsTable } from "@workspace/db/schema";
import anniversaryRouter from "../src/routes/anniversary";
import type { PropertyAuthorizationScope } from "../src/lib/propertyAuthorization";

const suffix = crypto.randomUUID().slice(0, 8);
const householdIds: number[] = [];
try {
  const [home, other] = await db.insert(householdsTable).values([{ name: `Anniversary ${suffix}` }, { name: `Other ${suffix}` }]).returning();
  householdIds.push(home.id, other.id);
  const [aj, emily, kid, stranger] = await db.insert(familyMembersTable).values([
    { householdId: home.id, name: "AJ", role: "parent", color: "#2563EB", avatarInitials: "A" },
    { householdId: home.id, name: "Emily", role: "parent", color: "#DB2777", avatarInitials: "E" },
    { householdId: home.id, name: "Kit", role: "child", color: "#059669", avatarInitials: "K" },
    { householdId: other.id, name: "Sam", role: "parent", color: "#059669", avatarInitials: "S" },
  ]).returning();
  const base = { householdId: home.id, clerkId: `x_${suffix}`, propertyIds: [], isAdmin: false };
  const SCOPES: Record<string, PropertyAuthorizationScope> = {
    parent: { ...base, role: "family", linkedFamilyMemberId: aj.id },
    kid: { ...base, role: "family", linkedFamilyMemberId: null },
    cleaner: { ...base, role: "cleaner", linkedFamilyMemberId: null },
  };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    (req as unknown as { log: unknown }).log = { error: () => undefined, warn: () => undefined, info: () => undefined };
    res.locals.homeHubScope = SCOPES[req.header("x-who") ?? "parent"];
    next();
  });
  app.use(anniversaryRouter);
  const server = app.listen(0);
  await new Promise(resolve => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/household/anniversary`;
  const call = async (who: string, method: string, body?: unknown) => {
    const response = await fetch(url, { method, headers: { "x-who": who, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  try {
    assert.deepEqual((await call("parent", "GET")).body, { date: null, partners: [], canEdit: true });
    assert.equal((await call("cleaner", "GET")).status, 403);
    assert.equal((await call("kid", "PUT", { date: "2010-06-14", partnerIds: [aj.id, emily.id] })).status, 403, "only a parent edits");
    assert.equal((await call("parent", "PUT", { date: "2010-06-14", partnerIds: [aj.id, kid.id] })).status, 400, "a kid isn't a partner");
    assert.equal((await call("parent", "PUT", { date: "2010-06-14", partnerIds: [aj.id, stranger.id] })).status, 400, "another household's parent");
    const saved = await call("parent", "PUT", { date: "2010-06-14", partnerIds: [aj.id, emily.id] });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body, { date: "2010-06-14", partners: [{ id: String(aj.id), name: "AJ" }, { id: String(emily.id), name: "Emily" }], canEdit: true });
    const kidView = await call("kid", "GET");
    assert.equal(kidView.body.date, "2010-06-14");
    assert.equal(kidView.body.canEdit, false);
    // A partner deleted: the date stays, their name goes.
    await db.delete(familyMembersTable).where(inArray(familyMembersTable.id, [emily.id]));
    assert.deepEqual((await call("parent", "GET")).body.partners, [{ id: String(aj.id), name: "AJ" }]);
    assert.deepEqual((await call("parent", "PUT", { date: null })).body, { date: null, partners: [], canEdit: true });
    console.log("anniversary routes: ok");
  } finally {
    server.close();
  }
} finally {
  if (householdIds.length) await db.delete(householdsTable).where(inArray(householdsTable.id, householdIds));
  process.exit(process.exitCode ?? 0);
}

// Settings → Voice → Homie's style over HTTP (routes/householdVoiceStyle.ts):
// household admins only, only the listed styles, and 503 before migration 0149.
// A fake store stands in for the database; nothing here connects to one.
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";

// The modules load the database client, which wants a URL; nothing here connects.
process.env.DATABASE_URL ??= "postgres://test:test@127.0.0.1:1/none";
const { createVoiceStyleRouter } = await import("../src/routes/householdVoiceStyle");
const { VoiceStyleNeedsMigration } = await import("../src/lib/kioskVoiceSettings");

type Scope = { householdId: number; role: "family" | "cleaner"; isAdmin: boolean };
let scope: Scope = { householdId: 7, role: "family", isAdmin: true };
const saved: Array<{ householdId: number; style: string }> = [];
let stored = "calm";
let failWith: Error | null = null;
const store = {
  read: async () => stored as "calm" | "hype",
  save: async (householdId: number, style: "calm" | "hype") => {
    if (failWith) throw failWith;
    saved.push({ householdId, style });
    stored = style;
  },
};

const app = express();
app.use(express.json());
app.use((req, res, next) => {
  // What requireApprovedHousehold leaves for the routes (middlewares/requireApprovedHousehold.ts).
  res.locals.homeHubScope = { clerkId: "user_x", propertyIds: [], linkedFamilyMemberId: 1, ...scope };
  (req as unknown as { log: Record<string, () => void> }).log = { info: () => undefined, warn: () => undefined, error: () => undefined };
  next();
});
app.use(createVoiceStyleRouter(store));
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const put = (body: unknown) => fetch(`${base}/household/kiosk-voice/style`, {
  method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

try {
  // An admin saves it, and gets it back.
  let response = await put({ speechStyle: "hype" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { speechStyle: "hype", styles: ["calm", "hype"] });
  assert.deepEqual(saved, [{ householdId: 7, style: "hype" }]);

  // Only the listed styles.
  for (const bad of [{ speechStyle: "Hype" }, { speechStyle: "loud" }, { speechStyle: null }, {}, { speechStyle: ["hype"] }]) {
    response = await put(bad);
    assert.equal(response.status, 400, JSON.stringify(bad));
  }
  assert.equal(saved.length, 1, "nothing saved for a bad style");

  // Household admins only: a parent who isn't an admin, and a cleaner, can't.
  scope = { householdId: 7, role: "family", isAdmin: false };
  response = await put({ speechStyle: "calm" });
  assert.equal(response.status, 403);
  scope = { householdId: 7, role: "cleaner", isAdmin: true };
  response = await put({ speechStyle: "calm" });
  assert.equal(response.status, 403);
  assert.equal(saved.length, 1, "nothing saved without an admin");

  // Before migration 0149: 503 with a plain reason, and nothing saved.
  scope = { householdId: 7, role: "family", isAdmin: true };
  failWith = new VoiceStyleNeedsMigration("Migration 0149 hasn't been applied");
  response = await put({ speechStyle: "calm" });
  assert.equal(response.status, 503);
  assert.match((await response.json() as { error: string }).error, /0149/);
  // Anything else is a plain 500.
  failWith = new Error("boom");
  response = await put({ speechStyle: "calm" });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "Internal server error" });
} finally {
  server.close();
}
console.log("voice style route tests passed");

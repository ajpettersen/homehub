// What only a parent may change on an existing chore (lib/choreEditRules.ts).
// The app's edit form sends every field, so unchanged values must pass.
import assert from "node:assert/strict";
import { parentOnlyChange, type ChoreForEditCheck } from "../src/lib/choreEditRules";

const chore: ChoreForEditCheck = {
  frequency: "once", points: 20, rewardCents: 0, bundleItems: ["Sweep"], assigneeId: 7, upForGrabs: false, grabLimit: null,
};
const paid: ChoreForEditCheck = { ...chore, rewardCents: 500 };
const posting: ChoreForEditCheck = { ...chore, assigneeId: null, upForGrabs: true, grabLimit: 2 };

// What a kid can still do: rename, move the due date, resend unchanged values.
assert.equal(parentOnlyChange(chore, { title: "Sweep the porch", dueDate: "2026-12-20" }), null);
assert.equal(parentOnlyChange(chore, { title: "x", frequency: "once", points: 20, rewardCents: 0, assigneeId: "7", bundleItems: ["Sweep"] }), null);
assert.equal(parentOnlyChange(chore, { bundleItems: ["Sweep", "Mop"] }), null, "an unpaid chore's checklist is just a list");
assert.equal(parentOnlyChange(posting, { upForGrabs: true, grabLimit: 2, assigneeId: null }), null);

// What only a parent can change.
assert.equal(parentOnlyChange(chore, { frequency: "daily" }), "frequency", "a finished one-off can't become a daily points chore");
assert.equal(parentOnlyChange(chore, { points: 50 }), "points");
assert.equal(parentOnlyChange(chore, { rewardCents: 100 }), "reward");
assert.equal(parentOnlyChange(paid, { rewardCents: 900 }), "reward");
assert.equal(parentOnlyChange(paid, { bundleItems: [] }), "reward", "a paid chore's checklist is what the reward pays for");
assert.equal(parentOnlyChange(chore, { assigneeId: "8" }), "assignee");
assert.equal(parentOnlyChange(chore, { assigneeId: null }), "assignee");
assert.equal(parentOnlyChange({ ...chore, points: 0 }, { assigneeId: "8" }), "assignee", "even a chore worth nothing");
assert.equal(parentOnlyChange(chore, { assignToAllKids: true }), "assignee");
assert.equal(parentOnlyChange(chore, { upForGrabs: true }), "upForGrabs");
assert.equal(parentOnlyChange(posting, { upForGrabs: false, assigneeId: "7" }), "assignee");
assert.equal(parentOnlyChange(posting, { upForGrabs: false }), "upForGrabs");
assert.equal(parentOnlyChange(posting, { upForGrabs: true, grabLimit: 5 }), "upForGrabs");

console.log("chore edit rules tests passed");

// When a chore starts (migration 0126) is a parent's call: it decides when it can earn.
assert.equal(parentOnlyChange(chore, { startDate: "2026-12-20" }), "startDate");
assert.equal(parentOnlyChange({ ...chore, startDate: "2026-12-20" }, { startDate: null }), "startDate");
assert.equal(parentOnlyChange({ ...chore, startDate: "2026-12-20" }, { startDate: "2026-12-20" }), null, "resending it unchanged is fine");
assert.equal(parentOnlyChange(chore, { startDate: null }), null, "no start date, still none");
assert.equal(parentOnlyChange(chore, { startDate: "" }), null);
console.log("chore start date edit rules passed");

// A weekly/biweekly/monthly chore worth stars or money comes back on its due date's schedule
// (2026-12-17), so moving that date is a parent's call: otherwise a kid could set it back to
// today after each check-off and earn it every day.
{
  const weekly: ChoreForEditCheck = { ...chore, frequency: "weekly", dueDate: "2026-12-18" };
  assert.equal(parentOnlyChange(weekly, { dueDate: "2026-12-14" }), "dueDate");
  assert.equal(parentOnlyChange(weekly, { dueDate: "2026-12-25" }), "dueDate", "later too: one rule");
  assert.equal(parentOnlyChange(weekly, { dueDate: null }), "dueDate", "clearing it");
  assert.equal(parentOnlyChange(weekly, { dueDate: "" }), "dueDate");
  assert.equal(parentOnlyChange({ ...weekly, frequency: "biweekly" }, { dueDate: "2026-12-14" }), "dueDate");
  assert.equal(parentOnlyChange({ ...weekly, frequency: "monthly" }, { dueDate: "2026-12-14" }), "dueDate");
  assert.equal(parentOnlyChange({ ...weekly, points: 0, rewardCents: 300 }, { dueDate: "2026-12-14" }), "dueDate", "paid, no stars");
  // The edit form resends every field: unchanged passes, however it's written.
  assert.equal(parentOnlyChange(weekly, { title: "Vacuum", dueDate: "2026-12-18", frequency: "weekly", points: 20 }), null);
  assert.equal(parentOnlyChange(weekly, { dueDate: "2026-12-18T00:00:00.000Z" }), null);
  assert.equal(parentOnlyChange({ ...weekly, dueDate: null }, { dueDate: null }), null);
  assert.equal(parentOnlyChange({ ...weekly, dueDate: null }, { dueDate: "" }), null);
  // Still anyone's: a chore that earns nothing, a daily one, a one-off (as before).
  assert.equal(parentOnlyChange({ ...weekly, points: 0 }, { dueDate: "2026-12-14" }), null);
  assert.equal(parentOnlyChange({ ...weekly, frequency: "daily" }, { dueDate: "2026-12-14" }), null);
  assert.equal(parentOnlyChange({ ...chore, dueDate: "2026-12-18" }, { dueDate: "2026-12-20" }), null);
  // The route passes the stored row (with its due date) to the check.
  const { readFileSync } = await import("node:fs");
  const route = readFileSync(new URL("../src/routes/chores.ts", import.meta.url), "utf8");
  assert.match(route, /const \[existing\] = await db\s*\.select\(\)\s*\.from\(choresTable\)/, "the full row, due date included");
  assert.match(route, /parentOnlyChange\(existing, req\.body \?\? \{\}\)/);
  console.log("chore due date edit rules passed");
}

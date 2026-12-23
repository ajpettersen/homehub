// The wall screen's Maintenance tab and kids' maintenance jobs: the pure
// rules (lib/maintenanceWallRules.ts), the tab's payload (nothing sensitive
// reaches the unsigned-in screen) and that every route is gated.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  WALL_MAINTENANCE_AHEAD_DAYS,
  desiredJobChore,
  isVehicleTask,
  jobChoreMatches,
  jobCompletionDay,
  mainHomeOf,
  onWallMaintenance,
  parseKidJobMember,
  parseKidJobStars,
  taskStillDueFor,
  wallHomeOrder,
  wallMaintenanceList,
} from "../src/lib/maintenanceWallRules";

const today = "2026-12-23";
const task = (over: Partial<{ category: string; scheduleType: string; isCompleted: boolean; nextDueDate: string }> = {}) => ({
  category: "filter", scheduleType: "recurring", isCompleted: false, nextDueDate: today, ...over,
});

// ── What the tab shows ───────────────────────────────────────────────────────
assert.equal(WALL_MAINTENANCE_AHEAD_DAYS, 14, "two weeks, like Homie's maintenance read");
assert.equal(onWallMaintenance(task(), today), true, "due today");
assert.equal(onWallMaintenance(task({ nextDueDate: "2026-11-01" }), today), true, "overdue");
assert.equal(onWallMaintenance(task({ nextDueDate: "2027-01-06" }), today), true, "the 14th day ahead");
assert.equal(onWallMaintenance(task({ nextDueDate: "2027-01-07" }), today), false, "the 15th day ahead");
assert.equal(onWallMaintenance(task({ category: "vehicle" }), today), false, "cars stay in the app");
assert.equal(isVehicleTask({ category: "vehicle" }), true);
assert.equal(onWallMaintenance(task({ scheduleType: "one-time", isCompleted: true }), today), false, "a finished one-off");
assert.equal(onWallMaintenance(task({ scheduleType: "one-time", isCompleted: false }), today), true, "an open one-off");
// A recurring task's stale isCompleted flag doesn't hide it.
assert.equal(onWallMaintenance(task({ isCompleted: true }), today), true);

// ── Which home first: the web's mainHome() rule, then cabins ─────────────────
const homes = [
  { id: 1, name: "Up North", type: "cabin" },
  { id: 2, name: "Lake Place", type: "house" },
  { id: 3, name: "Home", type: "house" },
  { id: 4, name: "Rental condo", type: "house" },
];
assert.equal(mainHomeOf(homes)?.id, 2, "the oldest home typed house");
assert.equal(mainHomeOf([{ id: 1, name: "Cabin", type: "cabin" }, { id: 5, name: "Pettersen home", type: "cabin" }])?.id, 5, "else one not named like a getaway");
assert.equal(mainHomeOf([{ id: 7, name: "Lake cabin", type: "cabin" }])?.id, 7, "else the oldest");
assert.equal(mainHomeOf([]), undefined);
assert.deepEqual(wallHomeOrder(homes).map(home => home.id), [2, 1, 4, 3], "main, then cabins or getaway-named, then the rest");

// ── Parents' settings ────────────────────────────────────────────────────────
assert.equal(parseKidJobStars(0), 0);
assert.equal(parseKidJobStars(1000), 1000);
assert.equal(parseKidJobStars("25"), 25);
for (const bad of [-1, 1001, 2.5, "1e3", "", null, undefined, "ten", true]) assert.equal(parseKidJobStars(bad), null, `stars ${String(bad)}`);
assert.equal(parseKidJobMember(null), null, "any kid");
assert.equal(parseKidJobMember(undefined), null);
assert.equal(parseKidJobMember(""), null);
assert.equal(parseKidJobMember("12"), 12);
assert.equal(parseKidJobMember(12), 12);
for (const bad of [0, -3, 1.5, "abc", "1; drop", 3_000_000_000]) assert.equal(parseKidJobMember(bad), "bad", `member ${String(bad)}`);

// ── The job's chore ──────────────────────────────────────────────────────────
const want = desiredJobChore({ title: "Sweep the garage", propertyId: 3, nextDueDate: "2026-12-30" }, { points: 20, memberId: null });
assert.deepEqual(want, {
  title: "Sweep the garage", propertyId: 3, assigneeId: null, points: 20, frequency: "once",
  dueDate: "2026-12-30", startDate: "2026-12-16",
}, "a one-off due with the task, on the screen from when the tab shows it");
assert.equal(jobChoreMatches({ ...want }, want), true);
assert.equal(jobChoreMatches({ ...want, dueDate: "2026-12-31" }, want), false);
assert.equal(jobChoreMatches({ ...want, points: 5 }, want), false);
assert.equal(jobChoreMatches({ ...want, assigneeId: 4 }, want), false);

// Approving marks the task done only while it's still on the occurrence the kid did.
assert.equal(taskStillDueFor({ scheduleType: "recurring", isCompleted: false, nextDueDate: "2026-12-30" }, "2026-12-30"), true);
assert.equal(taskStillDueFor({ scheduleType: "recurring", isCompleted: false, nextDueDate: "2027-01-29" }, "2026-12-30"), false, "done meanwhile");
assert.equal(taskStillDueFor({ scheduleType: "one-time", isCompleted: true, nextDueDate: "2026-12-30" }, "2026-12-30"), false, "finished");
assert.equal(taskStillDueFor({ scheduleType: "recurring", isCompleted: false, nextDueDate: "2026-12-30" }, null), false);
// The completion day is the kid's, never after the approval's.
assert.equal(jobCompletionDay("2026-12-20", null, "2026-12-23"), "2026-12-20");
assert.equal(jobCompletionDay(null, new Date("2026-12-21T15:00:00Z"), "2026-12-23"), "2026-12-21");
assert.equal(jobCompletionDay("2026-12-24", null, "2026-12-23"), "2026-12-23");
assert.equal(jobCompletionDay(null, null, "2026-12-23"), "2026-12-23");

// ── The tab's payload: names, titles, dates and a job's stars, nothing else ──
const SECRET = "4417 Lakeshore Dr, gate code 1234";
const rows = [
  { id: 10, title: "Change furnace filter", propertyId: 3, category: "filter", scheduleType: "recurring", isCompleted: false, nextDueDate: "2026-12-01",
    description: SECRET, address: SECRET, cost: 4999, assigneeId: 9, lastCompletedBy: SECRET },
  { id: 11, title: "Sweep the garage", propertyId: 3, category: "yard", scheduleType: "recurring", isCompleted: false, nextDueDate: "2026-12-30", description: SECRET },
  { id: 12, title: "Stain the dock", propertyId: 1, category: "seasonal", scheduleType: "one-time", isCompleted: false, nextDueDate: "2026-12-24" },
  { id: 13, title: "Oil change", propertyId: 3, category: "vehicle", scheduleType: "recurring", isCompleted: false, nextDueDate: "2026-12-20" },
  { id: 14, title: "Clean gutters", propertyId: 3, category: "yard", scheduleType: "recurring", isCompleted: false, nextDueDate: "2027-02-01" },
  { id: 15, title: "Old one-off", propertyId: 2, category: "other", scheduleType: "one-time", isCompleted: true, nextDueDate: "2026-12-01" },
];
const homeRows = [
  { id: 1, name: "Cabin", type: "cabin", address: SECRET },
  { id: 2, name: "Lake Place", type: "cabin" },
  { id: 3, name: "Home", type: "house", address: SECRET },
];
const jobs = new Map([
  [11, { points: 20, memberId: 4, choreStatus: "pending", choreAssigneeId: 4, choreId: 99, taskId: 11 }],
  [12, { points: 5, memberId: null, choreStatus: "open", choreAssigneeId: null, choreId: 98, taskId: 12 }],
]);
const payload = wallMaintenanceList(homeRows, rows, jobs, today);
assert.deepEqual(payload, {
  today,
  aheadDays: 14,
  homes: [
    { id: "3", name: "Home", tasks: [
      { id: "10", title: "Change furnace filter", dueDate: "2026-12-01", overdue: true, kidJob: null },
      { id: "11", title: "Sweep the garage", dueDate: "2026-12-30", overdue: false, kidJob: { stars: 20, kidId: "4", waiting: true, doneById: "4" } },
    ] },
    { id: "1", name: "Cabin", tasks: [
      { id: "12", title: "Stain the dock", dueDate: "2026-12-24", overdue: false, kidJob: { stars: 5, kidId: null, waiting: false, doneById: null } },
    ] },
  ],
}, "main home first, overdue first, no vehicles, nothing past two weeks, no finished one-offs, homes with nothing due left out");
const text = JSON.stringify(payload);
for (const leak of [SECRET, "4999", "description", "address", "cost", "assignee", "lastCompleted", "choreId", "category", "Oil change"]) {
  assert.equal(text.includes(leak), false, `the wall payload never carries ${leak}`);
}
// Exactly these fields per task, so a new one has to be added here on purpose.
for (const home of payload.homes) {
  assert.deepEqual(Object.keys(home).sort(), ["id", "name", "tasks"]);
  for (const row of home.tasks) {
    assert.deepEqual(Object.keys(row).sort(), ["dueDate", "id", "kidJob", "overdue", "title"]);
    if (row.kidJob) assert.deepEqual(Object.keys(row.kidJob).sort(), ["doneById", "kidId", "stars", "waiting"]);
  }
}
assert.deepEqual(wallMaintenanceList(homeRows, [], new Map(), today).homes, [], "nothing due: no homes (the screen says one calm line)");

// ── Every route is gated ─────────────────────────────────────────────────────
const kioskRoutes = await readFile(path.resolve(process.cwd(), "src/routes/kioskMaintenance.ts"), "utf8");
const handlers = [...kioskRoutes.matchAll(/router\.(get|post|put|patch|delete)\(\s*"([^"]+)"\s*,\s*(\w+)/g)];
assert.deepEqual(handlers.map(match => `${match[1]} ${match[2]} ${match[3]}`).sort(), [
  "get /kiosk/maintenance requireKioskPairing",
  "post /kiosk/maintenance/:id/done requireKioskPairing",
  "post /kiosk/maintenance/:id/undo requireKioskPairing",
], "home screens only");
assert.equal(/recordSupplyCount|maintenanceSupplies|supplyCount|SuppliesTable/.test(kioskRoutes), false, "the wall never touches supply counts");
const appRoutes = await readFile(path.resolve(process.cwd(), "src/routes/maintenanceKidJobs.ts"), "utf8");
const appHandlers = appRoutes.split(/router\.(?:get|post|put|patch|delete)\(/).slice(1);
assert.equal(appHandlers.length, 3);
for (const handler of appHandlers) {
  assert.match(handler.slice(0, 400), /const scope = requireApprovedLinkedAdult\(res\);\s*if \(!scope\) return;/, "parents only, first thing");
}
assert.equal(/router\.\w+\(\s*"\/kiosk/.test(appRoutes), false, "the setting is never under /api/kiosk");

console.log("kiosk maintenance tests passed");

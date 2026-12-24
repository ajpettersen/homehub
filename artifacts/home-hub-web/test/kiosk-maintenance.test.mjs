// The wall screen's Maintenance tab helpers (src/components/kiosk/kioskMaintenance.ts).
import assert from "node:assert/strict";
import { asksWhoDidIt, maintenanceDueLabel, overdueCount, withRecentTasks } from "../src/components/kiosk/kioskMaintenance.ts";

const today = "2026-12-23"; // a Wednesday
assert.equal(maintenanceDueLabel("2026-12-22", today), "Overdue since yesterday");
assert.equal(maintenanceDueLabel("2026-12-10", today), "Overdue since Dec 10");
assert.equal(maintenanceDueLabel("2025-11-30", today), "Overdue since Nov 30");
assert.equal(maintenanceDueLabel("2026-12-23", today), "Due today");
assert.equal(maintenanceDueLabel("2026-12-24", today), "Due tomorrow");
assert.equal(maintenanceDueLabel("2026-12-25", today), "Due Fri");
assert.equal(maintenanceDueLabel("2026-12-29", today), "Due Tue", "six days out: the weekday");
assert.equal(maintenanceDueLabel("2026-12-30", today), "Due Dec 30", "a week out: the date");
assert.equal(maintenanceDueLabel("2027-01-03", today), "Due Jan 3");
assert.equal(maintenanceDueLabel("nonsense", today), "");

const task = (id, extra = {}) => ({ id, title: `Task ${id}`, dueDate: today, overdue: false, kidJob: null, ...extra });
const data = { today, aheadDays: 14, homes: [{ id: "1", name: "Home", tasks: [task("a", { overdue: true }), task("c")] }, { id: "2", name: "Cabin", tasks: [] }] };
assert.equal(overdueCount(data.homes[0]), 1);
assert.equal(overdueCount(data.homes[1]), 0);

// A task done here moments ago goes back where it was, once.
const back = withRecentTasks(data, [{ homeId: "1", task: task("b"), index: 1 }]);
assert.deepEqual(back.homes[0].tasks.map(t => t.id), ["a", "b", "c"]);
assert.deepEqual(withRecentTasks({ ...data, homes: [{ ...data.homes[0], tasks: [...data.homes[0].tasks, task("b")] }] }, [{ homeId: "1", task: task("b"), index: 1 }]).homes[0].tasks.map(t => t.id), ["a", "b", "c"], "not twice");
assert.deepEqual(withRecentTasks(data, [{ homeId: "9", task: task("z"), index: 0 }]).homes.map(h => h.tasks.length), [2, 0], "a home that's gone: dropped");
assert.equal(withRecentTasks(data, []), data);

// Only an any-kid job not already waiting asks who did it.
assert.equal(asksWhoDidIt(task("x")), false, "a grown-up task");
assert.equal(asksWhoDidIt(task("x", { kidJob: { stars: 10, kidId: null, waiting: false, doneById: null } })), true);
assert.equal(asksWhoDidIt(task("x", { kidJob: { stars: 10, kidId: "4", waiting: false, doneById: null } })), false, "one kid's job");
assert.equal(asksWhoDidIt(task("x", { kidJob: { stars: 10, kidId: null, waiting: true, doneById: "4" } })), false, "already waiting");

console.log("kiosk maintenance: ok");

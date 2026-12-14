// Home → Activity: what stays on Home (lib/activityFeed.ts).
import assert from "node:assert/strict";
import {
  NOTHING_OPEN, decodeCursor, encodeCursor, isNew, onHome, parseTime, stillNeedsAction, thermostatLabel, visitCutoff,
  type FeedRow, type OpenThings,
} from "../src/lib/activityFeed";

const t = (minutes: number) => new Date(Date.UTC(2026, 11, 14, 12, 0) + minutes * 60_000);
const row = (kind: string, minutes: number, extra: Partial<FeedRow> = {}): FeedRow =>
  ({ kind, actorMemberId: 7, target: null, createdAt: t(minutes), updatedAt: t(minutes), ...extra });

// --- Unread filter ---
const readAt = t(0);
const AJ = 1;
assert.equal(isNew(row("chore.done", 5), readAt, AJ), true, "after the read time: new");
assert.equal(isNew(row("chore.done", -5), readAt, AJ), false, "before the read time: archived");
assert.equal(isNew(row("chore.done", 0), readAt, AJ), false, "at the read time: archived");
assert.equal(isNew(row("chore.done", -500), null, AJ), true, "never read: everything is new");
assert.equal(isNew(row("chore.done", 5, { actorMemberId: AJ }), readAt, AJ), false, "your own action is never new");
assert.equal(isNew(row("chore.done", 5, { actorMemberId: null }), readAt, null), true, "an unlinked account still sees new items");
// A grouped row that grew after it was read comes back.
assert.equal(isNew(row("grocery.added", 5, { createdAt: t(-10) }), readAt, AJ), true);

// While someone is looking, what Home showed at the start of the visit stays.
assert.deepEqual(visitCutoff(t(10), t(0)), t(0), "seen mid-visit: still on Home until the next visit");
assert.deepEqual(visitCutoff(t(0), t(10)), t(0), "keepFrom can't hide anything unread");
assert.deepEqual(visitCutoff(t(0), null), t(0));
assert.deepEqual(visitCutoff(null, t(3)), t(3));
assert.equal(visitCutoff(null, null), null);
assert.equal(onHome(row("chore.done", 5), visitCutoff(t(10), t(0)), AJ, NOTHING_OPEN), true);
assert.equal(onHome(row("chore.done", 5), visitCutoff(t(10), null), AJ, NOTHING_OPEN), false, "next visit: archived");

// --- One item marked read on its own (migration 0113), per account ---
assert.equal(isNew(row("chore.done", 5), readAt, AJ, t(6)), false, "marked read: off Home");
assert.equal(onHome(row("chore.done", 5), readAt, AJ, NOTHING_OPEN, t(6)), false);
assert.equal(isNew(row("chore.done", 5), readAt, AJ, t(5)), false, "marked read at the same moment");
assert.equal(isNew(row("grocery.added", 8, { createdAt: t(5) }), readAt, AJ, t(6)), true, "a grouped item that grew since is new again");
assert.equal(isNew(row("chore.done", 5), readAt, AJ, null), true, "another item, or the other parent: still new");
assert.equal(isNew(row("chore.done", -5), readAt, AJ, null), false, "undo: an item older than the read time stays archived");

// --- Things that still need someone stay on Home after they're read ---
const open: OpenThings = {
  thermostatAlerts: [{ kind: "low", label: thermostatLabel("Cabin", "Living room") }],
  tabletAlertStartedAt: t(-30),
  groceryAsks: [{ memberId: 7, createdAt: t(-60) }],
  rewardAsks: [{ memberId: 8, createdAt: t(-120) }],
};
const old = -90;
const stays = (r: FeedRow, things = open) => onHome(r, readAt, AJ, things);

assert.equal(stays(row("connection.broken", -5000, { actorMemberId: null })), true, "a broken connection stays until it's fixed");

assert.equal(stays(row("thermostat.low", old, { actorMemberId: null, target: "Cabin · Living room" })), true, "alert still active");
assert.equal(stays(row("thermostat.high", old, { actorMemberId: null, target: "Cabin · Living room" })), false, "another kind");
assert.equal(stays(row("thermostat.low", old, { actorMemberId: null, target: "Home · Upstairs" })), false, "another thermostat");
assert.equal(stays(row("thermostat.low", old, { actorMemberId: null, target: "Cabin · Living room" }), NOTHING_OPEN), false, "cleared");
assert.equal(stays(row("thermostat.ok", old, { actorMemberId: null, target: "Cabin · Living room" })), false, "back to normal is just news");

assert.equal(stays(row("tablet.hot", -30, { actorMemberId: null })), true, "the tablet is still hot");
assert.equal(stays(row("tablet.hot", -200, { actorMemberId: null })), false, "an older heat alert that cleared");
assert.equal(stays(row("tablet.hot", -30, { actorMemberId: null }), { ...open, tabletAlertStartedAt: null }), false, "cooled down");
assert.equal(stays(row("tablet.ok", -20, { actorMemberId: null })), false);

assert.equal(stays(row("request.grocery", -60)), true, "the ask is still waiting");
assert.equal(stays(row("request.grocery", -59, { createdAt: t(-61) })), true, "within its row's span");
assert.equal(stays(row("request.grocery", -50, { createdAt: t(-55) })), false, "another ask (this one was answered)");
assert.equal(stays(row("request.grocery", -60, { actorMemberId: 8 })), false, "another kid");
assert.equal(stays(row("request.grocery", -60, { actorMemberId: null })), false);
assert.equal(stays(row("request.reward", -120, { actorMemberId: 8 })), true);
assert.equal(stays(row("request.reward", -120, { actorMemberId: 8 }), { ...open, rewardAsks: [] }), false, "approved or declined");

// Marking a "Needs a look" item read doesn't take it off Home: dealing with it does.
assert.equal(onHome(row("request.grocery", -60), readAt, AJ, open, t(100)), true);
assert.equal(onHome(row("connection.broken", -60, { actorMemberId: null }), readAt, AJ, open, t(100)), true);

// Ordinary news never stays once read.
for (const kind of ["chore.done", "chore.approved", "points.given", "grocery.added", "camera.viewed", "reminder.kid"]) {
  assert.equal(stillNeedsAction(row(kind, old), open), false, kind);
}

// Labels match what lib/thermostatAlerts.ts writes.
assert.equal(thermostatLabel("Cabin", "Living room"), "Cabin · Living room");
assert.equal(thermostatLabel("x".repeat(70), "y").length, 60);

// --- Paging and times from the browser ---
const cursor = encodeCursor(new Date("2026-12-14T10:00:00.123Z"), 42);
assert.equal(cursor, "2026-12-14T10:00:00.123Z_42");
assert.deepEqual(decodeCursor(cursor), { at: new Date("2026-12-14T10:00:00.123Z"), id: 42 });
for (const bad of ["", "42", "2026-12-14_42", "2026-12-14T10:00:00.123Z_x", "2026-12-14T10:00:00.123Z_-1", 5, null, "a".repeat(80)]) {
  assert.equal(decodeCursor(bad), null, String(bad));
}
assert.deepEqual(parseTime("2026-12-14T10:00:00.000Z"), new Date("2026-12-14T10:00:00.000Z"));
assert.equal(parseTime("soon"), null);
assert.equal(parseTime(undefined), null);
assert.equal(parseTime(["2026-12-14"]), null);

console.log("activity feed tests passed");

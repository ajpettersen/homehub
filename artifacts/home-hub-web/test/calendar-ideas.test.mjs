// Home → For you → "Get ready" rows' words (src/lib/calendarIdeas.ts).
import assert from "node:assert/strict";
const { canAddAsChore, choreButtonLabel, eventDayLabel, ideaHint, primaryAction } = await import("../src/lib/calendarIdeas.ts");

const idea = over => ({
  id: 1, title: "Pack for the cabin", forWho: "kids", eventTitle: "Cabin trip", eventDate: "2026-12-18", eventAllDay: true,
  kids: [{ id: 3, name: "Holden" }, { id: 4, name: "Daphne" }], parent: null, dueDate: "2026-12-17", ...over,
});
assert.equal(eventDayLabel("2026-12-18", "2026-12-17"), "tomorrow");
assert.equal(eventDayLabel("2026-12-19", "2026-12-17"), "Saturday");
assert.equal(ideaHint(idea({}), "2026-12-17"), "Cabin trip tomorrow · for Holden & Daphne");
assert.equal(ideaHint(idea({ forWho: "parents", kids: [] }), "2026-12-16"), "Cabin trip Friday · for the parents");
assert.equal(ideaHint(idea({ forWho: "parents", parent: { id: 2, name: "Emily" } }), "2026-12-17"), "Cabin trip tomorrow · for Emily");
assert.equal(ideaHint(idea({ kids: [{ id: 3, name: "A" }, { id: 4, name: "B" }, { id: 5, name: "C" }] }), "2026-12-17"), "Cabin trip tomorrow · for A, B & C");
assert.equal(primaryAction(idea({})), "chore");
assert.equal(primaryAction(idea({ forWho: "parents" })), "todo");
assert.equal(primaryAction(idea({ kids: [] })), "todo", "no kids: a to-do");
assert.equal(canAddAsChore(idea({ forWho: "parents" })), false, "a parents' job is never a chore");
assert.equal(canAddAsChore(idea({ forWho: "everyone" })), true);
assert.equal(choreButtonLabel(idea({})), "Add as chores (2)");
assert.equal(choreButtonLabel(idea({ kids: [{ id: 3, name: "Holden" }] })), "Add as chore");
console.log("calendar ideas: ok");

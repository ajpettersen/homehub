// Settings → "Not set up yet": who is told what (lib/settingsSuggestionRules.ts).
import assert from "node:assert/strict";
import { SUGGESTION_IDS, isSuggestionId, suggestionsFor, type HouseholdSetupFacts } from "../src/lib/settingsSuggestionRules";

const nothing: HouseholdSetupFacts = {
  hasKids: true, "exit-pin": false, calendars: false, weather: false, departures: false, "school-calendar": false,
  recess: false, spotify: false, "wake-name": false, reminders: false, sonos: false, hatch: false,
};
const admin = { role: "family" as const, isAdmin: true, linkedFamilyMemberId: 1 };
const parent = { role: "family" as const, isAdmin: false, linkedFamilyMemberId: 2 };

// An admin with nothing set up hears about everything but "push" (the browser decides that one), in list order.
assert.deepEqual(suggestionsFor(admin, nothing), SUGGESTION_IDS.filter(id => id !== "push"));
// A family account that isn't an admin only hears about sections it can see.
assert.deepEqual(suggestionsFor(parent, nothing), ["departures", "reminders", "hatch"]);
// An account linked to no one can't add those, so it's told nothing.
assert.deepEqual(suggestionsFor({ ...parent, linkedFamilyMemberId: null }, nothing), []);
// Cleaners get nothing.
assert.deepEqual(suggestionsFor({ role: "cleaner", isAdmin: true, linkedFamilyMemberId: 3 }, nothing), []);
// Done things, and things that can't be told (null), are never suggested.
assert.deepEqual(suggestionsFor(admin, { ...nothing, "exit-pin": true, calendars: null, spotify: true, hatch: null }),
  ["weather", "departures", "school-calendar", "recess", "wake-name", "reminders", "sonos"]);
// Kid-only suggestions wait for a child in the family.
assert.deepEqual(suggestionsFor(admin, { ...nothing, hasKids: false }),
  ["exit-pin", "calendars", "weather", "spotify", "wake-name", "reminders", "sonos"]);

// Only the fixed ids can be hidden.
assert.ok(isSuggestionId("push"));
assert.ok(isSuggestionId("exit-pin"));
for (const bad of ["", "Push", "exit_pin", "x".repeat(50), null, 3, { id: "push" }, "__proto__"]) assert.ok(!isSuggestionId(bad));
// Every id fits the database's check (migration 0107).
for (const id of SUGGESTION_IDS) assert.match(id, /^[a-z][a-z-]{1,39}$/);

console.log("settings suggestions tests passed");

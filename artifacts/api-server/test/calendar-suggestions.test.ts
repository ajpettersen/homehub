// Get-ready ideas from the calendar (lib/calendarSuggestions.ts): which events
// are asked about, what the model sees, how its answer is checked, moderation
// failing closed, the answer cache and the caps. A fake model and an
// in-memory store: no database, no network.
// Run: pnpm --filter @workspace/api-server run test:calendar-suggestions
import assert from "node:assert/strict";
import {
  DAYS_AHEAD,
  IDEAS_PER_RUN,
  answerKey,
  buildRequest,
  canSeeCalendarIdeas,
  candidateEvents,
  choreKids,
  cleanIdeaTitle,
  createSuggester,
  eventDays,
  eventKey,
  parseAnswer,
  storedIdeas,
  undoOutcome,
  type Idea,
  type IdeaEvent,
  type IdeaPerson,
  type NewSuggestion,
  type SuggestionStore,
} from "../src/lib/calendarSuggestions";
import { SlidingWindowLimiter, type LimitRule } from "../src/lib/voiceLimits";
import type { SortingClient } from "../src/lib/calendarSorting";

const ZONE = "America/Chicago";
// Wednesday 2026-12-16, 9 AM in Chicago.
const NOW = new Date("2026-12-16T15:00:00Z");
const people: IdeaPerson[] = [
  { id: 1, name: "AJ Pettersen", role: "parent" },
  { id: 2, name: "Emily", role: "parent" },
  { id: 3, name: "Holden", role: "child" },
  { id: 4, name: "Daphne", role: "child" },
  { id: 5, name: "Biscuit", role: "pet" },
];
const ev = (over: Partial<IdeaEvent>): IdeaEvent => ({
  id: "Family:uid-1:2026-12-18", title: "Cabin trip", start: "2026-12-18", end: "2026-12-21", allDay: true,
  calendar: "Family", kind: "family", peopleIds: ["family"], ...over,
});

// ── which events ─────────────────────────────────────────────────────────────
const events = [
  ev({}),
  ev({ id: "w", title: "Board meeting", kind: "work", start: "2026-12-17T15:00:00Z", end: null, allDay: false }),
  ev({ id: "t", title: "Dentist", start: "2026-12-17T21:00:00Z", end: "2026-12-17T22:00:00Z", allDay: false, peopleIds: ["3"] }),
  ev({ id: "today", title: "Hockey", start: "2026-12-16T23:00:00Z", end: null, allDay: false }),
  ev({ id: "under-way", title: "Grandma visiting", start: "2026-12-14", end: "2026-12-20" }),
  ev({ id: "far", title: "Ski trip", start: "2026-12-19", end: "2026-12-22" }),
];
const picked = candidateEvents(events, ZONE, NOW);
assert.equal(DAYS_AHEAD, 2);
assert.deepEqual(picked.map(event => event.title), ["Dentist", "Cabin trip"], "family only, tomorrow and the day after, soonest first; not today, not under way, not 3 days out");
assert.equal(picked[0].startDate, "2026-12-17", "a timed event's day on the household's clock");
// 11 PM Chicago on the 17th is the 18th in UTC: still the 17th here.
assert.equal(candidateEvents([ev({ id: "late", start: "2026-12-18T05:00:00Z", allDay: false, end: null })], ZONE, NOW)[0]?.startDate, "2026-12-17");
assert.equal(eventDays(ev({}), ZONE), 3, "all-day end is exclusive: Fri–Sun");
assert.equal(eventDays(ev({ end: null }), ZONE), 1);

// ── what the model sees ──────────────────────────────────────────────────────
const request = buildRequest(picked, people, ZONE) as { model: string; messages: Array<{ role: string; content: string }>; response_format: { json_schema: { strict: boolean } } };
assert.equal(request.model, "gpt-5.6-luna");
assert.equal(request.response_format.json_schema.strict, true);
assert.equal(request.messages[0].role, "system");
assert.ok(!request.messages[0].content.includes("Cabin"), "household data never in the system message");
assert.equal(request.messages[1].role, "user");
const sent = JSON.parse(request.messages[1].content) as { people: Array<Record<string, unknown>>; events: Array<Record<string, unknown>> };
assert.deepEqual(sent.people, [
  { id: 1, name: "AJ", role: "parent" }, { id: 2, name: "Emily", role: "parent" },
  { id: 3, name: "Holden", role: "kid" }, { id: 4, name: "Daphne", role: "kid" },
], "first names and roles only; no pets");
assert.deepEqual(Object.keys(sent.events[1]).sort(), ["allDay", "calendar", "days", "for", "n", "starts", "title"], "never description, location, attendees or links");
assert.deepEqual(sent.events[1], { n: 2, title: "Cabin trip", starts: "2026-12-18", days: 3, allDay: true, calendar: "Family", for: ["everyone"] });
assert.deepEqual(sent.events[0].for, ["Holden"]);
assert.match(String(sent.events[0].starts), /^2026-12-17 3:00/);

// ── the answer cache key ─────────────────────────────────────────────────────
const cabin = ev({});
assert.equal(answerKey(cabin, people, ZONE), answerKey(ev({ id: "next-month", start: "2027-01-15", end: "2027-01-18" }), people, ZONE), "the same trip another weekend shares the answer");
assert.notEqual(answerKey(cabin, people, ZONE), answerKey(ev({ title: "Cabin trip with Grandma" }), people, ZONE), "renamed: asked again");
assert.notEqual(answerKey(cabin, people, ZONE), answerKey(cabin, [...people, { id: 6, name: "Brody", role: "child" }], ZONE), "a new kid: asked again");
assert.match(answerKey(cabin, people, ZONE), /^[0-9a-f]{32}$/);
assert.match(eventKey(1, cabin), /^[0-9a-f]{32}$/);
assert.notEqual(eventKey(1, cabin), eventKey(2, cabin), "per household");

// ── checking the answer ──────────────────────────────────────────────────────
assert.equal(cleanIdeaTitle("pack for the cabin."), "Pack for the cabin");
for (const bad of ["", "   ", "x".repeat(61), "Visit https://evil.example", "see cabin.com/list", "<b>Pack</b>", "Email mom@x.com", "123", 42, null]) {
  assert.equal(cleanIdeaTitle(bad), null, `refused: ${JSON.stringify(bad)}`);
}
const answer = JSON.stringify({ events: [
  { n: 2, ideas: [
    { title: "Pack for the cabin", for: "kids", memberIds: [3, 4, 1, 99, 5] },
    { title: "Buy groceries for the weekend", for: "parents", memberIds: [3, 2] },
    { title: "pack for the cabin", for: "everyone", memberIds: [] },
    { title: "Turn down the thermostat", for: "parents", memberIds: [] },
    { title: "Fourth idea", for: "parents", memberIds: [] },
  ] },
  { n: 1, ideas: [{ title: "Brush teeth extra well", for: "robots", memberIds: [] }, { title: "Go to https://x.io", for: "kids", memberIds: [] }] },
  { n: 9, ideas: [{ title: "Nope", for: "kids", memberIds: [] }] },
  { n: 2, ideas: [{ title: "Second answer for 2", for: "kids", memberIds: [] }] },
] });
const parsed = parseAnswer(answer, 2, people);
assert.deepEqual(parsed.get(0), [], "invalid 'for' and links dropped: nothing for the dentist");
assert.deepEqual(parsed.get(1), [
  { title: "Pack for the cabin", for: "kids", memberIds: [3, 4] },
  { title: "Buy groceries for the weekend", for: "parents", memberIds: [2] },
  { title: "Turn down the thermostat", for: "parents", memberIds: [] },
] as Idea[], "3 at most, duplicates once, member ids from the household that fit 'for'");
assert.equal(parsed.has(8), false, "unknown event numbers ignored");
assert.equal(parseAnswer("not json", 2, people).size, 0);
assert.equal(parseAnswer(JSON.stringify({ events: "x" }), 2, people).size, 0);
const many = parseAnswer(JSON.stringify({ events: [1, 2, 3].map(n => ({ n, ideas: [1, 2, 3].map(i => ({ title: `Idea ${n} ${i}`, for: "parents", memberIds: [] })) })) }), 3, people);
assert.equal([...many.values()].flat().length, IDEAS_PER_RUN, "6 a run at most");
assert.deepEqual(storedIdeas([{ title: "Pack", for: "kids", memberIds: [3] }, { title: "<x>", for: "kids", memberIds: [] }], people), [{ title: "Pack", for: "kids", memberIds: [3] }]);

// ── who gets the chore ───────────────────────────────────────────────────────
const kids = [{ id: 3, name: "Holden" }, { id: 4, name: "Daphne" }];
assert.deepEqual(choreKids({ forWho: "kids", memberIds: [4] }, kids, ["family"]).map(kid => kid.id), [4], "the kids it names");
assert.deepEqual(choreKids({ forWho: "kids", memberIds: [] }, kids, ["3", "1"]).map(kid => kid.id), [3], "else the event's kids");
assert.deepEqual(choreKids({ forWho: "everyone", memberIds: [] }, kids, ["family"]).map(kid => kid.id), [3, 4], "else every kid, one chore each");
assert.deepEqual(choreKids({ forWho: "parents", memberIds: [3] }, kids, ["family"]), [], "a parents' idea is never a chore");

// ── who may see and act ──────────────────────────────────────────────────────
assert.equal(canSeeCalendarIdeas({ role: "family", isAdmin: false, linkedFamilyMemberId: 1 }), true, "a parent");
assert.equal(canSeeCalendarIdeas({ role: "family", isAdmin: true, linkedFamilyMemberId: null }), false, "an admin not linked to a parent: parents only");
assert.equal(canSeeCalendarIdeas({ role: "family", isAdmin: false, linkedFamilyMemberId: null }), false, "a kid or unlinked account");
assert.equal(canSeeCalendarIdeas({ role: "cleaner", isAdmin: false, linkedFamilyMemberId: null }), false, "a cleaner");
assert.equal(canSeeCalendarIdeas({ role: "cleaner", isAdmin: true, linkedFamilyMemberId: 1 }), false, "never a cleaner, whatever the flags");

// ── undo ─────────────────────────────────────────────────────────────────────
assert.deepEqual(undoOutcome([], false, 12), { reopen: true }, "everything taken back: open again");
assert.deepEqual(undoOutcome([], false, null), { reopen: true });
assert.deepEqual(undoOutcome([308], false, null), { reopen: false, choreIds: [308], todoId: null }, "a chore ticked off meanwhile: stays added, holding only it");
assert.deepEqual(undoOutcome([], true, 12), { reopen: false, choreIds: [], todoId: 12 }, "a to-do ticked off: stays added");

// ── a run: fake model, in-memory store ───────────────────────────────────────
function memoryStore() {
  const answers = new Map<string, Idea[]>();
  const rows = new Map<string, NewSuggestion>();
  const store: SuggestionStore = {
    async loadAnswers(_h, keys) { return new Map(keys.flatMap(key => answers.has(key) ? [[key, answers.get(key)!] as const] : [])); },
    async saveAnswer(_h, key, ideas) { answers.set(key, ideas); },
    async saveSuggestions(_h, list) {
      let added = 0;
      for (const row of list) {
        const key = `${row.eventKey}:${row.slot}`;
        if (!rows.has(key)) { rows.set(key, row); added += 1; }
      }
      return added;
    },
  };
  return { store, answers, rows };
}
function fakeModel(reply: (events: Array<{ n: number; title: string }>) => unknown) {
  const calls: Array<Record<string, unknown>> = [];
  const client: SortingClient = {
    chat: { completions: { create: async (body, options) => {
      calls.push(body);
      assert.equal(options.maxRetries, 0, "never retried");
      const user = JSON.parse(String((body.messages as Array<{ content: string }>)[1].content)) as { events: Array<{ n: number; title: string }> };
      const content = reply(user.events);
      if (content instanceof Error) throw content;
      return { choices: [{ message: { content: JSON.stringify(content) } }] };
    } } },
  };
  return { client, calls };
}
const cabinIdeas = (list: Array<{ n: number; title: string }>) => ({
  events: list.filter(event => /cabin/i.test(event.title)).map(event => ({ n: event.n, ideas: [
    { title: "Pack for the cabin", for: "kids", memberIds: [] },
    { title: "Buy groceries for the cabin", for: "parents", memberIds: [] },
  ] })),
});
const limits = (): LimitRule[] => [
  { limiter: new SlidingWindowLimiter(4, 86_400_000), perHousehold: true },
  { limiter: new SlidingWindowLimiter(100, 86_400_000), perHousehold: false },
];
const quietWarn = () => undefined;

{
  const memory = memoryStore();
  const model = fakeModel(cabinIdeas);
  const moderated: string[][] = [];
  const suggester = createSuggester({ client: () => model.client, store: memory.store, limits: limits(), warn: quietWarn,
    moderate: async texts => { moderated.push(texts); return texts.map(() => false); } });
  const first = await suggester.run(1, events, people, ZONE, NOW);
  assert.equal(model.calls.length, 1, "one call for all new events");
  assert.equal(first.asked, 2);
  assert.equal(first.saved, 2, "two ideas for the cabin, none for the dentist");
  assert.deepEqual(moderated, [["Pack for the cabin", "Buy groceries for the cabin"]], "every idea moderated");
  const rows = [...memory.rows.values()];
  assert.deepEqual(rows.map(row => [row.title, row.forWho, row.dueDate, row.eventDate, row.eventAt]), [
    ["Pack for the cabin", "kids", "2026-12-17", "2026-12-18", null],
    ["Buy groceries for the cabin", "parents", "2026-12-17", "2026-12-18", null],
  ], "due the day before");
  assert.equal(memory.answers.size, 2, "the dentist's 'nothing' is cached too");

  const again = await suggester.run(1, events, people, ZONE, NOW);
  assert.equal(model.calls.length, 1, "answered events aren't asked again");
  assert.equal(again.saved, 0, "and their ideas aren't stored twice");

  // The same trip next month: no new call, new ideas for that weekend.
  const nextMonth = new Date("2027-01-13T15:00:00Z");
  const later = await suggester.run(1, [ev({ id: "Family:uid-1:2027-01-15", start: "2027-01-15", end: "2027-01-18" })], people, ZONE, nextMonth);
  assert.equal(model.calls.length, 1, "cached by content");
  assert.equal(later.saved, 2);
}

{
  // Moderation down: nothing kept, asked again later.
  const memory = memoryStore();
  const model = fakeModel(cabinIdeas);
  let down = true;
  const suggester = createSuggester({ client: () => model.client, store: memory.store, limits: limits(), warn: quietWarn,
    moderate: async texts => { if (down) throw new Error("moderation down"); return texts.map(() => false); } });
  const result = await suggester.run(1, [cabin], people, ZONE, NOW);
  assert.equal(result.saved, 0);
  assert.equal(memory.answers.size, 0, "fails closed: no answer kept");
  down = false;
  assert.equal((await suggester.run(1, [cabin], people, ZONE, NOW)).saved, 2, "asked again next run");
  assert.equal(model.calls.length, 2);
}

{
  // A flagged idea is dropped, the rest kept.
  const memory = memoryStore();
  const model = fakeModel(cabinIdeas);
  const suggester = createSuggester({ client: () => model.client, store: memory.store, limits: limits(), warn: quietWarn,
    moderate: async texts => texts.map(text => /groceries/.test(text)) });
  await suggester.run(1, [cabin], people, ZONE, NOW);
  assert.deepEqual([...memory.rows.values()].map(row => row.title), ["Pack for the cabin"]);
}

{
  // The model failing or answering junk: nothing stored, nothing thrown.
  for (const reply of [() => new Error("timeout"), () => ({ events: [{ n: 1, ideas: [{ title: "<script>", for: "kids", memberIds: [] }] }] })]) {
    const memory = memoryStore();
    const model = fakeModel(reply);
    const suggester = createSuggester({ client: () => model.client, store: memory.store, limits: limits(), warn: quietWarn, moderate: async texts => texts.map(() => false) });
    const result = await suggester.run(1, [cabin], people, ZONE, NOW);
    assert.equal(result.saved, 0);
  }
}

{
  // Caps: 4 calls a day per household, then nothing until tomorrow; another household still has its own.
  const memory = memoryStore();
  const model = fakeModel(() => ({ events: [] }));
  const suggester = createSuggester({ client: () => model.client, store: memory.store, limits: limits(), warn: quietWarn, moderate: async texts => texts.map(() => false) });
  for (let i = 0; i < 6; i++) await suggester.run(1, [ev({ id: `e${i}`, title: `Trip ${i}` })], people, ZONE, NOW);
  assert.equal(model.calls.length, 4, "4 calls a day per household");
  const capped = await suggester.run(1, [ev({ id: "e9", title: "Trip 9" })], people, ZONE, NOW);
  assert.equal(capped.capped, true);
  await suggester.run(2, [ev({ id: "x", title: "Trip X" })], people, ZONE, NOW);
  assert.equal(model.calls.length, 5, "per household");
  await suggester.run(1, [ev({ id: "e9", title: "Trip 9" })], people, ZONE, new Date(NOW.getTime() + 86_400_001));
  assert.equal(model.calls.length, 6, "a day later");
}

{
  // No candidates: no call at all.
  const memory = memoryStore();
  const model = fakeModel(cabinIdeas);
  const suggester = createSuggester({ client: () => model.client, store: memory.store, limits: limits(), warn: quietWarn, moderate: async texts => texts.map(() => false) });
  await suggester.run(1, [ev({ kind: "work" }), ev({ start: "2026-12-16", end: "2026-12-17" })], people, ZONE, NOW);
  assert.equal(model.calls.length, 0);
}

console.log("calendar-suggestions tests passed");

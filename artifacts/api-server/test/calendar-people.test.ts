import assert from "node:assert/strict";
import {
  FAMILY_ID,
  PEOPLE_KEY_PATTERN,
  isWholeFamily,
  peopleInCalendarName,
  collapseDuplicateParents,
  collapseIds,
  attendeeName,
  cleanDescription,
  contentKey,
  createPeopleAssigner,
  mergeDuplicates,
  looseTitle,
  sameEventTitle,
  peopleByName,
  seriesKey,
  type EventDetails,
  type PeopleStore,
  type Person,
  type StoredPeople,
} from "../src/lib/calendarPeople";
import type { SortingClient } from "../src/lib/calendarSorting";
import { SlidingWindowLimiter } from "../src/lib/voiceLimits";

const FAMILY: Person[] = [
  { id: 1, name: "AJ", role: "parent" },
  { id: 2, name: "Emily", role: "parent" },
  { id: 3, name: "Daphne", role: "child" },
  { id: 4, name: "Holden", role: "child" },
  { id: 5, name: "Brody", role: "child" },
];

function memoryStore() {
  const rows = new Map<string, StoredPeople>();
  const store: PeopleStore = {
    async load(householdId) {
      const out = new Map<string, StoredPeople>();
      for (const [id, value] of rows) if (id.startsWith(`${householdId}:`)) out.set(id.slice(String(householdId).length + 1), value);
      return out;
    },
    async save(householdId, key, value) {
      if (value.by === "ai" && rows.get(`${householdId}:${key}`)?.by === "parent") return;
      rows.set(`${householdId}:${key}`, value);
    },
    async remove(householdId, key) { rows.delete(`${householdId}:${key}`); },
  };
  return { store, rows };
}

// Stands in for the model: whoever is named in the title or (for kids) in the attendees.
function fakeClient(options: { fail?: boolean } = {}) {
  const calls: Array<Record<string, unknown>> = [];
  const client: SortingClient = {
    chat: {
      completions: {
        async create(body) {
          calls.push(body);
          if (options.fail) throw Object.assign(new Error("boom"), { status: 503 });
          const { people, events } = JSON.parse((body.messages as Array<{ content: string }>)[1].content) as {
            people: Array<{ id: number; name: string; role: string }>;
            events: Array<{ n: number; title: string; attendees: string[] }>;
          };
          return {
            choices: [{
              message: {
                content: JSON.stringify({
                  events: events.map(event => ({
                    n: event.n,
                    people: [...people.filter(p => event.title.includes(p.name) || (p.role === "child" && event.attendees.some(a => a.includes(p.name)))).map(p => p.id), 999],
                    everyone: event.title.includes("Church"),
                  })),
                }),
              },
            }],
          };
        },
      },
    },
  };
  return { client, calls };
}

const URL_A = "https://calendar.example.com/secret-a.ics";
const URL_B = "https://calendar.example.com/secret-b.ics";

function event(url: string, title: string, options: { uid?: string; description?: string; attendees?: string[]; calendar?: string; start?: string } = {}) {
  const details: EventDetails = { description: options.description ?? "", attendees: options.attendees ?? [] };
  const uid = options.uid ?? title;
  return {
    title,
    start: options.start ?? "2026-12-14T23:00:00.000Z",
    allDay: false,
    calendar: options.calendar ?? "Family",
    seriesKey: seriesKey(url, uid),
    contentKey: contentKey(url, uid, title, details),
    details,
  };
}

const limitsOf = (perDay: number) => [{ limiter: new SlidingWindowLimiter(perDay, 24 * 60 * 60_000), perHousehold: true }];

// Helpers
{
  assert.match(seriesKey(URL_A, "uid-1"), PEOPLE_KEY_PATTERN);
  assert.equal(seriesKey(URL_A, "uid-1").slice(0, 12), contentKey(URL_A, "uid-1", "x", { description: "", attendees: [] }).slice(0, 12), "same calendar tag");
  assert.notEqual(contentKey(URL_A, "u", "Show", { description: "", attendees: [] }), contentKey(URL_A, "u", "Show", { description: "", attendees: ["Daphne"] }), "attendees change the content key");
  assert.equal(attendeeName({ params: { CN: "Daphne Pettersen" }, val: "mailto:d@example.com" }), "Daphne Pettersen");
  assert.equal(attendeeName("mailto:holden.p@example.com"), "holden p", "never the domain");
  assert.equal(attendeeName({ params: { CN: "d@example.com" }, val: "mailto:d@example.com" }), "d", "Google's address-as-name");
  assert.equal(attendeeName({ params: { CN: "Smith, John (john.smith@corp.com)" }, val: "mailto:john.smith@corp.com" }), "Smith, John john smith");
  for (const value of ["zoom.us/j/123?pwd=abc", "meet.google.com/abc-defg-hij", "www.example.com", "Passcode: 482913", "Dial +1 312-555-0199 ##"]) {
    const cleaned = cleanDescription(`Bring skates. ${value}`);
    assert.ok(!/\d{3}|zoom|meet\.google|www\./.test(cleaned), `${value} -> ${cleaned}`);
  }
  assert.equal(cleanDescription("Join https://meet.example.com/abc or mail a@b.com. Bring skates!"), "Join or mail Bring skates!");
  assert.deepEqual(peopleByName({ title: "Daphne's recital", details: { description: "", attendees: [] } }, FAMILY), [3]);
  assert.deepEqual(peopleByName({ title: "Brody & Holden swim", details: { description: "", attendees: [] } }, FAMILY), [4, 5]);
  assert.deepEqual(peopleByName({ title: "Ajax game", details: { description: "", attendees: [] } }, FAMILY), [], "whole words only");
}

// The example: Emily added Daphne to the Rudolph show. It's Daphne's, not Emily's.
{
  const { store } = memoryStore();
  const { client, calls } = fakeClient();
  const assigner = createPeopleAssigner({ client: () => client, store, warn: () => undefined });
  const show = event(URL_A, "Rudolph show", { attendees: ["Emily", "Daphne"], description: "Tickets: https://tix.example.com/x" });
  const [result] = await assigner.assign(1, FAMILY, [show], 1_000);
  assert.deepEqual(result, { memberIds: [3], by: "ai" }, "Daphne only; unknown ids from the model are dropped");
  const sent = JSON.stringify(calls[0]);
  assert.ok(!sent.includes("secret-a") && !sent.includes("calendar.example.com"), "no calendar link");
  assert.ok(!sent.includes("tix.example.com"), "no links from descriptions");
  const system = (calls[0].messages as Array<{ role: string; content: string }>)[0];
  assert.equal(system.role, "system");
  assert.ok(!system.content.includes("Rudolph") && !system.content.includes("Daphne"), "household data only in the user message");
}

// The app's month view (askAi false): name rules only, no AI call.
{
  const { store } = memoryStore();
  const { client, calls } = fakeClient();
  const assigner = createPeopleAssigner({ client: () => client, store, warn: () => undefined });
  const [result] = await assigner.assign(1, FAMILY, [event(URL_A, "Daphne's recital", { uid: "month-1" })], 1_000, () => true, false);
  assert.equal(calls.length, 0, "never asks the AI");
  assert.deepEqual(result.memberIds, [3]);
}

// Cache: once per series; again only when the event changes; again when the people change.
{
  const { store } = memoryStore();
  const { client, calls } = fakeClient();
  const assigner = createPeopleAssigner({ client: () => client, store, warn: () => undefined });
  const practice = [
    event(URL_A, "Holden hockey", { uid: "h1", start: "2026-12-14T23:00:00.000Z" }),
    event(URL_A, "Holden hockey", { uid: "h1", start: "2026-12-16T23:00:00.000Z" }),
  ];
  await assigner.assign(1, FAMILY, practice, 1_000);
  assert.equal(calls.length, 1);
  assert.equal((JSON.parse((calls[0].messages as Array<{ content: string }>)[1].content) as { events: unknown[] }).events.length, 1, "a series is sent once");
  await assigner.assign(1, FAMILY, practice, 1_000);
  const restarted = createPeopleAssigner({ client: () => client, store, warn: () => undefined });
  assert.deepEqual(await restarted.assign(1, FAMILY, practice, 1_000), [{ memberIds: [4], by: "ai" }, { memberIds: [4], by: "ai" }]);
  assert.equal(calls.length, 1, "from memory, then from the table after a restart");

  await restarted.assign(1, FAMILY, [event(URL_A, "Holden hockey", { uid: "h1", description: "Now at the north rink" })], 1_000);
  assert.equal(calls.length, 2, "an edited event is read again");
  await restarted.assign(1, [...FAMILY, { id: 6, name: "Grandma", role: "parent" }], practice, 1_000);
  assert.equal(calls.length, 3, "a new person re-reads events");
}

// Batches never mix calendars; work events can be skipped.
{
  const { store } = memoryStore();
  const { client, calls } = fakeClient();
  const assigner = createPeopleAssigner({ client: () => client, store, warn: () => undefined });
  const events = [event(URL_A, "Daphne dance"), event(URL_B, "Brody swim"), event(URL_A, "Standup"), event(URL_B, "Client call")];
  const results = await assigner.assign(1, FAMILY, events, 1_000, item => !["Standup", "Client call"].includes(item.title));
  assert.equal(calls.length, 2, "one call per calendar");
  for (const call of calls) {
    const titles = (JSON.parse((call.messages as Array<{ content: string }>)[1].content) as { events: Array<{ title: string }> }).events.map(item => item.title);
    assert.equal(titles.length, 1);
    assert.ok(!titles.includes("Standup") && !titles.includes("Client call"));
  }
  assert.deepEqual(results.map(result => result.by), ["ai", "ai", "none", "none"]);
}

// Cap and failure: nothing is lost, names in the title still count, no text in logs, backoff.
{
  const { store } = memoryStore();
  const { client, calls } = fakeClient();
  const assigner = createPeopleAssigner({ client: () => client, store, limits: limitsOf(1), batchSize: 1, warn: () => undefined });
  const results = await assigner.assign(1, FAMILY, [event(URL_A, "Daphne recital"), event(URL_A, "Brody dentist")], 1_000);
  assert.equal(calls.length, 1, "over the cap after one call");
  assert.deepEqual(results, [{ memberIds: [3], by: "ai" }, { memberIds: [5], by: "name" }]);

  const failing = fakeClient({ fail: true });
  const logged: string[] = [];
  let clock = 1_000_000;
  const broken = createPeopleAssigner({ client: () => failing.client, store: memoryStore().store, warn: (m, c) => logged.push(`${m} ${c}`), now: () => clock });
  const secretEvent = [event(URL_A, "Holden secret surprise party", { attendees: ["Holden"] })];
  assert.deepEqual(await broken.assign(1, FAMILY, secretEvent, 1_000), [{ memberIds: [4], by: "name" }]);
  assert.ok(logged.length > 0 && logged.every(line => !line.includes("surprise") && !line.includes("Holden")));
  await broken.assign(1, FAMILY, secretEvent, 1_000);
  assert.equal(failing.calls.length, 1, "not retried right away");
  clock += 16 * 60_000;
  await broken.assign(1, FAMILY, secretEvent, 1_000);
  assert.equal(failing.calls.length, 2);
}

// A parent's choice wins, sticks through edits to the event, and can be undone.
{
  const { store, rows } = memoryStore();
  const { client } = fakeClient();
  const assigner = createPeopleAssigner({ client: () => client, store, warn: () => undefined });
  const show = event(URL_A, "Rudolph show", { uid: "r1", attendees: ["Emily", "Daphne"] });
  await assigner.assign(1, FAMILY, [show], 1_000);
  await assigner.correct(1, show.seriesKey, [3, 4]);
  assert.deepEqual(await assigner.assign(1, FAMILY, [show], 1_000), [{ memberIds: [3, 4], by: "parent" }]);
  const edited = event(URL_A, "Rudolph show (new time)", { uid: "r1", attendees: ["Emily", "Daphne"] });
  assert.deepEqual(await assigner.assign(1, FAMILY, [edited], 1_000), [{ memberIds: [3, 4], by: "parent" }], "sticks when edited");
  await store.save(1, show.seriesKey, { memberIds: [1], by: "ai" });
  assert.deepEqual(rows.get(`1:${show.seriesKey}`)?.memberIds, [3, 4], "the AI can't overwrite it");
  assert.deepEqual(await assigner.assign(1, FAMILY.filter(person => person.id !== 4), [show], 1_000), [{ memberIds: [3], by: "parent" }], "removed people drop out");
  await assigner.correct(1, show.seriesKey, null);
  assert.equal((await assigner.assign(1, FAMILY, [show], 1_000))[0].by, "ai");
  await assigner.correct(1, show.seriesKey, []);
  assert.deepEqual(await assigner.assign(1, FAMILY, [show], 1_000), [{ memberIds: [], by: "parent" }], "\"nobody in particular\" is a choice too");
}

// Item 3: the same event from two calendars shows once, with everyone's people.
{
  const base = { start: "2026-12-14T23:00:00.000Z", end: "2026-12-15T00:00:00.000Z", allDay: false };
  const merged = mergeDuplicates([
    { ...base, id: "a", title: "Rudolph show", calendar: "Emily", kind: "family" as const, people: [3] },
    { ...base, id: "b", title: "Swim", calendar: "Kids", kind: "family" as const, people: [5] },
    { ...base, id: "c", title: "rudolph  SHOW", calendar: "AJ work", kind: "work" as const, people: [3, 1] },
    { ...base, id: "d", title: "Rudolph show", start: "2026-12-15T23:00:00.000Z", calendar: "Emily", kind: "family" as const, people: [3] },
  ]);
  assert.deepEqual(merged.map(item => item.id), ["a", "b", "d"]);
  assert.deepEqual(merged[0].people, [3, 1]);
  assert.deepEqual(merged[0].calendars, ["Emily", "AJ work"]);
  assert.equal(merged[0].kind, "family", "family if any copy is");
  assert.deepEqual(mergeDuplicates([]), []);
  // A parent's choice on one copy beats the AI on the other (even "nobody in particular").
  const chosen = mergeDuplicates([
    { ...base, id: "a", title: "Show", calendar: "One", kind: "family" as const, people: [3, 4], peopleBy: "ai" as const },
    { ...base, id: "b", title: "Show", calendar: "Two", kind: "family" as const, people: [], peopleBy: "parent" as const },
    { ...base, id: "c", title: "Show", calendar: "Three", kind: "family" as const, people: [5], peopleBy: "name" as const },
  ]);
  assert.deepEqual(chosen[0].people, []);
  // Every copy's series is kept (each once, the first's first), so a choice made in the app can go on all of them.
  const copies = mergeDuplicates([
    { ...base, id: "a", title: "Show", calendar: "One", kind: "family" as const, people: [3], seriesKey: "s-one" },
    { ...base, id: "b", title: "Show", calendar: "Two", kind: "family" as const, people: [4], seriesKey: "s-two" },
    { ...base, id: "c", title: "Show", calendar: "One again", kind: "family" as const, people: [], seriesKey: "s-one" },
    { ...base, id: "d", title: "Swim", calendar: "One", kind: "family" as const, people: [] },
  ]);
  assert.deepEqual(copies.map(item => item.seriesKeys), [["s-one", "s-two"], []]);
  // The same choice on both copies (what the app saves) is that choice on the merged event.
  const both = mergeDuplicates([
    { ...base, id: "a", title: "Show", calendar: "One", kind: "family" as const, people: [FAMILY_ID], peopleBy: "parent" as const, seriesKey: "s-one" },
    { ...base, id: "b", title: "Show", calendar: "Two", kind: "family" as const, people: [FAMILY_ID], peopleBy: "parent" as const, seriesKey: "s-two" },
  ]);
  assert.deepEqual(both[0].people, [FAMILY_ID]);
  assert.equal(both[0].peopleBy, "parent");
  // The same breakfast typed a little differently on two calendars is one event.
  assert.equal(looseTitle("PTO Breakfast! 🥞"), "pto breakfast");
  assert.equal(looseTitle("Café night"), "cafe night");
  assert.equal(sameEventTitle("PTO Breakfast", "pto breakfast 🥞"), true);
  assert.equal(sameEventTitle("PTO Breakfast", "PTO Breakfast - Oak Ridge"), true, "one is the other plus more");
  assert.equal(sameEventTitle("Swim", "Swim lessons"), false, "a short one-word title doesn't swallow others");
  assert.equal(sameEventTitle("PTO Breakfast", "PTO Breakfast Club meeting planning"), true);
  assert.equal(sameEventTitle("Hockey", "Hockeyfest"), false, "whole words only");
  const pto = mergeDuplicates([
    { ...base, id: "a", title: "PTO Breakfast", calendar: "School", kind: "family" as const, people: [] },
    { ...base, id: "b", title: "PTO breakfast 🥞", calendar: "Emily", kind: "family" as const, people: [2] },
    { ...base, id: "c", title: "PTO Breakfast", start: "2026-12-15T23:00:00.000Z", calendar: "Emily", kind: "family" as const, people: [] },
  ]);
  assert.deepEqual(pto.map(item => item.id), ["a", "c"], "same start merges; another time doesn't");
  assert.deepEqual(pto[0].calendars, ["School", "Emily"]);
  assert.equal(pto[0].title, "PTO Breakfast", "the first copy's title");
}

// The whole family, and calendars named after people.
{
  assert.deepEqual(peopleInCalendarName("Emily and Aj", FAMILY), [2, 1]);
  assert.deepEqual(peopleInCalendarName("AJ & Emily", FAMILY), [1, 2]);
  assert.deepEqual(peopleInCalendarName("Brody's games", FAMILY), [5]);
  assert.deepEqual(peopleInCalendarName("Family", FAMILY), []);
  assert.deepEqual(peopleInCalendarName("Emily work", FAMILY), [], "anything but names: nobody");
  assert.deepEqual(peopleInCalendarName("", FAMILY), []);
  assert.equal(isWholeFamily([FAMILY_ID], FAMILY), true);
  assert.equal(isWholeFamily([1, 2, 3, 4, 5], FAMILY), true, "everyone picked one by one");
  assert.equal(isWholeFamily([1, 2, 3, 4, 5], [...FAMILY, { id: 9, name: "Rex", role: "pet" }]), true, "pets don't count");
  assert.equal(isWholeFamily([1, 2], FAMILY), false);
  assert.equal(isWholeFamily([1], [{ id: 1, name: "AJ", role: "parent" }]), false, "one person is never Family");

  const { store } = memoryStore();
  const { client } = fakeClient();
  const assigner = createPeopleAssigner({ client: () => client, store, warn: () => undefined });
  const church = event(URL_A, "Church");
  const date = event(URL_B, "Dinner reservation", { calendar: "Emily and Aj" });
  const brody = event(URL_B, "Brody dentist", { calendar: "Emily and Aj" });
  const result = await assigner.assign(1, FAMILY, [church, date, brody], 1_000);
  assert.deepEqual(result[0], { memberIds: [FAMILY_ID], by: "ai" }, "the AI picks Family for church");
  assert.deepEqual(result[1], { memberIds: [2, 1], by: "calendar" }, "nobody named: the calendar's people");
  assert.deepEqual(result[2], { memberIds: [5], by: "ai" }, "someone named wins over the calendar's name");

  // A parent can pick Family; it survives a reload.
  await assigner.correct(1, date.seriesKey, [FAMILY_ID]);
  const [picked] = await assigner.assign(1, FAMILY, [date], 1_000);
  assert.deepEqual(picked, { memberIds: [FAMILY_ID], by: "parent" });

  // The same event, once as Family and once for one person, is Family.
  const base = { start: "2026-12-14T23:00:00.000Z", end: null, allDay: false };
  const [merged] = mergeDuplicates([
    { ...base, id: "a", title: "Church", calendar: "One", kind: "family" as const, people: [FAMILY_ID], peopleBy: "ai" as const },
    { ...base, id: "b", title: "Church", calendar: "Emily and Aj", kind: "family" as const, people: [2, 1], peopleBy: "calendar" as const },
  ]);
  assert.equal(isWholeFamily(merged.people, FAMILY), true);
}

// "AJ" / "AJ Pettersen" and "Emily" / "Emily Pettersen" show as one person each until merged.
{
  const people: Person[] = [
    { id: 17, name: "Brody", role: "child" }, { id: 19, name: "AJ", role: "parent" }, { id: 20, name: "Emily", role: "parent" },
    { id: 22, name: "AJ Pettersen", role: "parent" }, { id: 23, name: "Emily Pettersen", role: "parent" },
    { id: 30, name: "Emily", role: "child" },
  ];
  const shown = collapseDuplicateParents(people);
  assert.deepEqual(shown.people.map(person => person.id), [17, 19, 20, 30], "oldest copy of each parent, kids untouched");
  assert.deepEqual(collapseIds([22, 19, 23, 17], shown.idOf), [19, 20, 17], "the copies become one, in order");
  assert.ok(isWholeFamily(collapseIds([17, 22, 23, 30], shown.idOf), shown.people), "both parents (either copy) and the kids are the whole family");
  const twoSams = collapseDuplicateParents([{ id: 1, name: "Sam Smith", role: "parent" }, { id: 2, name: "Sam Jones", role: "parent" }]);
  assert.equal(twoSams.people.length, 2, "two different parents who share a first name stay two");
}

console.log("calendar people tests passed");

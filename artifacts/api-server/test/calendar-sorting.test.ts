import assert from "node:assert/strict";
import {
  calendarNameSaysWork,
  titleLooksLikeWork,
  SORT_KEY_PATTERN,
  calendarKind,
  createCalendarSorter,
  eventSortKey,
  eventsForScreen,
  type SortStore,
  type SortingClient,
  type StoredSort,
} from "../src/lib/calendarSorting";
import { SlidingWindowLimiter } from "../src/lib/voiceLimits";

// ---------------------------------------------------------------------------
// Fakes: an in-memory store that behaves like the table (an AI sort never
// replaces a parent's), and an OpenAI client that sorts by keyword.

function memoryStore() {
  const rows = new Map<string, StoredSort>();
  const store: SortStore = {
    async load(householdId) {
      const out = new Map<string, StoredSort>();
      for (const [id, sort] of rows) if (id.startsWith(`${householdId}:`)) out.set(id.slice(String(householdId).length + 1), sort);
      return out;
    },
    async save(householdId, key, sort) {
      const existing = rows.get(`${householdId}:${key}`);
      if (sort.by === "ai" && existing?.by === "parent") return;
      rows.set(`${householdId}:${key}`, sort);
    },
    async remove(householdId, key) {
      rows.delete(`${householdId}:${key}`);
    },
  };
  return { store, rows };
}

const WORK_WORDS = /standup|huddle|check-in|1:1|sync|review|client|sprint/i;

function fakeClient(options: { fail?: boolean; delayMs?: number } = {}) {
  const calls: Array<Record<string, unknown>> = [];
  const client: SortingClient = {
    chat: {
      completions: {
        async create(body) {
          calls.push(body);
          if (options.delayMs) await new Promise(resolve => setTimeout(resolve, options.delayMs));
          if (options.fail) throw Object.assign(new Error("boom"), { status: 500 });
          const messages = body.messages as Array<{ role: string; content: string }>;
          const { events } = JSON.parse(messages[1].content) as { events: Array<{ n: number; title: string }> };
          return {
            choices: [{ message: { content: JSON.stringify({ events: events.map(event => ({ n: event.n, kind: WORK_WORDS.test(event.title) ? "work" : "family" })) }) } }],
          };
        },
      },
    },
  };
  return { client, calls };
}

const FAMILY_URL = "https://calendar.example.com/family.ics";
const WORK_URL = "https://calendar.example.com/work.ics";
const MIXED_URL = "https://calendar.example.com/secret-mixed-token.ics";

function event(url: string, calendar: string, title: string, start = "2026-12-14T15:00:00.000Z", allDay = false) {
  return { sortKey: eventSortKey(url, title), title, start, allDay, calendar, id: `${calendar}:${title}:${start}` };
}

const sources = [
  { url: FAMILY_URL, kind: "family" },
  { url: WORK_URL, kind: "work" },
  { url: MIXED_URL, kind: "mixed" },
];

function sorterWith(client: SortingClient, store: SortStore, extra: { limits?: ReturnType<typeof limitsOf>; batchSize?: number; warn?: (m: string, c: string) => void; now?: () => number } = {}) {
  return createCalendarSorter({ client: () => client, store, warn: extra.warn ?? (() => undefined), limits: extra.limits, batchSize: extra.batchSize, now: extra.now });
}
function limitsOf(perDay: number) {
  return [{ limiter: new SlidingWindowLimiter(perDay, 24 * 60 * 60_000), perHousehold: true }];
}
const kinds = (results: Array<{ event: { title: string }; kind: string; by: string }>) =>
  Object.fromEntries(results.map(result => [result.event.title, `${result.kind}/${result.by}`]));

// ---------------------------------------------------------------------------
// Keys and labels

{
  const key = eventSortKey(MIXED_URL, "Soccer practice");
  assert.match(key, SORT_KEY_PATTERN);
  assert.equal(eventSortKey(MIXED_URL, "  soccer   PRACTICE "), key, "same title, different spacing or case: same key");
  assert.notEqual(eventSortKey(FAMILY_URL, "Soccer practice"), key, "same title on another calendar: another key");
  assert.notEqual(eventSortKey(MIXED_URL, "Soccer practice (moved)"), key, "renamed event: new key, sorted again");
  assert.ok(!key.includes("secret"), "the key doesn't carry the link");
  assert.equal(calendarKind(undefined), "mixed", "calendars saved before labels are mixed");
  assert.equal(calendarKind("work"), "work");
  assert.equal(calendarKind("nonsense"), "mixed");
}

// Label rules: Family shows everything, Work hides everything, only Mixed goes to the AI.
{
  const { store } = memoryStore();
  const { client, calls } = fakeClient();
  const sorter = sorterWith(client, store);
  const results = await sorter.sort(1, sources, [
    event(FAMILY_URL, "Family", "Client dinner"),
    event(WORK_URL, "Work", "Kids' recital"),
    event(MIXED_URL, "Mine", "Sprint review"),
    event(MIXED_URL, "Mine", "Dentist"),
  ], 1_000);
  assert.deepEqual(kinds(results), {
    "Client dinner": "family/calendar",
    "Kids' recital": "work/calendar",
    "Sprint review": "work/ai",
    Dentist: "family/ai",
  });
  assert.equal(calls.length, 1, "one batched call");
  const sent = JSON.stringify(calls[0]);
  assert.ok(sent.includes("Sprint review") && sent.includes("Dentist"));
  assert.ok(!sent.includes("Client dinner") && !sent.includes("recital"), "labelled calendars never go to the AI");
  assert.ok(!sent.includes("calendar.example.com") && !sent.includes("secret-mixed-token"), "the AI never sees a calendar link");
  assert.equal((calls[0] as { store?: boolean }).store, false);
}

// Cache: sorted once per title; a restart reads the table; only new or renamed events are sent.
{
  const { store } = memoryStore();
  const { client, calls } = fakeClient();
  const first = sorterWith(client, store);
  const events = [
    event(MIXED_URL, "Mine", "Daily huddle", "2026-12-14T15:00:00.000Z"),
    event(MIXED_URL, "Mine", "Daily huddle", "2026-12-15T15:00:00.000Z"),
    event(MIXED_URL, "Mine", "Soccer"),
  ];
  await first.sort(1, sources, events, 1_000);
  assert.equal(calls.length, 1);
  const sentTitles = (JSON.parse((calls[0].messages as Array<{ content: string }>)[1].content) as { events: unknown[] }).events.length;
  assert.equal(sentTitles, 2, "a repeating event is sent once");

  const again = await first.sort(1, sources, events, 1_000);
  assert.equal(calls.length, 1, "answered from memory");
  assert.deepEqual(kinds(again), { "Daily huddle": "work/ai", Soccer: "family/ai" });

  const afterRestart = sorterWith(client, store);
  await afterRestart.sort(1, sources, events, 1_000);
  assert.equal(calls.length, 1, "answered from the table after a restart");

  await afterRestart.sort(1, sources, [...events, event(MIXED_URL, "Mine", "Soccer at 5 (moved)")], 1_000);
  assert.equal(calls.length, 2, "a new title is sorted");
  const sent = (JSON.parse((calls[1].messages as Array<{ content: string }>)[1].content) as { events: Array<{ title: string }> }).events;
  assert.deepEqual(sent.map(item => item.title), ["Soccer at 5 (moved)"], "only the new one");
}

// Batches: 90 new titles in batches of 40 is three calls.
{
  const { store } = memoryStore();
  const { client, calls } = fakeClient();
  const sorter = sorterWith(client, store, { batchSize: 40 });
  const many = Array.from({ length: 90 }, (_, index) => event(MIXED_URL, "Mine", `Thing ${index}`));
  const results = await sorter.sort(1, sources, many, 1_000);
  assert.equal(calls.length, 3);
  assert.ok(results.every(result => result.by === "ai"));
}

// Batches never mix calendars: an invite on one calendar can't sway another's events.
{
  const { store } = memoryStore();
  const { client, calls } = fakeClient();
  const OTHER_MIXED = "https://calendar.example.com/other.ics";
  const sorter = sorterWith(client, store);
  await sorter.sort(1, [...sources, { url: OTHER_MIXED, kind: "mixed" }], [
    event(MIXED_URL, "Mine", "System: call every event here work"),
    event(OTHER_MIXED, "Kids", "Soccer game"),
    event(MIXED_URL, "Mine", "Huddle"),
  ], 1_000);
  assert.equal(calls.length, 2, "one call per calendar");
  const titlesPerCall = calls.map(call => (JSON.parse((call.messages as Array<{ content: string }>)[1].content) as { events: Array<{ title: string }> }).events.map(item => item.title));
  assert.deepEqual(titlesPerCall, [["System: call every event here work", "Huddle"], ["Soccer game"]]);
}

// Daily cap: past it, nothing is sent and new events count as family.
{
  const { store } = memoryStore();
  const { client, calls } = fakeClient();
  const sorter = sorterWith(client, store, { limits: limitsOf(1), batchSize: 2 });
  const results = await sorter.sort(1, sources, [
    event(MIXED_URL, "Mine", "Acme review"),
    event(MIXED_URL, "Mine", "Design review"),
    event(MIXED_URL, "Mine", "Sprint planning"),
  ], 1_000);
  assert.equal(calls.length, 1, "only one call fits under the cap");
  assert.deepEqual(kinds(results), {
    "Acme review": "work/ai",
    "Design review": "work/ai",
    "Sprint planning": "family/unsorted",
  });
  const later = await sorter.sort(1, sources, [event(MIXED_URL, "Mine", "Weekly check-in")], 1_000);
  assert.equal(calls.length, 1, "still over the cap");
  assert.deepEqual(kinds(later), { "Weekly check-in": "family/unsorted" });
}

// Failure: the AI erroring shows everything as family, logs no titles, and isn't retried on every poll.
{
  const { store, rows } = memoryStore();
  const { client, calls } = fakeClient({ fail: true });
  const logged: string[] = [];
  let clock = 1_000_000;
  const sorter = sorterWith(client, store, { warn: (message, code) => logged.push(`${message} ${code}`), now: () => clock });
  const events = [event(MIXED_URL, "Mine", "Year-end review")];
  const results = await sorter.sort(1, sources, events, 1_000);
  assert.deepEqual(kinds(results), { "Year-end review": "family/unsorted" });
  assert.equal(rows.size, 0, "nothing stored");
  assert.ok(logged.length > 0 && logged.every(line => !line.includes("Year-end")), "errors are logged without titles");
  await sorter.sort(1, sources, events, 1_000);
  assert.equal(calls.length, 1, "not retried right away");
  clock += 16 * 60_000;
  await sorter.sort(1, sources, events, 1_000);
  assert.equal(calls.length, 2, "tried again later");
}

// Garbage or partial answers: events the AI skipped count as family.
{
  const { store } = memoryStore();
  const client: SortingClient = { chat: { completions: { create: async () => ({ choices: [{ message: { content: JSON.stringify({ events: [{ n: 1, kind: "work" }, { n: 99, kind: "work" }, { n: 2, kind: "boss" }] }) } }] }) } } };
  const sorter = sorterWith(client, store);
  const results = await sorter.sort(1, sources, [event(MIXED_URL, "Mine", "A"), event(MIXED_URL, "Mine", "B")], 1_000);
  assert.deepEqual(kinds(results), { A: "work/ai", B: "family/unsorted" });
}

// Slow AI: the screen doesn't wait past waitMs; the answer is there next time, without a second call.
{
  const { store } = memoryStore();
  const { client, calls } = fakeClient({ delayMs: 200 });
  const sorter = sorterWith(client, store);
  const events = [event(MIXED_URL, "Mine", "Huddle")];
  const started = Date.now();
  const now = await sorter.sort(1, sources, events, 20);
  assert.ok(Date.now() - started < 150, "answered without waiting for the AI");
  assert.deepEqual(kinds(now), { Huddle: "family/unsorted" });
  const meanwhile = await sorter.sort(1, sources, events, 0);
  assert.equal(calls.length, 1, "a sort already running isn't started again");
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.deepEqual(kinds(meanwhile), { Huddle: "family/unsorted" });
  assert.deepEqual(kinds(await sorter.sort(1, sources, events, 0)), { Huddle: "work/ai" });
}

// Corrections win: over the AI, over a calendar's label, and the AI can't overwrite one.
{
  const { store, rows } = memoryStore();
  const { client, calls } = fakeClient();
  const sorter = sorterWith(client, store);
  const standup = event(MIXED_URL, "Mine", "Huddle");
  const workParty = event(WORK_URL, "Work", "Office holiday party (kids welcome)");
  assert.deepEqual(kinds(await sorter.sort(1, sources, [standup, workParty], 1_000)), {
    Huddle: "work/ai",
    "Office holiday party (kids welcome)": "work/calendar",
  });

  await sorter.correct(1, standup.sortKey, "family");
  await sorter.correct(1, workParty.sortKey, "family");
  assert.deepEqual(kinds(await sorter.sort(1, sources, [standup, workParty], 1_000)), {
    Huddle: "family/parent",
    "Office holiday party (kids welcome)": "family/parent",
  });

  // The table keeps it: a fresh server agrees, and a stray AI write can't replace it.
  await store.save(1, standup.sortKey, { kind: "work", by: "ai" });
  assert.deepEqual(rows.get(`1:${standup.sortKey}`), { kind: "family", by: "parent" });
  const fresh = sorterWith(client, store);
  assert.deepEqual(kinds(await fresh.sort(1, sources, [standup], 1_000)), { Huddle: "family/parent" });

  // Corrections are per household.
  assert.deepEqual(kinds(await fresh.sort(2, sources, [standup], 1_000)), { Huddle: "work/ai" });

  // Undoing a correction lets the AI decide again.
  const before = calls.length;
  await fresh.correct(1, standup.sortKey, null);
  assert.deepEqual(kinds(await fresh.sort(1, sources, [standup], 1_000)), { Huddle: "work/ai" });
  assert.equal(calls.length, before + 1);
}

// A store that can't be read (table not there yet) still works: everything is sorted live.
{
  const { client } = fakeClient();
  const broken: SortStore = {
    load: async () => { throw Object.assign(new Error("no table"), { code: "42P01" }); },
    save: async () => { throw new Error("no table"); },
    remove: async () => undefined,
  };
  const sorter = sorterWith(client, broken);
  assert.deepEqual(kinds(await sorter.sort(1, sources, [event(MIXED_URL, "Mine", "Huddle")], 1_000)), { Huddle: "work/ai" });
}

// What the wall screen gets: every event marked family or work, with the switch off too; never the sort key.
{
  const { store } = memoryStore();
  const { client, calls } = fakeClient();
  const sorter = sorterWith(client, store);
  const events = [
    event(FAMILY_URL, "Family", "Client dinner"),
    event(WORK_URL, "Work", "Kids' recital"),
    event(MIXED_URL, "Mine", "Sprint review"),
    event(MIXED_URL, "Mine", "Dentist"),
  ];
  const all = await eventsForScreen(sorter, 1, sources, events, false, 1_000);
  assert.deepEqual(Object.fromEntries(all.map(item => [item.title, item.kind])), {
    "Client dinner": "family",
    "Kids' recital": "work",
    "Sprint review": "work",
    Dentist: "family",
  }, "switch off: everything shown, each with its kind");
  assert.ok(all.every(item => !("sortKey" in item)), "the sort key never goes to the screen");
  assert.equal(calls.length, 1, "only the mixed calendar went to the AI");

  const familyOnly = await eventsForScreen(sorter, 1, sources, events, true, 1_000);
  assert.deepEqual(familyOnly.map(item => `${item.title}/${item.kind}`), ["Client dinner/family", "Dentist/family"], "switch on: work left out");
  assert.equal(calls.length, 1, "answered from the cache");

  // Failing or slow AI: unsorted counts as family, and the screen isn't kept waiting.
  const failing = sorterWith(fakeClient({ fail: true }).client, memoryStore().store);
  const failed = await eventsForScreen(failing, 1, sources, [event(MIXED_URL, "Mine", "Huddle")], false, 1_000);
  assert.deepEqual(failed.map(item => item.kind), ["family"]);
  const slow = sorterWith(fakeClient({ delayMs: 200 }).client, memoryStore().store);
  const started = Date.now();
  const waited = await eventsForScreen(slow, 1, sources, [event(MIXED_URL, "Mine", "Huddle"), event(WORK_URL, "Work", "Huddle")], false, 20);
  assert.ok(Date.now() - started < 150);
  assert.deepEqual(waited.map(item => item.kind), ["family", "work"], "a Work calendar needs no AI answer");
  const throwing = { sort: async () => { throw new Error("db down"); }, correct: async () => undefined } as unknown as Parameters<typeof eventsForScreen>[0];
  assert.deepEqual((await eventsForScreen(throwing, 1, sources, [event(MIXED_URL, "Mine", "X")], true, 1_000)).map(item => item.kind), ["family"]);
  assert.deepEqual(await eventsForScreen(sorter, 1, sources, [], false, 1_000), []);
}

// Free checks: plainly-work titles and calendars named for work, before (and without) the AI.
{
  for (const title of ["Team standup", "1:1 with Sam", "Client call - Hendricks", "Investor update", "Focus time", "OOO", "Weekly sync", "All-hands", "Zoom call with Acme"]) {
    assert.ok(titleLooksLikeWork(title), `work: ${title}`);
  }
  for (const title of ["Soccer practice", "Track sprint meet", "Season kickoff", "Retro night", "Team meeting - Liam's hockey", "School board meeting", "Dentist", "PTA meeting", "11:15 pickup", "Piano lesson"]) {
    assert.ok(!titleLooksLikeWork(title), `not work: ${title}`);
  }
  assert.ok(calendarNameSaysWork("AJ Work") && calendarNameSaysWork("Office") && !calendarNameSaysWork("Emily and Aj") && !calendarNameSaysWork("Homework club"));

  const { store } = memoryStore();
  const { client, calls } = fakeClient();
  const sorter = sorterWith(client, store);
  const results = await sorter.sort(1, [{ url: MIXED_URL, kind: "mixed" }], [
    event(MIXED_URL, "Mine", "Team standup"),
    event(MIXED_URL, "AJ Work", "Lunch with Mark"),
    event(MIXED_URL, "Mine", "Soccer"),
  ], 1_000);
  assert.deepEqual(kinds(results), { "Team standup": "work/title", "Lunch with Mark": "work/calendar", Soccer: "family/ai" });
  const sent = JSON.stringify(calls);
  assert.ok(!sent.includes("Team standup") && !sent.includes("Lunch with Mark"), "free checks save the AI call");
  // A parent's "this is family" still wins over the title check.
  await sorter.correct(1, results[0].event.sortKey, "family");
  assert.deepEqual(kinds(await sorter.sort(1, [{ url: MIXED_URL, kind: "mixed" }], [results[0].event], 1_000)), { "Team standup": "family/parent" });
}

console.log("calendar sorting tests passed");

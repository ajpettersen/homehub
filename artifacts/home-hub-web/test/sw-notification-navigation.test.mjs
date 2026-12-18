import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");
const listeners = new Map();
let openedUrl = null;

const self = {
  registration: {
    scope: "https://example.test/home-hub-web/",
    showNotification() {},
  },
  location: {
    origin: "https://example.test",
  },
  clients: {
    claim() {},
    async matchAll() {
      return [];
    },
    async openWindow(url) {
      openedUrl = url;
    },
  },
  addEventListener(type, listener) {
    listeners.set(type, listener);
  },
  skipWaiting() {},
};

vm.runInNewContext(source, {
  self,
  URL,
  Map,
  Set,
  caches: {
    async keys() {
      return [];
    },
    async delete() {},
  },
});

async function clickNotification(url) {
  openedUrl = null;
  let completion;
  listeners.get("notificationclick")({
    notification: {
      data: { url },
      close() {},
    },
    waitUntil(promise) {
      completion = promise;
    },
  });
  await completion;
  return openedUrl;
}

assert.equal(
  await clickNotification("/maintenance"),
  "https://example.test/home-hub-web/properties",
  "legacy maintenance notifications should open Properties",
);
assert.equal(
  await clickNotification("/tasks?from=notification"),
  "https://example.test/home-hub-web/tasks?from=notification",
  "notification routes should stay inside the artifact base path",
);
assert.equal(
  await clickNotification("/tasks?view=maintenance"),
  "https://example.test/home-hub-web/tasks?view=maintenance",
  "maintenance notifications should open the maintenance view inside Tasks",
);
assert.equal(
  await clickNotification("https://example.test/home-hub-web/workouts#history"),
  "https://example.test/home-hub-web/workouts#history",
  "already-scoped notification URLs should remain intact",
);
assert.equal(
  await clickNotification("https://malicious.example/tasks"),
  "https://example.test/home-hub-web/",
  "off-site notification targets should fall back to HomeHub",
);
assert.equal(
  await clickNotification("/removed-route"),
  "https://example.test/home-hub-web/",
  "unknown notification routes should fall back to HomeHub",
);

// Parents' alerts (api-server lib/parentAlertRules.ts) open Home, Settings, Kitchen or Kids.
for (const [url, expected] of [
  ["/", "https://example.test/home-hub-web/"],
  ["/settings?section=spotify", "https://example.test/home-hub-web/settings?section=spotify"],
  ["/meals?view=shopping", "https://example.test/home-hub-web/meals?view=shopping"],
  ["/kids?view=points", "https://example.test/home-hub-web/kids?view=points"],
  ["/home-check/start/7", "https://example.test/home-hub-web/home-check/start/7"],
]) {
  assert.equal(await clickNotification(url), expected, `parent alert opens ${url}`);
}
assert.equal(await clickNotification("/settings/../../evil"), "https://example.test/home-hub-web/", "only whole known routes");
for (const odd of ["/home-check/start/7/photos", "/home-check/start/abc", "/home-check/start/0", "/home-check/7", "/home-check/start/", "/home-check/start/7/../../settings/x", "/home-check/start/12345678901"]) {
  assert.equal(await clickNotification(odd), "https://example.test/home-hub-web/", `${odd} falls back to Home`);
}

console.log("Service worker notification navigation test passed");
// "Mark your workout" reminders: buttons answer in place; a failed answer
// (signed out, already marked) opens the page instead.
{
  const workerListeners = new Map();
  const shown = [];
  const fetched = [];
  let fetchOk = true;
  let opened = null;
  const worker = {
    registration: { scope: "https://example.test/", showNotification(title, options) { shown.push({ title, options }); } },
    location: { origin: "https://example.test" },
    clients: { claim() {}, async matchAll() { return []; }, async openWindow(url) { opened = url; } },
    addEventListener(type, listener) { workerListeners.set(type, listener); },
    skipWaiting() {},
  };
  vm.runInNewContext(source, {
    self: worker, URL, Map, Set, JSON, Number,
    Notification: { maxActions: 2 },
    caches: { async keys() { return []; }, async delete() {} },
    async fetch(url, init) { fetched.push({ url, init }); return { ok: fetchOk }; },
  });
  const push = async (payload) => {
    let done;
    workerListeners.get("push")({ data: { json: () => payload }, waitUntil(promise) { done = promise; } });
    await done;
    return shown.at(-1).options;
  };
  const click = async (data, action = "") => {
    opened = null;
    let done;
    workerListeners.get("notificationclick")({ action, notification: { data, close() {} }, waitUntil(promise) { done = promise; } });
    await done;
    return opened;
  };

  const workout = await push({ title: "Mark your workout", body: "x", url: "/workouts?view=plan&mark=42", tag: "workout-42", kind: "workout", workoutId: 42 });
  assert.equal(workout.actions.map(a => a.action).join(","), "done,skipped", "Chrome shows its two buttons: Done and Skipped");
  assert.equal(workout.data.workoutId, 42);
  const plain = await push({ title: "Chore reminder", body: "x", url: "/chores", tag: "chore-1" });
  assert.equal(plain.actions, undefined, "other reminders have no buttons");
  const forged = await push({ title: "x", kind: "workout", workoutId: "42/../../x" });
  assert.equal(forged.actions, undefined, "a workout id that isn't a number gets no buttons");

  assert.equal(await click(workout.data, "done"), null, "Done answers without opening anything");
  assert.equal(fetched.at(-1).url, "https://example.test/api/workout-reminders/42/answer");
  assert.equal(fetched.at(-1).init.credentials, "include");
  assert.deepEqual(JSON.parse(fetched.at(-1).init.body), { answer: "done" });
  await click(workout.data, "pushed");
  assert.deepEqual(JSON.parse(fetched.at(-1).init.body), { answer: "pushed" });
  fetchOk = false;
  assert.equal(await click(workout.data, "skipped"), "https://example.test/workouts?view=plan&mark=42", "a failed answer opens the page");
  fetchOk = true;
  const before = fetched.length;
  assert.equal(await click(workout.data, ""), "https://example.test/workouts?view=plan&mark=42", "tapping the notification opens the page");
  assert.equal(await click(workout.data, "delete"), "https://example.test/workouts?view=plan&mark=42", "an unknown action just opens it");
  assert.equal(fetched.length, before, "only the three answers ever call the server");
  console.log("Service worker workout reminder test passed");
}

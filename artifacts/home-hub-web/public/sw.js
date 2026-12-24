const APP_ROOT_URL = new URL("./", self.registration.scope).href;
const APP_ROOT = new URL(APP_ROOT_URL).pathname;
const HOMEHUB_CACHE_PREFIX = "homehub-web-";
const LEGACY_NOTIFICATION_ROUTES = new Map([
  ["maintenance", "properties"],
]);
const NOTIFICATION_ROUTES = new Set([
  "",
  "chores",
  "kids",
  "meals",
  "properties",
  "settings",
  "tasks",
  "workouts",
]);

// A home due for its photo check-up opens that home's start page (pages/HomeCheckStart.tsx), which
// asks before it starts anything. Whole paths only, digits for the id.
const NOTIFICATION_ROUTE_PATTERNS = [/^home-check\/start\/[1-9]\d{0,8}$/];

function getNotificationTargetUrl(value) {
  if (typeof value !== "string" || value.trim() === "") return APP_ROOT_URL;

  try {
    const candidate = new URL(value, self.location.origin);
    if (candidate.origin !== self.location.origin) return APP_ROOT_URL;

    const pathWithinApp = candidate.pathname.startsWith(APP_ROOT)
      ? candidate.pathname.slice(APP_ROOT.length)
      : candidate.pathname.replace(/^\/+/, "");
    const route = LEGACY_NOTIFICATION_ROUTES.get(pathWithinApp) ?? pathWithinApp;
    if (!NOTIFICATION_ROUTES.has(route) && !NOTIFICATION_ROUTE_PATTERNS.some(pattern => pattern.test(route))) return APP_ROOT_URL;

    const target = new URL(route || "./", APP_ROOT_URL);
    target.search = candidate.search;
    target.hash = candidate.hash;
    return target.href;
  } catch {
    return APP_ROOT_URL;
  }
}

// Tags look like the server's (lib/parentAlertRules.ts): "thermo-12", "kids-grocery", "home-check-3".
const TAG_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * Something read in the app (seen on Home, checked off, opened from the
 * Archive) closes its push on this device. Matched by the tag the push was
 * shown with, kept in its data too, since Safari doesn't keep a
 * notification's tag. Closing only ever removes HomeHub's own notifications.
 */
async function closeNotifications(tags) {
  const wanted = new Set(Array.isArray(tags) ? tags.filter((tag) => typeof tag === "string" && TAG_PATTERN.test(tag)).slice(0, 50) : []);
  if (wanted.size === 0 || typeof self.registration.getNotifications !== "function") return;
  const shown = await self.registration.getNotifications();
  for (const notification of shown) {
    const tag = notification.data?.tag || notification.tag;
    if (wanted.has(tag)) notification.close();
  }
}

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
  if (event.data?.type === "CLOSE_NOTIFICATIONS") {
    event.waitUntil(closeNotifications(event.data.tags).catch(() => undefined));
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((cacheNames) => Promise.all(
        cacheNames
          .filter((cacheName) => cacheName.startsWith(HOMEHUB_CACHE_PREFIX))
          .map((cacheName) => caches.delete(cacheName)),
      ))
      .then(() => self.clients.claim()),
  );
});

// "Mark your workout" reminders carry Done / Skipped / Pushed buttons. Browsers
// show at most Notification.maxActions of them (2 on Chrome, none on iPhone);
// tapping the notification itself opens the page with all three.
const WORKOUT_ACTIONS = [
  { action: "done", title: "Done" },
  { action: "skipped", title: "Skipped" },
  { action: "pushed", title: "Tomorrow" },
];

function workoutIdFrom(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 && id < 2147483648 ? id : null;
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data?.text() };
  }
  const workoutId = data.kind === "workout" ? workoutIdFrom(data.workoutId) : null;
  const maxActions = typeof Notification !== "undefined" && Notification.maxActions ? Notification.maxActions : 0;
  event.waitUntil(
    self.registration.showNotification(data.title || "HomeHub", {
      body: data.body || "You have a new household reminder.",
      // A newer push with the same tag (a thermostat back to normal) replaces
      // the older one and makes a sound again, rather than updating silently.
      renotify: Boolean(data.tag),
      icon: `${APP_ROOT}icons/app-icon-192.png`,
      badge: `${APP_ROOT}icons/app-icon-192.png`,
      tag: data.tag || "homehub-reminder",
      data: { url: data.url || APP_ROOT, workoutId, ...(typeof data.tag === "string" && TAG_PATTERN.test(data.tag) ? { tag: data.tag } : {}) },
      ...(workoutId && maxActions > 0 ? { actions: WORKOUT_ACTIONS.slice(0, maxActions) } : {}),
    }),
  );
});

/** Answers a workout reminder with the person's own sign-in. false if it didn't save. */
async function answerWorkout(workoutId, answer) {
  try {
    const response = await fetch(new URL(`/api/workout-reminders/${workoutId}/answer`, self.location.origin).href, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answer }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function openTarget(targetUrl) {
  return self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (clients) => {
      const existing = clients.find((client) => client.url.startsWith(APP_ROOT_URL));
      if (existing) {
        try {
          const navigated = await existing.navigate(targetUrl);
          return (navigated || existing).focus();
        } catch {
          // Fall through and open a fresh HomeHub window.
        }
      }
      return self.clients.openWindow(targetUrl);
    });
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = getNotificationTargetUrl(event.notification.data?.url);
  const workoutId = workoutIdFrom(event.notification.data?.workoutId);
  const answer = WORKOUT_ACTIONS.some((item) => item.action === event.action) ? event.action : null;
  if (workoutId && answer) {
    // A button: answer without opening anything; if it didn't save (signed
    // out, offline, already marked), open the page so it can be done there.
    event.waitUntil(answerWorkout(workoutId, answer).then((ok) => (ok ? undefined : openTarget(targetUrl))));
    return;
  }
  event.waitUntil(openTarget(targetUrl));
});
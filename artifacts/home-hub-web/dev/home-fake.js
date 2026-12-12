// Dev only, for layout checks of the signed-in Home page. Run it in the browser
// (console or a javascript tool) on any signed-in page except Home, then go to
// Home in the app (history.pushState(null, "", "/"); dispatchEvent(new PopStateEvent("popstate"))).
// It rewrites Home's data in this tab only:
//   window.__homeFake = "busy"   (default) chores, meals, to-dos, maintenance, a full activity feed,
//                                 a busy family calendar, both thermostats and the cabin's security
//   window.__homeFake = "empty"  a new household: nothing planned, no activity, no calendar
// Reload the page to go back to real data.
(() => {
  const mode = window.__homeFake || "busy";
  const real = window.__homeRealFetch || window.fetch; window.__homeRealFetch = real;
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  const today = new Date(); today.setHours(12, 0, 0, 0);
  const day = (n) => { const d = new Date(today); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  const at = (n, h, m = 0) => { const d = new Date(today); d.setDate(d.getDate() + n); d.setHours(h, m, 0, 0); return d.toISOString(); };
  const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  const busy = mode !== "empty";

  const dashboard = busy ? {
    choresToday: 6, choresOverdue: 1, maintenanceDueSoon: 2, maintenanceOverdue: 1, activeTodoItems: 7,
    todaysMeals: [
      { id: 9001, meal: "Blueberry pancakes", mealType: "breakfast", notes: null, weekStart: day(0), dayOfWeek: "monday" },
      { id: 9002, meal: "Turkey wraps & apple slices", mealType: "lunch", notes: "Pack two for school", weekStart: day(0), dayOfWeek: "monday" },
      { id: 9003, meal: "Sheet-pan chicken fajitas", mealType: "dinner", notes: null, weekStart: day(0), dayOfWeek: "monday" },
    ],
    upcomingMaintenance: [
      { id: 9101, title: "Replace furnace filter", nextDueDate: day(-2), isOverdue: true, isDueSoon: true, propertyName: "Home" },
      { id: 9102, title: "Test smoke detectors", nextDueDate: day(3), isOverdue: false, isDueSoon: true, propertyName: "Home" },
      { id: 9103, title: "Winterize outdoor faucets", nextDueDate: day(6), isOverdue: false, isDueSoon: true, propertyName: "Cabin" },
    ],
  } : { choresToday: 0, choresOverdue: 0, maintenanceDueSoon: 0, maintenanceOverdue: 0, activeTodoItems: 0, todaysMeals: [], upcomingMaintenance: [] };

  const people = [["Emma", "#D9467A"], ["Liam", "#2F7FC1"], ["Brody", "#2E9461"], ["Emily", "#8257C9"], ["AJ", "#D9772B"]];
  const lines = [
    [0, "checked off Make bed", "/chores", 4], [1, "checked off Feed the dog", "/chores", 18],
    [3, "added milk, eggs and 4 more to Groceries", "/meals", 35], [4, "planned Sheet-pan chicken fajitas for dinner", "/meals", 70],
    [2, "asked for 20 minutes of screen time", "/chores", 95], [3, "finished Replace kitchen light bulbs", "/tasks", 180],
    [0, "earned 5 points for Piano practice", "/chores", 240], [4, "added Dentist – Emma to the calendar", "/calendar", 600],
  ];
  const activity = busy ? {
    items: lines.map(([p, text, link, minutes], index) => ({
      id: `fake-${index}`, kind: "fake", actorName: people[p][0], actorColor: people[p][1], mine: p === 4,
      text, link, at: ago(minutes), unread: index < 3,
    })),
    unreadCount: 3,
  } : { items: [], unreadCount: 0 };

  const events = [];
  let id = 0;
  const add = (calendar, title, start, end, allDay = false, kind = "family") => events.push({ id: `h${id++}`, title, start, end, allDay, calendar, kind });
  if (busy) {
    const monday = -((today.getDay() + 6) % 7);
    for (let n = monday; n < monday + 7; n++) {
      const dow = n - monday;
      if (dow < 5) {
        add("AJ", ["Team standup", "Client call", "1:1 with Sam", "Pipeline review", "Board prep"][dow], at(n, 9), at(n, 9, 30), false, "work");
        add("Emily", ["Piano – Liam", "Swim – Emma", "PTA meeting", "Hockey – Brody", "Book club"][dow], at(n, 16, 30), at(n, 17, 30));
      }
      if (dow === 5) { add("Emily", "Soccer – Liam vs. Eagan", at(n, 10), at(n, 11, 30)); add("AJ", "Birthday party – Ava", at(n, 14), at(n, 16)); }
      if (dow === 6) add("Emily", "Grandma's for dinner", at(n, 17), at(n, 19));
    }
    add("Emily", "Family movie night", at(0, 19, 30), at(0, 21, 30));
    add("Emily", "Grandma visiting", day(monday + 2), day(monday + 5), true);
  }
  const calendar = busy ? { configured: true, events, failedCalendars: [], pending: [] } : { configured: false, events: [], failedCalendars: [], pending: [] };

  const thermostats = busy ? {
    thermostats: [
      { provider: "ecobee", place: "Home", name: "Main floor", unit: "F", temperature: 69, humidity: 38, outdoorTemperature: 24, mode: "heat", heatSetpoint: 68, coolSetpoint: null, hold: "schedule", online: true },
      { provider: "honeywell", place: "Cabin", name: "Cabin", unit: "F", temperature: 55, humidity: 41, outdoorTemperature: 18, mode: "heat", heatSetpoint: 55, coolSetpoint: null, hold: "permanent", online: true },
    ],
    providers: [{ provider: "ecobee", connected: true, problem: null, problemMessage: null, readAt: ago(2) }, { provider: "honeywell", connected: true, problem: null, problemMessage: null, readAt: ago(2) }],
  } : { thermostats: [], providers: [] };
  const security = busy
    ? { connected: true, systems: [{ place: "Cabin", state: "away", alarming: false, alerts: [], temperatures: [{ name: "Basement", degrees: 52 }] }], problem: null, problemMessage: null, readAt: ago(1) }
    : { connected: false, systems: [], problem: null, problemMessage: null, readAt: null };

  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const path = new URL(url, location.origin).pathname;
    if (path === "/api/dashboard") return json(dashboard);
    if (path === "/api/activity") return json(activity);
    if (path === "/api/app/calendar") return json(calendar);
    if (path === "/api/thermostats") return json(thermostats);
    if (path === "/api/security") return json(security);
    if (path === "/api/ai/chat/history" && (!init || !init.method || init.method === "GET")) return json({ messages: [] });
    return real(input, init);
  };
})();

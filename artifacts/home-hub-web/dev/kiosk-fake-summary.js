// Dev only, for layout checks of the wall screen. Paste into the browser's
// console (or a javascript tool) on a paired /kiosk page. It rewrites the
// /api/kiosk/summary response in this tab only, then reloads the data.
//   window.__kioskFake = "busy"  (default) a packed day: 14 events, 13 chores, a full week of meals
//   window.__kioskFake = "empty" nothing scheduled, no chores, no meals, no weather
//   window.__kioskFake = "long"  busy, with very long titles
// Reload the page to go back to real data.
(() => {
  const real = window.__realFetch || window.fetch; window.__realFetch = real;
  window.fetch = async (input, init) => {
    const response = await real(input, init);
    const url = typeof input === "string" ? input : input.url;
    if (!url.includes("/api/kiosk/summary") || !response.ok) return response;
    const s = await response.json();
    const day = (n) => { const d = new Date(`${s.today}T12:00:00`); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
    const at = (n, h, m = 0) => { const d = new Date(`${day(n)}T00:00:00`); d.setHours(h, m); return d.toISOString(); };
    const titles = ["Soccer practice", "Dentist – Emma", "Piano lesson", "Team standup", "Grocery pickup", "Book club", "Swim meet", "Parent–teacher conference"];
    const events = [];
    for (let n = 0; n < 14; n++) for (let i = 0; i < (n % 3 === 1 ? 0 : (n === 0 ? 6 : 1 + (n % 4))); i++)
      events.push({ id: `f${n}-${i}`, title: titles[(n + i) % titles.length], start: at(n, 8 + i * 2), end: at(n, 9 + i * 2), allDay: false, calendar: "Family" });
    events.unshift({ id: "allday", title: "No school – teacher workday", start: s.today, end: null, allDay: true, calendar: "Family" });
    const people = [["Emma", "#e11d48", "E"], ["Liam", "#2563eb", "L"], ["Noah", "#16a34a", "N"]];
    const choreTitles = ["Feed the dog", "Empty dishwasher", "Make bed", "Take out recycling", "Practice reading 20 min", "Clean up toys"];
    const chores = Array.from({ length: 13 }, (_, i) => { const p = people[i % 3]; return { id: `c${i}`, title: choreTitles[i % 6], assigneeName: p[0], assigneeColor: p[1], assigneeInitials: p[2], dueDate: s.today, isOverdue: i === 2, points: 1, awaitingApproval: i === 4 }; });
    const meals = [];
    for (let dow = 0; dow < 7; dow++) for (const t of ["breakfast", "lunch", "dinner"]) if ((dow + t.length) % 4) meals.push({ id: `${dow}${t}`, dayOfWeek: dow, mealType: t, meal: t === "dinner" ? "Sheet-pan chicken fajitas with peppers" : t === "lunch" ? "Turkey wraps" : "Oatmeal & berries" });
    const weather = { temperatureF: 34, feelsLikeF: 28, windMph: 9, humidityPct: 70, code: 3, isDay: true, highF: 38, lowF: 22, rainChancePct: 20, sunrise: null, sunset: null,
      forecast: [0,1,2,3,4].map(n => ({ date: day(n), highF: 38 - n, lowF: 22 + n, code: [3, 71, 0, 61, 2][n], rainChancePct: [20, 60, 0, 45, 10][n] })) };
    const reminders = [{ id: "r1", title: "Take vitamins", time: "07:30", personName: null, personColor: null, personInitials: null, doneToday: true, days: 127, onDate: null },
                       { id: "r2", title: "Pack swim bag", time: "15:00", personName: "Emma", personColor: "#e11d48", personInitials: "E", doneToday: false, days: 127, onDate: null }];
    const mode = window.__kioskFake || "busy";
    if (mode === "empty") return new Response(JSON.stringify({ ...s, weather: null, meals: [], chores: [], reminders: [], maintenance: [], calendar: { configured: true, events: [], failedCalendars: [] } }), { status: 200, headers: { "Content-Type": "application/json" } });
    if (mode === "long") { for (const e of events) e.title += " at the community center across town, bring snacks"; for (const c of chores) c.title += " and put everything back where it belongs"; }
    const merged = { ...s, weather, meals, chores, reminders, maintenance: [{ id: "m1", title: "Replace furnace filter", propertyName: "Home", nextDueDate: s.today, isOverdue: true }],
      calendar: { configured: true, events, failedCalendars: [] }, ...(window.__fakeExtra || {}) };
    return new Response(JSON.stringify(merged), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  document.dispatchEvent(new Event("visibilitychange"));
  return "patched";
})()

// Dev only, for layout checks of the app's Calendar page and Home's "This
// week". Paste into the browser's console (or a javascript tool) on a
// signed-in page. It rewrites the /api/app/calendar response in this tab
// only; navigate (in-app) to Calendar or Home to see it. Reload to go back.
//   window.__appCalendarFake = "busy" (default)  two weeks: kids' activities in their colours, two-person
//                                                 events (main person first), church and a family dinner for
//                                                 everyone (the Family colour), work meetings, all-day bars
//   window.__appCalendarFake = "empty"           a calendar connected, nothing on it
(() => {
  const real = window.__realAppFetch || window.fetch; window.__realAppFetch = real;
  const pad = n => String(n).padStart(2, "0");
  const local = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    if (!url.includes("/api/app/calendar")) return real(input, init);
    const today = new Date(); today.setHours(12, 0, 0, 0);
    const monday = new Date(today); monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
    const day = n => { const d = new Date(monday); d.setDate(monday.getDate() + n); return d; };
    const at = (n, h, m = 0) => { const d = day(n); d.setHours(h, m, 0, 0); return d.toISOString(); };
    const P = {
      emma: { id: "11", name: "Emma", color: "#C2185B", initials: "E" },
      liam: { id: "12", name: "Liam", color: "#1D4ED8", initials: "L" },
      noah: { id: "13", name: "Noah", color: "#BEF264", initials: "N" },
      emily: { id: "2", name: "Emily", color: "#E74C3C", initials: "E" },
      aj: { id: "1", name: "AJ", color: "#93C5FD", initials: "A" },
      family: { id: "family", name: "Family", color: "#1E3A5F", initials: "F" },
    };
    const events = [];
    let id = 0;
    const add = (n, h, m, minutes, title, people, calendar = "Family", kind = "family") => events.push({
      id: `a${id++}`, title, start: at(n, h, m), end: new Date(new Date(at(n, h, m)).getTime() + minutes * 60_000).toISOString(),
      allDay: false, calendar, calendars: [calendar], kind, people,
    });
    if ((window.__appCalendarFake ?? "busy") !== "empty") {
      for (let w = 0; w < 14; w += 7) {
        add(w + 0, 16, 0, 60, "Hockey practice", [P.liam]);
        add(w + 0, 17, 30, 45, "Piano lesson", [P.emma]);
        add(w + 1, 7, 30, 30, "Team standup", [P.aj], "AJ work", "work");
        add(w + 1, 15, 45, 75, "Swim team", [P.emma, P.noah]);
        add(w + 1, 18, 0, 90, "Dinner with the Hendricks", [P.emily, P.aj], "Emily and Aj");
        add(w + 2, 9, 0, 60, "Dentist", [P.noah, P.emily]);
        add(w + 2, 12, 0, 60, "Client call – Hendricks", [P.aj], "AJ work", "work");
        add(w + 2, 16, 30, 60, "Soccer – Liam vs. Eagan", [P.liam]);
        add(w + 3, 8, 0, 60, "Book club", [P.emily]);
        add(w + 3, 15, 30, 60, "Art class", [P.noah]);
        add(w + 3, 17, 0, 60, "Hockey practice", [P.liam]);
        add(w + 3, 19, 0, 60, "PTA meeting", [P.emily]);
        add(w + 3, 20, 0, 30, "Bedtime story night", [P.noah]);
        add(w + 4, 18, 0, 120, "Family dinner at Grandma's", [P.family]);
        add(w + 5, 10, 0, 90, "Emma's recital", [P.emma, P.emily, P.aj]);
        add(w + 6, 9, 30, 75, "Church", [P.family]);
      }
      events.push({ id: "bar1", title: "Cabin weekend", start: local(day(4)), end: local(day(7)), allDay: true, calendar: "Family", calendars: ["Family"], kind: "family", people: [P.family] });
      events.push({ id: "bar2", title: "No school – teacher workday", start: local(day(8)), end: local(day(9)), allDay: true, calendar: "School", calendars: ["School"], kind: "family", people: [] });
    }
    events.sort((a, b) => a.start.localeCompare(b.start));
    return new Response(JSON.stringify({ configured: true, events, failedCalendars: [], pending: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
})();

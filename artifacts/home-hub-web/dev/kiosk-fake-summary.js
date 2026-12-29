// Dev only, for layout checks of the wall screen. Paste into the browser's
// console (or a javascript tool) on a paired /kiosk page. It rewrites the
// /api/kiosk/summary response in this tab only, then reloads the data.
//   window.__kioskFake = "busy"    (default) two calendars ("AJ" busy, "Emily" lighter) over this week and
//                                  next: ~90 events, all-day and multi-day trips, something starting soon,
//                                  13 chores, a full week of meals, three kids' points and 12 rewards. AJ's work meetings (and "Focus time",
//                                  the Chicago trip) are marked kind: "work", the rest "family"
//   window.__kioskFake = "typical" an ordinary day: a few events, five chores, two countdowns, no music playing
//   window.__kioskFake = "empty"   nothing scheduled, no chores, no meals, no weather
//   window.__kioskFakeBackground = "theme" (no photo: the household theme's gradient) or "photo" (the saved photo)
//   window.__kioskFake = "long"    busy, with very long titles
//   window.__kioskFake = "loading" calendars still downloading (right after a server restart)
//   window.__kioskFake = "partial" AJ loaded, Emily still downloading
//   window.__kioskFakeTime = "08:15"  run the screen's clock at that time today (school-morning recess)
//   window.__kioskFakeDay = "2026-12-12"  the screen's "today" (try a Saturday or Sunday); with __kioskFakeTime the clock runs on that day too
// Busy and long include hourly weather (snow at midday) and each kid's recess time
// (the school morning card: __kioskFakeLeave = "school" puts the bus 40 minutes out; see __kioskFakeKids below).
//   window.__kioskFakeGrabs = "none"  nothing up for grabs (the Chores tab's More menu then says "Nothing up for grabs right now")
//   Two kids hold a grabbed bonus chore with Drop (Noah's "Wash the car" free for 90 s from the first load, Emma's garage
//   shelves for 15 stars); dropping works in this tab only (window.__kioskFakeDropped). __kioskFakeGrabs = "none" drops them too.
//   window.__kioskFakeSky = "clear" (a calm day: the forecast folds away after recess) or "rain" (rain from the next hour)
// It also fakes Home's Music tile (/api/kiosk/music: three kids' tagged playlists, something playing on the
// Sport Court) and Temperature tile (/api/kiosk/thermostats), except in "empty". window.__kioskFakeCold = true
// makes the cabin 48°, for Home's alert line. window.__kioskFakeSignIn = true adds the "Thermostats need a
// parent to reconnect them" line (a lost ecobee/Honeywell sign-in), alone or with the cold cabin.
// Kids' routines (/api/kiosk/routines for Kids → Routines, and summary.routines for Home's "now" strip): three kids' morning routines open
// from an hour ago to an hour from now, and bedtime ones tonight, except in "empty". Ticking steps works (in
// this tab only). window.__kioskFakeRoutines = "many" gives 9 routines (paging); = "off" none; long names in "long".
// A day off (summary.routineDay, lib/routineWindow.ts): window.__kioskFakeRoutineDay = "off" (no school, no Hatch: the
// morning routines stay closed and Kids → Routines offers Start; Start works in this tab) or "hatch" (no school, the
// first Hatch wake-up 10 minutes ago: open from then, with the pop-up). Morning routines need __kioskFakeTime before
// 11:00 so their window starts before noon.
// Kids → Money (/api/kiosk/money, components/kiosk/KioskMoney.tsx): three kids' Spend, Invest and Give, one with money to
// split and one with unlocked Invest money; splitting, moving from Spend, moving opened Invest money to Give (all with a 15 s
// Undo) and asking work in this tab only. Invest shows what it earned, Spend this year's taxes so far (Emma owes, below zero);
// window.__kioskFakeMoneyTax = "off" is a server before migration 0146 (no tax, no Invest → Give). window.__kioskFakeMoney = "off"
// hides the Money tab; = "many" gives 6 kids (paging).
// Kids' reward goals ("saving for"): on by default in busy and long; window.__kioskFakeGoals = "off" drops them.
// Leaving & countdowns (busy and long): four countdowns, and window.__kioskFakeLeave picks the banner above Home:
//   "bus" (default) School bus in 8 min: the full-screen countdown (tap to close; the pill / Home's strip line stay)
//   · "soon" bus in 4 min (amber) · "now" bus due 1 min ago ("Now!") · "hockey" Leave by … for Hockey (35 min of
//   travel, an event 50 min away, a strip line) · "none" nothing. Times follow the screen's (possibly faked) clock.
//   Dismissing is remembered (localStorage homehub.kiosk.departureDismissed); clear it to see the full screen again.
// Weather alerts (summary.weatherAlerts, the "breaking news" banner on Home): window.__kioskFakeAlert =
//   "warning" (Winter Storm Warning until tomorrow) · "watch" · "advisory" · "two" (a warning and an advisory) ·
//   "long" (a warning with a very long text) · "ending" (an advisory that ends 1 minute from now). Any mode.
// School morning view (components/kiosk/KioskSchoolMorningView.tsx): window.__kioskFakeMorning = "on" turns it on with a
// Hatch wake-up 30 minutes ago and a school breakfast; "time" uses a start time instead ("06:00"); unset: off, as an
// older server. It needs a school-day morning: set __kioskFakeDay to a weekday and __kioskFakeTime before noon, and a
// morning departure (__kioskFakeLeave "school" or "bus"). Leaving it with Home is remembered for the day
// (localStorage homehub.kiosk.schoolMorning.away; .popped remembers it popped up); clear both to see it pop up again.
// Home's time tile and Meals tab (this round): summary.tomorrow (bus 7:55, garbage & recycling night), one occasion
// (window.__kioskFakeOccasion = "today" | "tomorrow" (default) | "off"), and school.menuWeek (a school breakfast menu,
// Monday to Friday). window.__kioskFakeMeals = "few" plans only four dinners (so school breakfast fills in).
// window.__kioskFakeGame (summary.game: the game pop-up, its hype button and the chant; lib/kioskGameChant.ts and
// lib/kioskGameHype.ts): "soon" (the Wolves, tip-off 4 minutes from the first load: the pop-up, claps and chant once the
// screen's sound works; a tap unlocks it), "hype" (the Wolves in 12 minutes: the pop-up and its "Hype us up!" button, no chant
// yet), "vikings" (football in 10 minutes, with skol: the hype ends "Skol!"), "show" (the same with a supplied pregame show: two hosts and the rookie), "show-basketball" (that for the Wolves, tip-off in 12 minutes), "hockey" (the Wild, puck drop in 4 minutes),
// "long" (a 24-character team name, the most the server sends, in 12 minutes), "later" (tip-off in 20 minutes: nothing yet),
// "early" (the Wolves in 3 hours, the show open now for 45 minutes: "tonight at …", no chant, nothing at the start)
// or unset/"off" (no game). The start stays put across refreshes; games are remembered in localStorage
// (homehub.kiosk.gameHype and homehub.kiosk.gameChant; clear them, and homehub.kiosk.popups, to see one again).
// Until SAMPLE_ENDS_AT (lib/kioskHypeSample.ts), no game means the one-day sample card shows instead.
// window.__kioskFakeNews = true: the family news (lib/kioskNewsShow.ts, on in the real app) for the made-up Sample family;
// "quiet" clears the calendar for it, "off" makes today a day off school. Offered from the fake morning routines' start
// (8:00 on a day off without one, an hour before the bus on a school day) until 11 on a day off and 5 minutes before
// the bus countdown on a school day: set __kioskFakeDay, __kioskFakeTime and __kioskFakeLeave. The shoutouts read the
// fake stars (and a made-up past week of them), routines and Invest and Give (Emma's Spend is below zero, so she gets no star or money line), and the
// bonus chores are the fake "up for grabs" ones.
// __kioskFakeNewsItems = true: news sent in for the day (/api/kiosk/news).
// Four plays a day: clear homehub.kiosk.newsShow (and homehub.kiosk.popups) in localStorage to see it again.
// window.__kioskFakeDoorbell = "allowed" (the front doorbell, allowed on the wall screen: a ring just now), "motion"
// (motion at the driveway camera, set to pop up on motion), "both" (the ring and the motion), "long" (motion at a
// camera with a long name, plus the ring) or "other" (a doorbell not allowed: the server sends nothing) answers
// /api/kiosk/ring/doorbell (the newer answer, with events and a tag; it waits a few seconds like the real one when
// nothing changed). A ring stays two minutes and motion one, from the first ask after setting it.
// window.__kioskFakeCalendar = "none": no calendar connected (the Calendar tab lists today's reminders and leaving).
// window.__kioskFakeMix = "on" (the owner's morning, 2026-12-17): "Pack your swim bag" for all three kids due now (one
// spoken line), two more reminders each (one for Emma already Done), every kid on a 6-step morning routine with
// steps left, and four overdue chores listed first, as the server orders them (today's should come first on screen).
// Maintenance tab (/api/kiosk/maintenance, components/kiosk/KioskMaintenanceTab.tsx; summary.maintenanceTab): Home and
// the Cabin, overdue and due soon, two kids' jobs (one Noah's, one any kid's) and one already waiting for a parent.
// Done, "Who did it?" and Undo work in this tab only. window.__kioskFakeMaintenance = "off" (no tab) · "none" (the tab,
// nothing due) · "one" (only Home) · "many" (Home with 14 tasks, paging). Long titles in "long". Busy also adds an
// any-kid job ("Shovel the front steps") to Kids → Chores.
// The vacuum (/api/kiosk/vacuum, components/kiosk/useKioskVacuum.ts, KioskVacuumCard.tsx): window.__kioskFakeVacuum =
// "cleaning" (the whole house) · "rooms" (two rooms; very long names in "long") · "paused" · "stuck" (needs help, away
// from the dock) · "returning" · "two" (two vacuums, one needing help) · unset or "off" (nothing going: the server sends
// nothing). Pause, Resume and Send home work in this tab only (__kioskFakeVacuumFail = true makes them fail); sent home,
// it docks 20 s later and the pop-up and pill go. Clear homehub.kiosk.popups in localStorage to see a pop-up again.
// Reload the page to go back to real data.
(() => {
  // Weather alerts as the server sends them (api-server lib/weatherAlerts.ts), or null.
  const fakeAlerts = () => {
    const kind = window.__kioskFakeAlert;
    if (!kind) return null;
    const at = minutes => new Date(Date.now() + minutes * 60_000).toISOString();
    const storm = { id: "a1b2c3d4e5f60718", event: "Winter Storm Warning", level: "warning", startsAt: at(-120), endsAt: at(26 * 60),
      headline: "Winter Storm Warning issued by NWS Twin Cities",
      description: "* WHAT...Heavy snow expected. Total snow accumulations of 8 to 12 inches. Winds gusting as high as 35 mph.\n\n* WHERE...Hennepin, Ramsey, Anoka and Washington Counties.\n\n* WHEN...Until 6 PM CST Tuesday.\n\n* IMPACTS...Travel could be very difficult to impossible. Patchy blowing snow could significantly reduce visibility. The hazardous conditions could impact the Tuesday morning commute.",
      instruction: "If you must travel, keep an extra flashlight, food, and water in your vehicle in case of an emergency. The latest road conditions can be obtained by calling 5 1 1." };
    const watch = { ...storm, id: "b1b2c3d4e5f60718", event: "Winter Storm Watch", level: "watch", startsAt: at(18 * 60), description: "* WHAT...Heavy snow possible. Total snow accumulations of 6 inches or more possible.\n\n* WHEN...From Tuesday evening through Wednesday afternoon.", instruction: "Monitor the latest forecasts for updates on this situation." };
    const advisory = { ...storm, id: "c1b2c3d4e5f60718", event: "Wind Chill Advisory", level: "advisory", startsAt: at(-60), endsAt: at(5 * 60), description: "* WHAT...Very cold wind chills. Wind chills as low as 30 below zero.\n\n* WHEN...Until noon CST today.", instruction: "Use caution while traveling outside. Wear appropriate clothing, a hat, and gloves." };
    if (kind === "watch") return [watch];
    if (kind === "advisory") return [advisory];
    if (kind === "two") return [storm, advisory];
    // Ends 1 minute after the first summary (kept across refreshes, so it really ends).
    if (kind === "ending") { window.__fakeAlertEnds ||= at(1); return [{ ...advisory, endsAt: window.__fakeAlertEnds }]; }
    if (kind === "long") return [{ ...storm, event: "Winter Storm Warning", description: Array.from({ length: 4 }, () => storm.description).join("\n\n"), instruction: [storm.instruction, storm.instruction, storm.instruction].join("\n\n") }];
    return [storm];
  };
  if (window.__kioskFakeTime && !window.__RealDate) {
    const RealDate = Date; window.__RealDate = RealDate;
    const [h, m] = window.__kioskFakeTime.split(":").map(Number);
    const target = new RealDate();
    // With __kioskFakeDay too, the clock runs on that day (a school Monday from a Sunday).
    if (window.__kioskFakeDay) { const [y, mo, d] = window.__kioskFakeDay.split("-").map(Number); target.setFullYear(y, mo - 1, d); }
    target.setHours(h, m, 0, 0);
    const offset = target.getTime() - RealDate.now();
    window.Date = class extends RealDate {
      constructor(...args) { if (args.length === 0) super(RealDate.now() + offset); else super(...args); }
      static now() { return RealDate.now() + offset; }
    };
  }
  const real = window.__realFetch || window.fetch; window.__realFetch = real;
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const fakeMode = window.__kioskFake || "busy";
    // window.__kioskFakeSlow = ms: the music and thermostat answers come back that late (Home's steadiness).
    const slow = Number(window.__kioskFakeSlow) || 0;
    const fakeJson = async (body) => {
      if (slow) await new Promise(resolve => setTimeout(resolve, slow));
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const path = new URL(url, location.origin).pathname;
    // The Maintenance tab: Home and the Cabin, overdue and due soon, kids' jobs. Done / Undo / "Who did it?" in this tab only.
    const maintMode = window.__kioskFakeMaintenance;
    if (path.startsWith("/api/kiosk/maintenance") && maintMode !== "off") {
      const pad = n => String(n).padStart(2, "0");
      const base = window.__kioskFakeDay ? new Date(`${window.__kioskFakeDay}T12:00:00`) : new Date();
      const day = offset => { const d = new Date(base); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
      const today = day(0);
      const long = fakeMode === "long" ? " and check the seals while you're in there so nothing leaks over the winter" : "";
      if (!window.__fakeMaint || window.__fakeMaint.mode !== `${maintMode}|${fakeMode}|${today}`) {
        const t = (id, title, offset, kidJob = null) => ({ id, title: title + long, dueDate: day(offset), overdue: offset < 0, kidJob });
        const homeTasks = maintMode === "many"
          ? Array.from({ length: 14 }, (_, i) => t(`h${i}`, ["Replace furnace filter", "Test smoke and CO detectors", "Clean the dryer vent", "Flush the water heater", "Check the sump pump", "Clean the gutters", "Salt the water softener"][i % 7], i - 3))
          : [
            t("h1", "Replace furnace filter", -5),
            t("h2", "Take the recycling bins to the curb and bring them back", -1, { stars: 10, kidId: "k2", waiting: false, doneById: null }),
            t("h3", "Test smoke and CO detectors", 0),
            t("h4", "Wipe down the kitchen cabinets", 2, { stars: 20, kidId: null, waiting: false, doneById: null }),
            t("h5", "Salt the water softener", 4, { stars: 15, kidId: null, waiting: true, doneById: "k0" }),
            t("h6", "Clean the dryer vent", 9),
          ];
        const cabin = [t("c1", "Check the dock lines and bumpers", -2), t("c2", "Drain the outdoor faucets", 3), t("c3", "Change the propane tank", 11)];
        const homes = maintMode === "none" ? [] : [{ id: "1", name: "Home", tasks: homeTasks }, ...(maintMode === "one" || maintMode === "many" ? [] : [{ id: "2", name: "Cabin", tasks: cabin }])];
        window.__fakeMaint = { mode: `${maintMode}|${fakeMode}|${today}`, today, homes, undo: new Map() };
      }
      const state = window.__fakeMaint;
      const done = /^\/api\/kiosk\/maintenance\/([^/]+)\/(done|undo)$/.exec(path);
      if (done && init?.method === "POST") {
        const [, id, what] = done;
        const home = state.homes.find(h => h.tasks.some(x => x.id === id) || state.undo.has(id));
        const task = home?.tasks.find(x => x.id === id);
        if (what === "undo") {
          const saved = state.undo.get(id);
          if (!saved) return new Response(JSON.stringify({ error: "Too late to undo. A parent can change it in the app." }), { status: 409, headers: { "Content-Type": "application/json" } });
          state.undo.delete(id);
          saved.home.tasks.splice(saved.index, 0, saved.task);
          return fakeJson({ ok: true });
        }
        if (!task) return new Response(JSON.stringify({ error: "That one is already done or gone." }), { status: 404, headers: { "Content-Type": "application/json" } });
        const body = init.body ? JSON.parse(init.body) : {};
        if (task.kidJob) {
          if (!task.kidJob.kidId && !body.memberId) return new Response(JSON.stringify({ error: "Pick who did it first", code: "pickKid" }), { status: 409, headers: { "Content-Type": "application/json" } });
          task.kidJob = { ...task.kidJob, waiting: true, doneById: task.kidJob.kidId ?? body.memberId };
          return fakeJson({ ok: true, kidJob: true, status: "pending", undoMs: 0 });
        }
        const index = home.tasks.indexOf(task);
        home.tasks.splice(index, 1);
        state.undo.set(id, { home, task, index });
        setTimeout(() => state.undo.delete(id), 15_000);
        return fakeJson({ ok: true, kidJob: false, nextDueDate: null, undoMs: 15_000 });
      }
      return fakeJson({ today: state.today, aheadDays: 14, homes: state.homes.filter(h => h.tasks.length) });
    }
    // Kids → Chores → Drop on a grabbed bonus chore: free within the first 90 s, else the cost shown.
    const dropMatch = /^\/api\/kiosk\/chores\/(grab\d)\/drop$/.exec(path);
    if (dropMatch && fakeMode !== "empty") {
      const body = JSON.parse(init?.body || "{}");
      const copy = (window.__kioskFakeGrabCopies || []).find(entry => entry.id === dropMatch[1]);
      if (!copy) return new Response(JSON.stringify({ error: "That one's gone." }), { status: 404, headers: { "Content-Type": "application/json" } });
      const cost = copy.grab.freeUntil && Date.parse(copy.grab.freeUntil) > Date.now() ? 0 : copy.grab.cost;
      if (cost > body.expectedCost) return new Response(JSON.stringify({ error: "That costs more now.", code: "cost_changed", cost }), { status: 409, headers: { "Content-Type": "application/json" } });
      window.__kioskFakeDropped = [...(window.__kioskFakeDropped || []), copy.id];
      return fakeJson({ ok: true, cost });
    }
    // Kids → Money: Spend, Invest and Give.
    if (path.startsWith("/api/kiosk/money") && fakeMode !== "empty" && window.__kioskFakeMoney !== "off") {
      if (!window.__fakeMoney) {
        const inDays = (n) => new Date(Date.now() + n * 86400000).toISOString();
        const long = fakeMode === "long";
        const base = [
          { memberId: "k0", name: long ? "Maximilian-Alexander" : "Noah", color: "#BEF264", toSplit: 1250, spend: 830, give: 400, invest: { invested: 2420, unlocked: 1100, askable: 1100, nextUnlock: { at: inDays(12), cents: 1320 }, growth: 120, open: [{ cents: 1100, growth: 100, carry: 0 }] }, askedCents: 0, taxesSoFar: 1240 },
          { memberId: "k1", name: "Emma", color: "#C2185B", toSplit: 0, spend: -775, give: 1000, invest: { invested: 550, unlocked: 0, askable: 0, nextUnlock: { at: inDays(25), cents: 550 }, growth: 0, open: [] }, askedCents: 0, taxesSoFar: null },
          { memberId: "k2", name: "Liam", color: "#1D4ED8", toSplit: 300, spend: 0, give: 0, invest: { invested: 0, unlocked: 0, askable: 0, nextUnlock: null, growth: 0, open: [] }, askedCents: 500, taxesSoFar: null },
        ];
        if (window.__kioskFakeMoneyTax === "off") for (const kid of base) { delete kid.invest.growth; delete kid.invest.open; kid.taxesSoFar = null; if (kid.spend < 0) kid.spend = 1575; }
        const extra = window.__kioskFakeMoney === "many" ? ["Ava", "Mia", "Leo"].map((name, i) => ({ ...base[1], memberId: `k${3 + i}`, name, color: ["#F59E0B", "#7C3AED", "#0F766E"][i] })) : [];
        // window.__kioskFakeMoveRule = "cap" | "pin": a parent's limit on moves out of Spend ($5; the fake PIN is 1234).
        const rule = window.__kioskFakeMoveRule === "cap" || window.__kioskFakeMoveRule === "pin" ? window.__kioskFakeMoveRule : "none";
        const taxes = window.__kioskFakeMoneyTax !== "off";
        window.__fakeMoney = { available: true, canMove: true, moveRule: rule, moveLimit: rule === "none" ? null : 500, movedToday: {}, matchPct: 100, dailyPct: 0.75, lockDays: 30, investToGive: taxes, taxPct: taxes ? 25 : 0, kids: [...base, ...extra] };
      }
      const money = window.__fakeMoney;
      // Give's match lands 20 s after a split or move here (like the server); until then it's `giveComing`.
      const settleFake = () => {
        for (const record of Object.values(window.__fakeMoneySplits || {})) {
          if (record.settled || Date.now() - record.at < 20_000) continue;
          record.settled = true;
          money.kids.find(k => k.memberId === record.memberId).give += record.matched;
        }
        for (const kid of money.kids) {
          const waiting = Object.values(window.__fakeMoneySplits || {}).filter(r => r.memberId === kid.memberId && !r.settled && r.matched > 0);
          kid.giveComing = waiting.length ? { put: waiting.reduce((n, r) => n + r.give, 0), match: waiting.reduce((n, r) => n + r.matched, 0) } : null;
        }
      };
      // Undo of a split made here in the last 15 s (the real route checks this screen and the window).
      const undoMatch = path.match(/^\/api\/kiosk\/money\/splits\/([^/]+)\/undo$/);
      if (undoMatch && init?.method === "POST") {
        const last = window.__fakeMoneySplits?.[undoMatch[1]];
        if (!last || Date.now() - last.at > 15_000) return new Response(JSON.stringify({ error: "Too late to undo that one." }), { status: 409, headers: { "Content-Type": "application/json" } });
        const kid = money.kids.find(k => k.memberId === last.memberId);
        if (last.fromInvest) {
          kid.give -= last.give; kid.invest.invested += last.give; kid.invest.unlocked += last.give; kid.invest.askable += last.give;
          kid.invest.growth = (kid.invest.growth || 0) + last.growth;
          if (kid.invest.open) kid.invest.open = [{ cents: kid.invest.unlocked, growth: (kid.invest.open[0]?.growth || 0) + last.growth, carry: 0 }];
          delete window.__fakeMoneySplits[undoMatch[1]];
          return fakeJson({ ok: true });
        }
        if (last.fromSpend) kid.spend += last.invest + last.give;
        else kid.toSplit += last.spend + last.invest + last.give;
        kid.spend -= last.spend; kid.give -= last.give; kid.invest.invested -= last.invest;
        delete window.__fakeMoneySplits[undoMatch[1]];
        return fakeJson({ ok: true });
      }
      const match = path.match(/^\/api\/kiosk\/money\/([^/]+)\/(split|move|ask|invest-to-give)$/);
      if (match && init?.method === "POST") {
        const kid = money.kids.find(k => k.memberId === match[1]);
        const body = JSON.parse(init.body || "{}");
        if (match[2] === "split") {
          const give = body.give || 0; const matched = Math.floor(give * money.matchPct / 100);
          kid.toSplit -= (body.spend || 0) + (body.invest || 0) + give; kid.spend += body.spend || 0; kid.give += give;
          kid.invest.invested += body.invest || 0;
          if (body.invest) kid.invest.nextUnlock = kid.invest.nextUnlock ?? { at: new Date(Date.now() + 30 * 86400000).toISOString(), cents: body.invest };
          const splitId = `s${Date.now()}`;
          window.__fakeMoneySplits = { ...(window.__fakeMoneySplits || {}), [splitId]: { memberId: kid.memberId, at: Date.now(), spend: body.spend || 0, invest: body.invest || 0, give, matched } };
          return fakeJson({ ok: true, match: matched, splitId, undoMs: 15_000, matchInMs: matched > 0 ? 23_000 : 0 });
        }
        if (match[2] === "move") {
          const invest = body.invest || 0; const give = body.give || 0; const matched = Math.floor(give * money.matchPct / 100);
          const refuse = (status, error, extra = {}) => new Response(JSON.stringify({ error, ...extra }), { status, headers: { "Content-Type": "application/json" } });
          // Like the server: the kid's moves in the last 24 hours plus this one (this tab only).
          const over = (money.movedToday[kid.memberId] || 0) + invest + give > money.moveLimit;
          if (invest + give > kid.spend) return refuse(409, `Only $${(kid.spend / 100).toFixed(2)} is in Spend.`);
          if (money.moveRule === "cap" && over) return refuse(409, "That's more than today's limit, ask a parent.");
          if (money.moveRule === "pin" && over) {
            if (!body.pin) return refuse(403, "A parent's PIN is needed for that much.", { needsPin: true });
            if (body.pin !== "1234") return refuse(401, "That PIN isn't right.", { needsPin: true });
          }
          money.movedToday[kid.memberId] = (money.movedToday[kid.memberId] || 0) + invest + give;
          kid.spend -= invest + give; kid.give += give; kid.invest.invested += invest;
          if (invest) kid.invest.nextUnlock = kid.invest.nextUnlock ?? { at: new Date(Date.now() + 30 * 86400000).toISOString(), cents: invest };
          const splitId = `m${Date.now()}`;
          window.__fakeMoneySplits = { ...(window.__fakeMoneySplits || {}), [splitId]: { memberId: kid.memberId, at: Date.now(), spend: 0, invest, give, matched, fromSpend: true } };
          return fakeJson({ ok: true, invest, give, match: matched, splitId, undoMs: 15_000, matchInMs: matched > 0 ? 23_000 : 0 });
        }
        if (match[2] === "invest-to-give") {
          const refuse = (status, error, extra = {}) => new Response(JSON.stringify({ error, ...extra }), { status, headers: { "Content-Type": "application/json" } });
          if (!money.investToGive) return refuse(503, "That isn't switched on yet.");
          const cents = body.cents || 0;
          if (cents <= 0 || cents > kid.invest.askable) return refuse(409, `Only $${(kid.invest.askable / 100).toFixed(2)} of Invest is open to move.`);
          // The same parent's limit as moves from Spend.
          const over = (money.movedToday[kid.memberId] || 0) + cents > money.moveLimit;
          if (money.moveRule === "cap" && over) return refuse(409, "That's more than today's limit, ask a parent.");
          if (money.moveRule === "pin" && over) {
            if (!body.pin) return refuse(403, "A parent's PIN is needed for that much.", { needsPin: true });
            if (body.pin !== "1234") return refuse(401, "That PIN isn't right.", { needsPin: true });
          }
          money.movedToday[kid.memberId] = (money.movedToday[kid.memberId] || 0) + cents;
          // Growth taken: its share of the opened money (one lot here).
          const lot = kid.invest.open?.[0];
          const growth = lot && lot.cents > 0 ? (cents >= lot.cents ? lot.growth : Math.floor(lot.growth * cents / lot.cents)) : 0;
          if (lot) { lot.cents -= cents; lot.growth -= growth; }
          kid.invest.invested -= cents; kid.invest.unlocked -= cents; kid.invest.askable -= cents; kid.invest.growth = Math.max(0, (kid.invest.growth || 0) - growth);
          kid.give += cents;
          const matched = Math.floor(cents * money.matchPct / 100);
          const splitId = `g${Date.now()}`;
          window.__fakeMoneySplits = { ...(window.__fakeMoneySplits || {}), [splitId]: { memberId: kid.memberId, at: Date.now(), spend: 0, invest: 0, give: cents, matched, growth, fromInvest: true } };
          return fakeJson({ ok: true, give: cents, match: matched, splitId, undoMs: 15_000, matchInMs: matched > 0 ? 23_000 : 0 });
        }
        kid.askedCents += body.amountCents; kid.invest.askable -= body.amountCents;
        return fakeJson({ ok: true, amountCents: body.amountCents });
      }
      settleFake();
      return fakeJson(money);
    }
    // Kids' routines (components/kiosk/KioskRoutines.tsx).
    const routinesMode = window.__kioskFakeRoutines;
    const ensureFakeRoutines = () => {
      if (!window.__fakeRoutines) {
        const hhmm = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
        const now = new Date(); const at = now.getHours() * 60 + now.getMinutes();
        const open = [hhmm(Math.max(0, at - 60)), hhmm(Math.min(1439, at + 60))];
        const long = fakeMode === "long";
        // window.__kioskFakeMorningSteps = "full": the real household's longer morning (9 steps, breakfast first, a
        // snowy-day step marked onlyWhen) to check every step shows on the School morning view.
        const morning = window.__kioskFakeMorningSteps === "full"
          ? [["Eat breakfast", "breakfast"], ["Get dressed", "shirt"], ["Brush teeth", "toothbrush"], ["Brush hair", "hair"], ["Make your bed", "bed"], ["Pack school snack", "snack"], ["Pack snow bag", "backpack", "snow_or_cold"], ["Water bottle filled", "water"], ["Coat, hat and mittens on", "outside"]]
          : long
          ? [["Get dressed in today's clothes", "shirt"], ["Eat breakfast at the table", "breakfast"], ["Brush teeth and put retainer in", "toothbrush"], ["Brush hair and put it in a ponytail", "hair"], ["Shoes and winter coat on", "shoes"], ["Grab your backpack and lunch box", "backpack"]]
          : [["Get dressed", "shirt"], ["Eat breakfast", "breakfast"], ["Brush teeth", "toothbrush"], ["Brush hair", "hair"], ["Shoes on", "shoes"], ["Grab your backpack", "backpack"]];
        const bedtime = [["Pajamas on", "moon"], ["Brush teeth", "toothbrush"], ["Read a book", "book"], ["Lights out", "bed"]];
        // The household's own kids (summary.kids), so the School morning view gives each one a column.
        // "long" renames Noah, as the summary does.
        const kids = [[long ? "Maximilian-Alexander" : "Noah", "#BEF264"], ["Emma", "#C2185B"], ["Liam", "#1D4ED8"]];
        let id = 1;
        const make = (name, kid, window, steps, doneCount, streak, points) => ({
          id: String(id++), name, kidName: kid[0], kidColor: kid[1], startsAt: window[0], endsAt: window[1], points, streak,
          finished: doneCount >= steps.length,
          steps: steps.map(([text, icon, onlyWhen], i) => ({ id: `${id}-${i}`, text, icon, done: i < doneCount, ...(onlyWhen ? { onlyWhen } : {}) })),
        });
        const list = [
          make(long ? "Weekday morning routine before school" : "Morning", kids[0], open, morning, 3, 4, 10),
          make("Morning", kids[1], open, morning, window.__kioskFakeMix === "on" ? 1 : 6, 12, 10),
          make("Morning", kids[2], open, window.__kioskFakeMorningSteps === "full" || window.__kioskFakeMix === "on" ? morning : morning.slice(0, 5), 0, 0, 0),
          make("Bedtime", kids[0], ["19:30", "20:30"], bedtime, 0, 2, 5),
          make("Bedtime", kids[1], ["19:30", "20:30"], bedtime, 0, 0, 5),
        ];
        if (routinesMode === "many") for (const kid of kids) list.push(make("After school", kid, ["15:30", "17:00"], morning.slice(0, 3), 1, 1, 0));
        if (routinesMode === "many") list.push(make("Piano", kids[0], ["17:00", "18:00"], [["Practice", "practice"]], 0, 0, 0));
        window.__fakeRoutines = list;
      }
    };
    // Sports news (the School morning view's button and its once-a-morning pop-up): five made-up headlines;
    // window.__kioskFakeSports = "off" answers as if Sports were switched off.
    if (fakeMode && path === "/api/kiosk/news") {
      return Response.json({ items: window.__kioskFakeNewsItems ? [
        { kind: "score", text: ["Noah's team won 32 to 28 on Saturday.", "Noah scored 8 points!"], kid: "Noah", outcome: "win" },
        { kind: "school", text: ["Friday is pajama day at the elementary school."] },
        { kind: "local", text: ["The new ice rink opens on Saturday."] },
      ] : [], stars: [{ memberId: "k0", earned: 85 }, { memberId: "k1", earned: 30 }] });
    }
    if (fakeMode && path === "/api/kiosk/sports-news") {
      if (window.__kioskFakeSports === "off") return fakeJson({ available: false, items: [] });
      const leagues = ["nfl", "nhl", "nba", "mlb", "nfl"];
      return fakeJson({ available: true, items: ["Vikings rally late to win in overtime", "Wild extend point streak to nine games", "Timberwolves top the West after road win", "Twins add a starting pitcher before spring", "Playoff picture: what each team needs this week"]
        .map((headline, i) => ({ id: `s${i}`, league: leagues[i], headline, description: "A made-up line for testing the wall screen." })) });
    }
    // Done on a reminder (Home's banner, the School morning columns): remembered until the page reloads.
    const reminderDone = path.match(/^\/api\/kiosk\/reminders\/([^/]+)\/done$/);
    if (fakeMode && reminderDone) {
      (window.__fakeRemindersDone ??= new Set()).add(decodeURIComponent(reminderDone[1]));
      return fakeJson({ ok: true });
    }
    if (fakeMode !== "empty" && routinesMode !== "off" && path.startsWith("/api/kiosk/routines")) {
      ensureFakeRoutines();
      const startMatch = path.match(/^\/api\/kiosk\/routines\/([^/]+)\/start$/);
      if (startMatch && init && init.method === "POST") {
        const routine = window.__fakeRoutines.find(r => r.id === startMatch[1]);
        if (!routine) return new Response(JSON.stringify({ error: "gone" }), { status: 404 });
        // The screen offers Start only while it's closed, so this keeps the latest, as the server does.
        const now = new Date();
        const at = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
        for (const r of window.__fakeRoutines) if (r.name === routine.name) r.startedAt = at;
        return fakeJson({ ok: true, startedAt: at });
      }
      const match = path.match(/^\/api\/kiosk\/routines\/([^/]+)\/steps\/([^/]+)$/);
      if (match && init && init.method === "POST") {
        const done = JSON.parse(init.body).done;
        const routine = window.__fakeRoutines.find(r => r.id === match[1]);
        const step = routine && routine.steps.find(st => st.id === match[2]);
        if (!routine || !step) return new Response(JSON.stringify({ error: "gone" }), { status: 404 });
        if (routine.finished && !done) return new Response(JSON.stringify({ error: "Already finished today." }), { status: 409 });
        step.done = done;
        const justFinished = !routine.finished && routine.steps.every(st => st.done);
        if (justFinished) { routine.finished = true; routine.streak += 1; }
        return fakeJson({ ok: true, finished: routine.finished, justFinished, pointsEarned: justFinished ? routine.points : 0 });
      }
      return fakeJson({ today: new Date().toISOString().slice(0, 10), routines: window.__fakeRoutines });
    }
    // Home's Music and Temperature tiles (components/kiosk/KioskHomeTiles.tsx): not in "empty".
    if (fakeMode !== "empty" && path === "/api/kiosk/music" && (!init || !init.method || init.method === "GET")) {
      const tag = (name, people) => ({ id: name.toLowerCase().replace(/\W+/g, "-"), name, imageUrl: null, trackCount: 40, people });
      return fakeJson({
        problem: null, message: null, defaultPlace: "Sport Court",
        nowPlaying: fakeMode === "typical" ? null : { isPlaying: true, title: fakeMode === "long" ? "A very long song title that goes on and on (Live at the Arena, Remastered)" : "Here Comes the Sun", subtitle: "The Beatles", imageUrl: null, durationMs: 185000, progressMs: 60000, speaker: { id: "d1", name: "Sport Court", type: "Speaker", isActive: true, volumePercent: 40, supportsVolume: true }, canSkip: true },
        speakers: [{ id: "d1", name: "Sport Court", type: "Speaker", isActive: true, volumePercent: 40, supportsVolume: true }],
        playlists: [tag("Brody's Hoops Mix", ["Brody"]), tag("Emma Dance Party", ["Emma"]), tag("Liam Skate Songs", ["Liam"]), tag("Family Road Trip", [])],
      });
    }
    // Home's Cameras tile: window.__kioskFakeCameras = 0, 1 or 4 (unset: the real route, which may not exist yet).
    if (path === "/api/kiosk/ring/cameras" && typeof window.__kioskFakeCameras === "number") {
      const names = ["Front door", "Sport Court", "Driveway", "Cabin dock"];
      return fakeJson({ cameras: names.slice(0, window.__kioskFakeCameras).map((name, i) => ({ key: `cam${i}`, name })) });
    }
    // Thermostats (Home's tile and the view). With an exit PIN set the server adds a key and a − / + range to the
    // ones that can change; window.__kioskFakeThermoControls = false drops them (no PIN). Changing works in this tab:
    // PIN 1234 is right, 9999 answers "locked", 5555 makes the thermostat refuse. __kioskFakeThermoAuto = true puts
    // Upstairs in auto (two setpoints).
    if (fakeMode !== "empty" && path === "/api/kiosk/thermostats/change" && init?.method === "POST") {
      const body = JSON.parse(init.body);
      const state = window.__fakeThermo || {};
      const json = (status, payload) => new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });
      await new Promise(resolve => setTimeout(resolve, 600));
      if (body.pin === "9999") return json(429, { problem: "locked", error: "Too many wrong PINs. Try again in 15 minutes." });
      if (body.pin !== "1234" && body.pin !== "5555") return json(401, { problem: "pin", error: "That PIN isn't right." });
      if (body.pin === "5555") return json(422, { problem: "refused", error: "The thermostat didn't accept that change." });
      const entry = state[body.key];
      if (!entry) return json(404, { problem: "not_found", error: "That thermostat isn't available right now. Try again in a minute." });
      if (body.resume) { entry.heatSetpoint = entry.scheduleHeat; entry.coolSetpoint = entry.scheduleCool; entry.held = false; }
      else { if (typeof body.heat === "number") entry.heatSetpoint = body.heat; if (typeof body.cool === "number") entry.coolSetpoint = body.cool; entry.held = true; }
      return json(200, { ok: true, heat: body.heat ?? null, cool: body.cool ?? null, resume: !!body.resume });
    }
    if (fakeMode !== "empty" && path === "/api/kiosk/thermostats") {
      const cold = window.__kioskFakeCold;
      const at = new Date().toISOString();
      const long = fakeMode === "long";
      const auto = window.__kioskFakeThermoAuto === true;
      if (!window.__fakeThermo) {
        window.__fakeThermo = {
          k_home_main_floor_00001: { heatSetpoint: 68, coolSetpoint: 76, scheduleHeat: 68, scheduleCool: 76, held: false },
          k_home_upstairs_000002: { heatSetpoint: 66, coolSetpoint: 74, scheduleHeat: 66, scheduleCool: 74, held: true },
          k_cabin_living_room_03: { heatSetpoint: 55, coolSetpoint: 80, scheduleHeat: 55, scheduleCool: 80, held: false },
        };
      }
      const controls = window.__kioskFakeThermoControls !== false;
      const t = (key, name, place, temperature, running, main, alert = null, mode = "heat", humidity = 38) => {
        const state = window.__fakeThermo[key];
        return {
          name, place, temperature, unit: "F", mode, heatSetpoint: state.heatSetpoint, coolSetpoint: mode === "heat" ? null : state.coolSetpoint,
          running, humidity, online: true, main, alert, asOf: at,
          ...(controls ? { key, control: { heat: mode === "cool" ? null : [50, 79], cool: mode === "heat" ? null : [65, 88], gap: 5, step: 1, held: state.held } } : {}),
        };
      };
      const cabin = cold ? t("k_cabin_living_room_03", long ? "Living room by the big lake window" : "Living room", long ? "The family cabin up north" : "Cabin", 48, "heating", false, "low", "heat", 31)
        : t("k_cabin_living_room_03", long ? "Living room by the big lake window" : "Living room", long ? "The family cabin up north" : "Cabin", 55, "idle", false, null, "heat", 31);
      return fakeJson({
        thermostats: [
          t("k_home_main_floor_00001", "Main floor", "Home", 69, "heating", true, null, "heat", 41),
          t("k_home_upstairs_000002", "Upstairs", "Home", 67, auto ? "cooling" : "idle", false, null, auto ? "auto" : "heat", 44),
          cabin,
        ],
        alerts: cold ? [{ name: "Living room", place: "Cabin", kind: "low", temperature: 48, unit: "F" }] : [],
        needsParent: window.__kioskFakeSignIn === true,
      });
    }
    if (path === "/api/kiosk/ring/doorbell" && window.__kioskFakeDoorbell) {
      const mode = window.__kioskFakeDoorbell;
      if (window.__fakeDoorbellMode !== mode) { window.__fakeDoorbellMode = mode; window.__fakeDoorbellAt = Date.now(); }
      const since = window.__fakeDoorbellAt;
      const iso = new Date(since).toISOString();
      const ring = { id: `fake-ring-${since}`, kind: "ring", at: iso, cameraKey: "fake-front", name: "Front Door" };
      const motion = { id: `fake-motion-${since}`, kind: "motion", at: iso, cameraKey: "fake-drive", name: mode === "long" ? "Driveway by the garage and the basketball hoop" : "Driveway" };
      // Only cameras allowed on the wall screen pop up; the server sends nothing for any other. A ring lasts 2 minutes, motion 1.
      const events = [
        ...(["allowed", "both", "long"].includes(mode) && Date.now() - since < 120_000 ? [ring] : []),
        ...(["motion", "both", "long"].includes(mode) && Date.now() - since < 60_000 ? [motion] : []),
      ];
      const v = events.length === 0 ? "none" : `t${since % 1e9}-${events.map(event => event.kind[0]).join("")}`;
      const seen = new URL(url, location.origin).searchParams.get("v");
      // Like the real route: hold the ask a little when nothing changed (5 s here, 25 s there).
      if (seen === v) await new Promise(resolve => setTimeout(resolve, 5_000));
      return fakeJson({ doorbell: events[0]?.kind === "ring" ? { id: ring.id, at: ring.at, cameraKey: ring.cameraKey, name: ring.name } : null, events, v, waitMs: 0 });
    }
    const vacuumMode = window.__kioskFakeVacuum;
    const vacuumAction = path.match(/^\/api\/kiosk\/vacuum\/([\w-]{22})\/(pause|resume|home)$/);
    if (vacuumMode && vacuumMode !== "off" && (path === "/api/kiosk/vacuum" || vacuumAction)) {
      const long = fakeMode === "long";
      const rooms = long ? ["Living Room by the Fireplace", "Upstairs Hallway and Landing"] : ["Kitchen", "Hallway"];
      if (!window.__fakeVacuum || window.__fakeVacuum.mode !== `${vacuumMode}|${fakeMode}`) {
        const one = { key: "FakeVacuumKey000000001", name: null, battery: 82, rooms: [], help: null };
        const list = {
          cleaning: [{ ...one, phase: "cleaning" }],
          rooms: [{ ...one, phase: "cleaning", rooms }],
          paused: [{ ...one, phase: "paused", rooms }],
          stuck: [{ ...one, phase: "stuck", battery: 41, help: long ? "its side brush is tangled, probably with a sock or a charging cable" : "its main brush is jammed" }],
          returning: [{ ...one, phase: "returning", battery: 37 }],
          two: [
            { ...one, name: long ? "Rosie the Robot Downstairs" : "Rosie", phase: "cleaning", rooms },
            { ...one, key: "FakeVacuumKey000000002", name: long ? "The Upstairs Bot by the Stairs" : "Upstairs", phase: "stuck", battery: 18, help: "it's trapped" },
          ],
        }[vacuumMode] ?? [];
        window.__fakeVacuum = { mode: `${vacuumMode}|${fakeMode}`, list, docksAt: new Map() };
      }
      const state = window.__fakeVacuum;
      const canFor = v => v.phase === "cleaning" ? ["pause", "home"] : v.phase === "paused" ? ["resume", "home"] : v.phase === "stuck" ? ["home"] : [];
      for (const [key, at] of state.docksAt) if (Date.now() >= at) { state.list = state.list.filter(v => v.key !== key); state.docksAt.delete(key); }
      if (vacuumAction) {
        await new Promise(resolve => setTimeout(resolve, 900));
        const target = state.list.find(v => v.key === vacuumAction[1]);
        if (window.__kioskFakeVacuumFail || !target || !canFor(target).includes(vacuumAction[2])) {
          return new Response(JSON.stringify({ ok: false, error: "The vacuum can't do that right now." }), { status: 409, headers: { "Content-Type": "application/json" } });
        }
        target.phase = vacuumAction[2] === "pause" ? "paused" : vacuumAction[2] === "resume" ? "cleaning" : "returning";
        if (vacuumAction[2] === "home") state.docksAt.set(target.key, Date.now() + 20_000);
        return fakeJson({ ok: true });
      }
      return fakeJson({ vacuums: state.list.map(v => ({ ...v, can: canFor(v) })) });
    }
    const response = await real(input, init);
    if (!url.includes("/api/kiosk/summary") || !response.ok) return response;
    const s = await response.json();
    if (window.__kioskFakeDay) s.today = window.__kioskFakeDay;
    const day = (n) => { const d = new Date(`${s.today}T12:00:00`); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
    const at = (n, h, m = 0) => { const d = new Date(`${day(n)}T00:00:00`); d.setHours(h, m); return d.toISOString(); };
    const monday = (() => { const d = new Date(`${s.today}T12:00:00`); return -((d.getDay() + 6) % 7); })();
    const ajWork = ["Team standup", "Client call – Hendricks", "1:1 with Sam", "Pipeline review", "Lunch with Mark", "Board prep", "Site visit", "Quarterly planning", "Investor update", "Coffee – Dana"];
    const emily = ["Book club", "Yoga", "Dentist – Emma", "Piano lesson – Liam", "PTA meeting", "Haircut", "Volunteer at school library"];
    const events = [];
    let id = 0;
    const add = (calendar, title, start, end, allDay = false, kind = "family") => events.push({ id: `f${id++}`, title, start, end, allDay, calendar, kind });
    for (let n = monday; n < monday + 14; n++) {
      const dow = (n - monday) % 7;
      const weekend = dow >= 5;
      // AJ: a work calendar mixed with family, ~6 a weekday.
      const ajCount = weekend ? (dow === 5 ? 2 : 0) : 4 + ((n + 7) % 4);
      for (let i = 0; i < ajCount; i++) add("AJ", weekend ? ["Soccer – Liam vs. Eagan", "Hockey practice"][i] : ajWork[(n * 3 + i + 20) % ajWork.length], at(n, 8 + i * 1.5 | 0, (i % 2) * 30), at(n, 9 + i * 1.5 | 0, (i % 2) * 30), false, weekend ? "family" : "work");
      // Emily: lighter, ~8 a week.
      if (dow % 2 === 0 || dow === 5) add("Emily", emily[(n + 10) % emily.length], at(n, 17 + (n % 2)), at(n, 18 + (n % 2)));
    }
    // Something starting soon and something on now, today.
    const nowD = new Date();
    add("Emily", "Pick up Emma from swim", new Date(nowD.getTime() + 25 * 60_000).toISOString(), new Date(nowD.getTime() + 55 * 60_000).toISOString());
    add("AJ", "Focus time", new Date(nowD.getTime() - 20 * 60_000).toISOString(), new Date(nowD.getTime() + 40 * 60_000).toISOString(), false, "work");
    // A family thing late today, after the work meetings, so Home has to choose.
    add("Emily", "Family movie night", at(0, 19, 30), at(0, 21, 30));
    // All-day and multi-day: bars along the top.
    add("Emily", "No school – teacher workday", day(monday + 7), day(monday + 8), true);
    add("AJ", "Cabin weekend", day(monday + 4), day(monday + 7), true);
    add("Emily", "Grandma visiting", day(monday + 2), day(monday + 5), true);
    add("AJ", "Chicago work trip", at(monday + 8, 6), at(monday + 10, 20), false, "work");
    add("Emily", "Liam's birthday", day(monday + 10), day(monday + 11), true);
    add("AJ", "Christmas break", day(monday + 11), day(monday + 21), true);
    add("Emily", "Trash & recycling", day(monday + 3), null, true);
    const people = [["Emma", "#C2185B", "E"], ["Liam", "#1D4ED8", "L"], ["Noah", "#BEF264", "N"]];
    // Who each event is for (the server's AI, lib/calendarPeople.ts), and one
    // event that was on both calendars, shown once with both kids' colours.
    const person = (name) => { const p = people.find(entry => entry[0] === name); return { id: name, name: p[0], color: p[1], initials: p[2] }; };
    for (const e of events) {
      const names = people.map(p => p[0]).filter(name => e.title.includes(name));
      e.people = names.map(person);
      e.calendars = [e.calendar];
    }
    add("Emily", "Rudolph show – Emma & Noah", at(1, 18), at(1, 19, 30));
    Object.assign(events[events.length - 1], { people: [person("Emma"), person("Noah")], calendars: ["Emily", "AJ"] });
    add("Emily", "Hockey practice", at(2, 16), at(2, 17));
    Object.assign(events[events.length - 1], { people: [person("Liam")], calendars: ["Emily"] });
    // For everyone: shown once, in the Family colour.
    const family = { id: "family", name: "Family", color: "#1E3A5F", initials: "F" };
    for (const n of [monday + 6, monday + 13]) {
      add("Emily", "Church", at(n, 9, 30), at(n, 10, 45));
      Object.assign(events[events.length - 1], { people: [family], calendars: ["Emily", "AJ"] });
    }
    for (const e of events) if (e.title === "Family movie night") e.people = [family];
    events.sort((a, b) => a.start.localeCompare(b.start));
    const choreTitles = ["Feed the dog", "Empty dishwasher", "Make bed", "Take out recycling", "Practice reading 20 min", "Clean up toys"];
    // Pictures as the server would guess them (api-server lib/kidPictures.ts).
    const choreIcons = ["pet", "dishes", "bed", "trash", "book", "tidy"];
    const chores = Array.from({ length: 13 }, (_, i) => { const p = people[i % 3]; return { id: `c${i}`, title: choreTitles[i % 6], icon: choreIcons[i % 6], assigneeName: p[0], assigneeColor: p[1], assigneeInitials: p[2], dueDate: s.today, isOverdue: i === 2, points: 1, awaitingApproval: i === 4 }; });
    const meals = [];
    for (let dow = 0; dow < 7; dow++) for (const t of ["breakfast", "lunch", "dinner"]) if ((dow + t.length) % 4) meals.push({ id: `${dow}${t}`, dayOfWeek: dow, mealType: t, meal: t === "dinner" ? "Sheet-pan chicken fajitas with peppers" : t === "lunch" ? "Turkey wraps" : "Oatmeal & berries" });
    // window.__kioskFakeSky = "snow" (code 73) or "raining" (63) makes it snow or rain now (the falling snow and rain behind Home).
    const skyCode = window.__kioskFakeSky === "snow" ? 73 : window.__kioskFakeSky === "raining" ? 63 : 3;
    const weather = { temperatureF: 34, feelsLikeF: 28, windMph: 9, humidityPct: 70, code: skyCode, isDay: true, highF: 38, lowF: 22, rainChancePct: 20, sunrise: null, sunset: null,
      forecast: [0,1,2,3,4].map(n => ({ date: day(n), highF: 38 - n, lowF: 22 + n, code: [3, 71, 0, 61, 2][n], rainChancePct: [20, 60, 0, 45, 10][n] })) };
    const reminders = [{ id: "r1", title: "Take vitamins", time: "07:30", personName: null, personColor: null, personInitials: null, doneToday: true, days: 127, onDate: null },
                       { id: "r2", title: "Pack swim bag", time: "15:00", personName: "Emma", personColor: "#e11d48", personInitials: "E", doneToday: false, days: 127, onDate: null },
                       { id: "r3", title: "Library book in backpack", time: "07:05", personName: "Liam", personColor: "#1D4ED8", personInitials: "L", doneToday: false, days: 127, onDate: null }];
    if (window.__kioskFakeMix === "on") {
      // The same reminder for every kid at the same time (said once), and two more each; Emma's library book is Done.
      const clock = (minutes) => { const d = new Date(Date.now() + minutes * 60_000); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
      const kid = (name) => { const p = people.find(entry => entry[0] === name); return { personName: p[0], personColor: p[1], personInitials: p[2] }; };
      const one = (id, title, time, name, doneToday = false) => ({ id, title, time, ...kid(name), doneToday, days: 0, onDate: s.today });
      window.__fakeMixSwim ??= clock(0);
      reminders.length = 0;
      reminders.push(
        one("swim-n", "Pack your swim bag", window.__fakeMixSwim, "Noah"), one("swim-e", "Pack your swim bag", window.__fakeMixSwim, "Emma"), one("swim-l", "Pack your swim bag", window.__fakeMixSwim, "Liam"),
        one("mx1", "Return library book", clock(-40), "Emma", true), one("mx2", "Practice spelling words", clock(20), "Emma"),
        one("mx3", "Bring a rock for show and tell", clock(15), "Noah"), one("mx4", "Gym shoes in your backpack", clock(10), "Liam"),
      );
      // Four overdue chores (weekly/one-off; daily ones aren't overdue any more), first, as the server's due-date order has them.
      const overdue = [["Clean your room", "tidy", "Noah"], ["Wipe the bathroom sink", "tidy", "Emma"], ["Fold your laundry", "tidy", "Emma"], ["Water the plants", "outside", "Liam"]];
      chores.unshift(...overdue.map(([title, icon, name], i) => { const p = people.find(entry => entry[0] === name); return { id: `od${i}`, title, icon, assigneeName: p[0], assigneeColor: p[1], assigneeInitials: p[2], dueDate: day(-3 - i), isOverdue: true, points: 5, awaitingApproval: false }; }));
      for (const c of chores) if (!c.id.startsWith("od")) c.isOverdue = false;
    }
    for (const [i, reminder] of reminders.entries()) if (window.__fakeRemindersDone?.has(reminder.id)) reminders[i] = { ...reminder, doneToday: true };
    // Points: three kids, a dozen rewards (so the rewards sheet pages), one waiting.
    const rewardTitles = ["15 min screen time", "Pick the movie", "Stay up 15 min late", "Pick dinner", "Ice cream trip", "Skip a chore", "Friend sleepover", "New book", "Trip to the trampoline park", "$5 at the toy store", "Breakfast in bed", "Choose the weekend outing"];
    const points = { kids: people.map(([name, color, initials], i) => ({ memberId: `k${i}`, name, color, initials, balance: [240, 35, 1280][i], available: [190, 35, 1280][i], waiting: i === 0 })),
      rewards: rewardTitles.map((title, i) => ({ id: `w${i}`, title, icon: ["game", "movie", "moon", "dinner", "treat", "star", "moon", "book", "outside", "gift", "dinner", "outside"][i], cost: [25, 40, 50, 100, 120, 150, 300, 200, 500, 400, 75, 250][i] })).sort((a, b) => a.cost - b.cost) };
    // Reward goals: the first kid is saving toward one (190 of 400), the third has enough for theirs; the second has none.
    // window.__kioskFakeGoals = "off" drops them.
    if (window.__kioskFakeGoals !== "off") {
      const goalOf = (cost) => { const r = points.rewards.find(x => x.cost === cost); return r ? { rewardId: r.id, title: r.title, cost: r.cost } : null; };
      points.kids[0].goal = goalOf(400); points.kids[1].goal = null; points.kids[2].goal = goalOf(500);
    }
    // Kids oldest first (Noah, Emma, Liam): chores group in that order. Two grocery asks waiting.
    const kids = [people[2], people[0], people[1]].map(([name, color, initials], i) => ({ id: `k${[2, 0, 1][i]}`, name, color, initials }));
    const groceryRequests = [{ id: "g1", text: "Goldfish crackers", personName: "Emma" }, { id: "g2", text: "Strawberry yogurt tubes", personName: "Liam" }];
    const upForGrabs = [
      { id: "u1", title: "Wash the car", icon: "outside", points: 25, paid: false, spotsLeft: 2, takenBy: [] },
      { id: "u2", title: "Rake the front yard", icon: "outside", points: 40, paid: true, spotsLeft: 1, takenBy: [] },
      { id: "u3", title: "Clean out the garage shelves", icon: "outside", points: 30, paid: false, spotsLeft: 1, takenBy: [] },
    ];
    // A kids' home job any kid may do (Maintenance → "Kids can do this"): Done asks "Who did it?".
    if ((window.__kioskFake || "busy") === "busy" && window.__kioskFakeMaintenance !== "off") chores.push({ id: "kj1", title: "Shovel the front steps", icon: "outside", assigneeName: null, assigneeColor: null, assigneeInitials: null, dueDate: s.today, isOverdue: false, points: 15, awaitingApproval: false, kidJob: true });
    // window.__kioskFakeGrabs = "none": nothing up for grabs (Kids → Chores → More says so).
    if (window.__kioskFakeGrabs === "none") upForGrabs.length = 0;
    // Grabbed copies on the kids' chores (Drop): Noah's still free for 90 s from the first load, Emma's past that.
    if (!window.__kioskFakeGrabbedAt) window.__kioskFakeGrabbedAt = Date.now();
    const freeUntil = window.__kioskFakeGrabbedAt + 90_000;
    const grabCopies = window.__kioskFakeGrabs === "none" ? [] : [
      ["grab1", "Wash the car", "Noah", 25, freeUntil > Date.now() ? new Date(freeUntil).toISOString() : null],
      ["grab2", "Clean out the garage shelves", "Emma", 30, null],
    ].filter(([id]) => !(window.__kioskFakeDropped || []).includes(id)).map(([id, title, name, stars, free]) => {
      const p = people.find(entry => entry[0] === name);
      return { id, title, icon: "outside", assigneeName: p[0], assigneeColor: p[1], assigneeInitials: p[2], dueDate: s.today, isOverdue: false, points: stars, awaitingApproval: false, grab: { freeUntil: free, cost: Math.floor(stars / 2) } };
    });
    window.__kioskFakeGrabCopies = grabCopies;
    // Hourly: cold, light snow around midday today, clear tomorrow and the day after (the header shows as many parts as fit).
    weather.hourly = [0, 1, 2].flatMap(n => Array.from({ length: 24 }, (_, h) => ({
      time: `${day(n)}T${String(h).padStart(2, "0")}:00`,
      tempF: n === 0 ? Math.round(22 + 12 * Math.sin((h - 9) / 24 * Math.PI * 2 * 0.9)) : 18 + Math.round(h / 3),
      feelsLikeF: n === 0 ? Math.round(16 + 12 * Math.sin((h - 9) / 24 * Math.PI * 2 * 0.9)) : 12 + Math.round(h / 3),
      code: n === 0 ? (h >= 11 && h <= 15 ? 73 : h >= 16 ? 3 : 2) : 0,
      isDay: h >= 7 && h < 17,
      snowDepthIn: 3,
    })));
    // window.__kioskFakeSky = "clear": a calm, dry day with little swing (Home folds the forecast away after recess).
    if (window.__kioskFakeSky === "clear") {
      for (const hour of weather.hourly) { hour.code = hour.isDay ? 1 : 0; hour.tempF = 30 + Math.round(Math.min(6, Math.abs(12 - Number(hour.time.slice(11, 13))) / 2)); hour.feelsLikeF = hour.tempF - 6; }
      weather.code = 1; weather.radar = false; weather.highF = 36; weather.lowF = 24;
    } else if (window.__kioskFakeSky === "rain") {
      // Dry now, rain from the next hour (the rain pop-up and the Radar button).
      const next = new Date(); next.setHours(next.getHours() + 1, 0, 0, 0);
      for (const hour of weather.hourly) { const h = Number(hour.time.slice(11, 13)); const d = hour.time.slice(0, 10); hour.code = d === day(0) && h >= next.getHours() && h <= next.getHours() + 3 ? 61 : 2; hour.tempF = 44; hour.feelsLikeF = 40; }
      weather.code = 2; weather.radar = true; weather.temperatureF = 44;
    }
    // window.__kioskFakeKids = 4: a fourth kid (Ava), to check the school morning card with four rows of kids.
    if (Number(window.__kioskFakeKids) === 4) kids.push({ id: "k3", name: "Ava", color: "#d97706", initials: "A" });
    // Each kid's recess (Settings → Calendar & weather → Recess times): Noah 11:30, Emma 11:30 and 1:30, Liam 12:15, Ava 12:15.
    // window.__kioskFakeRecess = "off" drops them.
    const recessTimes = { Noah: ["11:30"], Emma: ["11:30", "13:30"], Liam: ["12:15"], Ava: ["12:15"] };
    const kidRecesses = window.__kioskFakeRecess === "off" ? [] : kids.filter(k => recessTimes[k.name]).map(k => ({ name: k.name, color: k.color, times: recessTimes[k.name] }));
    // window.__kioskFakeRotation: the school's rotation day, 1–6 (default 3), or "off" for none.
    const rotation = window.__kioskFakeRotation === "off" ? null : Number(window.__kioskFakeRotation) || 3;
    const school = {
      rotationDay: rotation,
      recess: null,
      kidRecesses,
    };
    // "Bus in 12 min", "Leave by 3:40 for Hockey" and countdowns (components/kiosk/KioskDepartures.tsx).
    const leave = window.__kioskFakeLeave || "bus";
    const hhmm = (minutesFromNow) => { const d = new Date(Date.now() + minutesFromNow * 60_000); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
    const forKids = [{ name: "Emma", color: "#e11d48", initials: "E" }, { name: "Liam", color: "#2563eb", initials: "L" }];
    const bus = (minutes) => [{ id: "d1", name: "School bus", time: hhmm(minutes), windowMinutes: 10, announce: false, people: forKids }];
    // "school": everyone's school bus 40 minutes from now, so the school morning card is up without the countdown.
    const departures = leave === "bus" ? bus(8) : leave === "soon" ? bus(4) : leave === "now" ? bus(-1)
      : leave === "school" ? [{ id: "d1", name: "School bus", time: hhmm(40), windowMinutes: 10, announce: false, people: [] }] : [];
    if (leave === "hockey") events.push({ id: "hockey", title: "Hockey practice", start: new Date(Date.now() + 50 * 60_000).toISOString(), end: new Date(Date.now() + 110 * 60_000).toISOString(), allDay: false, calendar: "Emily", calendars: ["Emily"], kind: "family", people: [], travelMinutes: 35, countDown: false });
    const countdowns = [
      { id: "countdown:1", name: "Holden's birthday", date: day(5), daysLeft: 5, emoji: "🎂", source: "countdown" },
      { id: "calendar:x", name: "Winter break", date: day(9), daysLeft: 9, emoji: null, source: "calendar" },
      { id: "countdown:2", name: "Disney", date: day(23), daysLeft: 23, emoji: "🏰", source: "countdown" },
      { id: "countdown:3", name: "Grandma visits", date: day(41), daysLeft: 41, emoji: null, source: "countdown" },
    ];
    if ((window.__kioskFake || "busy") === "long") {
      for (const c of countdowns) c.name += " with the whole family and cousins";
      for (const d of departures) { d.name = "Morning carpool to Lincoln Elementary"; d.people = [...forKids, { name: "Maximilian-Alexander", color: "#16a34a", initials: "M" }, { name: "Noah", color: "#9333ea", initials: "N" }]; }
    }
    const mode = window.__kioskFake || "busy";
    // window.__kioskFakeBackground: "theme" (no photo) or "photo".
    const bgFake = window.__kioskFakeBackground;
    if (bgFake) { s.background = bgFake; if (bgFake === "theme") s.photoVersion = null; }
    // window.__kioskFakeTheme: "light" or "dark" (the screen's Light & dark setting), for checking both.
    if (window.__kioskFakeTheme) s.display = { ...(s.display || {}), themeMode: window.__kioskFakeTheme };
    // window.__kioskFakeClockFont: "block", "tall", "clear" or "rounded" (Settings → Wall screen → Font).
    if (window.__kioskFakeClockFont) s.clockFont = window.__kioskFakeClockFont;
    // window.__kioskFakeAwake: the resting clock's minutes awake after a touch (Settings → Wall screen → Resting
    // clock; default 15, 1–120). A freshly loaded screen rests at once outside the morning and the night clock.
    s.idleClock = { awakeMinutes: Number(window.__kioskFakeAwake) || 15 };
    if (mode === "typical") {
      // A few events today and tomorrow (family ones), five chores, the two nearest countdowns.
      const keep = new Set([day(0), day(1)]);
      const few = events.filter(e => e.kind !== "work" && keep.has(String(e.start).slice(0, 10))).slice(0, 4);
      events.length = 0; events.push(...few);
      chores.splice(5);
      countdowns.splice(2);
    }
    // Chores due later, last as the server orders them (api-server screenChoreOrder): a weekly one due in 3 days
    // (Kids → Chores lists it all week with "Due …"; never on Home) and an every-two-weeks one due in 10.
    // window.__kioskFakeLater = "off" drops them.
    if (window.__kioskFakeLater !== "off") {
      const later = [["Vacuum your room", "tidy", "Emma", 3, 10], ["Change your sheets", "bed", "Liam", 10, 15]];
      chores.push(...later.map(([title, icon, name, inDays, stars], i) => { const p = people.find(entry => entry[0] === name); return { id: `later${i}`, title, icon, assigneeName: p[0], assigneeColor: p[1], assigneeInitials: p[2], dueDate: day(inDays), isOverdue: false, points: stars, awaitingApproval: false }; }));
    }
    if (mode !== "empty") chores.unshift(...grabCopies);
    if (mode === "empty") return new Response(JSON.stringify({ ...s, weatherAlerts: fakeAlerts(), weather: null, school: null, meals: [], chores: [], reminders: [], maintenance: [], points: { kids: [], rewards: [] }, kids: [], groceryRequests: [], upForGrabs: [], calendar: { configured: true, events: [], failedCalendars: [] } }), { status: 200, headers: { "Content-Type": "application/json" } });
    if (mode === "loading") return new Response(JSON.stringify({ ...s, calendar: { configured: true, events: [], failedCalendars: [], pending: ["AJ", "Emily"] } }), { status: 200, headers: { "Content-Type": "application/json" } });
    if (mode === "long") for (const r of reminders) if (r.id === "r3") r.title = "Library book and the signed field trip form in your backpack";
    if (mode === "long") { for (const e of events) e.title += " at the community center across town, bring snacks"; for (const c of chores) c.title += " and put everything back where it belongs"; for (const r of points.rewards) r.title += " with a friend of your choice on a Saturday"; for (const k of points.kids) if (k.goal) k.goal.title += " with a friend of your choice on a Saturday"; points.kids[2].name = "Maximilian-Alexander"; kids[0].name = "Maximilian-Alexander"; for (const r of school.kidRecesses) if (r.name === "Noah") r.name = kids[0].name; for (const g of groceryRequests) g.text += " the big family-size box please"; for (const u of upForGrabs) u.title += " and sweep the driveway when you are done"; }
    // Routine progress for the routine pop-up and Home's pill (lib/kioskPopups.ts).
    ensureFakeRoutines();
    const routines = routinesMode === "off" ? [] : window.__fakeRoutines.map(r => ({ id: r.id, name: r.name, kidName: r.kidName, startsAt: r.startsAt, endsAt: r.endsAt, finished: r.finished, startedAt: r.startedAt || null, done: r.steps.filter(x => x.done).length, total: r.steps.length }));
    const routineDayMode = window.__kioskFakeRoutineDay;
    const routineDay = routineDayMode === "off" ? { schoolDay: false, hatchWake: null }
      : routineDayMode === "hatch" ? { schoolDay: false, hatchWake: hhmm(-10) }
      : { schoolDay: true, hatchWake: null };
    const morningMode = window.__kioskFakeMorning;
    const schoolMorning = morningMode === "on" || morningMode === "time"
      ? { enabled: true, startTime: morningMode === "time" ? "06:00" : null, hatchWake: morningMode === "on" ? hhmm(-30) : null,
        breakfasts: mode === "long" ? [{ label: "Lincoln Elementary breakfast", items: ["Whole Grain Mini Maple Pancakes with Syrup", "Cinnamon Toast Crunch Cereal Bowl", "Strawberry Yogurt Cup", "Apple Juice"] }]
          : [{ label: "Breakfast", items: ["Mini Pancakes", "Yogurt Cup", "Apple Juice"] }] }
      : null;
    if (window.__kioskFakeMeals === "few") { meals.length = 0; for (const dow of [1, 2, 3, 4]) meals.push({ id: `few${dow}`, dayOfWeek: dow, mealType: "dinner", meal: mode === "long" ? "Grandma's slow-cooker beef stew with crusty bread and a side salad" : ["Tacos", "Spaghetti", "Chicken stir-fry", "Pizza night"][dow - 1] }); }
    const weekdays = [0, 1, 2, 3, 4].map(n => day(monday + n));
    school.menuWeek = [
      { label: "Breakfast", kind: "breakfast", days: weekdays.map(date => ({ date, items: mode === "long" ? ["Whole Grain Mini Maple Pancakes with Syrup", "Strawberry Yogurt Cup"] : ["Mini Pancakes", "Yogurt Cup"] })) },
    ];
    const occasionMode = window.__kioskFakeOccasion || "tomorrow";
    const occasions = occasionMode === "off" ? [] : occasionMode === "today"
      ? [{ id: "birthday:emma", kind: "birthday", text: mode === "long" ? "Happy birthday, Emma! Daphne turns 6 today too!" : "Happy birthday, Emma!", daysAway: 0, names: ["Emma"] }]
      : [{ id: "birthday:emma", kind: "birthday", text: "Emma turns 8 tomorrow!", daysAway: 1, names: ["Emma"] }];
    // The household's people (parents, then the kids, oldest first), for dot letters and photos by name.
    const peopleList = [{ id: "p1", name: "Emily", color: "#e11d48", initials: "E" }, { id: "p2", name: "AJ", color: "#0f766e", initials: "A" }, ...kids];
    if (window.__kioskFakeNews) {
      s.familyName = "Sample";
      school.days = window.__kioskFakeNews === "off" ? [{ date: s.today, kind: "off", time: null, delayMinutes: null }] : [];
      if (window.__kioskFakeNews === "quiet") events.length = 0;
      // The real server's ids: an event's people are the household's members.
      for (const e of events) e.people = e.people?.map(p => (p.id === "family" ? { ...p, id: "0" } : { ...p, id: kids.find(k => k.name === p.name)?.id ?? p.id }));
    }
    const tomorrowInfo = { morningDeparture: "07:55", pickup: "trash_recycling" };
    const gameMode = window.__kioskFakeGame;
    if (!gameMode || gameMode === "off") window.__fakeGame = null;
    else if (!window.__fakeGame || window.__fakeGame.mode !== gameMode) {
      // On the minute, so the pop-up's "at 7:00" reads like a real start; the same start on every refresh.
      const lead = { early: 180, later: 20, hype: 12, long: 12, vikings: 10, show: 10, "show-basketball": 12 }[gameMode] ?? 4;
      window.__fakeGame = { mode: gameMode, startsAt: new Date(Math.ceil((Date.now() + lead * 60_000) / 60_000) * 60_000).toISOString(),
        ...(gameMode === "early" ? { showAt: new Date().toISOString(), showUntil: new Date(Date.now() + 45 * 60_000).toISOString() } : {}) };
    }
    const game = window.__fakeGame && {
      teamShort: gameMode === "long" ? "Minnesota Golden Gophers" : gameMode === "hockey" ? "Wild" : gameMode === "vikings" || gameMode === "show" ? "Vikings" : "Wolves",
      sport: gameMode === "long" ? "other" : gameMode === "hockey" ? "hockey" : gameMode === "vikings" || gameMode === "show" ? "football" : "basketball",
      startsAt: window.__fakeGame.startsAt,
      ...(gameMode === "early" ? { showAt: window.__fakeGame.showAt, showUntil: window.__fakeGame.showUntil } : {}),
      ...(gameMode === "vikings" || gameMode === "show" ? { skol: true } : {}),
      ...(gameMode === "show-basketball" ? { show: [
        { role: "host", text: "Good evening, basketball fans, and welcome to the pregame show! Tip-off is just minutes away and this building is buzzing." },
        { role: "cohost", text: "I can smell the popcorn already, partner. This is my favorite part of the night." },
        { role: "host", text: "So let's get right to it. What wins this game tonight?" },
        { role: "cohost", text: "Rebounds. When a shot goes up, find somebody, put a body on them, and go get the ball. Simple as that." },
        { role: "host", text: "And that starts with footwork, doesn't it?" },
        { role: "cohost", text: "It sure does. Big feet, low hips, strong hands. My old coach made us do it a hundred times a day, and he was right." },
        { role: "host", text: "Now give the kids at home a player to watch." },
        { role: "cohost", text: "Watch the one without the ball. The best cut of the night happens when nobody is looking." },
        { role: "host", text: "I love that! Sneaky and smart. What about the defense?" },
        { role: "cohost", text: "Hands up, talk to each other, and get back. If you hear five voices out there, that's a good defense." },
        { role: "host", text: "Halfway through our keys, so time for a quick quiz. How many points is a shot from way downtown?" },
        { role: "cohost", text: "Everybody at home, shout it out! That's three, and I hope we see a bunch of them." },
        { role: "host", text: "Three it is! And what do you do when you miss one?" },
        { role: "cohost", text: "You shoot the next one. Great shooters have a very short memory." },
        { role: "host", text: "That is good advice for homework, too." },
        { role: "cohost", text: "Ha, it is! Miss one, take a breath, and try the next one." },
        { role: "host", text: "The players are heading to the floor. One last thought before we go?" },
        { role: "cohost", text: "Be loud!" },
        { role: "host", text: "You heard the coach. How loud?" },
        { role: "cohost", text: "Loud enough to shake the cupboards, partner. Give them everything you've got." },
        { role: "host", text: "Then everybody up, everybody loud, and let's go, Wolves!" },
      ] } : {}),
      ...(gameMode === "show" ? { show: [
        { role: "host", text: "Welcome to the pregame show, everybody! I'm here with my partner, and we have a big one today." },
        { role: "cohost", text: "Big is right! I've been up since breakfast practicing my touchdown dance." },
        { role: "host", text: "Save some energy, partner! Tell the family what to watch for." },
        { role: "cohost", text: "Watch the very first drive. A quick score gets this whole kitchen jumping!" },
        { role: "host", text: "Let's ask our rookie! Bo Biscuit, how did you get ready?" },
        { role: "rookie", text: "I stretched, I studied the plays, and I put my helmet on backwards. Twice!" },
        { role: "host", text: "You heard it here first. Everybody on your feet for the Vikings!" },
      ] } : {}),
    };
    const money = window.__kioskFakeMoney !== "off";
    const merged = { ...s, maintenanceTab: window.__kioskFakeMaintenance !== "off", money, occasions, people: peopleList, tomorrow: tomorrowInfo, game: game || null, weatherAlerts: fakeAlerts(), schoolMorning, weather, school, meals, chores, reminders, departures, countdowns, points, kids, groceryRequests, upForGrabs, routines, routineDay, maintenance: [{ id: "m1", title: "Replace furnace filter", propertyName: "Home", nextDueDate: s.today, isOverdue: true }],
      calendar: mode === "partial"
        ? { configured: true, events: events.filter(e => e.calendar === "AJ"), failedCalendars: [], pending: ["Emily"] }
        : { configured: true, events, failedCalendars: [], pending: [] }, ...(window.__fakeExtra || {}) };
    if (window.__kioskFakeCalendar === "none") merged.calendar = { configured: false, events: [], failedCalendars: [] };
    return new Response(JSON.stringify(merged), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  // window.__kioskShowGaps(): the quiet between one spoken line and the next since the page's sound began, in ms, from
  // the sound itself (each piece of speech is a 24 kHz buffer): what it holds and when it was scheduled.
  if (!window.__kioskShowGaps) {
    const spoken = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when = 0, ...rest) {
      if (this.buffer?.sampleRate === 24000 && this.buffer.numberOfChannels === 1) {
        const data = this.buffer.getChannelData(0);
        let first = -1, last = -1;
        for (let i = 0; i < data.length; i++) if (Math.abs(data[i]) > 0.01) { if (first < 0) first = i; last = i; }
        if (first >= 0) spoken.push([Math.max(when, this.context.currentTime) + first / 24000, Math.max(when, this.context.currentTime) + last / 24000]);
      }
      return start.call(this, when, ...rest);
    };
    window.__kioskShowGaps = () => spoken.slice(1).map(([from], i) => Math.round((from - spoken[i][1]) * 1000)).filter(gap => gap > 60);
  }
  document.dispatchEvent(new Event("visibilitychange"));
  return "patched";
})()

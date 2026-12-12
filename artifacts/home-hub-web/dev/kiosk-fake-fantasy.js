// Dev only: fakes /api/kiosk/fantasy in this tab. window.__fantasyFake = "on" (two kids, one playing now) | "off" (not configured).
(() => {
  if (window.__fantasyFakeInstalled) return; window.__fantasyFakeInstalled = true;
  const real = window.fetch.bind(window);
  const player = (name, slot, points, game) => ({ name, slot, points, projected: points + 3, game, kickoff: null, injury: null });
  const entry = (key, memberName, color, initials, live) => ({
    key, sport: "ffl", scoring: "points", season: 2026, memberName, color, initials, leagueName: "Family League", problem: null, stale: false, seasonOver: false, out: false, updatedAt: Date.now(),
    team: { name: `${memberName}'s Gridiron Gang`, abbrev: initials, wins: 9, losses: 5, ties: 0, standing: 3, teamCount: 10 },
    matchup: { week: 15, label: "Week 15 · Playoffs", myCategories: null, playoff: true, consolation: false, bye: false, myPoints: 88.4, myProjected: 112.0,
      opponent: { name: "Touchdown Tigers", abbrev: "TT", points: 79.1, projected: 104.5, record: "10-4", categories: null }, result: null,
      starters: ["QB","RB","RB","WR","WR","TE","FLEX","D/ST","K"].map((slot, i) => player(`Player Number ${i + 1}`, slot, 4 + i * 2.3, live && i < 2 ? "playing" : "done")), leftToPlay: 2, playingNow: live ? 2 : 0 },
  });
  window.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.includes("/api/kiosk/fantasy") && window.__fantasyFake) {
      const body = window.__fantasyFake === "off" ? { configured: false, teams: [] } : { configured: true, teams: [entry("a", "Emma", "#e11d48", "E", true), entry("b", "Liam", "#2563eb", "L", false)] };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }));
    }
    return real(input, init);
  };
})();

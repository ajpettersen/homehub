// The shows' fixed lines kept on the wall tablet for weeks (src/lib/kioskShowFixedLines.ts, kioskLineStore.ts and
// their hook in kioskAudio.ts): only our own lines that say nothing about the household, only sound the server sent
// whole, only in the voice it speaks in now, bounded, and gone unnoticed when storage fails. Every name is made up.
// At the end: what thirty days cost with it and without it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

process.env.TZ = "America/Chicago";
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    return next(specifier, context);
  },
});
globalThis.window = globalThis;
globalThis.addEventListener = () => undefined;
globalThis.location = { search: "" };
globalThis.document = { visibilityState: "visible", addEventListener: () => undefined };

const store = await import("@/lib/kioskLineStore");
const { isShowFixedLine, showFixedLines } = await import("@/lib/kioskShowFixedLines");
const show = await import("@/lib/kioskNewsShow");
const { newsFacts } = await import("@/lib/kioskNewsFacts");
const { chantGame } = await import("@/lib/kioskGameChant");
const { HYPE_SCRIPTS, hypeShowLines, skolRounds } = await import("@/lib/kioskGameHype");
const bits = await import("@/lib/kioskNewsBits");
const phrases = await import("@/lib/kioskNewsPhrases");
const daysOff = await import("@/lib/kioskNewsDaysOff");

// ── The list ────────────────────────────────────────────────────────────────
const KIDS = [{ id: "3", name: "Mia", color: "#1", initials: "M" }, { id: "4", name: "Leo", color: "#2", initials: "L" }];
const person = id => ({ id, name: { 0: "Family", 1: "Dana", 3: "Mia", 4: "Leo" }[id], color: "#1", initials: "X" });
const event = (title, start, people) => ({ id: title, title, start: new Date(start).toISOString(), end: null, allDay: false, calendar: "Family", kind: "family", people: people.map(person) });
/** One day of a made-up family, busy or not, school or not. */
function dayInput(date, { school, busy }) {
  const next = new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  const weather = { temperatureF: 20, feelsLikeF: 12, windMph: 5, humidityPct: 60, code: 73, isDay: true, highF: 27, lowF: 11, rainChancePct: 80, sunrise: null, sunset: null,
    forecast: [{ date, highF: 27, lowF: 11, code: 73, rainChancePct: 80 }, { date: next, highF: 30, lowF: 12, code: 1, rainChancePct: 0 }],
    hourly: Array.from({ length: 24 }, (_, h) => ({ time: `${date}T${String(h).padStart(2, "0")}:00`, tempF: 20, feelsLikeF: 12, code: h > 10 ? 73 : 2, isDay: h > 7 && h < 17, snowDepthIn: 1 })) };
  const minutes = weekday % 2;
  return {
    now: new Date(`${date}T07:00:00`), schoolDay: school, headlines: [],
    routines: [{ kidName: "Mia", startsAt: "07:00", streak: 4, finished: false }],
    items: [],
    money: [],
    summary: {
      today: date, familyName: "Sample", kids: KIDS, weatherAlerts: { fetchedAt: `${date}T06:00:00Z`, alerts: [] }, weather,
      school: school ? { recess: null, kidRecesses: [], days: [], rotationDay: 1 + (weekday % 5), menuWeek: [] } : weekday === 0 || weekday === 6 ? null : { recess: null, days: [{ date, kind: "off", time: null, delayMinutes: null }], rotationDay: null, menuWeek: [] },
      schoolMorning: null, routineDay: { schoolDay: school },
      departures: school ? [{ id: "d", name: "School bus", time: "07:55", windowMinutes: 10, announce: true }] : [],
      reminders: busy ? [{ title: "Library book", personName: "Mia", doneToday: false }] : [],
      calendar: { configured: true, failedCalendars: [], pending: [], events: busy ? [
        event("Hockey practice", `${date}T17:30:00`, ["3"]), event("Piano lesson", `${date}T16:00:00`, ["4"]), event("Family movie night", `${date}T19:00:00`, ["0"]), event("Swim lessons", `${next}T10:00:00`, ["4"])] : [] },
      meals: [{ id: "m", dayOfWeek: weekday, mealType: "dinner", meal: minutes ? "Taco bowls" : "Chicken soup" }], countdowns: [], occasions: [], game: null,
      points: { kids: KIDS.map((kid, i) => ({ memberId: kid.id, name: kid.name, balance: 100 + i, available: 100 + i, waiting: false, goal: { rewardId: "r", title: "Ice cream trip", cost: 200 } })), rewards: [] },
      upForGrabs: busy ? [{ id: "g", title: "Rake the yard", points: 20, paid: false, spotsLeft: 1, takenBy: [] }] : [],
    },
  };
}
const HOUSEHOLD = /Mia|Leo|Dana|Sample(?! (?:News|Sports) Network)|hockey practice|piano|swim|movie night|library|taco|soup|rake|ice cream|\d|degrees|no school|wide open|calendar page|snow|\bbus\b|dinner tonight/i;
const days = Array.from({ length: 400 }, (_, i) => new Date(Date.UTC(2027, 0, 4 + i, 12)).toISOString().slice(0, 10));
const kindOf = (date, i) => { const day = new Date(`${date}T12:00:00Z`).getUTCDay(); return { school: day !== 0 && day !== 6 && i % 23 !== 4, busy: i % 3 !== 2 }; };
let memory = null;
const heard = new Set();
for (const [i, date] of days.entries()) {
  const { lines, next } = show.newsShow(newsFacts(dayInput(date, kindOf(date, i))), Infinity, show.newsCursors(memory, date));
  memory = show.newsPlaysAfter(memory, date, next);
  assert.ok(isShowFixedLine(lines[0].text, "Sample"), "the opening");
  assert.ok(isShowFixedLine(lines.at(-1).text, "Sample"), "Bo's sign-off");
  for (const { text } of lines) if (isShowFixedLine(text, "Sample")) { heard.add(text); assert.doesNotMatch(text, HOUSEHOLD, "nothing about the household is kept"); }
}
assert.ok(heard.size > 60, `${heard.size} different fixed lines heard`);
for (const line of showFixedLines()) {
  assert.doesNotMatch(line, /[{}]/, "no line with a gap");
  assert.doesNotMatch(line, HOUSEHOLD, line);
  // What the screen keeps must be one speech request, asked for as it's written.
  assert.ok(line.length <= 450 && line === line.trim() && !/\s\s/.test(line), line);
}
// Never these, though each is written here: they say something about the day, or never come back in time.
for (const line of ["School news! There is no school today!", "School report! School is on today.", "The rest of today is wide open on the family calendar. That's a headline too!", bits.JOKES[0][0], bits.TRIVIA[0][1], bits.TALES[0][0], phrases.WARM[0], phrases.MORE[0], phrases.TEAM_SHOUTS[0], ...daysOff.ANY_DAY_OFF, ...daysOff.REASON_LINES.snow, ...daysOff.DAY_OFF_IDEAS.snow, ...daysOff.SCHOOL_TOMORROW, "Mia, we think you're terrific!", ""]) assert.equal(isShowFixedLine(line, "Sample"), false, line);
// The network's line only with this family's name.
assert.equal(isShowFixedLine("Live from the Sample Sports Network!", "Sample"), true);
assert.equal(isShowFixedLine("Live from the Sample Sports Network!", "Other"), false);
assert.equal(isShowFixedLine("Live from the Sample Sports Network!", null), false);
assert.equal(isShowFixedLine("Live from your very own kitchen! It's the family news!", null), true);
// Pregame: the lineup, the show someone supplied and any line with the team in it are never kept.
{
  const family = { kids: ["Mia", "Leo"], parents: ["Dana"], name: "Sample" };
  let scripted = 0;
  for (const [sport, scripts] of Object.entries(HYPE_SCRIPTS)) for (let day = 0; day < scripts.length; day++) {
    const game = chantGame({ teamShort: "Rockets", sport, startsAt: new Date(Date.UTC(2027, 0, 5 + day, 23)).toISOString(), skol: true });
    const lines = hypeShowLines(game, family, () => 0.4);
    const kept = lines.filter(line => isShowFixedLine(line.text, family.name)).map(line => line.text);
    assert.equal(kept[0], "Live from the Sample Sports Network!");
    for (const text of kept) assert.doesNotMatch(text, /Rockets|Mia|Leo|Dana/);
    scripted += kept.length - 1;
  }
  assert.ok(scripted >= 8, "and some lines of the scripts, the ones without a team in them");
}

// ── The store ───────────────────────────────────────────────────────────────
function memoryBackend() {
  const lines = new Map(); const sound = new Map(); const calls = [];
  return { lines, sound, calls, fail: false, hang: false,
    async go(name) { calls.push(name); if (this.hang) await new Promise(() => undefined); if (this.fail) throw new Error("broken"); },
    async list() { await this.go("list"); return [...lines.values()].map(line => ({ ...line })); },
    async read(key) { await this.go("read"); return sound.get(key) ?? null; },
    async write(line, pcm) { await this.go("write"); lines.set(line.key, { ...line }); sound.set(line.key, pcm); },
    async touch(line) { await this.go("touch"); lines.set(line.key, { ...line }); },
    async remove(keys) { await this.go("remove"); for (const key of keys) { lines.delete(key); sound.delete(key); } } };
}
const MADE = "0123456789ab";
const sounds = { host: "coral+booth-host", cohost: "cedar+booth-cohost", rookie: "verse+booth-rookie", made: MADE };
const tone = n => Float32Array.from({ length: n }, (_, i) => Math.round(Math.sin(i / 9) * 9000) / 32768);
const DAY = 86_400_000;
{
  const back = memoryBackend();
  store.setLineBackend(back);
  const t = Date.parse("2027-01-04T13:00:00Z");
  const host = () => store.keptAs(sounds.host);
  assert.equal(host(), null, "nothing is kept or played until the server said whose voice is whose");
  store.noteLineSounds("marin", sounds);
  await store.keepLine("Hello there!", host(), [tone(1000), tone(500)], t);
  assert.deepEqual([...await store.keptLine("Hello there!", "host", t + 1)], [...tone(1000), ...tone(500)], "the very same samples");
  assert.equal(await store.keptLine("Hello there.", "host", t), null, "another wording");
  assert.equal(await store.keptLine("Hello there!", "cohost", t), null, "another voice");
  assert.equal(await store.keptLine("Hello there!", undefined, t), null, "Homie's");
  // The voice changed on the server: the old sound never plays, and the way it's delivered counts too.
  store.noteLineSounds("marin", { ...sounds, host: "sage+booth-host" });
  assert.equal(await store.keptLine("Hello there!", "host", t), null);
  store.noteLineSounds("marin", { ...sounds, made: "ffffffffffff" });
  assert.equal(await store.keptLine("Hello there!", "host", t), null, "the same voice, delivered another way");
  store.noteLineSounds("marin", sounds);
  store.noteLineSound("host", "sage+booth-host");
  assert.equal(await store.keptLine("Hello there!", "host", t), null, "another line just came in a new voice");
  store.noteLineSounds("marin", sounds);
  // Another day, after a reload.
  store.setLineBackend(back);
  assert.ok(await store.keptLine("Hello there!", "host", t + 59 * DAY));
  assert.equal(await store.keptLine("Hello there!", "host", t + 61 * DAY), null, "expired");
  await store.tidyLines(t + 61 * DAY);
  assert.deepEqual([back.lines.size, back.sound.size], [0, 0], "and gone");
  // Cut short on disk.
  await store.keepLine("Hello there!", host(), [tone(1000)], t);
  back.sound.set([...back.sound.keys()][0], new ArrayBuffer(10));
  assert.equal(await store.keptLine("Hello there!", "host", t), null);
}
{
  // Bounds: the ones unplayed for longest go first.
  const back = memoryBackend();
  store.setLineBackend(back);
  const t = Date.parse("2027-01-04T13:00:00Z");
  const under = store.keptAs(sounds.host);
  for (let i = 0; i < store.LINES_MAX; i++) await store.keepLine(`Line ${i}.`, under, [tone(100)], t + i);
  assert.ok(await store.keptLine("Line 0.", "host", t + 1000));
  await store.tidyLines(t + 1000);
  await store.keepLine("One more.", under, [tone(100)], t + 2000);
  assert.equal(back.lines.size, store.LINES_MAX);
  assert.ok(await store.keptLine("Line 0.", "host", t + 3000), "played lately");
  assert.equal(await store.keptLine("Line 1.", "host", t + 3000), null, "the oldest unplayed one went");
  const big = tone(24_000 * 20);
  for (let i = 0; i < 60; i++) await store.keepLine(`Big ${i}.`, under, [big], t + 4000 + i);
  assert.ok([...back.lines.values()].reduce((sum, line) => sum + line.bytes, 0) <= store.LINE_BYTES_MAX);
  assert.deepEqual([...back.lines.keys()].sort(), [...back.sound.keys()].sort());
  await store.keepLine("Too long.", under, [tone(24_000 * 21)], t + 5000);
  assert.ok(![...back.lines.keys()].some(key => key.endsWith("Too long.")));
}

// ── In the speech path ──────────────────────────────────────────────────────
const asked = [];
const nameOf = text => Buffer.from(text).toString("hex").slice(0, 32);
const server = { named: false, copies: new Map(), voice: "coral+booth-host", whole: false };
globalThis.fetch = async (url, init = {}) => {
  const body = init.body ? JSON.parse(init.body) : null;
  if (init.signal?.aborted) throw new Error("aborted");
  asked.push({ url: String(url), ...body });
  if (url === "/api/kiosk/voice/speak-check") return new Response('{"ok":true}', { status: 200 });
  if (!String(url).endsWith("/speak-stream")) return new Response("{}", { status: 404 });
  const pcm = Int16Array.from({ length: 4800 }, (_, i) => Math.round(Math.sin(i / 9) * 9000));
  if (body.cached) {
    if (!server.copies.has(body.text)) return new Response(null, { status: 204 });
    return new Response(pcm.buffer, { status: 200, headers: { "X-Speech-Voice": server.voice, "X-Speech-Whole": "1", ...(server.named ? { "X-Show-Line": nameOf(body.text) } : {}) } });
  }
  server.copies.set(body.text, true);
  return new Response(pcm.buffer, { status: 200, headers: { "X-Speech-Voice": server.voice, ...(server.whole ? { "X-Speech-Whole": "1" } : {}), ...(server.named ? { "X-Show-Line": nameOf(body.text) } : {}) } });
};
const played = [];
globalThis.AudioContext = class {
  state = "running"; destination = {}; #t = performance.now();
  get currentTime() { return (performance.now() - this.#t) / 1000; }
  resume() { return Promise.resolve(); }
  createBuffer(_, length) { return { length, duration: length / 24000, data: null, copyToChannel(data) { this.data = data; } }; }
  createBufferSource() {
    const ended = []; let timer;
    const source = { buffer: null, onended: null, connect: () => undefined, addEventListener: (_, listener) => ended.push(listener),
      start: at => { played.push({ at, samples: source.buffer.data }); timer = setTimeout(source.end, Math.max(0, at - this.currentTime + source.buffer.duration) * 1000); },
      stop: () => { clearTimeout(timer); source.end(); },
      end: () => { source.onended?.(); for (const listener of ended.splice(0)) listener(); } };
    return source;
  }
};
const audio = await import("@/lib/kioskAudio");
const routes = await import("@/lib/kioskSpeechRoutes");
const say = (text, options = {}) => audio.speak(text, "hype", undefined, { prefetch: true, purpose: "news", role: "host", keep: true, ...options });
{
  const back = memoryBackend();
  store.setLineBackend(back);
  // Routes were never switched, so the voices noted above still stand.
  const HELLO = "That's our show! Thanks for having us in your kitchen. Bo, wrap it up!";
  await say(HELLO);
  assert.deepEqual(asked.splice(0), [{ url: "/api/kiosk/voice/speak-stream", text: HELLO, news: true, role: "host" }], "asked exactly as before");
  assert.equal(back.sound.size, 0, "nothing is written while the show plays");
  await audio.keepShowLines(() => true);
  assert.deepEqual(asked.splice(0), [{ url: "/api/kiosk/voice/speak-stream", text: HELLO, news: true, role: "host", cached: true }], "the finished copy, never made again");
  assert.equal(back.sound.size, 1);
  const first = played.splice(0);
  await say(HELLO);
  assert.deepEqual(asked, [], "another day: nothing is bought");
  assert.deepEqual([...played.splice(0)[0].samples], [...first[0].samples], "the same sound, through the same path");
  // Two in a row keep the show's rhythm.
  await Promise.all([say(HELLO), say(HELLO)]);
  const [a, b] = played.splice(0);
  assert.ok(Math.abs(b.at - (a.at + 0.2 + audio.HANDOFF_S)) < 0.06, `the gap is as it was: ${b.at - a.at}`);
  // Stop, before it plays and while it does.
  const stopped = say(HELLO);
  audio.stopSpeaking("hype");
  await stopped;
  assert.equal(played.length, 0);
  assert.deepEqual(asked, []);

  // Not marked, or a line of its own voice's: nothing changes.
  await say("Mia: Hockey practice, at 5:30 PM.", { keep: false });
  assert.equal(asked.splice(0).length, 1);
  await audio.keepShowLines(() => true);
  assert.deepEqual(asked, [], "an unmarked line is never asked for again");
  assert.equal(back.sound.size, 1);
  await audio.speak("Paused.", null, undefined, { keep: true });
  await audio.keepShowLines(() => true);
  assert.equal(back.sound.size, 1, "only the shows' lines");
  asked.length = 0;

  // The server's copy is gone (a deploy), or in another voice by then, or a show began: not kept.
  const OTHER = "Joke of the day time! Take it away, Bo.";
  await say(OTHER); server.copies.clear();
  await audio.keepShowLines(() => true);
  assert.equal(back.sound.size, 1);
  await say(OTHER); server.voice = "sage+booth-host";
  await audio.keepShowLines(() => true);
  assert.equal(back.sound.size, 1);
  server.voice = "coral+booth-host";
  store.noteLineSounds("marin", sounds);
  await say(OTHER); asked.length = 0;
  await audio.keepShowLines(() => false);
  assert.deepEqual(asked, []);
  // Sent whole the first time: still asked for once more, which tells the server the tablet has it.
  server.whole = true;
  await say(OTHER); asked.length = 0;
  await audio.keepShowLines(() => true);
  assert.deepEqual([asked.length, back.sound.size], [1, 2]);
  server.whole = false; asked.length = 0;

  // Broken, then hanging storage: the line is asked for like before, soon.
  back.fail = true;
  await say(OTHER);
  assert.equal(asked.splice(0).length, 1);
  back.fail = false;
  store.setLineBackend(back);
  back.hang = true;
  const began = performance.now();
  await say(OTHER);
  assert.equal(asked.splice(0).length, 1);
  assert.ok(performance.now() - began < 900, "a slow disk is waited for a quarter of a second at most");
  await say(OTHER);
  assert.equal(asked.splice(0).length, 1);
  back.hang = false;
  store.setLineBackend(null);
  await say(OTHER);
  await audio.keepShowLines(() => true);
  assert.equal(asked.splice(0).filter(ask => !ask.cached).length, 1, "no storage at all");

  // Once the server saves shows for parents (lib/kioskShowRecord.ts) every line needs its name: one kept without is
  // asked for once more, and one whose name the server no longer knows is dropped.
  store.setLineBackend(back);
  server.named = true;
  store.noteLineSounds("marin", { ...sounds, saves: true });
  let names = [];
  await say(HELLO, { names });
  assert.equal(asked.splice(0).length, 1, "kept without a name: asked for");
  assert.deepEqual(names, [nameOf(HELLO)]);
  await audio.keepShowLines(() => true);
  assert.deepEqual(asked.splice(0).map(ask => ask.cached), [true]);
  names = [];
  await say(HELLO, { names });
  assert.deepEqual([asked.length, names], [0, [nameOf(HELLO)]], "from the tablet, with its name");
  await store.forgetLines(["f".repeat(32)]);
  await say(HELLO);
  assert.equal(asked.length, 0);
  await store.forgetLines([nameOf(HELLO)]);
  await say(HELLO);
  assert.equal(asked.splice(0).length, 1);
  await audio.keepShowLines(() => true);
  asked.length = 0;

  // The gym's screen never keeps or plays one.
  store.setLineBackend(back);
  routes.setSpeechRoutes(routes.GYM_SPEECH);
  store.noteLineSounds("marin", sounds);
  await say(HELLO);
  assert.deepEqual(asked.splice(0).map(ask => ask.url).filter(url => url.endsWith("stream")), ["/api/kiosk/gym/voice/speak-stream"]);
  await audio.keepShowLines(() => true);
  assert.deepEqual(asked, []);
}
// The player marks lines by the list only, and puts them away once nothing plays.
{
  const player = readFileSync(new URL("../src/components/kiosk/kioskGameHypePlayer.ts", import.meta.url), "utf8");
  assert.deepEqual([...player.matchAll(/keep: ([^}]+?)(?:, names)? \}/g)].map(match => match[1]), ["true", "isShowFixedLine(line.text, family.name)"], "the closing Skol!, and what the list says");
}

// ── Thirty days ─────────────────────────────────────────────────────────────
{
  // Every morning's news is played once and the server restarts (a deploy) at least once a day, as this month; every
  // fourth day has a pregame show, half of them the Vikings'. About 15 characters a second.
  const kept = new Map();
  let cursor = null;
  const family = { kids: ["Mia", "Leo"], parents: ["Dana"], name: "Sample" };
  // Two of them: the first starts with nothing kept.
  for (const month of [0, 1]) months(month);
  function months(month) {
  let bought = 0, boughtNow = 0, seconds = 0, secondsNow = 0;
  const news = { lines: 0, now: 0 };
  for (let i = month * 30; i < month * 30 + 30; i++) {
    const date = days[i];
    const { lines, next } = show.newsShow(newsFacts(dayInput(date, kindOf(date, i))), Infinity, show.newsCursors(cursor, date));
    cursor = show.newsPlaysAfter(cursor, date, next);
    const today = lines.map(line => ({ ...line, news: true }));
    if (i % 4 === 3) {
      const game = chantGame({ teamShort: "Rockets", sport: i % 8 === 3 ? "football" : "basketball", startsAt: `${date}T23:00:00.000Z`, ...(i % 8 === 3 ? { skol: true } : {}), show: Array.from({ length: 14 }, (_, n) => ({ role: n % 2 ? "cohost" : "host", text: `A line written for just this one game, number ${n} of day ${i}, about as long as they are.` })) });
      today.push(...hypeShowLines(game, family, Math.random), ...(skolRounds(game) ? [{ role: "host", text: "Skol!" }, { role: "cohost", text: "Skol!" }] : []));
    }
    for (const line of today) {
      const length = line.text.length / 15;
      const key = `${line.role}\n${line.text}`;
      bought++; seconds += length; if (line.news) news.lines++;
      if (kept.has(key)) continue;
      boughtNow++; secondsNow += length; if (line.news) news.now++;
      if (isShowFixedLine(line.text, "Sample")) kept.set(key, length);
    }
  }
  const mb = [...kept.values()].reduce((sum, s) => sum + s, 0) * 48_000 / 1048576;
  assert.ok(kept.size <= store.LINES_MAX && mb * 1048576 <= store.LINE_BYTES_MAX);
  assert.ok(boughtNow < bought);
  console.log(`days ${month * 30 + 1} to ${month * 30 + 30}: ${bought} lines (${Math.round(seconds / 60)} min) bought before, ${boughtNow} (${Math.round(secondsNow / 60)} min) with kept lines: ${Math.round(100 - boughtNow / bought * 100)}% fewer lines, ${Math.round(100 - secondsNow / seconds * 100)}% less sound; news alone ${news.lines} → ${news.now}; ${kept.size} lines kept, ${mb.toFixed(1)} MB`);
  }
}
console.log("kiosk line store tests passed");
process.exit(0);

// The gym screen's workout in parts (owner, 2026-12-29), its rules without a
// database: which part an exercise is in when nobody said (lib/gymSections.ts),
// "each side", what a header says, short names, which part is next; the hours
// the screen never rests or locks (lib/gymHours.ts, both sides of daylight
// saving); a late check's own time; the progress range; and that the web's
// copies of the shared rules are the same bytes.
// Run: pnpm --filter @workspace/api-server run test:gym-sections
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { GYM_IDLE_MS, gymIdleAt, gymStaysAwake } from "../src/lib/gymHours";
import { currentSection, lastSection, perSideOf, sectionAmounts, sectionList, sectionsOf, shortExerciseName, type SectionInput } from "../src/lib/gymSections";
import { gymLockState, touchGymUnlock, unlockGymScreen } from "../src/lib/gymScreen";
import { hashPassword } from "../src/lib/passwords";
import { PROGRESS_DAYS_MAX, parseProgressRange } from "../src/lib/gymProgressRange";
import { TAP_LATE_MS, sectionFields, staleTap, tapOf, withSectionFields } from "../src/lib/workoutSections";
import { parseGymWorkout } from "../src/lib/gymKidWorkoutsApi";

for (const file of ["gymHours.ts", "gymSections.ts", "routineIconGuess.ts"]) {
  const read = (app: string) => readFileSync(path.resolve(process.cwd(), `../${app}/src/lib/${file}`), "utf8");
  assert.equal(read("home-hub-web"), read("api-server"), `${file}: the web's copy is the same`);
}

// ── which part ──
const of = (...list: Array<string | SectionInput>) => sectionsOf(list.map(item => typeof item === "string" ? { name: item } : item));
assert.deepEqual(of("Box jump", "Goblet squat", "Burpees", "Pigeon pose"), ["warmup", "weights", "finisher", "stretch"], "names, and a jump's place in the workout");
assert.deepEqual(of({ name: "Squat", section: "finisher" }), ["finisher"], "what was said wins");
assert.deepEqual(of({ name: "Squat", section: "cardio" }), ["weights"], "a word that isn't a part is worked out");
assert.deepEqual(of({ name: "Band walk", notes: "Warm-up: 2 rounds" }, "Squat", { name: "Farmer's carry", notes: "Heavy.\nFinisher" }), ["warmup", "weights", "finisher"], "labels in the notes");
assert.deepEqual(of({ name: "Back squat", notes: "2 warm-up sets first, stretch at the top" }), ["weights"], "talk about the exercise isn't a label");
assert.deepEqual(of({ name: "World's greatest", muscleGroups: ["mobility"] }, "Deadlift", { name: "Hang", muscleGroups: ["mobility"] }), ["warmup", "weights", "stretch"], "mobility before the weights warms up, after them stretches");
assert.deepEqual(of({ name: "Bike", muscleGroups: ["cardio"] }, "Row"), ["warmup", "weights"]);
assert.deepEqual(of("Box jump", "Jumping jacks"), ["weights", "weights"], "no weights at all: it is the workout");
assert.deepEqual(of("Deadlift", "Bench press"), ["weights", "weights"], "weights unless something says otherwise");

// ── each side: one leg or one arm; alternating isn't ──
for (const name of ["Single-leg RDL", "Single arm row", "One-arm press", "1-arm swing", "Lunge (each side)", "Side plank, 20 sec/side"]) assert.equal(perSideOf({ name }), true, name);
for (const name of ["Alternating lunges", "Squat", "Sidewalk sprint", "Bench press"]) assert.equal(perSideOf({ name }), false, name);
assert.equal(perSideOf({ name: "Split squat", notes: "10 per leg" }), true);
assert.equal(perSideOf({ name: "Single-leg RDL", perSide: false }), false, "what was said wins");
assert.equal(perSideOf({ name: "Squat", perSide: true }), true);

// ── the header, said once ──
const amount = (sets: number | null, reps: number | null, durationSeconds: number | null = null, perSide = false) => ({ sets, reps, durationSeconds, perSide });
assert.deepEqual(sectionAmounts([amount(3, 10), amount(3, 10)]), { header: "3 x 10", rows: ["", ""] });
assert.deepEqual(sectionAmounts([amount(3, 10, null, true), amount(3, 10, null, true)]), { header: "3 x 10 each side", rows: ["", ""] });
assert.deepEqual(sectionAmounts([amount(3, 10), amount(3, 10, null, true)]), { header: "3 x 10", rows: ["", "each side"] }, "some of them: on just those lines");
assert.deepEqual(sectionAmounts([amount(3, 10), amount(3, 8, null, true)]), { header: "", rows: ["3 x 10", "3 x 8 each side"] }, "mixed: line by line");
assert.deepEqual(sectionAmounts([amount(1, null, 30, true)]), { header: "30 sec each side", rows: [""] });
assert.deepEqual(sectionAmounts([amount(2, null, 90)]), { header: "2 x 1:30 min", rows: [""] });
assert.deepEqual(sectionAmounts([amount(null, null)]), { header: "", rows: [""] });
assert.deepEqual(sectionAmounts([]), { header: "", rows: [] });

assert.equal(shortExerciseName("Goblet squat (heels up)"), "Goblet squat");
assert.equal(shortExerciseName("RDL - slow on the way down"), "RDL");
assert.equal(shortExerciseName("Easy run, 3 miles"), "Easy run, 3 miles", "how much to do stays");
assert.equal(shortExerciseName("Push-up"), "Push-up");

// ── the parts, and which is next ──
const parts = sectionList([{ section: "stretch" }, { section: "weights" }, { section: "weights" }]);
assert.deepEqual(parts, ["weights", "stretch"], "in order, empty ones left out");
assert.equal(lastSection(parts), "stretch");
assert.equal(lastSection([]), null);
assert.equal(currentSection(["warmup", "weights", "stretch"], []), "warmup");
assert.equal(currentSection(["warmup", "weights", "stretch"], ["weights"]), "stretch", "a skipped warm-up isn't gone back to");
assert.equal(currentSection(["warmup", "weights", "stretch"], ["stretch"]), null);

// ── never idle from 6 to 10 AM Central ──
const at = (iso: string) => Date.parse(iso);
// Winter (UTC-6), summer (UTC-5), and the mornings the clocks change (March 8 and November 1, 2026).
for (const [day, offset] of [["2026-01-15", "-06:00"], ["2026-07-15", "-05:00"], ["2026-03-08", "-05:00"], ["2026-11-01", "-06:00"]]) {
  const time = (clock: string) => at(`${day}T${clock}${offset}`);
  assert.equal(gymStaysAwake(time("05:59:59.999")), false, `${day} just before 6`);
  assert.equal(gymStaysAwake(time("06:00:00")), true, `${day} 6:00`);
  assert.equal(gymStaysAwake(time("09:59:59.999")), true, `${day} just before 10`);
  assert.equal(gymStaysAwake(time("10:00:00")), false, `${day} 10:00`);
  assert.equal(gymIdleAt(time("07:15:00")), time("10:10:00"), `${day}: touched at 7:15, 10 minutes after the morning ends`);
  assert.equal(gymIdleAt(time("05:55:00")), time("10:10:00"), `${day}: it would have rested at 6:05`);
  assert.equal(gymIdleAt(time("05:45:00")), time("05:55:00"), `${day}: rests before 6`);
  assert.equal(gymIdleAt(time("09:58:00")), time("10:10:00"));
  assert.equal(gymIdleAt(time("10:05:00")), time("10:15:00"));
  assert.equal(gymIdleAt(time("18:00:00")), time("18:00:00") + GYM_IDLE_MS);
}
// The PIN's unlock follows the same clock.
{
  const settings = { pinHash: await hashPassword("2468"), place: null };
  const seven = at("2026-01-15T07:00:00-06:00");
  assert.equal(await unlockGymScreen("SectionsTestScreenAAAAAA", 1, "2468", async () => settings, () => seven), "ok");
  assert.equal(gymLockState("SectionsTestScreenAAAAAA", settings, at("2026-01-15T09:59:00-06:00")).locked, false, "three hours untouched, mid-morning: still open");
  assert.equal(gymLockState("SectionsTestScreenAAAAAA", settings, at("2026-01-15T10:10:01-06:00")).locked, true, "and locked after");
  assert.equal(touchGymUnlock("SectionsTestScreenAAAAAA", settings, at("2026-01-15T10:10:01-06:00")).locked, true, "a touch doesn't open it");
}

// ── a tap's own time, on the server's clock whatever the tablet's says ──
const now = new Date("2026-01-15T15:00:00Z");
const ago = (minutes: number) => new Date(now.valueOf() - minutes * 60_000);
const tap = (body: unknown, screen = "gym") => tapOf(body, screen, now);
assert.deepEqual(tap({ at: "2031-05-05T05:05:05.000Z", ageMs: 40 * 60_000 }).at, ago(40), "a tablet years ahead: only the age counts");
for (const odd of [undefined, null, {}, { ageMs: -1 }, { ageMs: "5" }, { ageMs: NaN }, { ageMs: TAP_LATE_MS + 1 }]) {
  assert.deepEqual(tap(odd).at, now, "a first send is now");
  assert.equal(tap({ ...(odd ?? {}), resend: true }).at, null, "a retry's time isn't guessed");
}

// ── a tap from before the last change changes nothing ──
{
  const at = "2026-01-15T14:20:00.000Z", ms = Date.parse(at);
  const change = (minutesAgo: number, by: string | null = null) => ({ at: ago(minutesAgo), tap: by });
  assert.equal(staleTap({ at: null, tap: null }, tap({ at, ageMs: 9e6, resend: true })), false, "nothing changed yet");
  assert.equal(staleTap(change(5), tap({ at, ageMs: 40 * 60_000, resend: true })), true);
  assert.equal(staleTap(change(5), tap({ at, ageMs: 40 * 60_000 })), true, "a first send that waited, too");
  assert.equal(staleTap(change(50), tap({ at, ageMs: 40 * 60_000, resend: true })), false);
  assert.equal(staleTap(change(50), tap({ at, ageMs: -5, resend: true })), true, "a retry that can't say when never undoes a change");
  // The same screen's own taps go by its own clock: a slow network can't make the next one look older.
  assert.equal(staleTap(change(0, `gym@${ms - 500}`), tap({ at, ageMs: 800 })), false);
  assert.equal(staleTap(change(0, `gym@${ms + 500}`), tap({ at, ageMs: 0, resend: true })), true);
  assert.equal(staleTap(change(0, `other@${ms - 500}`), tap({ at, ageMs: 800 })), true, "another screen's go by the server's");
}

// ── the fields as sent ──
assert.deepEqual(sectionFields({ section: "stretch", perSide: true }), { section: "stretch", perSide: true });
assert.deepEqual(sectionFields({ section: null, perSide: null }), { section: null, perSide: null });
assert.deepEqual(sectionFields({}), {});
for (const bad of [{ section: "warm-up" }, { section: 1 }, { perSide: "yes" }]) assert.equal(sectionFields(bad), false);
assert.deepEqual(withSectionFields([{ name: "a" }, { name: "b" }], [{ section: "warmup" }, {}]), [{ name: "a", section: "warmup" }, { name: "b" }]);
assert.equal(withSectionFields([{ name: "a" }], [{ section: "nope" }]), false);

// ── the end game as sent: some exercise has to stay in the sets ──
const kids = (exercises: unknown[]) => parseGymWorkout({ memberIds: [1], title: "Hoops", days: ["mon"], exercises }, now);
assert.equal(kids([{ text: "Slides" }, { text: "Free throws", onceAtEnd: true }]).ok, true);
assert.equal(kids([{ text: "Free throws", onceAtEnd: true }]).ok, false);
assert.equal(kids([{ text: "Slides" }, { text: "Free throws", onceAtEnd: "yes" }]).ok, false);

// ── the progress range ──
const range = (query: Record<string, unknown>) => parseProgressRange(query, "2026-01-15");
assert.deepEqual(range({}), { ok: true, value: { from: "2026-01-09", to: "2026-01-15" } }, "the last week");
assert.deepEqual(range({ from: "2026-01-01", to: "2026-01-01" }), { ok: true, value: { from: "2026-01-01", to: "2026-01-01" } });
const dayBefore = (days: number) => new Date(Date.parse("2026-01-15T12:00:00Z") - days * 86_400_000).toISOString().slice(0, 10);
assert.equal(range({ from: dayBefore(PROGRESS_DAYS_MAX - 1) }).ok, true, "92 days");
assert.equal(range({ from: dayBefore(PROGRESS_DAYS_MAX) }).ok, false, "93");
for (const bad of [{ from: "2026-02-30" }, { to: "today" }, { from: ["2026-01-01"] }, { from: "2026-01-16" }]) assert.equal(range(bad).ok, false, JSON.stringify(bad));

console.log("gym sections: parts, headers, hours, late checks and ranges ok");

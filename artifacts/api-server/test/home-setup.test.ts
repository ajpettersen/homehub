// Quick setup: answers → proposed maintenance, chores and routines, and
// skipping what the household already has.
import assert from "node:assert/strict";
import {
  ageOn,
  cleanFilterSize,
  cleanHomeAnswers,
  cleanKidsAnswers,
  climateFromLatitude,
  defaultHomeAnswers,
  type HomeAnswers,
  type KidsAnswers,
} from "../src/lib/homeSetupAnswers";
import {
  CHORE_CATALOG,
  CHORE_KEYS,
  choreKeysByKid,
  choresFor,
  nextInMonth,
  nextWeekday,
  proposeChores,
  proposeMaintenance,
  proposeRoutines,
  seasonMonth,
  SCHOOL_DAYS,
  type Kid,
} from "../src/lib/homeSetupCatalog";
import { findExisting, titleKey } from "../src/lib/homeSetupMatch";
import { inferMaintenanceCatalogKey } from "../src/lib/maintenanceCatalog";

const TODAY = "2026-12-13"; // a Sunday

// ── Matching ──
assert.equal(titleKey("Clean the gutters (spring)"), titleKey("Clean gutters"));
assert.equal(titleKey("Replace HVAC filter"), titleKey("Change the furnace filter"));
assert.equal(titleKey("Replace air filter"), "filter hvac");
assert.notEqual(titleKey("Clean window AC filters"), "filter hvac", "a window unit's filter is its own job");
assert.notEqual(titleKey("Replace furnace filter (16x25x1)"), titleKey("Replace furnace filter (20x25x1)"));
assert.equal(titleKey("Replace furnace filter 16 x 25 x 1"), titleKey("Replace furnace filter (16x25x1)"));
assert.equal(titleKey("Replace fridge water filter"), titleKey("Replace refrigerator water filter"));
assert.equal(titleKey("Test smoke alarms"), titleKey("Test smoke detectors"));
assert.equal(titleKey("Empty the trash"), "empty trash");
assert.equal(titleKey("the a and"), "", "only filler is no key at all");
assert.equal(findExisting({ title: "the" }, ["The"]), null);
// Different jobs on the same thing stay apart.
assert.notEqual(titleKey("Winterize sprinklers"), titleKey("Start up sprinklers"));
assert.notEqual(titleKey("Test smoke and CO detectors"), titleKey("Replace smoke and CO detector batteries"));
assert.notEqual(titleKey("Replace whole-house water filter"), titleKey("Replace refrigerator water filter"));
assert.notEqual(titleKey("Clean the bathroom"), titleKey("Clean bathroom sink and mirror"));
// "constructor" and friends are words, not lookups.
assert.equal(titleKey("constructor toString"), "constructor tostring");

assert.equal(findExisting({ title: "Take out trash and recycling", aliases: ["Take out the trash"] }, ["Feed the dog", "take out the TRASH!"]), "take out the TRASH!");
assert.equal(findExisting({ title: "Schedule furnace tune-up", aliases: ["Furnace service"] }, ["Furnace service (fall)"]), "Furnace service (fall)");
assert.equal(findExisting({ title: "Clean gutters" }, ["Clean the dryer vent"]), null);

// ── Answers ──
assert.equal(cleanFilterSize("16 X 25 x 1\""), "16x25x1");
assert.equal(cleanFilterSize("20×25×4"), "20x25x4");
assert.equal(cleanFilterSize("big one"), null);
assert.equal(cleanFilterSize("<b>16x25x1</b>"), null);
assert.equal(ageOn("2016-12-14", TODAY), 9, "the day before a birthday");
assert.equal(ageOn("2016-12-13", TODAY), 10, "on the birthday");
assert.equal(ageOn(null, TODAY), null);
assert.deepEqual(climateFromLatitude(44.98), { winters: "cold", southern: false, guessed: true });
assert.deepEqual(climateFromLatitude(33.4), { winters: "mild", southern: false, guessed: true });
assert.deepEqual(climateFromLatitude(25.8), { winters: "hot", southern: false, guessed: true });
assert.equal(climateFromLatitude(-37.8).southern, true);
assert.equal(climateFromLatitude(null).guessed, false);

const cold = { winters: "cold" as const, southern: false };
const base = defaultHomeAnswers("house", cold);
assert.ok(base.outside.includes("snow") && base.outside.includes("gutters"));
assert.equal(defaultHomeAnswers("cabin", cold).homeType, "cabin");
const cleaned = cleanHomeAnswers({
  homeType: "castle", own: "yes", systems: ["furnace", "rocket"], filterSizes: ["16x25x1", "16X25X1", "nope", "20x20x1", "14x20x1", "12x12x1"],
  water: "softener", vehicles: [{ name: "<script>Van</script>", winterTires: true }, {}, {}, {}, {}, {}], smokeDetectors: 900,
}, base);
assert.equal(cleaned.homeType, "house", "unknown home type keeps the default");
assert.equal(cleaned.own, true);
assert.deepEqual(cleaned.systems, ["furnace"]);
assert.deepEqual(cleaned.filterSizes, ["16x25x1", "20x20x1", "14x20x1"], "deduped, bad ones dropped, at most 3");
assert.deepEqual(cleaned.water, [], "not a list: nothing");
assert.equal(cleaned.vehicles.length, 4);
assert.equal(cleaned.vehicles[0].name, "scriptVan/script");
assert.equal(cleaned.vehicles[1].name, "Car 2");
assert.equal(cleaned.smokeDetectors, base.smokeDetectors);
assert.deepEqual(cleanHomeAnswers({ outside: [] }, base).outside, [], "an empty pick stays empty");
assert.deepEqual(cleanHomeAnswers({}, base).outside, base.outside, "a missing pick keeps the default");

const kidsAnswers = cleanKidsAnswers({
  kids: { 5: { age: 9, chores: ["make-bed", "fly-plane", 3], routines: ["morning", "lunch"] }, 6: { age: 40 }, 99: { age: 7 } },
  reward: "gold", choreDay: 9,
}, [5, 6], CHORE_KEYS);
assert.deepEqual(kidsAnswers.kids["5"], { age: 9, chores: ["make-bed"], routines: ["morning"] });
assert.deepEqual(kidsAnswers.kids["6"], { age: null, routines: [] }, "no picks: chores stays missing");
assert.equal(kidsAnswers.kids["99"], undefined, "not this household's kid");
assert.equal(kidsAnswers.reward, "points");
assert.equal(kidsAnswers.choreDay, 6);

// ── Seasons and dates ──
assert.equal(nextInMonth(TODAY, 12), TODAY, "in the month: due now");
assert.equal(nextInMonth(TODAY, 5), "2027-05-01");
assert.equal(nextInMonth("2026-03-10", 10), "2026-10-01");
assert.equal(seasonMonth("fall", "cold", false), 10);
assert.equal(seasonMonth("fall", "cold", true), 4, "southern hemisphere: fall is April");
assert.equal(seasonMonth("spring", "mild", false), 3);
assert.equal(nextWeekday(TODAY, 0), TODAY);
assert.equal(nextWeekday(TODAY, 6), "2026-12-19");

// ── Maintenance proposals ──
const minnesota: HomeAnswers = {
  ...base,
  systems: ["furnace", "centralAc", "humidifier"],
  filterSizes: ["16x25x1", "20x25x4"],
  water: ["softener", "septic"],
  outside: ["gutters", "lawn", "sprinklers", "snow", "garageDoor"],
  inside: ["fridgeFilter", "dishwasher", "dryer", "woodFireplace"],
  vehicles: [{ name: "Van", winterTires: true }],
};
const list = proposeMaintenance(minnesota, TODAY, []);
const byKey = new Map(list.map(item => [item.key, item]));
assert.equal(new Set(list.map(item => item.key)).size, list.length, "keys are unique");
assert.equal(byKey.get("hvac-filter:16x25x1")?.frequencyDays, 90);
assert.equal(byKey.get("hvac-filter:20x25x4")?.frequencyDays, 180, "a 4-inch filter lasts longer");
assert.equal(byKey.get("hvac-filter:16x25x1")?.title, "Replace furnace filter (16x25x1)");
assert.equal(byKey.get("gutters")?.nextDueDate, "2027-05-01", "gutters: late spring and fall, the next is May");
assert.equal(byKey.get("sprinklers-off")?.nextDueDate, "2027-10-01");
assert.ok(byKey.has("sprinklers-on"));
assert.ok(!byKey.has("sprinklers-check"), "cold winters: blow out and start up instead");
assert.ok(byKey.has("faucets-off"), "cold winters: outdoor faucets");
assert.ok(byKey.has("snowblower") && byKey.has("chimney") && byKey.has("humidifier-pad"));
assert.ok(byKey.has("winter-on:0") && byKey.get("oil:0")?.title === "Van: oil change");
assert.equal(byKey.get("detector-test")?.title, "Test smoke and carbon monoxide detectors");
assert.equal(byKey.get("septic-pump")?.frequencyDays, 1095);
assert.equal(byKey.get("fertilize")?.checked, false, "optional jobs start unticked");
assert.equal(byKey.get("hvac-filter:16x25x1")?.checked, true);
for (const item of list) {
  assert.ok(item.frequencyDays >= 1 && item.frequencyDays <= 3650, item.key);
  assert.ok(item.nextDueDate >= TODAY && item.nextDueDate <= "2027-12-31", `${item.key} due ${item.nextDueDate}`);
  assert.ok(item.title.length <= 120);
}
// Not everything lands on day one.
const dueToday = list.filter(item => item.nextDueDate === TODAY).length;
assert.ok(dueToday <= 3, `only a few due today, got ${dueToday}`);
// Catalogue titles line up with the app's own controlled catalogue where they overlap.
assert.equal(inferMaintenanceCatalogKey(byKey.get("dryer-vent")!.title), "dryer-vent-cleaning");
assert.equal(inferMaintenanceCatalogKey(byKey.get("gutters")!.title), "gutter-cleaning");

// A mild climate gets no freezing jobs, and the sprinklers are just checked.
const mild = proposeMaintenance({ ...minnesota, winters: "mild" }, TODAY, []);
assert.ok(!mild.some(item => item.key === "faucets-off" || item.key === "sprinklers-off"));
assert.ok(mild.some(item => item.key === "sprinklers-check"));
// Hot: filters more often.
assert.equal(proposeMaintenance({ ...minnesota, winters: "hot", filterSizes: [] }, TODAY, []).find(item => item.key === "hvac-filter")?.frequencyDays, 60);

// Renting: the landlord's jobs are offered but unticked; a condo gets no roof.
const renter = proposeMaintenance({ ...minnesota, own: false }, TODAY, []);
assert.equal(renter.find(item => item.key === "gutters")?.checked, false);
assert.equal(renter.find(item => item.key === "furnace-service")?.checked, false);
assert.equal(renter.find(item => item.key === "hvac-filter:16x25x1")?.checked, true, "filters are the tenant's");
assert.ok(!proposeMaintenance({ ...minnesota, homeType: "condo" }, TODAY, []).some(item => item.key === "roof"));
// Nothing ticked anywhere: a short list, still sensible.
const bare = proposeMaintenance({ ...base, systems: [], waterHeater: "none", water: [], outside: [], inside: [], smokeDetectors: 0, coDetectors: 0, extinguishers: false, vehicles: [] }, TODAY, []);
assert.ok(bare.length > 0 && bare.length < 8);
assert.ok(!bare.some(item => item.key.startsWith("detector")));

// Already have it: skipped and said so.
const withExisting = proposeMaintenance(minnesota, TODAY, ["Change HVAC filter", "Clean the gutters", "Furnace service"]);
const gutters = withExisting.find(item => item.key === "gutters")!;
assert.equal(gutters.existing, "Clean the gutters");
assert.equal(gutters.checked, false);
assert.equal(withExisting.find(item => item.key === "furnace-service")?.existing, "Furnace service");
assert.equal(withExisting.find(item => item.key === "hvac-filter:16x25x1")?.existing, "Change HVAC filter", "a generic filter task covers a sized one");
assert.equal(withExisting.find(item => item.key === "dryer-vent")?.existing, null);
assert.equal(proposeMaintenance({ ...minnesota, filterSizes: ["20x25x1"] }, TODAY, ["Replace furnace filter (16x25x1)"])
  .find(item => item.key === "hvac-filter:20x25x1")?.existing, null, "another size is another filter");

// ── Chores ──
const house = { pets: true, lawn: true, snow: true };
assert.ok(!choresFor(4, house).some(chore => chore.key === "mow"), "a 4-year-old doesn't mow");
assert.ok(!choresFor(12, { pets: false, lawn: true, snow: true }).some(chore => chore.needs === "pet"), "no pets: no pet chores");
for (const chore of CHORE_CATALOG) {
  assert.ok(chore.title.length <= 60);
  if (chore.suggest) assert.ok(chore.suggest[0] >= chore.minAge, `${chore.key} is never suggested below its minimum age`);
}

const kids: Kid[] = [
  { id: 1, name: "Daphne", age: 5 },
  { id: 2, name: "Holden", age: 11 },
  { id: 3, name: "Liam", age: 14 },
];
const empty: KidsAnswers = { kids: { 1: { age: 5, routines: [] }, 2: { age: 11, routines: [] }, 3: { age: 14, routines: [] } }, reward: "points", choreDay: 6 };
const picks = choreKeysByKid(kids, empty, house);
// Everyone makes their own bed.
for (const kid of kids) assert.ok(picks.get(kid.id)!.includes("make-bed"));
// A house chore goes to one kid only.
for (const key of ["trash", "unload-dishwasher", "set-table", "clear-table", "feed-pet"]) {
  const owners = kids.filter(kid => picks.get(kid.id)!.includes(key));
  assert.equal(owners.length, 1, `${key} goes to exactly one kid`);
}
assert.ok(!picks.get(1)!.includes("trash"), "the 5-year-old isn't given the trash");
assert.ok(picks.get(3)!.includes("mow"), "the 14-year-old mows");
// Shared chores are spread out: nobody gets them all.
const sharedCount = (id: number) => picks.get(id)!.filter(key => !CHORE_CATALOG.find(chore => chore.key === key)!.personal).length;
assert.ok(Math.abs(sharedCount(2) - sharedCount(3)) <= 1, `${sharedCount(2)} vs ${sharedCount(3)}`);
assert.ok(sharedCount(1) >= 1, "the youngest still gets a house chore");
assert.ok(picks.get(1)!.includes("set-table"), "setting the table goes to the youngest who can");
// Same answers, same picks.
assert.deepEqual(choreKeysByKid(kids, empty, house), picks);
// A parent's picks win, and a house chore they gave someone isn't suggested again.
const picked: KidsAnswers = { ...empty, kids: { ...empty.kids, 3: { age: 14, chores: ["trash", "make-bed"], routines: [] } } };
const after = choreKeysByKid(kids, picked, house);
assert.deepEqual(after.get(3), ["make-bed", "trash"]);
assert.ok(!after.get(2)!.includes("trash") && !after.get(1)!.includes("trash"));
// An age typed in setup beats the birth date's.
const younger = choreKeysByKid([{ id: 3, name: "Liam", age: 14 }], { ...empty, kids: { 3: { age: 6, routines: [] } } }, house);
assert.ok(!younger.get(3)!.includes("mow"));

const chores = proposeChores(kids, empty, house, TODAY, [
  { title: "Make your bed", assigneeId: 2 },
  { title: "Take out the trash", assigneeId: null },
  { title: "Make bed", assigneeId: 99 },
]);
const choreOf = (key: string, id: number) => chores.find(chore => chore.key === `${key}:${id}`);
assert.equal(choreOf("make-bed", 2)?.existing, "Make your bed", "Holden already has it");
assert.equal(choreOf("make-bed", 2)?.checked, false);
assert.equal(choreOf("make-bed", 1)?.existing, null, "another kid's chore doesn't count for Daphne");
const trashOwner = kids.find(kid => picks.get(kid.id)!.includes("trash"))!;
assert.equal(choreOf("trash", trashOwner.id)?.existing, "Take out the trash", "a shared unassigned chore counts for everyone");
assert.equal(choreOf("make-bed", 1)?.dueDate, TODAY, "daily: due today");
const weekly = chores.find(chore => chore.frequency === "weekly")!;
assert.equal(weekly.dueDate, "2026-12-19", "weekly: the chore day (Saturday)");
assert.equal(choreOf("make-bed", 1)?.points, 5);
assert.equal(chores.every(chore => chore.rewardCents === 0), true, "points only: no money");
const rank: Record<string, number> = { daily: 0, weekly: 1, biweekly: 2, monthly: 3 };
for (const kid of kids) {
  const order = chores.filter(chore => chore.memberId === kid.id).map(chore => rank[chore.frequency]);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "each kid's list: daily, then weekly, then monthly");
}

const paid = proposeChores(kids, { ...empty, reward: "pointsAndPay" }, house, TODAY, []);
assert.equal(paid.find(chore => chore.choreKey === "mow")?.rewardCents, 100);
assert.equal(paid.find(chore => chore.choreKey === "make-bed")?.rewardCents, 0, "daily chores aren't paid");
assert.ok(paid.filter(chore => chore.rewardCents > 0).every(chore => chore.frequency !== "daily"));
const none = proposeChores(kids, { ...empty, reward: "none" }, house, TODAY, []);
assert.ok(none.every(chore => chore.points === 0 && chore.rewardCents === 0));

// ── Routines ──
const withRoutines: KidsAnswers = { ...empty, kids: { ...empty.kids, 1: { age: 5, routines: ["morning", "bedtime"] }, 3: { age: 14, routines: ["bedtime"] } } };
const routines = proposeRoutines(kids, withRoutines, [{ name: "Bedtime routine", memberId: 3 }, { name: "Morning", memberId: 2 }]);
assert.equal(routines.length, 3);
const daphneBed = routines.find(routine => routine.key === "bedtime:1")!;
assert.equal(daphneBed.startsAt, "19:00");
assert.ok(daphneBed.steps.some(step => step.text === "Bath"));
assert.equal(routines.find(routine => routine.key === "morning:1")?.days, SCHOOL_DAYS);
assert.equal(routines.find(routine => routine.key === "bedtime:3")?.existing, "Bedtime routine");
assert.equal(routines.find(routine => routine.key === "bedtime:3")?.checked, false);
assert.equal(routines.find(routine => routine.key === "morning:1")?.checked, true, "Holden's morning routine isn't Daphne's");
for (const routine of routines) {
  assert.ok(routine.startsAt < routine.endsAt);
  assert.ok(routine.steps.length >= 1 && routine.steps.length <= 12);
}

console.log("home setup: ok");

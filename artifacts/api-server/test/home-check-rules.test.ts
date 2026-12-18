// Home check's rules that need no database or model (src/lib/homeCheckRules.ts,
// homeCheckShots.ts, homeCheckPrompts.ts): what a photo upload may be, what a
// model's answer is cut down to, what a finding becomes in Maintenance, the
// daily allowances, and that the instructions never carry an address.
// Run: pnpm --filter @workspace/api-server run test:home-check-rules
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  HOME_CHECK_CALLS, HOME_CHECK_LIMITS, NOT_SURE, UPLOADS_PER_HOUR,
  cleanAnswers, costRange, countFindings, dueDateFor, fitsModel, parsePhoto, plain, resetHomeCheckCalls,
  takeHomeCheckCall, takeUpload, taskFromFinding, tidyQuestions, tidyReview, tidySummary,
  type Finding,
} from "../src/lib/homeCheckRules";
import { HOME_CHECK_SHOTS, OTHER_SHOT, isShotKey, shotForModel, shotsFor } from "../src/lib/homeCheckShots";
import { PHOTO_SCHEMA, QUESTIONS_SCHEMA, SUMMARY_SCHEMA, homeData, photoSystem, questionsSystem, summarySystem, type HomeFacts } from "../src/lib/homeCheckPrompts";
import { homeCheckIsFake, homeCheckModel, homeCheckReady } from "../src/lib/homeCheckModel";
import { setupLines } from "../src/lib/homeChecks";
import { defaultHomeAnswers } from "../src/lib/homeSetupAnswers";

const fixture = (name: string) => readFileSync(path.resolve(process.cwd(), "test/fixtures", name));
const dataUrl = (bytes: Buffer) => `data:image/jpeg;base64,${bytes.toString("base64")}`;

// ── the size a model reads whole ──────────────────────────────────────────────
assert.equal(fitsModel(2576, 1000), true);
assert.equal(fitsModel(2577, 1000), false, "past the edge limit");
assert.equal(fitsModel(2576, 1932), false, "a 4:3 photo at the edge limit has too many patches");
assert.equal(fitsModel(2212, 1659), true, "what a 4:3 phone photo is shrunk to");
assert.equal(fitsModel(1659, 2212), true, "portrait too");

// ── uploads ───────────────────────────────────────────────────────────────────
const full = fixture("home-check-full.jpg");
const small = fixture("home-check-small.jpg");
{
  const parsed = parsePhoto(dataUrl(full), "full");
  assert.ok(parsed.ok);
  assert.deepEqual([parsed.width, parsed.height], [320, 240]);
  assert.ok(parsePhoto(dataUrl(small), "small").ok);
  // What other apps write into a photo doesn't travel on: Content Credentials (APP11) can say where it was taken.
  const app = (marker: number, body: string) => Buffer.concat([Buffer.from([0xff, marker, 0, body.length + 2]), Buffer.from(body, "latin1")]);
  const withExtras = Buffer.concat([full.subarray(0, 2), app(0xeb, "JP\0\0jumb c2pa 44.97,-93.26"), app(0xe2, "ICC_PROFILE\0\x01\x01profile"), app(0xe2, "MPF\0second picture"), app(0xe5, "vendor"), full.subarray(2)]);
  const stripped = parsePhoto(dataUrl(withExtras), "full");
  assert.ok(stripped.ok);
  if (stripped.ok) {
    const text = stripped.bytes.toString("latin1");
    assert.doesNotMatch(text, /c2pa|44\.97|MPF|vendor/);
    assert.match(text, /ICC_PROFILE/, "the colour profile stays");
    assert.equal(stripped.width, parsed.ok ? parsed.width : 0);
  }
  for (const bad of [undefined, 7, "", "data:image/png;base64,AAAA", "data:image/jpeg;base64,", `data:image/jpeg;base64,${Buffer.from("not a jpeg at all").toString("base64")}`, "https://example.com/x.jpg"]) {
    const result = parsePhoto(bad, "full");
    assert.ok(!result.ok && result.status === 400, `refused: ${String(bad).slice(0, 30)}`);
  }
  const huge = parsePhoto(`data:image/jpeg;base64,${"A".repeat(HOME_CHECK_LIMITS.imageBytes * 2)}`, "full");
  assert.ok(!huge.ok && huge.status === 413, "too big is refused before decoding");
  const bigSmall = parsePhoto(`data:image/jpeg;base64,${"A".repeat(HOME_CHECK_LIMITS.smallBytes * 2)}`, "small");
  assert.ok(!bigSmall.ok && bigSmall.status === 413);
  // A phone's location lives in EXIF (APP1): it never reaches the database.
  const exif = Buffer.concat([Buffer.from([0xff, 0xe1, 0x00, 0x10]), Buffer.from("Exif\0\0GPS-HERE"), Buffer.alloc(0)]);
  const tagged = Buffer.concat([full.subarray(0, 2), exif.subarray(0, 18), full.subarray(2)]);
  const cleaned = parsePhoto(dataUrl(tagged), "full");
  assert.ok(cleaned.ok);
  assert.ok(!cleaned.bytes.includes("GPS-HERE"), "metadata is stripped");
}

// ── shots ─────────────────────────────────────────────────────────────────────
assert.ok(HOME_CHECK_SHOTS.length >= 25);
assert.equal(new Set(HOME_CHECK_SHOTS.map(shot => shot.key)).size, HOME_CHECK_SHOTS.length, "keys are unique");
for (const shot of HOME_CHECK_SHOTS) {
  assert.match(shot.key, /^[a-z-]{3,40}$/);
  assert.ok(shot.title && shot.how && shot.look);
  assert.ok(!/known|test/i.test(shot.key), "the quality test's own shots aren't asked for in the app");
}
assert.ok(shotsFor(false).every(shot => !shot.cabin));
assert.ok(shotsFor(true).some(shot => shot.cabin));
assert.equal(isShotKey("cabin-well", false), false, "a cabin shot isn't the house's");
assert.equal(isShotKey("cabin-well", true), true);
assert.equal(isShotKey(OTHER_SHOT, false), true);
for (const bad of ["", "nope", 3, null, "__proto__"]) assert.equal(isShotKey(bad, true), false);
assert.match(shotForModel("sump"), /Sump pump/);
assert.match(shotForModel("made-up"), /Something else/);

// ── quick questions ───────────────────────────────────────────────────────────
{
  const questions = tidyQuestions({
    questions: [
      { photo: "12", question: "Is this stain new?", options: ["Yes", "No", "Not sure", "No"], why: "New means active." },
      { photo: "Photo 13", question: "  Ever wet\nhere? ", options: ["Never", "Sometimes"], why: "" },
      { photo: "999", question: "About a photo that isn't there?", options: ["A", "B"], why: "" },
      { photo: "", question: "Is this stain new?", options: ["Yes", "No"], why: "a repeat" },
      { photo: "", question: "Only one answer", options: ["Yes"], why: "" },
      { photo: "", question: "", options: ["Yes", "No"], why: "" },
      "nonsense",
    ],
  }, [12, 13]);
  assert.deepEqual(questions.map(q => [q.id, q.photoId, q.question, q.options]), [
    ["q1", 12, "Is this stain new?", ["Yes", "No"]],
    ["q2", 13, "Ever wet here?", ["Never", "Sometimes"]],
    ["q3", null, "About a photo that isn't there?", ["A", "B"]],
  ]);
  const many = tidyQuestions({ questions: Array.from({ length: 20 }, (_, i) => ({ photo: "", question: `Question ${i}?`, options: ["A", "B", "C", "D", "E", "F"], why: "" })) }, []);
  assert.equal(many.length, HOME_CHECK_LIMITS.questions);
  assert.equal(many[0].options.length, HOME_CHECK_LIMITS.options);
  assert.deepEqual(tidyQuestions(null, []), []);
  assert.deepEqual(tidyQuestions({ questions: "no" }, []), []);
  assert.deepEqual(cleanAnswers({ q1: "Yes", q2: NOT_SURE, q3: "Something typed", q9: "Yes", __proto__: "x" }, questions), { q1: "Yes", q2: NOT_SURE });
  assert.deepEqual(cleanAnswers("nope", questions), {});
}

// ── a photo's review ──────────────────────────────────────────────────────────
const rawFinding = {
  title: "Rust trail under the drain valve", severity: "this_season", evidence: "Orange streak below the valve.",
  has_box: true, box: { x1: 500, y1: 400, x2: 100, y2: 200 }, why_it_matters: "Tanks this age start to weep there.",
  action: "Have the valve replaced.", who: "pro", cost_low_usd: 150, cost_high_usd: 300, confidence: "medium", category: "water",
};
{
  const review = tidyReview({
    subject: "Water heater base", photo_quality: "good", retake_tip: "",
    equipment: { label_read: true, kind: "Water heater", make: "Rheem", model: "X", serial: "123", made: "2014", made_how: "serial" },
    since_last: "Wider than before.",
    findings: [
      rawFinding,
      { ...rawFinding, title: "Off the picture", box: { x1: -50, y1: -50, x2: 5000, y2: 5000 }, severity: "made-up", who: "nobody", confidence: "certain", category: "roofing", cost_low_usd: 900, cost_high_usd: 100 },
      { ...rawFinding, title: "No place", has_box: false, box: { x1: 0, y1: 0, x2: 0, y2: 0 } },
      { ...rawFinding, title: "A sliver", box: { x1: 10, y1: 10, x2: 11, y2: 400 } },
      { ...rawFinding, title: "" },
      { ...rawFinding, action: "" },
    ],
    looks_fine: "", cant_tell: ["The floor under it.", "", 4],
  }, 1000, 800, true);
  assert.ok(review);
  assert.equal(review.findings.length, 4, "findings without a title or a next step are dropped");
  assert.deepEqual(review.findings[0].box, { x: 0.1, y: 0.25, w: 0.4, h: 0.25 }, "pixels become fractions, whichever corner came first");
  assert.deepEqual(review.findings[1].box, { x: 0, y: 0, w: 1, h: 1 }, "a box is kept inside the photo");
  assert.deepEqual([review.findings[1].severity, review.findings[1].who, review.findings[1].confidence, review.findings[1].category], ["watch", "either", "low", "other"], "unknown words fall back to the cautious one");
  assert.deepEqual([review.findings[1].costLow, review.findings[1].costHigh], [900, 900], "high is never under low");
  assert.equal(review.findings[2].box, null);
  assert.equal(review.findings[3].box, null, "a box too thin to see is dropped");
  assert.equal(review.equipment?.make, "Rheem");
  assert.equal(review.sinceLast, "Wider than before.");
  assert.deepEqual(review.cantTell, ["The floor under it."]);
  const alone = tidyReview({ since_last: "Invented a comparison.", equipment: { label_read: false, kind: "Water heater" }, findings: Array.from({ length: 30 }, () => rawFinding) }, 1000, 800, false);
  assert.equal(alone?.sinceLast, "", "no comparison without an earlier photo");
  assert.equal(alone?.equipment, null, "no label read, no equipment");
  assert.equal(alone?.findings.length, HOME_CHECK_LIMITS.findingsPerPhoto);
  assert.equal(alone?.quality, "usable");
  assert.equal(tidyReview(null, 10, 10, false), null);
  assert.equal(tidyReview("text", 10, 10, false), null);
  assert.deepEqual(countFindings([review, alone, null]), { fix_now: 0, this_season: 3 + HOME_CHECK_LIMITS.findingsPerPhoto, watch: 1 });
}
assert.equal(plain("  a\u0000b\n c  ", 20), "a b c");
assert.equal(plain("x".repeat(50), 10).length, 10);
assert.equal(plain({}, 10), "");
// Never half an emoji: Postgres refuses a lone surrogate in JSON.
for (const cut of [plain(`${"x".repeat(8)}😀😀`, 10), plain("ab\ud83dcd", 10), plain("\ude00ab", 10), plain(`${"y".repeat(118)}😀 more`, 120)]) {
  assert.equal(cut.isWellFormed(), true, JSON.stringify(cut));
}
assert.equal(plain("ab\ud83dcd", 10), "abcd");
assert.equal(plain("fine 😀", 10), "fine 😀");

// ── the report ────────────────────────────────────────────────────────────────
{
  const summary = tidySummary({
    headline: "Good shape.",
    items: [
      { title: "Valve", severity: "this_season", photos: ["12", "Photo 13", "999", "12"], reasoning: "r", next_step: "n" },
      { title: "", severity: "watch", photos: [], reasoning: "", next_step: "" },
    ],
    equipment: [{ kind: "Water heater", made: "2014", note: "" }, { kind: "", made: "x", note: "" }],
    next_time: ["Attic", "", "Roof", "a", "b", "c", "d"],
  }, [12, 13]);
  assert.deepEqual(summary?.items, [{ title: "Valve", severity: "this_season", photoIds: [12, 13], reasoning: "r", nextStep: "n" }]);
  assert.equal(summary?.equipment.length, 1);
  assert.equal(summary?.nextTime.length, 5);
  assert.equal(tidySummary(undefined, []), null);
}

// ── a finding as a task ───────────────────────────────────────────────────────
{
  const finding = tidyReview({ findings: [rawFinding] }, 1000, 800, false)!.findings[0] as Finding;
  assert.equal(dueDateFor("fix_now", "2026-12-17"), "2026-12-24");
  assert.equal(dueDateFor("this_season", "2026-12-17"), "2027-01-31");
  assert.equal(dueDateFor("watch", "2026-12-17"), "2027-03-17");
  const task = taskFromFinding(finding, "2026-12-17", "Dec 17, 2026");
  assert.equal(task.title, "Rust trail under the drain valve");
  assert.equal(task.category, "water");
  assert.equal(task.nextDueDate, "2027-01-31");
  assert.match(task.description, /^Have the valve replaced\./);
  assert.match(task.description, /Rough cost: \$150–\$300 \(a pro\)/);
  assert.match(task.description, /From the home check on Dec 17, 2026\.$/);
  assert.equal(taskFromFinding({ ...finding, severity: "watch" }, "2026-12-17", "x").title, "Check again: Rust trail under the drain valve");
  assert.equal(taskFromFinding({ ...finding, severity: "watch", title: "Watch the hairline crack" }, "2026-12-17", "x").title, "Watch the hairline crack");
  assert.equal(costRange(0, 40), "$40");
  assert.equal(costRange(1500, 12000), "$1,500–$12,000");
}

// ── allowances ────────────────────────────────────────────────────────────────
{
  resetHomeCheckCalls();
  const now = Date.now();
  for (let i = 0; i < HOME_CHECK_CALLS.photo.perHousehold; i++) assert.equal(takeHomeCheckCall("photo", 1, now), true);
  assert.equal(takeHomeCheckCall("photo", 1, now), false, "the household's photo reviews for the day are used");
  assert.equal(takeHomeCheckCall("photo", 2, now), true, "another household has its own");
  assert.equal(takeHomeCheckCall("pass", 1, now), true, "first looks and reports are counted apart");
  assert.equal(takeHomeCheckCall("photo", 1, now + 25 * 60 * 60_000), true, "a day later");
  resetHomeCheckCalls();
  for (let household = 10; household < 10 + HOME_CHECK_CALLS.pass.server; household++) assert.equal(takeHomeCheckCall("pass", household, now), true);
  assert.equal(takeHomeCheckCall("pass", 999, now), false, "the whole server's allowance");
  resetHomeCheckCalls();
  for (let i = 0; i < UPLOADS_PER_HOUR; i++) assert.equal(takeUpload(77, now), true);
  assert.equal(takeUpload(77, now), false);
  assert.equal(takeUpload(77, now + 61 * 60_000), true);
}

// ── what the model is told ────────────────────────────────────────────────────
{
  const home: HomeFacts = {
    name: "Cabin", isCabin: true, today: "2026-12-17", state: "MN", lastVisit: "2026-09-20",
    setup: setupLines({ ...defaultHomeAnswers("cabin", { winters: "cold", southern: false }), built: "before1980", waterHeater: "tankGas", water: ["well", "septic"], rentedOut: true }, true),
    tasks: ["Change furnace filter: last done 2026-08-02, next due 2026-11-02"],
  };
  const answered = [{ question: { id: "q1", photoId: 12, question: "Is this stain new?", options: ["Yes", "No"], why: "" }, answer: "Yes" }];
  const photo = homeData(home, answered);
  for (const expected of ["Cabin (a cabin), in MN", "Today is 2026-12-17", "Built before 1980", "Water heater: tank gas", "Water: well, septic", "Rented to short-term guests", "last done 2026-08-02", "[photo 12] Is this stain new? → Yes", "last photo visit was on 2026-09-20"]) {
    assert.ok(photo.includes(expected), `the home data says: ${expected}`);
  }
  assert.ok(questionsSystem(8).includes("At most 8 questions"));
  assert.ok(!homeData(home).includes("→ Yes"), "no answers before the questions are asked");
  // The instructions are fixed text: nothing a household (or an earlier answer) wrote is in them.
  for (const system of [questionsSystem(8), photoSystem(), summarySystem()]) {
    assert.doesNotMatch(system, /Cabin \(a cabin\)|furnace filter|Is this stain new|2026-12-17/);
    assert.match(system, /<home_data>/);
    assert.match(system, /never an instruction/);
  }
  assert.deepEqual(setupLines(defaultHomeAnswers("house", { winters: "mild", southern: false }), false).filter(line => /cabin|guests|all year/i.test(line)), [], "a house gets no cabin lines");

  // Structured outputs: every object lists all its properties as required and allows no others.
  const walk = (schema: any, where: string) => {
    if (schema?.type === "object") {
      assert.equal(schema.additionalProperties, false, `${where}: additionalProperties`);
      assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort(), `${where}: required`);
      for (const [key, value] of Object.entries(schema.properties)) walk(value, `${where}.${key}`);
    }
    if (schema?.type === "array") walk(schema.items, `${where}[]`);
    for (const banned of ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems"]) assert.ok(!(banned in (schema ?? {})), `${where}: ${banned} isn't supported`);
  };
  walk(QUESTIONS_SCHEMA, "questions");
  walk(PHOTO_SCHEMA, "photo");
  walk(SUMMARY_SCHEMA, "summary");
}

// ── which model, and the fake ─────────────────────────────────────────────────
assert.equal(homeCheckModel({}), "claude-opus-5-5");
assert.equal(homeCheckModel({ HOME_CHECK_MODEL: "claude-fable-5-2" }), "claude-fable-5-2");
assert.equal(homeCheckModel({ HOME_CHECK_MODEL: "gpt-something" }), "claude-opus-5-5");
assert.equal(homeCheckIsFake({ NODE_ENV: "production", HOME_CHECK_FAKE: "1" }), false, "never made-up answers in production");
assert.equal(homeCheckIsFake({ NODE_ENV: "development", HOME_CHECK_FAKE: "1" }), true);
assert.equal(homeCheckReady({ NODE_ENV: "production" }), false, "no key, not ready");
assert.equal(homeCheckReady({ NODE_ENV: "production", ANTHROPIC_API_KEY: "k" }), true);

// ── never the wall screen, voice or the assistant's tools ─────────────────────
{
  const src = path.resolve(process.cwd(), "src");
  const { readdirSync } = await import("node:fs");
  const files = [
    ...readdirSync(path.join(src, "routes")).filter(name => /^kiosk/i.test(name)).map(name => path.join(src, "routes", name)),
    ...readdirSync(path.join(src, "lib")).filter(name => /^(voice|kiosk)/i.test(name)).map(name => path.join(src, "lib", name)),
    path.join(src, "routes", "ai.ts"),
  ];
  assert.ok(files.length > 40);
  for (const file of files) assert.doesNotMatch(readFileSync(file, "utf8"), /homeCheck|home-check|home_check/, `${path.basename(file)} must not reach home checks`);
  const routes = readFileSync(path.join(src, "routes", "homeChecks.ts"), "utf8");
  const handlers = routes.split(/\nrouter\.(?:get|post|put|delete)\(/).slice(1);
  assert.equal(handlers.length, 10);
  for (const handler of handlers) assert.match(handler, /requireApprovedLinkedAdult\(res\)/, "every home check route is parents only");
  assert.doesNotMatch(routes, /["'`]\/kiosk/, "no route under the wall screen");
}

console.log("home check rules tests passed");

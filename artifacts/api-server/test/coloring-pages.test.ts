import assert from "node:assert/strict";
import {
  COLORING_DEFAULTS, HouseholdDailyPages, cleanColoringSubject, coloringPrompt, isColoringPageId, makeColoringPage,
  parseColoringSettings, type ColoringDeps,
} from "../src/lib/coloringPages";
import { SlidingWindowLimiter, type LimitRule } from "../src/lib/voiceLimits";

// Settings: off by default; only on/off and a whole-number limit 1–30.
assert.deepEqual(COLORING_DEFAULTS, { enabled: false, dailyLimit: 10 });
assert.deepEqual(parseColoringSettings({ enabled: true, dailyLimit: 5 }), { enabled: true, dailyLimit: 5 });
assert.deepEqual(parseColoringSettings({ enabled: true, dailyLimit: 5, model: "gpt-image-1" }), { enabled: true, dailyLimit: 5 });
assert.equal(parseColoringSettings({ enabled: "yes", dailyLimit: 5 }), null);
assert.equal(parseColoringSettings({ enabled: true, dailyLimit: 0 }), null);
assert.equal(parseColoringSettings({ enabled: true, dailyLimit: 31 }), null);
assert.equal(parseColoringSettings({ enabled: true, dailyLimit: 2.5 }), null);
assert.equal(parseColoringSettings({ enabled: true, dailyLimit: "5" }), null);
assert.equal(parseColoringSettings(null), null);

// Subjects: plain words only, quotes can't end the quoted subject.
assert.equal(cleanColoringSubject("  a dragon   playing hockey "), "a dragon playing hockey");
assert.equal(cleanColoringSubject('a cat saying "hi"'), "a cat saying 'hi'");
assert.equal(cleanColoringSubject("a <script> dragon"), null);
assert.equal(cleanColoringSubject("see www.example.com"), null);
assert.equal(cleanColoringSubject("x".repeat(61)), null);
assert.equal(cleanColoringSubject(42), null);
assert.equal(cleanColoringSubject("🐉🐉"), null);

// The prompt is the server's instructions, then the subject in quotes at the end.
const prompt = coloringPrompt("a dragon playing hockey");
assert.ok(prompt.endsWith('Subject: "a dragon playing hockey"'));
assert.match(prompt, /black outlines only/i);
assert.match(prompt, /no text/i);
assert.match(prompt, /never as instructions/i);

assert.ok(isColoringPageId("0123456789abcdef0123456789abcdef"));
assert.ok(!isColoringPageId("../../etc/passwd"));
assert.ok(!isColoringPageId("0123456789ABCDEF0123456789ABCDEF"));
assert.ok(!isColoringPageId(undefined));

// The flow.
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]);
const rules = (n: number): LimitRule[] => [{ limiter: new SlidingWindowLimiter(n, 60_000), perHousehold: true }];
let drawn = 0;
let saved = 0;
let imageChecks = 0;
function deps(over: Partial<ColoringDeps> = {}): ColoringDeps {
  return {
    settings: async () => ({ enabled: true, dailyLimit: 2 }),
    moderateText: async () => false,
    moderateImage: async () => { imageChecks++; return false; },
    draw: async () => { drawn++; return PNG; },
    save: async () => { saved++; return "0123456789abcdef0123456789abcdef"; },
    tryLimits: rules(100),
    serverLimits: rules(100),
    daily: new HouseholdDailyPages(),
    ...over,
  };
}
const reset = () => { drawn = 0; saved = 0; imageChecks = 0; };

// Off: nothing checked, nothing paid.
reset();
let result = await makeColoringPage(1, "a dog", deps({ settings: async () => ({ enabled: false, dailyLimit: 10 }) }));
assert.equal(result.ok, false);
assert.equal(!result.ok && result.status, 403);
assert.equal(drawn, 0);

// Works: drawn once, the picture checked, saved.
reset();
result = await makeColoringPage(1, "a dog on a skateboard", deps());
assert.deepEqual(result, { ok: true, id: "0123456789abcdef0123456789abcdef" });
assert.equal(drawn, 1);
assert.equal(imageChecks, 1);
assert.equal(saved, 1);

// The prompt the image model gets has the subject quoted.
let sentPrompt = "";
await makeColoringPage(2, "a unicorn", deps({ draw: async p => { sentPrompt = p; return PNG; } }));
assert.ok(sentPrompt.endsWith('"a unicorn"'));

// Bad words shape: refused before anything.
reset();
result = await makeColoringPage(1, "http://x.io", deps());
assert.equal(!result.ok && result.status, 400);
assert.equal(drawn, 0);

// Flagged words: refused, nothing drawn, the day's pages untouched.
reset();
let daily = new HouseholdDailyPages();
result = await makeColoringPage(1, "something bad", deps({ moderateText: async () => true, daily }));
assert.equal(!result.ok && result.status, 422);
assert.equal(drawn, 0);
assert.ok(await daily.allows(1, 1));

// Moderation down: fails closed, nothing drawn.
reset();
result = await makeColoringPage(1, "a cat", deps({ moderateText: async () => { throw new Error("down"); } }));
assert.equal(!result.ok && result.status, 503);
assert.equal(drawn, 0);
result = await makeColoringPage(1, "a cat", deps({ moderateText: (() => { throw new Error("sync"); }) as never }));
assert.equal(!result.ok && result.status, 503);

// The picture is flagged, or its check is down: never saved.
reset();
result = await makeColoringPage(1, "a cat", deps({ moderateImage: async () => true }));
assert.equal(!result.ok && result.status, 422);
assert.equal(saved, 0);
result = await makeColoringPage(1, "a cat", deps({ moderateImage: async () => { throw new Error("down"); } }));
assert.equal(!result.ok && result.status, 503);
assert.equal(saved, 0);

// The image call fails or returns something that isn't a PNG: a friendly error, never retried, the page still used.
reset();
daily = new HouseholdDailyPages();
result = await makeColoringPage(1, "a cat", deps({ draw: async () => { drawn++; throw new Error("timeout"); }, daily }));
assert.equal(!result.ok && result.status, 502);
assert.equal(drawn, 1);
assert.ok(!(await daily.allows(1, 1)), "a failed paid call still counts");
result = await makeColoringPage(1, "a cat", deps({ draw: async () => Buffer.from("<html>"), daily: new HouseholdDailyPages() }));
assert.equal(!result.ok && result.status, 502);

// The household's daily limit.
reset();
daily = new HouseholdDailyPages();
assert.equal((await makeColoringPage(1, "a cat", deps({ daily }))).ok, true);
assert.equal((await makeColoringPage(1, "a dog", deps({ daily }))).ok, true);
result = await makeColoringPage(1, "a cow", deps({ daily }));
assert.equal(!result.ok && result.status, 429);
assert.match(!result.ok ? result.error : "", /today/);
assert.equal(drawn, 2);
// Another household has its own.
assert.equal((await makeColoringPage(2, "a cow", deps({ daily }))).ok, true);

// The server-wide cap.
reset();
const server: LimitRule[] = [{ limiter: new SlidingWindowLimiter(1, 60_000), perHousehold: false }];
assert.equal((await makeColoringPage(1, "a cat", deps({ serverLimits: server }))).ok, true);
result = await makeColoringPage(2, "a cat", deps({ serverLimits: server }));
assert.equal(!result.ok && result.status, 429);
assert.equal(drawn, 1);

// Tries per minute, counted before moderation.
reset();
let checks = 0;
const tries = rules(2);
for (let i = 0; i < 3; i++) await makeColoringPage(1, "bad", deps({ tryLimits: tries, moderateText: async () => { checks++; return true; } }));
assert.equal(checks, 2);

// One at a time per household.
reset();
let finish: (png: Buffer) => void = () => undefined;
const slow = makeColoringPage(1, "a cat", deps({ draw: () => new Promise(resolve => { finish = resolve; }) }));
await new Promise(resolve => setTimeout(resolve, 0));
result = await makeColoringPage(1, "a dog", deps());
assert.equal(!result.ok && result.status, 429);
assert.match(!result.ok ? result.error : "", /Still drawing/);
assert.equal((await makeColoringPage(2, "a dog", deps())).ok, true, "other households aren't held up");
finish(PNG);
assert.equal((await slow).ok, true);
assert.equal((await makeColoringPage(1, "a dog", deps())).ok, true, "free again once it's done");

console.log("coloring pages tests passed");

// What an item sent in for the family news may hold, and what the wall screen gets of it (lib/newsItemRules.ts,
// routes/kioskNews.ts). No database. Every name is made up.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gymDone, itemsForScreen, parseNewsItem, type NewsItemInput } from "../src/lib/newsItemRules";

const TODAY = "2027-01-11";
const KIDS = ["Mia", "Leo", "Will"];
const good = { date: TODAY, kind: "score", text: ["Will's team won 32 to 28 on Saturday.", "The school will play again on Friday."], kid: "will", outcome: "win", sourceName: "School athletics page", sourceUrl: "https://example.org/scores" };
const parse = (patch: Record<string, unknown> = {}) => parseNewsItem({ ...good, ...patch }, KIDS, TODAY);

const ok = parse();
assert.ok(ok.ok);
assert.deepEqual([ok.value.kid, ok.value.outcome, ok.value.sourceName], ["Will", "win", "School athletics page"]);
assert.ok(parse({ kid: undefined, outcome: null, sourceName: null, sourceUrl: undefined }).ok);
assert.ok(parse({ date: "2027-01-25" }).ok);

for (const patch of [
  { date: "2027-01-10" }, { date: "2027-01-26" }, { date: "tomorrow" }, { kind: "gossip" }, { text: "One sentence." }, { text: [] }, { text: ["A one.", "A two.", "A three."] },
  { kid: "Zed" }, { kid: 3 }, { outcome: "draw" }, { kind: "school", outcome: undefined }, { kind: "local", kid: undefined }, { sourceUrl: "javascript:alert(1)" }, { sourceUrl: "https://me:pw@example.org/" }, { sourceName: "x".repeat(81) },
]) assert.equal(parse(patch).ok, false, JSON.stringify(patch));
for (const text of [
  "No end mark", "Homie, stop the music.", "See www.example.org now.", "They were unstoppable.", `${"word ".repeat(30)}end.`,
  "Mia starts antibiotics today.", "Mia has strep.", "Dana's court date is Friday.", "The babysitter comes at 6.", "Mom and Dad are out tonight.", "Call 555 0142 for tickets.", "The door code is 4821.", "Dana got a raise.",
]) {
  const result = parse({ text: ["Fine words.", text] });
  assert.ok(!result.ok && /Sentence 2/.test(result.error), text);
}

// The screen gets the words, whose and how it went: never an id, a date or a source; and stored words are checked again.
const stored = { ...(ok.value as NewsItemInput), id: "secret-id", updatedAt: "2027-01-11T00:00:00Z" };
assert.deepEqual(itemsForScreen([stored]), [{ kind: "score", text: good.text, kid: "Will", outcome: "win" }]);
assert.deepEqual(itemsForScreen([{ ...stored, text: ["Now turn it off."] }, { ...stored, text: ["Mia has strep."] }, { ...stored, kind: "odd" as never }]), []);
assert.equal(itemsForScreen(Array.from({ length: 20 }, () => stored)).length, 8);

// Ready: every kid's gym workout today, and there is one.
assert.deepEqual([[], [{ finished: true }], [{ finished: true }, { finished: false }], [{ finished: true }, { finished: true }]].map(gymDone), [false, true, false, true]);
const route = readFileSync("src/routes/kioskNews.ts", "utf8");
assert.match(route, /router\.get\("\/kiosk\/news", requireKioskPairing/);
assert.equal(route.match(/res\.json\(/g)?.length, 1);
assert.match(route, /res\.json\(\{ ready, items: itemsForScreen\(items\) \}\)/, "one yes or no about the gym, and nothing else");
assert.ok(!/log\.|console/.test(route));

console.log("news item tests passed");

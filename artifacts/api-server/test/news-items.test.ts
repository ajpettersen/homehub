// What an item sent in for the family news may hold, and what the wall screen gets of it (lib/newsItemRules.ts,
// routes/kioskNews.ts). No database. Every name is made up.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkSentence, itemsForScreen, parseNewsItem, type NewsItemInput } from "../src/lib/newsItemRules";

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

const route = readFileSync("src/routes/kioskNews.ts", "utf8");
assert.match(route, /router\.get\("\/kiosk\/news", requireKioskPairing/);
assert.equal(route.match(/res\.json\(/g)?.length, 1);
assert.match(route, /res\.json\(\{ \.\.\.\(items \? \{ items: itemsForScreen\(items\) \} : \{\}\), stars \}\);/, "the words sent in and the week's stars, and nothing else (never the gym's workouts)");
assert.ok(!/gym/i.test(route));
assert.ok(!/log\.|console/.test(route));

console.log("news item tests passed");

// Who's away, a grown-up's whereabouts and a child's trouble are refused; ordinary scores and school news aren't.
for (const text of ["Nobody will be here this weekend.", "The whole family is at the lake until Sunday.", "Mom flies to Denver today.", "Mia and Leo are staying with Karen tonight.", "Mia was suspended from school.", "Dana's will was read on Monday.", "A boy named Jack was hurt in the game.", "Everyone is out tonight.", "We're at the lake.", "Hommie is here."]) {
  assert.equal(checkSentence(text).ok, false, text);
}
for (const text of ["The Eagles won 42 to 38!", "Liam's team will play the Hawks on Saturday.", "There is no school until Monday.", "The Flyers beat the Hawks 3 to 2 in overtime.", "The science fair will start at six.", "Winter vacation starts on Friday.", "The Eagles' coach will have a new lineup."]) {
  const checked = checkSentence(text);
  assert.equal(checked.ok, true, `${text} ${checked.ok ? "" : checked.why}`);
}
console.log("news sentences: away, whereabouts and trouble refused");

// Home's greeting (src/lib/kioskGreeting.ts).
import assert from "node:assert/strict";
import { homeGreeting, partOfDay } from "../src/lib/kioskGreeting.ts";

assert.equal(partOfDay(6), "morning");
assert.equal(partOfDay(11), "morning");
assert.equal(partOfDay(12), "afternoon");
assert.equal(partOfDay(16), "afternoon");
assert.equal(partOfDay(17), "evening");
assert.equal(partOfDay(2), "evening");
assert.equal(homeGreeting(7, "Pettersen"), "Good morning, Pettersen family");
assert.equal(homeGreeting(13, "Smith-Jones"), "Good afternoon, Smith-Jones family");
assert.equal(homeGreeting(19, null), "Good evening!");
assert.equal(homeGreeting(19, undefined), "Good evening!");
assert.equal(homeGreeting(8, ""), "Good morning!");
assert.equal(homeGreeting(8, "<script>"), "Good morning!", "only a plain name word");
assert.equal(homeGreeting(8, "A".repeat(40)), "Good morning!");
console.log("kiosk greeting: ok");

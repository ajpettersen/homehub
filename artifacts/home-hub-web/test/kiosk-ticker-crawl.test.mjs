// The ticker crawl's numbers (src/lib/kioskTickerCrawl.ts).
import assert from "node:assert/strict";
import { CRAWL_NIGHT_PX_PER_S, CRAWL_PX_PER_S, crawlDurationMs, crawlRepeats, crawlResumeAt } from "../src/lib/kioskTickerCrawl.ts";

// Readable speeds, slower at night.
// Owner, 2026-12-14: slower, about 40 px/s (30 at night).
assert.ok(CRAWL_PX_PER_S >= 35 && CRAWL_PX_PER_S <= 45);
assert.ok(CRAWL_NIGHT_PX_PER_S < CRAWL_PX_PER_S && CRAWL_NIGHT_PX_PER_S >= 25);

// A half always covers the strip, so the loop never shows a gap.
assert.equal(crawlRepeats(3000, 1400), 1);
assert.equal(crawlRepeats(500, 1400), 3);
assert.equal(crawlRepeats(1400, 1400), 1);
assert.equal(crawlRepeats(0, 1400), 1);
assert.equal(crawlRepeats(1, 1e6), 20, "capped");

// Duration follows the width at a steady speed.
assert.equal(crawlDurationMs(1400, 70), 20000);
assert.equal(crawlDurationMs(0, 70), 0);

// Restarting keeps the same pixel position.
assert.equal(crawlResumeAt(0, 1000, 10000), 0);
assert.equal(crawlResumeAt(250, 1000, 10000), 2500);
assert.equal(crawlResumeAt(1250, 1000, 20000), 5000, "wraps into the new half");
assert.equal(crawlResumeAt(-250, 1000, 10000), 7500);
assert.equal(crawlResumeAt(NaN, 1000, 10000), 0);

console.log("kiosk ticker crawl tests passed");

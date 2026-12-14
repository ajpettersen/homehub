// Falling snow and rain behind Home: which weather, how many (src/lib/kioskWeatherEffect.ts),
// and when the tablet counts as warm (src/lib/tabletWarm.ts).
import assert from "node:assert/strict";
import { effectCount, weatherEffectFor } from "../src/lib/kioskWeatherEffect.ts";
import { COOL_GAP_F, WARM_MARGIN_F, isWarm, onTabletWarmChange, setTabletWarm, tabletWarm } from "../src/lib/tabletWarm.ts";

// Open-Meteo codes: snow 71–77, 85, 86; rain and drizzle 51–67, 80–82; thunderstorms 95+.
for (const code of [71, 73, 75, 77, 85, 86]) assert.equal(weatherEffectFor(code), "snow", String(code));
for (const code of [51, 55, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99]) assert.equal(weatherEffectFor(code), "rain", String(code));
// Clear, cloudy and fog: nothing falls.
for (const code of [0, 1, 2, 3, 45, 48]) assert.equal(weatherEffectFor(code), null, String(code));
for (const code of [null, undefined, Number.NaN, Infinity]) assert.equal(weatherEffectFor(code), null);

// A few dozen, fewer in the dark.
for (const kind of ["snow", "rain"]) {
  const light = effectCount(kind, false);
  assert.ok(light >= 24 && light <= 60, `${kind}: ${light}`);
  assert.ok(effectCount(kind, true) < light);
}

// Warm starts WARM_MARGIN_F below the household's heat warning.
assert.equal(isWarm(113 - WARM_MARGIN_F, 113), true);
assert.equal(isWarm(113 - WARM_MARGIN_F - 0.1, 113), false);
assert.equal(isWarm(Number.NaN, 113), false);
// Once warm, it cools only COOL_GAP_F further down; no reading keeps it as it was.
assert.equal(isWarm(113 - WARM_MARGIN_F - 1, 113, true), true);
assert.equal(isWarm(113 - WARM_MARGIN_F - COOL_GAP_F - 0.1, 113, true), false);
assert.equal(isWarm(Number.NaN, 113, true), true);
assert.equal(tabletWarm(), false);
const heard = [];
const stop = onTabletWarmChange(warm => heard.push(warm));
setTabletWarm(true);
setTabletWarm(true);
setTabletWarm(false);
stop();
setTabletWarm(true);
assert.deepEqual(heard, [true, false], "each change once; nothing after unsubscribing");

console.log("kiosk weather effect tests passed");

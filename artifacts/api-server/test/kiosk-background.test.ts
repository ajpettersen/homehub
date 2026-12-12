import assert from "node:assert/strict";
import { isKioskBackground, resolveKioskBackground } from "../src/lib/kioskBackgrounds";

assert.equal(isKioskBackground("ocean"), true);
assert.equal(isKioskBackground("photo"), true);
assert.equal(isKioskBackground("lava"), false);
assert.equal(isKioskBackground("seasonal"), true);
assert.equal(isKioskBackground("holidays"), true);
assert.equal(resolveKioskBackground("seasonal", true), "seasonal");
assert.equal(isKioskBackground("theme"), true);
assert.equal(resolveKioskBackground("theme", true), "theme");
assert.equal(isKioskBackground(undefined), false);

// No saved choice: keep an older uploaded photo, otherwise the sky.
assert.equal(resolveKioskBackground(null, true), "photo");
assert.equal(resolveKioskBackground(null, false), "theme");
// A saved preset wins even when a photo exists.
assert.equal(resolveKioskBackground("forest", true), "forest");
// "photo" with the photo gone falls back to the sky.
assert.equal(resolveKioskBackground("photo", false), "theme");
assert.equal(resolveKioskBackground("photo", true), "photo");
// Anything unknown is treated like no choice.
assert.equal(resolveKioskBackground("lava", false), "theme");

console.log("kiosk background tests passed");

// The gym tablet is small and slow: /kiosk must not make it load the kitchen's page, and its cards aren't frosted.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const store = new Map();
globalThis.window = { localStorage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)), removeItem: key => store.delete(key) } };
const { cachedKioskRole, rememberKioskRole } = await import("../src/lib/kioskRole.ts");
assert.equal(cachedKioskRole(), null, "a screen that was never told doesn't know its role");
for (const role of ["workout", "home"]) { rememberKioskRole(role); assert.equal(cachedKioskRole(), role); }
assert.equal(store.get("homehub:kiosk-role"), "home", "the key paired screens already have");
rememberKioskRole(null);
assert.equal(cachedKioskRole(), null, "un-paired: forgotten");
store.set("homehub:kiosk-role", "owner");
assert.equal(cachedKioskRole(), null, "anything else counts as not knowing");
window.localStorage.getItem = () => { throw new Error("blocked"); };
assert.equal(cachedKioskRole(), null, "storage switched off");

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("src/App.tsx");
const preload = app.slice(app.indexOf("if (isWallScreenPath) {"), app.indexOf("const Kiosk = lazyPage"));
assert.match(preload, /role === 'workout'\) void import\('@\/pages\/WorkoutScreen'\)/, "a gym screen starts loading its own page");
assert.match(preload, /role === 'home'\) void import\('@\/pages\/Kiosk'\)/, "the kitchen still starts loading its page at once");
assert.equal(app.match(/import\('@\/pages\/Kiosk'\)/g).length, 1, "nothing else loads the kitchen's page");
assert.match(read("src/pages/KioskEntry.tsx"), /data-kiosk-light[^>]*><WorkoutScreen/, "the gym screen wears the light look");
assert.match(read("src/SignedInApp.tsx"), /data-kiosk-light[^>]*><GymPreviewFrame/, "and so does its preview");
assert.match(read("src/components/kiosk/KioskGymScreen.tsx"), /<Backdrop [^>]*still \/>/, "the gym's photo is the shrunk one (KioskBackdrop.tsx)");
assert.doesNotMatch(read("src/pages/Kiosk.tsx"), /<Backdrop [^>]*still/, "the kitchen's is as saved");
const html = read("index.html");
assert.doesNotMatch(html.replace(/document\.write\([\s\S]*?\);/g, ""), /fonts\.googleapis/, "the wall and gym screens don't wait for Google's stylesheet");
console.log("kiosk gym light: ok");

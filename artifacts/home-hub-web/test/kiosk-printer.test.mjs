// The 3D printer on the web: the wall screen's one pop-up (lib/kioskPopups.ts,
// components/kiosk/useKioskPrinter.ts, the Kiosk.tsx wiring), Home's card and
// Settings' words. Run: pnpm --filter @workspace/home-hub-web run test:kiosk-printer
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { printerPopups, popupMemoryAfter, popupShowing, isQuietHour, POPUP_SHOW_MS } = await import("../src/lib/kioskPopups.ts");
const { readPrinterAnswer } = await import("../src/components/kiosk/useKioskPrinter.ts");
const { readPrinterCard, printerCardText, minutesLeftText } = await import("../src/lib/printerCard.ts");
const { printerStatusText } = await import("../src/lib/printerStatusText.ts");
const ID = "AbCdEf_hIjKl-nOp";

// ── the pop-up ───────────────────────────────────────────────────────────────
assert.deepEqual(printerPopups(null), []);
assert.deepEqual(printerPopups({ id: ID }), [{ key: `printer:${ID}`, kind: "printer", tone: "primary", title: "The 3D print is done" }], "a chime and fixed words: no name, nothing spoken");
{
  const t0 = Date.now();
  const items = printerPopups({ id: ID });
  let memory = popupMemoryAfter({}, items, t0);
  assert.equal(popupShowing(memory[`printer:${ID}`], t0 + POPUP_SHOW_MS + 1), false, "goes away by itself");
  memory = { [`printer:${ID}`]: { ...memory[`printer:${ID}`], closed: true, said: true } };
  memory = popupMemoryAfter(memory, items, t0 + 60_000) ?? memory;
  assert.equal(popupShowing(memory[`printer:${ID}`], t0 + 60_000), false, "closed stays closed");
}
assert.equal(isQuietHour(new Date(2026, 0, 1, 23)), true);

assert.deepEqual(readPrinterAnswer({ finished: { id: ID, name: "dropped" } }), { id: ID });
assert.equal(readPrinterAnswer({ finished: null }), null);
for (const odd of [null, {}, [], { finished: {} }, { finished: { id: "../../x" } }, { finished: { id: 5 } }]) assert.equal(readPrinterAnswer(odd), undefined);

const read = file => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const kiosk = read("pages/Kiosk.tsx");
assert.match(kiosk, /useKioskPrinter\(!!readySummary && !inNightClockHours\(now\.getHours\(\)\)\)/, "never asked in the night clock's hours");
assert.match(kiosk, /\.\.\.printerPopups\(finishedPrint\)/);
assert.equal(kiosk.match(/finishedPrint/g).length, 3, "the pop-up and nothing else");
assert.ok(!/useKioskPrinter|\/printer/.test(read("pages/WorkoutScreen.tsx")), "not on the gym screen");
assert.match(read("components/kiosk/KioskPopups.tsx"), /item\.kind === "printer" \|\| \(item\.kind === "doorbell"/, "a tap does nothing but the X closes it");

// ── Home's card ──────────────────────────────────────────────────────────────
const card = { state: "printing", name: "boat", percent: 40, minutesLeft: 95, layer: 3, layers: 90, problem: null, stale: false };
assert.deepEqual(readPrinterCard({ card: { ...card, serial: "dropped" } }), card);
for (const none of [null, {}, { card: null }, { card: { state: "idle" } }]) assert.equal(readPrinterCard(none), null);
assert.equal(readPrinterCard({ card: { ...card, percent: 140 } }).percent, null);
assert.match(printerCardText({ ...card, state: "help", problem: "filament" }), /Out of filament/);
assert.match(printerCardText({ ...card, state: "help" }), /needs a look/);
assert.equal(minutesLeftText(null), null);
assert.equal(minutesLeftText(0), "Almost done");
assert.equal(minutesLeftText(59), "About 59 min left");
assert.equal(minutesLeftText(120), "About 2 h left");
assert.equal(minutesLeftText(125), "About 2 h 5 min left");

// ── Settings ─────────────────────────────────────────────────────────────────
for (const status of ["connected", "looking", "code_refused", "unreachable", "several", "no_status", "certificate", "tablet_missing", "tablet_offline", "tablet_old_app", "tablet_checking"]) {
  assert.ok(printerStatusText(status, "ready").title, status);
}
assert.match(printerStatusText("no_status", "ready").detail, /won't try to get around it/);
assert.equal(printerStatusText(undefined, "ready").title, "Not connected.");
assert.equal(printerStatusText(undefined, "missing").relay, true, "what's missing shows before a code is typed");
const section = read("components/settings/PrinterSection.tsx");
assert.ok(!/localStorage|sessionStorage|console\./.test(section), "the code isn't kept in the browser");
console.log("kiosk printer: ok");

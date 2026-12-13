import assert from "node:assert/strict";
import { TIMER_ALARM_DEFAULTS, parseTimerAlarmSettings } from "../src/lib/kioskTimerAlarm";

const ok = { sound: "chime", volume: "quiet", ringSeconds: 60, sayDone: false };
assert.deepEqual(parseTimerAlarmSettings(ok), ok);
// Defaults are today's alarm and parse as themselves.
assert.deepEqual(TIMER_ALARM_DEFAULTS, { sound: "beep", volume: "loud", ringSeconds: 300, sayDone: true });
assert.deepEqual(parseTimerAlarmSettings({ ...TIMER_ALARM_DEFAULTS }), TIMER_ALARM_DEFAULTS);
// Extra fields are dropped, not stored.
assert.deepEqual(parseTimerAlarmSettings({ ...ok, url: "https://example.com/a.mp3" } as never), ok);
// Anything off the lists is refused.
assert.equal(parseTimerAlarmSettings({ ...ok, sound: "https://example.com/a.mp3" }), null);
assert.equal(parseTimerAlarmSettings({ ...ok, sound: "toString" }), null);
assert.equal(parseTimerAlarmSettings({ ...ok, volume: "max" }), null);
assert.equal(parseTimerAlarmSettings({ ...ok, ringSeconds: 3600 }), null);
assert.equal(parseTimerAlarmSettings({ ...ok, ringSeconds: "60" }), null);
assert.equal(parseTimerAlarmSettings({ ...ok, sayDone: "yes" }), null);
assert.equal(parseTimerAlarmSettings({ sound: "beep" }), null);
assert.equal(parseTimerAlarmSettings(null), null);

console.log("kiosk timer alarm tests passed");

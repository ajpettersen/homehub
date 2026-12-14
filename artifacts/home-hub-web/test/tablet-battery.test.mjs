// The wall tablet's battery report from the page (src/lib/tabletBattery.ts).
import assert from "node:assert/strict";
const { alertUpFrom, appChannelOffer, createAppBridge, readBridge, shouldReport, warnFrom, MIN_GAP_MS, STEADY_EVERY_MS } = await import("../src/lib/tabletBattery.ts");

// What the app's bridge hands over.
assert.deepEqual(readBridge('{"temperatureF":97.34,"percent":100,"charging":"charging"}'), { temperatureF: 97.3, percent: 100, charging: "charging" });
assert.deepEqual(readBridge('{"temperatureF":97,"percent":200,"charging":"rocket"}'), { temperatureF: 97, percent: null, charging: null }, "bad extras are dropped");
for (const bad of [undefined, "", "nope", "null", '{"temperatureF":"97"}', '{"temperatureF":300}', "x".repeat(600)]) assert.equal(readBridge(bad), null, String(bad));

const at = (minutes) => minutes * 60_000;
const r = (temperatureF, charging = "charging") => ({ temperatureF, percent: 100, charging });
const last = { at: 0, reading: r(97) };
assert.equal(shouldReport(null, r(97), 0, 113), true, "the first reading goes");
assert.equal(shouldReport(last, r(120), MIN_GAP_MS - 1, 113), false, "never twice a minute");
assert.equal(shouldReport(last, r(97.9), at(5), 113), false, "a small change waits");
assert.equal(shouldReport(last, r(98), at(1), 113), true, "1 °F goes");
assert.equal(shouldReport(last, r(96), at(1), 113), true, "down too");
assert.equal(shouldReport(last, r(97, "on_battery"), at(1), 113), true, "unplugged goes");
assert.equal(shouldReport(last, r(97), STEADY_EVERY_MS - 1, 113), false);
assert.equal(shouldReport(last, r(97), STEADY_EVERY_MS, 113), true, "every 10 minutes regardless");
// Near or over the warning: every minute, so the alert starts and ends on time.
const hot = { at: 0, reading: r(113) };
assert.equal(shouldReport(hot, r(113), at(1), 113), true);
assert.equal(shouldReport({ at: 0, reading: r(111) }, r(111), at(1), 113), true, "at the clear point");
assert.equal(shouldReport({ at: 0, reading: r(110.5) }, r(110.5), at(1), 113), false);
assert.equal(shouldReport({ at: 0, reading: r(106) }, r(106), at(1), 108), true, "a parent's lower warning");

// The checks run every minute: one that lands a few ms early still sends (the kiosk tester saw 59,9xx ms gaps).
assert.equal(shouldReport(hot, r(113), 59_950, 113), true);
// While the parents' alert is up, every minute even when steady and cool, so it clears on time.
const cooling = { at: 0, reading: r(105) };
assert.equal(shouldReport(cooling, r(105), at(1), 113), false);
assert.equal(shouldReport(cooling, r(105), at(1), 113, true), true);
assert.equal(alertUpFrom({ warnF: 113, clearBelowF: 111, alertUp: true }), true);
assert.equal(alertUpFrom({ warnF: 113, alertUp: "yes" }), false);
assert.equal(alertUpFrom(null), false);

assert.equal(warnFrom({ warnF: 110, clearBelowF: 108 }), 110);
for (const bad of [null, {}, { warnF: "110" }, { warnF: 99 }, { warnF: 130 }, { warnF: 110.5 }]) assert.equal(warnFrom(bad), null);

// Only the app's own offer opens the channel.
const self = {};
const port = { name: "port" };
assert.equal(appChannelOffer({ data: "homehub-wall", ports: [port], source: null }, self), port, "from the app");
assert.equal(appChannelOffer({ data: "homehub-wall", ports: [port], source: self }, self), port);
assert.equal(appChannelOffer({ data: "homehub-wall", ports: [port], source: { iframe: true } }, self), null, "an iframe can't pose as the app");
assert.equal(appChannelOffer({ data: "something", ports: [port], source: null }, self), null);
assert.equal(appChannelOffer({ data: "homehub-wall", ports: [], source: null }, self), null);
assert.equal(appChannelOffer({ data: "homehub-wall", ports: [port, port], source: null }, self), null);

// The listener that keeps the app's channel (lib/wallAppBridge.ts starts it from main.tsx, before the
// lazily loaded wall screen exists: listening from there missed the app's one offer, 2026-12-13).
function fakeWindow() {
  const handlers = [];
  const timers = [];
  return {
    addEventListener: (type, handler) => handlers.push(handler),
    setTimeout: (handler, ms) => timers.push({ handler, ms }),
    post: event => handlers.forEach(handler => handler(event)),
    runTimers: () => timers.forEach(timer => timer.handler()),
    timers,
  };
}
function fakePort() {
  return { closed: false, onmessage: null, close() { this.closed = true; } };
}
{
  const win = fakeWindow();
  const problems = [];
  const bridge = createAppBridge(win, win, problem => problems.push(problem), 45_000);
  const heard = [];
  bridge.onMessage(data => heard.push(data));
  assert.equal(bridge.port(), null);
  const first = fakePort();
  win.post({ data: "homehub-wall", ports: [first], source: null });
  assert.equal(bridge.port(), first, "the app's offer is kept for later");
  first.onmessage({ data: "battery:{}" });
  first.onmessage({ data: 42 });
  assert.deepEqual(heard, ["battery:{}"], "string messages reach listeners added before the channel");
  // The app offers again (app 9, a few times after load): the newest wins and the old one is closed.
  const second = fakePort();
  win.post({ data: "homehub-wall", ports: [second], source: win });
  assert.equal(bridge.port(), second);
  assert.equal(first.closed, true);
  second.onmessage({ data: "battery:{\"temperatureF\":97}" });
  assert.equal(heard.length, 2);
  // An iframe posing as the app: refused, said once, the good channel kept.
  win.post({ data: "homehub-wall", ports: [fakePort()], source: { iframe: true } });
  win.post({ data: "homehub-wall", ports: [fakePort()], source: { iframe: true } });
  assert.equal(bridge.port(), second);
  assert.deepEqual(problems, ["refused"]);
  // It arrived, so the 45 s check says nothing more.
  assert.equal(win.timers[0].ms, 45_000);
  win.runTimers();
  assert.deepEqual(problems, ["refused"]);
}
{
  const win = fakeWindow();
  const problems = [];
  createAppBridge(win, win, problem => problems.push(problem), 45_000);
  win.post({ data: "unrelated", ports: [], source: null });
  win.runTimers();
  assert.deepEqual(problems, ["missing"], "nothing within 45 s of load is reported once, with no values");
}

console.log("tablet battery tests passed");

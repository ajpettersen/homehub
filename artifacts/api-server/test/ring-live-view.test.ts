import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { RingError, fetchRingCameraRefs, fetchRingLiveTicket, fetchRingStill, rememberRingSession, ringHosts, ringSignIn, type RingTokenStore } from "../src/lib/ringClient";
import { RingViewError, answerIsVideoOnly, checkViewOffer, fixViewAnswer, openRingViewCount, startRingView, stopAllRingViews, stopRingView } from "../src/lib/ringLiveView";
import { kioskCameraList } from "../src/lib/ringCameraNames";
import { VIEWS_PER_MINUTE, allowView, resetViewLimits } from "../src/lib/ringViewLimits";
// @ts-expect-error a plain .mjs helper shared with scripts/fake-ring.mjs
import { FAKE_RING_ANSWER, FAKE_RING_CODE, FAKE_RING_LOGIN, startFakeRing } from "./fakeRing.mjs";

const src = path.resolve("src");
const read = (file: string) => readFileSync(path.join(src, file), "utf8");
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const viewProblem = (problem: string) => (error: unknown) => error instanceof RingViewError && error.problem === problem;

// ── the wall screen's routes are as narrow as the comment says ────────────────
const kiosk = read("routes/kioskRing.ts");
const kioskRoutes = [...kiosk.matchAll(/^router\.(\w+)\("([^"]+)", (\w+)/gm)].map(match => `${match[1]} ${match[2]} ${match[3]}`);
assert.deepEqual(kioskRoutes, [
  "get /kiosk/ring/cameras requireKioskPairing",
  // The doorbell pop-up: reads the parents' watch memory only (test/kiosk-doorbell.test.ts).
  "get /kiosk/ring/doorbell requireKioskPairing",
  "post /kiosk/ring/view requireKioskPairing",
  "delete /kiosk/ring/view/:id requireKioskPairing",
  "post /kiosk/ring/still requireKioskPairing",
], "the wall screen can list the cameras it is allowed, hear of a doorbell ring, open a view, close it, and get a still: nothing else");
// The list: allowed cameras only, a key and a name each, never Ring's id or anything about the others.
assert.ok(/res\.json\(\{ cameras: kioskCameraList\(await wallScreenCameras\(getKioskScope\(res\)\.householdId\)\) \}\)/.test(kiosk), "the list is the allowed cameras of the screen's own household, from HomeHub's table");
const listRoute = kiosk.slice(kiosk.indexOf('router.get("/kiosk/ring/cameras"'), kiosk.indexOf('router.post("/kiosk/ring/view"'));
assert.ok(!/fetchRing|startRingView|ringTokenStore|listRingCameras/.test(listRoute), "listing never calls Ring");
const listed = kioskCameraList([
  { key: "k-off", name: "Garage", kind: "camera", spokenName: null, onWallScreen: false, ringDeviceId: "9001" },
  { key: "k-court", name: "Stickup Cam 2", kind: "camera", spokenName: "Sport Court", onWallScreen: true, ringDeviceId: "9002" },
  { key: "k-door", name: "Front Door", kind: "doorbell", spokenName: null, onWallScreen: true, ringDeviceId: "9003" },
] as Parameters<typeof kioskCameraList>[0]);
assert.deepEqual(listed, [{ key: "k-door", name: "Front Door" }, { key: "k-court", name: "Sport Court" }], "allowed only, the family's name first, by name");
assert.ok(!/900\d|Garage|Stickup|doorbell|k-off/.test(JSON.stringify(listed)), "no Ring ids, kinds, Ring's own name once renamed, or cameras that aren't allowed");
assert.deepEqual(kioskCameraList([]), []);
assert.equal((kiosk.match(/await allowedCamera\(scope\.householdId, req\.body\?\.camera\)/g) ?? []).length, 2, "both ways of looking check the camera is allowed on the wall screen");
assert.ok(/findRingCamera\(householdId, key, true\)/.test(kiosk), "allowed means switched on for the wall screen");
assert.equal((kiosk.match(/allowView\("wall"/g) ?? []).length, 2, "both are limited");
assert.equal((kiosk.match(/noteLook\(scope\.householdId, camera\)/g) ?? []).length, 2, "every look goes in the parents' Activity feed");
const answers = [...kiosk.matchAll(/\.json\((\{.*\})\);/g)].map(match => match[1]);
assert.ok(answers.length >= 5);
for (const answer of answers) {
  assert.ok(!/ringDeviceId|ticket|token|camera\b/i.test(answer), "Ring's id, ticket and tokens are never put in an answer");
}
assert.equal((kiosk.match(/ringDeviceId/g) ?? []).length, 2, "Ring's id is used only to start the view and fetch the still");
for (const [, logged] of kiosk.matchAll(/req\.log\.\w+\((\{[^}]*\})/g)) assert.ok(logged === "{ reason: reason(err) }" || logged === "{ why }", logged);
// The close reason the screen sends is one of a few fixed words, never its own text.
assert.ok(/const why = VIEW_CLOSE_REASONS\.find\(word => word === req\.query\.why\) \?\? "unknown";/.test(kiosk));
// The only kiosk or voice files that know about cameras, and how much they know.
for (const dir of ["routes", "lib"]) {
  for (const file of readdirSync(path.join(src, dir))) {
    if (!/^(kiosk|voice)/i.test(file) && file !== "ai.ts" && file !== "aiLiveContext.ts") continue;
    const text = read(`${dir}/${file}`);
    if (file === "kioskRing.ts") continue;
    if (file === "kioskDoorbell.ts") {
      // The door pop-ups: the memory of recent rings and motion and the allowed list's names, never Ring itself.
      assert.deepEqual([...text.matchAll(/from "\.\/([\w]+)"/g)].map(match => match[1]), ["ringCameraNames", "parentAlertsRing", "ringDoorEvents"]);
      assert.ok(/import \{ deviceKey, type Ring \} from "\.\/parentAlertsRing"/.test(text));
      assert.ok(/import \{ MOTION_BURST_MS, type DoorEvent \} from "\.\/ringDoorEvents"/.test(text));
      assert.ok(!/ring(Client|Status|Connection|LiveView|ViewLimits|Push\w*)\b|recentRings\(/.test(text));
      continue;
    }
    if (file === "kioskDoorWait.ts") {
      // The wall screen's wait for a ring or motion: memory only, never Ring or the push listener.
      assert.deepEqual([...text.matchAll(/from "\.\/([\w]+)"/g)].map(match => match[1]), ["kioskDoorbell", "ringDoorEvents"]);
      assert.ok(!/ring(Client|Status|Connection|LiveView|ViewLimits|Push\w*)\b|recentRings\(|fetch\(/.test(text));
      continue;
    }
    if (file === "kioskDoorCameras.ts") {
      // Which cameras the door pop-ups may show: HomeHub's own table of allowed cameras and motion switches, never Ring.
      assert.deepEqual([...text.matchAll(/from "\.\/([\w]+)"/g)].map(match => match[1]), ["kioskDoorWait", "ringCameras"]);
      assert.ok(/import type \{ DoorAllowed \} from "\.\/kioskDoorWait"/.test(text));
      assert.ok(/import \{ motionPopupState, wallScreenCameras \} from "\.\/ringCameras"/.test(text));
      assert.ok(!/ring(Client|Status|Connection|LiveView|ViewLimits|Push\w*)\b|recentRings\(|fetch\(/.test(text));
      continue;
    }
    if (file === "kioskVoice.ts") {
      assert.ok(!/ring(Client|Status|Connection|LiveView)\b/.test(text), "voice only reads which cameras are allowed");
      assert.deepEqual([...text.matchAll(/from "\.\.\/lib\/(ring\w+)"/g)].map(match => match[1]), ["ringCameras"]);
      assert.ok(/import \{ cameraLabel, wallScreenCameras \} from "\.\.\/lib\/ringCameras"/.test(text));
      continue;
    }
    assert.ok(!/\bring(Client|Status|Connection|Router|LiveView|Cameras|ViewLimits)\b|\/ring\//.test(text), `${dir}/${file} must not reach Ring`);
  }
}
assert.ok(!/camera/i.test(read("lib/voiceAi.ts").match(/VOICE_AI_TOOLS[\s\S]*?\n\];/)?.[0] ?? "x camera"), "the AI step has no camera tool");
const live = read("lib/ringLiveView.ts");
assert.ok(/audio_enabled: false, video_enabled: true/.test(live) && !/audio_enabled: true/.test(live), "video only");
assert.ok(/addEventListener\("error"/.test(live), "a socket error is always handled");
assert.ok(!/writeFile|createWriteStream|insert\(|\.log\b/.test(live), "nothing is saved or logged");

// ── the offer: receive-only video, nothing else ───────────────────────────────
const offer = (direction = "recvonly", extra = "") => [
  "v=0", "o=- 1 2 IN IP4 127.0.0.1", "s=-", "t=0 0", "a=group:BUNDLE 0",
  "m=video 9 UDP/TLS/RTP/SAVPF 96", "c=IN IP4 0.0.0.0", "a=mid:0", `a=${direction}`, "a=rtpmap:96 H264/90000",
  "a=candidate:1 1 udp 2113937151 192.0.2.7 51000 typ host", "a=candidate:2 1 udp 1677729535 198.51.100.7 51001 typ srflx raddr 0.0.0.0 rport 0",
  extra, "",
].filter((line, index, all) => line || index === all.length - 1).join("\r\n");
assert.equal(checkViewOffer(offer()), offer());
const bad = (value: unknown, why: string) => assert.throws(() => checkViewOffer(value), viewProblem("bad_offer"), why);
bad(undefined, "missing");
bad("hello", "not SDP");
bad(offer("sendrecv"), "could send video back");
bad(offer("sendonly"), "sends");
bad(offer("recvonly", "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=recvonly"), "asks for sound");
bad(offer("recvonly", "m=application 9 UDP/DTLS/SCTP webrtc-datachannel"), "a data channel");
bad(offer().replace("m=video", "m=audio"), "sound only");
bad(offer() + "x".repeat(30_000), "too big");
bad(offer().replace("s=-", "s=\u0001"), "control characters");
// However a parser might read line ends, nothing hides a second section or another direction.
bad(offer() + "\rm=audio 9 UDP/TLS/RTP/SAVPF 111\ra=recvonly", "sound behind a bare carriage return");
bad(offer() + "\rm=audio 9 UDP/TLS/RTP/SAVPF 111", "sound with no direction");
bad(offer() + "\rm=application 9 UDP/DTLS/SCTP webrtc-datachannel", "a data channel behind a bare carriage return");
bad(offer().replace("a=recvonly", "a=sendrecv "), "trailing space");
bad(offer().replace("a=recvonly", "a=recvonly\r\na=sendrecv "), "two directions");
bad(offer().replace("a=recvonly\r\n", "") , "no direction means both ways");
bad(offer().replace("a=recvonly\r\n", "").replace("s=-", "s=-\r\na=recvonly"), "receive-only must be in the video section");
assert.equal(answerIsVideoOnly(FAKE_RING_ANSWER), true);
assert.equal(answerIsVideoOnly(FAKE_RING_ANSWER + "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"), false);
assert.equal(answerIsVideoOnly(FAKE_RING_ANSWER + "\rm=audio 9 x"), false);
assert.equal(fixViewAnswer("m=video\r\na=sendrecv\r\na=x\r\n"), "m=video\r\na=sendonly\r\na=x\r\n");
assert.equal(fixViewAnswer("a=sendrecv\n"), "a=sendonly\n");

// ── limits ───────────────────────────────────────────────────────────────────
resetViewLimits();
const t0 = 1_800_000_000_000;
for (let i = 0; i < VIEWS_PER_MINUTE; i += 1) assert.equal(allowView("wall", 1, 40, "view", t0 + i), "ok");
assert.equal(allowView("wall", 1, 40, "view", t0 + 10), "minute");
assert.equal(allowView("wall", 2, 40, "view", t0 + 10), "ok", "per household");
assert.equal(allowView("app", 1, 40, "view", t0 + 10), "ok", "the app has its own count");
for (let i = VIEWS_PER_MINUTE; i < 8; i += 1) assert.equal(allowView("wall", 1, 8, "view", t0 + i * 61_000), "ok");
assert.equal(allowView("wall", 1, 8, "view", t0 + 9 * 61_000), "day", "the day's limit is the household's setting");
assert.equal(allowView("wall", 1, 9, "view", t0 + 9 * 61_000), "ok", "a parent raised it");
assert.equal(allowView("wall", 1, 8, "view", t0 + 25 * 60 * 60_000), "ok", "a new day");
resetViewLimits();

// ── a pretend Ring ────────────────────────────────────────────────────────────
let mode = "ok";
const ring = await startFakeRing({ mode: () => mode });
process.env.NODE_ENV = "test";
process.env.RING_OAUTH_URL = ring.url;
process.env.RING_API_URL = ring.url;
process.env.RING_APP_API_URL = ring.url;
process.env.RING_SNAPS_URL = ring.url;
process.env.RING_SIGNAL_URL = ring.signalUrl;
assert.deepEqual(ringHosts({ NODE_ENV: "production", RING_APP_API_URL: "http://evil.example", RING_SIGNAL_URL: "ws://evil.example", RING_SNAPS_URL: "http://evil.example" }), {
  oauth: "https://oauth.ring.com", api: "https://api.ring.com", appApi: "https://prd-api-us.prd.rings.solutions",
  signal: "wss://api.prod.signalling.ring.devices.a2z.com", snaps: "https://app-snaps.ring.com",
}, "production always talks to the real Ring");

try {
  const HOUSEHOLD = 31;
  const hardwareId = "11111111-2222-4333-8444-555555555555";
  const signedIn = await ringSignIn({ ...FAKE_RING_LOGIN, code: FAKE_RING_CODE, hardwareId });
  assert.ok(signedIn.kind === "tokens");
  let refreshToken = signedIn.tokens.refreshToken;
  const store: RingTokenStore = {
    async load() { return { refreshToken, hardwareId, needsReconnect: false, version: 1 }; },
    async saveRefreshToken(_householdId, next) { refreshToken = next; },
    async markNeedsReconnect() { /* not in this test */ },
  };
  rememberRingSession(HOUSEHOLD, signedIn.tokens, hardwareId);

  // Cameras, with Ring's ids (server-side only): doorbells and cameras, never chimes or the intercom.
  assert.deepEqual(await fetchRingCameraRefs(HOUSEHOLD, store), [
    { id: "1001", name: "Front Door", kind: "doorbell" },
    { id: "2001", name: "Driveway", kind: "camera" },
    { id: "2002", name: "Backyard Floodlight", kind: "camera" },
  ]);

  // The ticket, and a retry with a fresh token when Ring says the old one expired.
  assert.match(await fetchRingLiveTicket(HOUSEHOLD, store), /^fake-ticket-/);
  ring.expireAccessToken();
  assert.match(await fetchRingLiveTicket(HOUSEHOLD, store), /^fake-ticket-/);

  // ── a live view ─────────────────────────────────────────────────────────────
  const before = ring.state.views.length;
  const view = await startRingView({ householdId: HOUSEHOLD, source: "wall", cameraId: "2001", offer: offer(), store, maxMs: 600 });
  const seen = ring.state.views[before];
  assert.equal(seen.camera, 2001, "the one camera asked for");
  assert.equal(seen.audio, false, "sound is never asked for");
  assert.equal(seen.userAgent, "android:com.ringapp");
  assert.equal(seen.offer, offer());
  assert.match(view.viewId, /^[A-Za-z0-9_-]{20,}$/);
  assert.ok(/^a=sendonly\r?$/m.test(view.answer) && !/a=sendrecv/.test(view.answer), "the answer is fixed up for a browser");
  assert.deepEqual(view.candidates, [{ candidate: "candidate:1 1 udp 2113937151 192.0.2.10 50000 typ host", sdpMLineIndex: 0 }]);
  assert.ok(!JSON.stringify(view).includes("ticket") && !JSON.stringify(view).includes("2001") && !JSON.stringify(view).includes("fake-access"), "no ticket, Ring id or token in what the browser gets");
  await wait(80);
  assert.deepEqual(seen.ice, ["candidate:1 1 udp 2113937151 192.0.2.7 51000 typ host", "candidate:2 1 udp 1677729535 198.51.100.7 51001 typ srflx raddr 0.0.0.0 rport 0"], "the browser's candidates are passed to Ring");
  assert.ok(seen.methods.includes("activate_session") && seen.methods.includes("camera_options"));
  assert.equal(openRingViewCount(), 1);
  // It ends by itself.
  await wait(700);
  assert.equal(openRingViewCount(), 0);
  assert.equal(seen.open, false, "the socket to Ring is closed");
  assert.equal(seen.methods.at(-1), "close");
  assert.ok(!seen.methods.some((method: string) => !["live_view", "ice", "activate_session", "camera_options", "ping", "close"].includes(method)), "nothing else is ever sent to Ring");

  // One at a time per screen: a new view replaces the old; the app's is separate.
  const first = await startRingView({ householdId: HOUSEHOLD, source: "wall", cameraId: "2001", offer: offer(), store });
  const firstSeen = ring.state.views.at(-1);
  const second = await startRingView({ householdId: HOUSEHOLD, source: "wall", cameraId: "1001", offer: offer(), store });
  await wait(60);
  assert.equal(firstSeen.open, false);
  assert.equal(openRingViewCount(), 1);
  await startRingView({ householdId: HOUSEHOLD, source: "app", cameraId: "1001", offer: offer(), store });
  assert.equal(openRingViewCount(), 2);
  // Closing: only the view that is open, only by its id.
  assert.equal(stopRingView(HOUSEHOLD, "wall", first.viewId), false, "an old view's id closes nothing");
  assert.equal(stopRingView(HOUSEHOLD + 1, "wall", second.viewId), false, "nor another household's");
  assert.equal(stopRingView(HOUSEHOLD, "wall", second.viewId), true);
  assert.equal(openRingViewCount(), 1);
  stopAllRingViews(HOUSEHOLD);
  assert.equal(openRingViewCount(), 0);

  // Two at the same moment: one view is left, and it can be closed.
  const racing = await Promise.allSettled([
    startRingView({ householdId: HOUSEHOLD, source: "wall", cameraId: "2001", offer: offer(), store }),
    startRingView({ householdId: HOUSEHOLD, source: "wall", cameraId: "1001", offer: offer(), store }),
  ]);
  await wait(60);
  assert.equal(openRingViewCount(), 1);
  assert.equal(ring.state.views.filter((each: { open: boolean }) => each.open).length, 1, "no socket is left that nothing can close");
  assert.ok(racing.some(result => result.status === "fulfilled"));
  stopAllRingViews(HOUSEHOLD);
  await wait(60);
  assert.equal(ring.state.views.filter((each: { open: boolean }) => each.open).length, 0);

  // Whoever asked went away before the answer: the view is ended, and the request still settles.
  mode = "camera_asleep";
  const gone = new AbortController();
  const abandoned = startRingView({ householdId: HOUSEHOLD, source: "wall", cameraId: "2001", offer: offer(), store, signal: gone.signal });
  await wait(150);
  gone.abort();
  await assert.rejects(abandoned, viewProblem("unavailable"));
  await wait(50);
  assert.equal(openRingViewCount(), 0);
  assert.equal(ring.state.views.at(-1).open, false);
  mode = "ok";
  // Closed in the moment between Ring's answer and the reply: still settles.
  const closing = startRingView({ householdId: HOUSEHOLD, source: "app", cameraId: "2001", offer: offer().replace(/a=candidate[^\r]*\r\n/g, ""), store });
  const settled = await Promise.race([closing.then(() => "ok", () => "rejected"), (async () => { for (let i = 0; i < 40; i += 1) { await wait(10); stopRingView(HOUSEHOLD, "app"); } return "hung"; })()]);
  assert.notEqual(settled, "hung");
  stopAllRingViews(HOUSEHOLD);

  // A bad offer never reaches Ring.
  const tickets = ring.state.tickets.size;
  const views = ring.state.views.length;
  await assert.rejects(startRingView({ householdId: HOUSEHOLD, source: "wall", cameraId: "2001", offer: offer("sendrecv"), store }), viewProblem("bad_offer"));
  await assert.rejects(startRingView({ householdId: HOUSEHOLD, source: "wall", cameraId: "2001; drop", offer: offer(), store }), viewProblem("bad_offer"));
  assert.equal(ring.state.tickets.size, tickets);
  assert.equal(ring.state.views.length, views);

  // A camera that doesn't wake, one Ring refuses, and Ring being away.
  mode = "camera_asleep";
  await assert.rejects(startRingView({ householdId: HOUSEHOLD, source: "wall", cameraId: "2001", offer: offer(), store, answerTimeoutMs: 200 }), viewProblem("no_answer"));
  assert.equal(openRingViewCount(), 0);
  await wait(50);
  assert.equal(ring.state.views.at(-1).open, false, "and the socket is closed");
  mode = "camera_refuses";
  await assert.rejects(startRingView({ householdId: HOUSEHOLD, source: "wall", cameraId: "2001", offer: offer(), store }), viewProblem("camera_refused"));
  mode = "down";
  await assert.rejects(startRingView({ householdId: HOUSEHOLD, source: "wall", cameraId: "2001", offer: offer(), store }), viewProblem("unavailable"));
  mode = "rate";
  await assert.rejects(startRingView({ householdId: HOUSEHOLD, source: "wall", cameraId: "2001", offer: offer(), store }), viewProblem("rate_limited"));
  mode = "ok";
  assert.equal(openRingViewCount(), 0);

  // ── the still picture ───────────────────────────────────────────────────────
  const picture = await fetchRingStill(HOUSEHOLD, store, "2001");
  assert.ok(picture[0] === 0xff && picture[1] === 0xd8, "a JPEG");
  assert.equal(ring.state.stills.at(-1), "2001");
  await assert.rejects(fetchRingStill(HOUSEHOLD, store, "../2001"), (error: unknown) => error instanceof RingError);
  mode = "no_still";
  await assert.rejects(fetchRingStill(HOUSEHOLD, store, "2001"), (error: unknown) => error instanceof RingError && error.problem === "unavailable");
  mode = "ok";
} finally {
  stopAllRingViews(31);
  await ring.close();
}

console.log("ring-live-view tests passed");

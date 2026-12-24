// A fake Roborock for tests and local work: the sign-in API (email code),
// the home-data API (Hawk-signed) and an MQTT broker with one vacuum that
// speaks the "1.0" protocol. Its own small codec (node:crypto, node:zlib),
// written separately from src/lib/roborockProtocol.ts so a mistake there
// can't hide here. Never a real account.
//
// Modes (set `fake.mode`, or FAKE_ROBOROCK_MODE_FILE for the script):
//   "ok"                      normal
//   "robot_check"             sign-in answers with a captcha web page (from the first call, getUrlByEmail)
//   "code_robot_check"        asking for a code answers with a captcha web page
//   "login_robot_check"       signing in with the code answers with a captcha web page
//   "too_many_codes"          asking for a code answers 9002
//   "too_many_codes_today"    asking for a code answers 3011 (no more code emails today)
//   "login_too_many_codes"    signing in with the code answers 9002
//   "url_too_many_requests"   getUrlByEmail answers HTTP 429
//   "too_many_requests"       asking for a code answers HTTP 429
//   "login_too_many_requests" signing in with the code answers HTTP 429
//   "revoked"                 the login is refused (getHomeDetail 2010, home 401, broker 135)
//   "mqtt_unauthorized"       the broker says 135 but the sign-in API still takes the login (Roborock's rate limit)
//   "silent"                  the vacuum never answers
//   "refuses"                 the vacuum answers every action with an error

import { createCipheriv, createDecipheriv, createHash, createHmac } from "node:crypto";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { crc32 } from "node:zlib";

export const FAKE_EMAIL = "family@example.com";
export const FAKE_CODE = "123456";
export const FAKE_TOKEN = "fake-roborock-token";
export const FAKE_HOME_ID = 424242;
export const FAKE_RRIOT = { u: "fakeuser", s: "fakesession", h: "fakehawkkey", k: "fakemqttkey" };
export const FAKE_DEVICE = { duid: "fakeDuid0001", name: "Rosie", localKey: "fakeLocalKey0001", sn: "FAKESERIAL0001" };
export const FAKE_ROOMS = [{ id: 11, name: "Kitchen" }, { id: 12, name: "Hallway" }, { id: 13, name: "Living Room" }];
/** Room segment ids on the vacuum, mapped to the home's room ids. */
export const FAKE_SEGMENTS = [[16, "11", 14], [17, "12", 14], [18, "13", 14]];

const SALT = Buffer.from("TXdfu$jyZ#TZHsg4");
const md5hex = text => createHash("md5").update(text).digest("hex");

function encodeTs(ts) {
  const hex = (ts >>> 0).toString(16).padStart(8, "0");
  return [5, 6, 3, 7, 1, 2, 0, 4].map(i => hex[i]).join("");
}
function key(ts, localKey) {
  return createHash("md5").update(encodeTs(ts) + localKey).update(SALT).digest();
}
export function fakeDecode(frame, localKey) {
  if (frame.toString("latin1", 0, 3) !== "1.0") return null;
  const length = frame.readUInt16BE(17);
  const body = frame.subarray(0, 19 + length);
  if ((crc32(body) >>> 0) !== frame.readUInt32BE(19 + length)) return null;
  const ts = frame.readUInt32BE(11);
  const decipher = createDecipheriv("aes-128-ecb", key(ts, localKey), null);
  const payload = Buffer.concat([decipher.update(frame.subarray(19, 19 + length)), decipher.final()]);
  return { protocol: frame.readUInt16BE(15), ts, payload };
}
export function fakeEncode(protocol, payload, localKey, ts = Math.floor(Date.now() / 1000)) {
  const cipher = createCipheriv("aes-128-ecb", key(ts, localKey), null);
  const encrypted = Buffer.concat([cipher.update(payload), cipher.final()]);
  const head = Buffer.alloc(19);
  head.write("1.0", 0, "latin1");
  head.writeUInt32BE(123456, 3);
  head.writeUInt32BE(54321, 7);
  head.writeUInt32BE(ts, 11);
  head.writeUInt16BE(protocol, 15);
  head.writeUInt16BE(encrypted.length, 17);
  const body = Buffer.concat([head, encrypted]);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(body) >>> 0, 0);
  return Buffer.concat([body, sum]);
}

// --- MQTT bits --------------------------------------------------------------

function varint(n) {
  const out = [];
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 0x80;
    out.push(byte);
  } while (n > 0);
  return Buffer.from(out);
}
function readVarint(buf, at) {
  let value = 0, mult = 1, size = 0;
  for (;;) {
    if (at + size >= buf.length) return null;
    const byte = buf[at + size];
    value += (byte & 0x7f) * mult;
    size++;
    if ((byte & 0x80) === 0) return { value, size };
    mult *= 128;
    if (size > 4) return null;
  }
}
const str = text => {
  const data = Buffer.from(text, "utf8");
  const len = Buffer.alloc(2);
  len.writeUInt16BE(data.length, 0);
  return Buffer.concat([len, data]);
};
const packet = (first, body) => Buffer.concat([Buffer.from([first]), varint(body.length), body]);

export async function startFakeRoborock({ port = 0, mqttPort = 0, host = "127.0.0.1" } = {}) {
  const state = {
    mode: "ok",
    /** Every HTTP path asked, in order. */
    requests: [],
    /** Every RPC method a vacuum got, with its params. */
    commands: [],
    codesSent: 0,
    signIns: 0,
    mqttConnects: 0,
    /** The vacuum. */
    robot: { state: 8, battery: 100, error: 0, inCleaning: 0 },
    /** Any header or body that carried the code or token, as seen (to check what's sent). */
    seenEmails: [],
  };
  let base = "";
  let mqttUrl = "";
  const username = md5hex(`${FAKE_RRIOT.u}:${FAKE_RRIOT.k}`).slice(2, 10);
  const password = md5hex(`${FAKE_RRIOT.s}:${FAKE_RRIOT.k}`).slice(16);

  const readBody = req => new Promise(resolve => {
    const chunks = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
  const json = (res, status, body) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };

  const http = createServer(async (req, res) => {
    const url = new URL(req.url, base);
    const form = new URLSearchParams(await readBody(req));
    state.requests.push(`${req.method} ${url.pathname}`);
    const robotCheck = () => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html><body>Please complete the captcha to continue</body></html>");
    };
    const slowDown = () => json(res, 429, { msg: "Too Many Requests" });
    if (state.mode === "robot_check" && url.pathname.startsWith("/api/")) return robotCheck();
    if (req.method === "POST" && url.pathname === "/api/v1/getUrlByEmail") {
      if (state.mode === "url_too_many_requests") return slowDown();
      const email = url.searchParams.get("email");
      state.seenEmails.push(email);
      if (email !== FAKE_EMAIL) return json(res, 200, { code: 2003, msg: "email is invalid" });
      return json(res, 200, { code: 200, data: { url: base, countrycode: "1", country: "US" } });
    }
    if (req.method === "POST" && url.pathname === "/api/v4/email/code/send") {
      if (!req.headers.header_clientid) return json(res, 200, { code: 1001, msg: "missing" });
      if (state.mode === "code_robot_check") return robotCheck();
      if (state.mode === "too_many_requests") return slowDown();
      if (state.mode === "too_many_codes") return json(res, 200, { code: 9002, msg: "too many" });
      if (state.mode === "too_many_codes_today") return json(res, 200, { code: 3011, msg: "email send exceed daily limits" });
      if (form.get("email") !== FAKE_EMAIL || form.get("type") !== "login") return json(res, 200, { code: 2008, msg: "no account" });
      state.codesSent++;
      return json(res, 200, { code: 200, data: null });
    }
    if (req.method === "POST" && url.pathname === "/api/v3/key/sign") {
      if (!/^[A-Za-z0-9]{16}$/.test(url.searchParams.get("s") ?? "")) return json(res, 200, { code: 1001 });
      return json(res, 200, { code: 200, data: { k: "fake-mercy-k" } });
    }
    if (req.method === "GET" && url.pathname === "/api/v3/app/agreement/latest") {
      return json(res, 200, { code: 200, data: { majorVersion: 14, minorVersion: 0 } });
    }
    if (req.method === "POST" && url.pathname === "/api/v4/auth/email/login/code") {
      if (req.headers["x-mercy-k"] !== "fake-mercy-k" || !req.headers["x-mercy-ks"]) return json(res, 200, { code: 1001 });
      if (state.mode === "login_robot_check") return robotCheck();
      if (state.mode === "login_too_many_requests") return slowDown();
      if (state.mode === "login_too_many_codes") return json(res, 200, { code: 9002, msg: "request too frequency" });
      if (form.get("code") !== FAKE_CODE) return json(res, 200, { code: 2018, msg: "wrong code" });
      if (form.get("email") !== FAKE_EMAIL || form.get("country") !== "US" || form.get("countryCode") !== "1") return json(res, 200, { code: 2008 });
      state.signIns++;
      return json(res, 200, { code: 200, data: { token: FAKE_TOKEN, rriot: { ...FAKE_RRIOT, r: { r: "US", a: base, m: mqttUrl, l: "" } } } });
    }
    if (req.method === "GET" && url.pathname === "/api/v1/getHomeDetail") {
      if (state.mode === "revoked" || req.headers.authorization !== FAKE_TOKEN) return json(res, 200, { code: 2010, msg: "invalid credentials" });
      return json(res, 200, { code: 200, data: { rrHomeId: FAKE_HOME_ID } });
    }
    if (req.method === "GET" && (url.pathname === `/v3/user/homes/${FAKE_HOME_ID}` || url.pathname === `/user/homes/${FAKE_HOME_ID}`)) {
      if (state.mode === "revoked") return json(res, 401, { success: false });
      const auth = String(req.headers.authorization ?? "");
      const m = auth.match(/^Hawk id="([^"]+)",s="([^"]+)",ts="(\d+)",nonce="([^"]+)",mac="([^"]+)"$/);
      if (!m || m[1] !== FAKE_RRIOT.u || m[2] !== FAKE_RRIOT.s) return json(res, 401, { success: false });
      const prestr = [m[1], m[2], m[4], m[3], md5hex(url.pathname), "", ""].join(":");
      if (createHmac("sha256", FAKE_RRIOT.h).update(prestr).digest("base64") !== m[5]) return json(res, 401, { success: false });
      return json(res, 200, {
        success: true,
        result: {
          id: FAKE_HOME_ID, name: "Fake home",
          products: [{ id: "p1", name: "S8", model: "roborock.vacuum.a51", category: "robot.vacuum.cleaner" }, { id: "p2", name: "New one", model: "roborock.vacuum.b01x" }],
          devices: [
            { duid: FAKE_DEVICE.duid, name: FAKE_DEVICE.name, localKey: FAKE_DEVICE.localKey, productId: "p1", pv: "1.0", online: true, sn: FAKE_DEVICE.sn, fv: "02.01.01" },
            { duid: "fakeDuid0002", name: "Upstairs bot", localKey: "fakeLocalKey0002", productId: "p2", pv: "B01", online: true, sn: "FAKESERIAL0002" },
          ],
          receivedDevices: [],
          rooms: FAKE_ROOMS,
        },
      });
    }
    json(res, 404, { code: 404, msg: "not here" });
  });

  const sockets = new Set();
  const mqtt = createTcpServer(socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let buffer = Buffer.alloc(0);
    let authed = false;
    socket.on("data", chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (buffer.length < 2) return;
        const len = readVarint(buffer, 1);
        if (!len || buffer.length < 1 + len.size + len.value) return;
        const first = buffer[0];
        const body = buffer.subarray(1 + len.size, 1 + len.size + len.value);
        buffer = buffer.subarray(1 + len.size + len.value);
        const type = first >> 4;
        if (type === 1) {
          state.mqttConnects++;
          let at = 2 + body.readUInt16BE(0); // protocol name
          const level = body[at];
          const flags = body[at + 1];
          at += 4; // level, flags, keepalive
          const props = readVarint(body, at);
          at += props.size + props.value;
          const idLen = body.readUInt16BE(at);
          at += 2 + idLen;
          let user = null, pass = null;
          if (flags & 0x80) { const l = body.readUInt16BE(at); user = body.toString("utf8", at + 2, at + 2 + l); at += 2 + l; }
          if (flags & 0x40) { const l = body.readUInt16BE(at); pass = body.toString("utf8", at + 2, at + 2 + l); at += 2 + l; }
          const bad = level !== 5 || user !== username || pass !== password || state.mode === "revoked" || state.mode === "mqtt_unauthorized";
          socket.write(Buffer.from([0x20, 0x03, 0x00, bad ? 135 : 0, 0x00]));
          if (bad) socket.end();
          else authed = true;
        } else if (type === 8 && authed) {
          const id = body.readUInt16BE(0);
          socket.write(packet(0x90, Buffer.concat([Buffer.from([id >> 8, id & 0xff]), varint(0), Buffer.from([0x00])])));
        } else if (type === 3 && authed) {
          const topicLen = body.readUInt16BE(0);
          const topic = body.toString("utf8", 2, 2 + topicLen);
          let at = 2 + topicLen;
          const props = readVarint(body, at);
          at += props.size + props.value;
          answer(socket, topic, body.subarray(at));
        } else if (type === 12) {
          socket.write(Buffer.from([0xd0, 0x00]));
        } else if (type === 14) {
          socket.end();
        }
      }
    });
  });

  function answer(socket, topic, frame) {
    const expected = `rr/m/i/${FAKE_RRIOT.u}/${username}/${FAKE_DEVICE.duid}`;
    if (topic !== expected) return;
    const message = fakeDecode(frame, FAKE_DEVICE.localKey);
    if (!message || message.protocol !== 101) return;
    const outer = JSON.parse(message.payload.toString("utf8"));
    const inner = JSON.parse(outer.dps["101"]);
    state.commands.push({ method: inner.method, params: inner.params });
    if (state.mode === "silent") return;
    const robot = state.robot;
    let result;
    let error;
    const action = !inner.method.startsWith("get_");
    if (action && state.mode === "refuses") error = { code: -10007, message: "invalid status" };
    else switch (inner.method) {
      case "get_status": result = [{ msg_ver: 2, state: robot.state, battery: robot.battery, error_code: robot.error, in_cleaning: robot.inCleaning, clean_time: 0, clean_area: 0 }]; break;
      case "get_room_mapping": result = FAKE_SEGMENTS; break;
      case "get_clean_summary": result = { clean_time: 100000, clean_area: 900000000, clean_count: 12, records: [Math.floor(Date.now() / 1000) - 7200, Math.floor(Date.now() / 1000) - 90000] }; break;
      case "app_start": robot.state = 5; robot.inCleaning = 1; result = ["ok"]; break;
      case "app_segment_clean": robot.state = 18; robot.inCleaning = 3; result = ["ok"]; break;
      case "resume_segment_clean": robot.state = 18; result = ["ok"]; break;
      case "resume_zoned_clean": robot.state = 17; result = ["ok"]; break;
      case "app_pause": robot.state = 10; result = ["ok"]; break;
      case "app_charge": robot.state = 6; robot.inCleaning = 0; result = ["ok"]; break;
      default: result = "unknown_method";
    }
    const inside = JSON.stringify(error ? { id: inner.id, error } : { id: inner.id, result });
    const payload = Buffer.from(JSON.stringify({ dps: { 102: inside }, t: Math.floor(Date.now() / 1000) }));
    const reply = fakeEncode(102, payload, FAKE_DEVICE.localKey);
    const out = `rr/m/o/${FAKE_RRIOT.u}/${username}/${FAKE_DEVICE.duid}`;
    socket.write(packet(0x30, Buffer.concat([str(out), varint(0), reply])));
  }

  await new Promise(resolve => http.listen(port, host, resolve));
  await new Promise(resolve => mqtt.listen(mqttPort, host, resolve));
  base = `http://${host}:${http.address().port}`;
  mqttUrl = `tcp://${host}:${mqtt.address().port}`;
  return {
    state,
    get url() { return base; },
    get mqttUrl() { return mqttUrl; },
    /** Drops every broker connection (a network blip). */
    dropConnections() { for (const socket of sockets) socket.destroy(); },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise(resolve => http.close(resolve));
      await new Promise(resolve => mqtt.close(resolve));
    },
  };
}

// A pretend Google push service, standing in for the one Ring's push comes
// through (lib/ringPushClient.ts), for tests and local work:
//
//  - one HTTP server for the four registration calls (check-in, register3,
//    the Firebase installation and the web-push registration), point
//    RING_PUSH_GOOGLE_URL at it;
//  - one plain-TCP server for the push connection, point
//    RING_PUSH_MCS_URL=tcp://127.0.0.1:<port> at it.
//
// `send(token, payload)` delivers a message to whichever connection logged in
// with that token's registration, encrypted (aesgcm web push, like FCM) to the
// keys the registration gave, so the real decryption runs. `ringPushPayload`
// makes the message Ring sends for a ring or motion, in Ring's current layout
// or the older one, with the extra fields Ring adds (which HomeHub must drop).
// Nothing here talks to Google or Ring.

import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import net from "node:net";
import webpush from "web-push";

const RING_API_KEY = "AIzaSyCv-hdFBmmdBBJadNy-TFwB-xN_H5m3Bk8";
const RING_SENDER = "876313859327";

// ── a little protobuf, enough for these messages ─────────────────────────────

function varint(value) {
  let n = BigInt(value);
  const out = [];
  do {
    let byte = Number(n & 0x7fn);
    n >>= 7n;
    if (n > 0n) byte |= 0x80;
    out.push(byte);
  } while (n > 0n);
  return Buffer.from(out);
}

class Writer {
  parts = [];
  varint(field, value) { this.parts.push(varint((field << 3) | 0), varint(typeof value === "boolean" ? Number(value) : value)); return this; }
  fixed64(field, value) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(value)); this.parts.push(varint((field << 3) | 1), b); return this; }
  bytes(field, value) { const b = Buffer.isBuffer(value) ? value : Buffer.from(String(value), "utf8"); this.parts.push(varint((field << 3) | 2), varint(b.length), b); return this; }
  finish() { return Buffer.concat(this.parts); }
}

function readVarint(buffer, offset) {
  let result = 0n;
  let shift = 0n;
  for (let i = offset; i < buffer.length && i < offset + 10; i++) {
    result |= BigInt(buffer[i] & 0x7f) << shift;
    if ((buffer[i] & 0x80) === 0) return { value: result, next: i + 1 };
    shift += 7n;
  }
  return null;
}

/** field → list of values (bigint, or Buffer for length-delimited). */
function parse(buffer) {
  const fields = new Map();
  let offset = 0;
  while (offset < buffer.length) {
    const key = readVarint(buffer, offset);
    if (!key) throw new Error("cut");
    offset = key.next;
    const field = Number(key.value >> 3n);
    const wire = Number(key.value & 7n);
    let value;
    if (wire === 0) { const v = readVarint(buffer, offset); if (!v) throw new Error("cut"); value = v.value; offset = v.next; }
    else if (wire === 1) { value = buffer.readBigUInt64LE(offset); offset += 8; }
    else if (wire === 5) { value = BigInt(buffer.readUInt32LE(offset)); offset += 4; }
    else if (wire === 2) { const l = readVarint(buffer, offset); if (!l) throw new Error("cut"); const end = l.next + Number(l.value); value = buffer.subarray(l.next, end); offset = end; }
    else throw new Error("wire");
    if (!fields.has(field)) fields.set(field, []);
    fields.get(field).push(value);
  }
  return fields;
}
const text = (fields, field) => (fields.get(field)?.at(-1) instanceof Buffer ? fields.get(field).at(-1).toString("utf8") : null);

function frame(tag, body) {
  return Buffer.concat([Buffer.from([tag]), varint(body.length), body]);
}

// ── Ring's messages ──────────────────────────────────────────────────────────

/**
 * What Ring pushes for a ring ("ding") or motion. `layout` "v2" (Ring's
 * layout since 2024) or "legacy" (gcmData). `kind` may also be "intercom" or
 * "alarm" for messages HomeHub must ignore.
 */
export function ringPushPayload({ deviceId, kind = "ding", at = Date.now(), name = "Front Door", layout = "v2" }) {
  const createdAt = new Date(at).toISOString();
  const eventId = "7412345678901234567"; // 64-bit, too long for a JS number
  if (layout === "legacy") {
    return {
      data: {
        gcmData: JSON.stringify({
          action: kind === "ding" ? "com.ring.push.HANDLE_NEW_DING" : kind === "motion" ? "com.ring.push.HANDLE_NEW_motion" : "com.ring.push.HANDLE_NEW_USER_ACTIVITY",
          ding: { id: Number(eventId.slice(0, 15)), created_at: createdAt, subtype: kind, detection_type: "human", doorbot_id: Number(deviceId), device_name: name, device_kind: "doorbell_v3" },
          subtype: kind,
          location_id: "loc-secret-1",
        }),
      },
      from: RING_SENDER,
      priority: "high",
    };
  }
  const category = kind === "ding" ? "com.ring.pn.live-event.ding" : kind === "motion" ? "com.ring.pn.live-event.motion"
    : kind === "intercom" ? "com.ring.pn.live-event.intercom" : "com.ring.push.alarm_mode";
  return {
    data: {
      android_config: JSON.stringify({ category, body: `There is ${kind === "ding" ? "someone at your" : "motion at your"} ${name}`, priority: "high" }),
      analytics: JSON.stringify({ server_correlation_id: "corr-secret", subcategory: kind }),
      // Ring writes its 64-bit ids as bare numbers.
      data: `{"device":{"id":${Number(deviceId)},"kind":"doorbell_v3","name":${JSON.stringify(name)}},"event":{"ding":{"id":${eventId},"created_at":${JSON.stringify(createdAt)},"subtype":"${kind}","detection_type":"human"},"eventito":{"type":"${kind}","timestamp":${at}},"riid":"riid-secret"},"location":{"id":"loc-secret-1"}}`,
      img: JSON.stringify({ snapshot_uuid: "snapshot-secret" }),
    },
    fcmMessageId: randomBytes(8).toString("hex"),
    from: RING_SENDER,
    priority: "high",
  };
}

// ── the fake service ─────────────────────────────────────────────────────────

/**
 * @param {{ httpPort?: number, mcsPort?: number, mode?: () => string }} [options]
 * mode() is read on every request/connection:
 *   "ok"; "checkin_down" (500 from check-in); "register_busy" (register3 says
 *   PHONE_REGISTRATION_ERROR twice, then works); "register_refused"
 *   (register3 says DEPRECATED_ENDPOINT); "fcm_forbidden" (403 from the
 *   web-push registration); "login_refused" (the push connection turns the
 *   login down); "silent" (logs in, never answers anything after).
 */
export async function startFakeRingPush(options = {}) {
  const mode = options.mode ?? (() => "ok");
  const state = {
    /** Every HTTP call: { path, ok } (never bodies). */
    calls: [],
    devices: new Map(), // androidId → securityToken
    gcmTokens: new Map(), // gcm token → androidId
    /** FCM token → { androidId, p256dh, auth }. */
    registrations: new Map(),
    /** One per login: { androidId, received }. */
    logins: [],
    /** Persistent ids the client acknowledged. */
    acks: [],
    /** Open connections by androidId. */
    connections: new Map(),
    registerBusy: 0,
  };
  let next = 0;

  const http = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://fake");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    const current = mode();
    const send = (status, type, body) => { res.writeHead(status, { "Content-Type": type }); res.end(body); };
    const call = { path: url.pathname, ok: false };
    state.calls.push(call);
    if (req.method !== "POST") return send(405, "text/plain", "");
    if (url.pathname === "/checkin") {
      if (current === "checkin_down") return send(500, "text/plain", "");
      if (req.headers["content-type"] !== "application/x-protobuf") return send(400, "text/plain", "");
      const request = parse(raw);
      // A Chrome-style check-in (device type 3) with no real time zone.
      const checkin = request.get(4)?.[0] ? parse(request.get(4)[0]) : null;
      if (!checkin || checkin.get(12)?.[0] !== 3n || text(request, 12) !== "UTC") return send(400, "text/plain", "");
      next += 1;
      const androidId = 5_000_000_000_000_000_000n + BigInt(next);
      const securityToken = 7_000_000_000_000_000_000n + BigInt(next);
      state.devices.set(androidId.toString(), securityToken.toString());
      call.ok = true;
      return send(200, "application/x-protobuf", new Writer().varint(1, true).varint(3, Date.now()).fixed64(7, androidId).fixed64(8, securityToken).finish());
    }
    if (url.pathname === "/c2dm/register3") {
      const auth = String(req.headers.authorization ?? "").match(/^AidLogin (\d+):(\d+)$/);
      if (!auth || state.devices.get(auth[1]) !== auth[2]) return send(401, "text/plain", "Error=AUTHENTICATION_FAILED");
      const form = new URLSearchParams(raw.toString("utf8"));
      if (form.get("app") !== "org.chromium.linux" || form.get("device") !== auth[1] || !/^wp:receiver\.push\.com#/.test(form.get("X-subtype") ?? "")) return send(400, "text/plain", "Error=INVALID_PARAMETERS");
      if (current === "register_refused") return send(200, "text/plain", "Error=DEPRECATED_ENDPOINT");
      if (current === "register_busy" && state.registerBusy < 2) {
        state.registerBusy += 1;
        return send(200, "text/plain", "Error=PHONE_REGISTRATION_ERROR");
      }
      const token = `fakegcm${next}:${randomBytes(12).toString("base64url")}`;
      state.gcmTokens.set(token, auth[1]);
      call.ok = true;
      return send(200, "text/plain", `token=${token}`);
    }
    if (url.pathname === "/v1/projects/ring-17770/installations") {
      if (req.headers["x-goog-api-key"] !== RING_API_KEY) return send(403, "application/json", "{}");
      const body = JSON.parse(raw.toString("utf8") || "{}");
      if (body.appId !== "1:876313859327:android:e10ec6ddb3c81f39" || !/^[cdef][\w-]{21}$/.test(body.fid ?? "")) return send(400, "application/json", "{}");
      call.ok = true;
      return send(200, "application/json", JSON.stringify({ fid: body.fid, refreshToken: "install-refresh-secret", authToken: { token: `fakeinstall-${randomBytes(16).toString("hex")}`, expiresIn: "604800s" } }));
    }
    if (url.pathname === "/v1/projects/ring-17770/registrations") {
      if (current === "fcm_forbidden") return send(403, "application/json", "{}");
      if (req.headers["x-goog-api-key"] !== RING_API_KEY || !/^fakeinstall-/.test(String(req.headers["x-goog-firebase-installations-auth"] ?? ""))) return send(401, "application/json", "{}");
      const web = JSON.parse(raw.toString("utf8") || "{}").web ?? {};
      const gcm = String(web.endpoint ?? "").match(/^https:\/\/fcm\.googleapis\.com\/fcm\/send\/(.+)$/)?.[1];
      const androidId = gcm ? state.gcmTokens.get(gcm) : null;
      if (!androidId || typeof web.p256dh !== "string" || typeof web.auth !== "string") return send(400, "application/json", "{}");
      const token = `fakefcm${next}:APA91b${randomBytes(24).toString("base64url")}`;
      state.registrations.set(token, { androidId, p256dh: web.p256dh, auth: web.auth });
      call.ok = true;
      return send(200, "application/json", JSON.stringify({ name: `projects/ring-17770/registrations/${token}`, token, web }));
    }
    return send(404, "text/plain", "");
  });

  const mcs = net.createServer(socket => {
    let buffer = Buffer.alloc(0);
    let gotVersion = false;
    let androidId = null;
    const current = mode();
    socket.on("error", () => undefined);
    socket.on("data", chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (!gotVersion) {
          if (buffer.length < 1) return;
          if (buffer[0] !== 41) return socket.destroy();
          gotVersion = true;
          buffer = buffer.subarray(1);
        }
        if (buffer.length < 2) return;
        const size = readVarint(buffer, 1);
        if (!size || buffer.length < size.next + Number(size.value)) return;
        const tag = buffer[0];
        const body = buffer.subarray(size.next, size.next + Number(size.value));
        buffer = buffer.subarray(size.next + Number(size.value));
        if (tag === 2 && androidId === null) {
          const login = parse(body);
          const id = text(login, 3);
          const ok = id !== null && state.devices.get(id) === text(login, 5) && text(login, 4) === id;
          state.logins.push({ androidId: id, received: (login.get(10) ?? []).map(value => value.toString("utf8")), ok });
          if (current === "silent") return;
          if (!ok || current === "login_refused") {
            socket.write(Buffer.concat([Buffer.from([41]), frame(3, new Writer().bytes(1, "chrome-94.0.4606.51").bytes(3, new Writer().varint(1, 7).finish()).finish())]));
            return socket.end();
          }
          androidId = id;
          state.connections.get(androidId)?.destroy();
          state.connections.set(androidId, socket);
          socket.on("close", () => { if (state.connections.get(androidId) === socket) state.connections.delete(androidId); });
          socket.write(Buffer.concat([Buffer.from([41]), frame(3, new Writer().bytes(1, "chrome-94.0.4606.51").varint(6, 0).finish())]));
        } else if (tag === 7) {
          // A selective ack: IqStanza { extension (7) { id 12, data: SelectiveAck { id (1)… } } }.
          const extension = parse(body).get(7)?.[0];
          const data = extension ? parse(extension).get(2)?.[0] : null;
          for (const id of data ? parse(data).get(1) ?? [] : []) state.acks.push(id.toString("utf8"));
        } else if (tag === 0) {
          socket.write(frame(1, Buffer.alloc(0)));
        }
      }
    });
  });

  await new Promise(resolve => http.listen(options.httpPort ?? 0, "127.0.0.1", resolve));
  await new Promise(resolve => mcs.listen(options.mcsPort ?? 0, "127.0.0.1", resolve));
  const httpUrl = `http://127.0.0.1:${http.address().port}`;
  const mcsUrl = `tcp://127.0.0.1:${mcs.address().port}`;

  return {
    googleUrl: httpUrl,
    mcsUrl,
    state,
    /**
     * Delivers `payload` (an object, sent as JSON) to the connection logged in
     * with `token`'s registration. False when nobody is connected for it.
     * `persistentId` defaults to a fresh one (pass the same to send it twice).
     */
    send(token, payload, persistentId = `0:${Date.now()}%${randomBytes(6).toString("hex")}`) {
      const registration = state.registrations.get(token);
      const socket = registration ? state.connections.get(registration.androidId) : null;
      if (!registration || !socket) return false;
      const { localPublicKey, salt, cipherText } = webpush.encrypt(registration.p256dh, registration.auth, JSON.stringify(payload), "aesgcm");
      const appData = (key, value) => new Writer().bytes(1, key).bytes(2, value).finish();
      const message = new Writer()
        .bytes(2, randomBytes(6).toString("hex"))
        .bytes(3, RING_SENDER)
        .bytes(5, "org.chromium.linux")
        .bytes(7, appData("subtype", "wp:receiver.push.com#fake"))
        .bytes(7, appData("crypto-key", `dh=${Buffer.from(localPublicKey).toString("base64url")}`))
        .bytes(7, appData("encryption", `salt=${salt}`))
        .bytes(9, persistentId)
        .varint(18, Date.now())
        .bytes(21, cipherText)
        .finish();
      socket.write(frame(8, message));
      return true;
    },
    /** Drops every push connection, as when Google's side restarts. */
    dropConnections() {
      for (const socket of state.connections.values()) socket.destroy();
      state.connections.clear();
    },
    close: () => Promise.all([
      new Promise(resolve => { http.closeAllConnections?.(); http.close(resolve); }),
      new Promise(resolve => { for (const socket of state.connections.values()) socket.destroy(); mcs.close(resolve); }),
    ]),
  };
}

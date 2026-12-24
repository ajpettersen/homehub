// Receiving Ring's own push notifications (a ring or motion, the moment Ring
// sends it), for lib/ringPushListener.ts. UNOFFICIAL, like the rest of Ring
// (lib/ringClient.ts): Ring's app gets these through Google's Firebase Cloud
// Messaging, and both libraries HomeHub follows (python-ring-doorbell through
// firebase-messaging, ring-client-api through push-receiver) receive them the
// way a Chrome browser receives web push, registered with the public
// Firebase values in Ring's Android app. This does exactly what they do:
//
//   1. a Chrome-style device check-in with Google (POST android.clients.google.com/checkin),
//   2. a GCM registration for it (POST android.clients.google.com/c2dm/register3),
//   3. a Firebase installation in Ring's project (POST firebaseinstallations.googleapis.com),
//   4. a web-push registration that gives the token Ring is told to use
//      (POST fcmregistrations.googleapis.com), with keys made here, so only
//      this server can read what arrives,
//   5. then one long-lived TLS connection to mtalk.google.com:5228 (Google's
//      push connection, the same one Chrome keeps open), where each message
//      arrives encrypted (aesgcm web push) and is decrypted here.
//
// Nothing here touches Ring (lib/ringClient.ts tells Ring the token) and
// nothing gets around a block, a robot check or a sign-in: there is no
// password anywhere in it. Google could stop accepting these registrations at
// any time; the listener then backs off and the old polling takes over.
//
// Never logs: a message, a token, the keys, the device id or security token.
// What goes back to the caller is a short reason code.

import { createDecipheriv, createECDH, hkdfSync, randomBytes, randomUUID, type ECDH } from "node:crypto";
import net from "node:net";
import tls from "node:tls";
import { ProtoError, ProtoWriter, encodeVarint, parseProto, protoAllBytes, protoBytes, protoNumber, protoString, readVarint } from "./fcmProto";

/** Ring's Android app's Firebase project: public values from Ring's app, the ones python-ring-doorbell and ring-client-api use. */
export const RING_FIREBASE = {
  apiKey: "AIzaSyCv-hdFBmmdBBJadNy-TFwB-xN_H5m3Bk8",
  projectId: "ring-17770",
  appId: "1:876313859327:android:e10ec6ddb3c81f39",
} as const;

/** What both libraries register as (push-receiver's and firebase-messaging's defaults). */
const CHROME_VERSION = "94.0.4606.51";
const CHROME_APP = "org.chromium.linux";
const BUNDLE_ID = "receiver.push.com";
/** FCM's default web-push sender key, which both libraries register with. */
const DEFAULT_SENDER = "BDOU99-h67HcA6JeFXHbSNMu7e2yNNu3RzoMj8TM4W88jITfq7ZmPvIM1Iv-4_l2LxQcYwhqby2xGpWwzjfAnG4";
const FIREBASE_SDK = "w:0.6.6";
const MCS_VERSION = 41;

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_REPLY_BYTES = 64 * 1024;
/** A push message is a few kilobytes; anything near this is not one. */
const MAX_FRAME_BYTES = 256 * 1024;
export const HEARTBEAT_MS = 5 * 60_000;
const CONNECT_TIMEOUT_MS = 20_000;
const LOGIN_TIMEOUT_MS = 20_000;
/** register3 often answers PHONE_REGISTRATION_ERROR right after a fresh check-in; both libraries ask again. */
const REGISTER_TRIES = 4;

export type PushStep = "checkin" | "register" | "installation" | "fcm";

/** A failed registration step. `reason` is a fixed code (an HTTP status, Google's error word, "network"…), safe to log. */
export class PushError extends Error {
  constructor(readonly step: PushStep, readonly reason: string) {
    super(`Ring push ${step} failed`);
    this.name = "PushError";
  }
}

export interface PushKeys { ecdh: ECDH; publicKey: Buffer; authSecret: Buffer }

/** One registration: Google's device id and security token, the keys messages are encrypted to, and the token Ring sends to. Memory only. */
export interface PushCredentials { androidId: string; securityToken: string; token: string; keys: PushKeys }

export interface McsAddress { host: string; port: number; tls: boolean }

/**
 * Where it all goes. RING_PUSH_GOOGLE_URL (one base for the four HTTP calls)
 * and RING_PUSH_MCS_URL (tcp://host:port or tls://host:port) point at a
 * pretend Google for local tests; both are ignored in production.
 */
export function pushHosts(env: NodeJS.ProcessEnv = process.env): { checkin: string; register: string; installations: string; registrations: string; mcs: McsAddress } {
  const google = env.NODE_ENV !== "production" ? (env.RING_PUSH_GOOGLE_URL?.trim() ?? "").replace(/\/+$/, "") : "";
  const mcs = env.NODE_ENV !== "production" ? parseMcsAddress(env.RING_PUSH_MCS_URL) : null;
  return {
    checkin: google ? `${google}/checkin` : "https://android.clients.google.com/checkin",
    register: google ? `${google}/c2dm/register3` : "https://android.clients.google.com/c2dm/register3",
    installations: `${google || "https://firebaseinstallations.googleapis.com"}/v1/projects/${RING_FIREBASE.projectId}/installations`,
    registrations: `${google || "https://fcmregistrations.googleapis.com"}/v1/projects/${RING_FIREBASE.projectId}/registrations`,
    mcs: mcs ?? { host: "mtalk.google.com", port: 5228, tls: true },
  };
}

function parseMcsAddress(value: string | undefined): McsAddress | null {
  const match = value?.trim().match(/^(tcp|tls):\/\/([\w.-]+):(\d{2,5})$/);
  return match ? { host: match[2], port: Number(match[3]), tls: match[1] === "tls" } : null;
}

// ── registration ─────────────────────────────────────────────────────────────

async function post(url: string, step: PushStep, headers: Record<string, string>, body: Buffer | string): Promise<{ status: number; body: Buffer }> {
  let response: Response;
  try {
    response = await fetch(url, { method: "POST", headers, body, redirect: "error", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch {
    throw new PushError(step, "network");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of response.body ?? []) {
      size += chunk.byteLength;
      if (size > MAX_REPLY_BYTES) {
        await response.body?.cancel().catch(() => undefined);
        throw new PushError(step, "too_large");
      }
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof PushError) throw error;
    throw new PushError(step, "network");
  }
  return { status: response.status, body: Buffer.concat(chunks) };
}

/** The check-in request a Chrome browser on a Mac sends (as both libraries do). With `existing`, it checks that device in again. */
export function checkinRequest(existing?: { androidId: string; securityToken: string }): Buffer {
  const chromeBuild = new ProtoWriter().varint(1, 2 /* PLATFORM_MAC */).string(2, CHROME_VERSION).varint(3, 1 /* CHANNEL_STABLE */);
  const checkin = new ProtoWriter()
    .varint(2, 0) // last_checkin_msec
    .string(6, "").string(7, "").string(8, "") // cell and SIM operator, roaming: none
    .varint(9, 0) // user_number
    .varint(12, 3) // DEVICE_CHROME_BROWSER
    .message(13, chromeBuild);
  const request = new ProtoWriter();
  if (existing) request.varint(2, BigInt(existing.androidId));
  request.string(3, "").message(4, checkin).string(5, "").string(6, "").varint(7, 0).string(8, "")
    // No real time zone: nothing about the household goes to Google.
    .string(12, "UTC");
  if (existing) request.fixed64(13, BigInt(existing.securityToken));
  return request.varint(14, 3).varint(20, 0).string(21, "").varint(22, 0).finish();
}

async function checkIn(hosts: ReturnType<typeof pushHosts>): Promise<{ androidId: string; securityToken: string }> {
  const reply = await post(hosts.checkin, "checkin", { "Content-Type": "application/x-protobuf" }, checkinRequest());
  if (reply.status !== 200) throw new PushError("checkin", `http_${reply.status}`);
  let androidId: bigint | null, securityToken: bigint | null;
  try {
    const fields = parseProto(reply.body);
    androidId = protoNumber(fields, 7);
    securityToken = protoNumber(fields, 8);
  } catch {
    throw new PushError("checkin", "unreadable");
  }
  if (!androidId || !securityToken) throw new PushError("checkin", "no_device");
  return { androidId: androidId.toString(), securityToken: securityToken.toString() };
}

async function gcmRegister(hosts: ReturnType<typeof pushHosts>, device: { androidId: string; securityToken: string }, wait: (ms: number) => Promise<void>): Promise<string> {
  const body = new URLSearchParams({ app: CHROME_APP, "X-subtype": `wp:${BUNDLE_ID}#${randomUUID()}`, device: device.androidId, sender: DEFAULT_SENDER }).toString();
  let reason = "unknown";
  for (let attempt = 0; attempt < REGISTER_TRIES; attempt++) {
    if (attempt > 0) await wait(1000 * 2 ** (attempt - 1));
    const reply = await post(hosts.register, "register", {
      Authorization: `AidLogin ${device.androidId}:${device.securityToken}`,
      "Content-Type": "application/x-www-form-urlencoded",
    }, body);
    const text = reply.body.toString("utf8").trim();
    const token = text.match(/^token=([\w:-]{10,512})$/)?.[1];
    if (reply.status === 200 && token) return token;
    const word = text.match(/^Error=([A-Z_]{3,40})$/)?.[1];
    reason = word ?? `http_${reply.status}`;
    // Only this one is known to clear up by itself; anything else is final for this try.
    if (word !== "PHONE_REGISTRATION_ERROR") break;
  }
  throw new PushError("register", reason);
}

/** A Firebase installation id: 22 base64url characters starting 0b0111 (as Firebase's own SDK makes them). */
export function firebaseInstallationId(): string {
  const bytes = randomBytes(17);
  bytes[0] = 0b01110000 + (bytes[0] % 0b00010000);
  return bytes.toString("base64url").slice(0, 22);
}

async function firebaseInstall(hosts: ReturnType<typeof pushHosts>): Promise<string> {
  const reply = await post(hosts.installations, "installation", {
    "Content-Type": "application/json",
    "x-firebase-client": Buffer.from(JSON.stringify({ heartbeats: [], version: 2 })).toString("base64"),
    "x-goog-api-key": RING_FIREBASE.apiKey,
  }, JSON.stringify({ appId: RING_FIREBASE.appId, authVersion: "FIS_v2", fid: firebaseInstallationId(), sdkVersion: FIREBASE_SDK }));
  if (reply.status !== 200) throw new PushError("installation", `http_${reply.status}`);
  const token = (parseJson(reply.body) as { authToken?: { token?: unknown } } | null)?.authToken?.token;
  if (typeof token !== "string" || token.length < 10 || token.length > 4096) throw new PushError("installation", "no_token");
  return token;
}

async function fcmRegister(hosts: ReturnType<typeof pushHosts>, installationToken: string, gcmToken: string, keys: PushKeys): Promise<string> {
  const reply = await post(hosts.registrations, "fcm", {
    "Content-Type": "application/json",
    "x-goog-api-key": RING_FIREBASE.apiKey,
    "x-goog-firebase-installations-auth": installationToken,
  }, JSON.stringify({
    web: {
      auth: keys.authSecret.toString("base64url"),
      // Not an address HomeHub calls: it names this registration's GCM token for FCM's web push.
      endpoint: `https://fcm.googleapis.com/fcm/send/${gcmToken}`,
      p256dh: keys.publicKey.toString("base64url"),
    },
  }));
  if (reply.status !== 200) throw new PushError("fcm", `http_${reply.status}`);
  const token = (parseJson(reply.body) as { token?: unknown } | null)?.token;
  if (typeof token !== "string" || !/^[\w:-]{20,512}$/.test(token)) throw new PushError("fcm", "no_token");
  return token;
}

function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    return null;
  }
}

/** Keys for one registration: a P-256 key pair and a 16-byte auth secret, made here and never stored. */
export function makePushKeys(): PushKeys {
  const ecdh = createECDH("prime256v1");
  const publicKey = ecdh.generateKeys();
  return { ecdh, publicKey, authSecret: randomBytes(16) };
}

/**
 * Steps 1–4: a fresh registration, nothing reused or stored. Throws
 * PushError. Six HTTP requests at most (register3 may be asked up to four
 * times while Google finishes the check-in).
 */
export async function registerForPush(options: { env?: NodeJS.ProcessEnv; wait?: (ms: number) => Promise<void> } = {}): Promise<PushCredentials> {
  const hosts = pushHosts(options.env);
  const wait = options.wait ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const device = await checkIn(hosts);
  const gcmToken = await gcmRegister(hosts, device, wait);
  const keys = makePushKeys();
  const installationToken = await firebaseInstall(hosts);
  const token = await fcmRegister(hosts, installationToken, gcmToken, keys);
  return { ...device, token, keys };
}

// ── decrypting a message (aesgcm web push, draft-ietf-webpush-encryption-03) ─

function headerParam(header: string | undefined, name: string): string | null {
  for (const part of (header ?? "").split(/[;,]/)) {
    const [key, ...rest] = part.trim().split("=");
    if (key.trim() === name) return rest.join("=").trim() || null;
  }
  return null;
}

function lengthPrefixed(value: Buffer): Buffer {
  const length = Buffer.alloc(2);
  length.writeUInt16BE(value.length);
  return Buffer.concat([length, value]);
}

function hkdf(ikm: Buffer, salt: Buffer, info: Buffer, length: number): Buffer {
  return Buffer.from(hkdfSync("sha256", ikm, salt, info, length));
}

/**
 * Decrypts one message with this registration's keys, given the
 * `crypto-key` (dh=…) and `encryption` (salt=…; rs=…) values that came with
 * it. Throws on anything that doesn't authenticate.
 */
export function decryptPushMessage(raw: Buffer, cryptoKey: string | undefined, encryption: string | undefined, keys: PushKeys): Buffer {
  const dh = headerParam(cryptoKey, "dh");
  const saltText = headerParam(encryption, "salt");
  const rsText = headerParam(encryption, "rs");
  if (!dh || !saltText) throw new Error("missing parameters");
  const senderKey = Buffer.from(dh, "base64url");
  const salt = Buffer.from(saltText, "base64url");
  const rs = rsText ? Number(rsText) : 4096;
  if (senderKey.length !== 65 || salt.length !== 16 || !Number.isInteger(rs) || rs < 3 || rs > 65_536) throw new Error("bad parameters");
  const shared = keys.ecdh.computeSecret(senderKey);
  const ikm = hkdf(shared, keys.authSecret, Buffer.from("Content-Encoding: auth\0", "ascii"), 32);
  const context = Buffer.concat([Buffer.from("P-256\0", "ascii"), lengthPrefixed(keys.publicKey), lengthPrefixed(senderKey)]);
  const key = hkdf(ikm, salt, Buffer.concat([Buffer.from("Content-Encoding: aesgcm\0", "ascii"), context]), 16);
  const nonce = hkdf(ikm, salt, Buffer.concat([Buffer.from("Content-Encoding: nonce\0", "ascii"), context]), 12);
  const recordSize = rs + 16;
  const parts: Buffer[] = [];
  for (let start = 0, counter = 0; start < raw.length; start += recordSize, counter++) {
    // aesgcm ends with a record shorter than the rest; a full-size last one means the message was cut.
    if (start + recordSize === raw.length) throw new Error("truncated");
    const end = Math.min(start + recordSize, raw.length);
    if (end - start <= 16) throw new Error("record too small");
    const iv = Buffer.from(nonce);
    iv.writeUInt32BE((iv.readUInt32BE(8) ^ counter) >>> 0, 8);
    const decipher = createDecipheriv("aes-128-gcm", key, iv);
    decipher.setAuthTag(raw.subarray(end - 16, end));
    const plain = Buffer.concat([decipher.update(raw.subarray(start, end - 16)), decipher.final()]);
    if (plain.length < 2) throw new Error("record too small");
    const padding = plain.readUInt16BE(0);
    if (2 + padding > plain.length || plain.subarray(2, 2 + padding).some(byte => byte !== 0)) throw new Error("bad padding");
    parts.push(plain.subarray(2 + padding));
  }
  return Buffer.concat(parts);
}

// ── the push connection (MCS) ────────────────────────────────────────────────

const TAG = { ping: 0, ack: 1, loginRequest: 2, loginResponse: 3, close: 4, iq: 7, data: 8, streamError: 10 } as const;
const SELECTIVE_ACK = 12;

/** The login a Chrome browser sends on Google's push connection (as both libraries build it). */
export function loginRequest(device: { androidId: string; securityToken: string }, received: readonly string[]): Buffer {
  const request = new ProtoWriter()
    .string(1, `chrome-${CHROME_VERSION}`)
    .string(2, "mcs.android.com")
    .string(3, device.androidId)
    .string(4, device.androidId)
    .string(5, device.securityToken)
    .string(6, `android-${BigInt(device.androidId).toString(16)}`)
    .message(8, new ProtoWriter().string(1, "new_vc").string(2, "1"));
  for (const id of received) request.string(10, id);
  return request
    .varint(12, false) // adaptive_heartbeat
    .message(13, new ProtoWriter().string(1, "").varint(2, true).varint(3, HEARTBEAT_MS))
    .varint(14, true) // use_rmq2
    .varint(16, 2) // auth_service: ANDROID_ID
    .varint(17, 1) // network_type
    .finish();
}

function frame(tag: number, body: Buffer, withVersion = false): Buffer {
  return Buffer.concat([Buffer.from(withVersion ? [MCS_VERSION, tag] : [tag]), encodeVarint(body.length), body]);
}

export interface McsHandlers {
  /** Logged in: messages can arrive from now on. */
  onReady(): void;
  /** One decrypted message (Firebase's envelope, parsed JSON). */
  onMessage(message: unknown): void;
  /** A message that couldn't be read (not encrypted to us, or not JSON). Counted, never logged. */
  onDropped?(reason: string): void;
  /** The connection is gone (never after stop()). `reason` is a short code; `refused` when Google turned the login down. */
  onClose(reason: string, refused: boolean): void;
}

/**
 * One connection to Google's push service for one registration. Answers
 * Google's heartbeats, sends its own every HEARTBEAT_MS, and gives up (with
 * onClose) when nothing at all arrives for twice that. `memory` carries the
 * message ids already seen across reconnects (so a message Google sends
 * again is skipped and acknowledged in the next login).
 */
export class McsConnection {
  private socket: net.Socket | null = null;
  private buffer: Buffer = Buffer.alloc(0);
  private needVersion = true;
  private ready = false;
  private ended = false;
  private streamId = 0;
  private reportedStreamId = -1;
  private pingTimer: NodeJS.Timeout | null = null;
  private deadTimer: NodeJS.Timeout | null = null;
  private loginTimer: NodeJS.Timeout | null = null;
  private closeReason = "closed";
  private refused = false;

  constructor(
    private readonly credentials: PushCredentials,
    private readonly handlers: McsHandlers,
    private readonly memory: { unacknowledged: string[]; seen: string[] },
    private readonly address: McsAddress = pushHosts().mcs,
  ) {}

  start(): void {
    const { host, port } = this.address;
    const socket = this.address.tls ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    this.socket = socket;
    socket.setNoDelay(true);
    // Notices a connection a router silently dropped within a couple of minutes, not hours.
    socket.setKeepAlive(true, 30_000);
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => this.fail("connect_timeout"));
    socket.once(this.address.tls ? "secureConnect" : "connect", () => {
      socket.setTimeout(0);
      socket.write(frame(TAG.loginRequest, loginRequest(this.credentials, this.memory.unacknowledged), true));
      this.loginTimer = setTimeout(() => this.fail("login_timeout"), LOGIN_TIMEOUT_MS);
    });
    socket.on("data", (chunk: Buffer | string) => this.onData(typeof chunk === "string" ? Buffer.from(chunk, "binary") : chunk));
    socket.on("error", error => {
      const code = (error as NodeJS.ErrnoException).code;
      this.closeReason = typeof code === "string" && /^[A-Z_0-9]{2,40}$/.test(code) ? code : "socket_error";
    });
    socket.on("close", () => this.finish());
  }

  /** Ends it without calling onClose. */
  stop(): void {
    this.ended = true;
    this.clearTimers();
    this.socket?.destroy();
    this.socket = null;
  }

  get isReady(): boolean {
    return this.ready && !this.ended;
  }

  private fail(reason: string, refused = false): void {
    this.closeReason = reason;
    this.refused = refused;
    this.socket?.destroy();
  }

  private finish(): void {
    this.clearTimers();
    this.socket = null;
    if (this.ended) return;
    this.ended = true;
    this.handlers.onClose(this.closeReason, this.refused);
  }

  private clearTimers(): void {
    for (const timer of [this.pingTimer, this.deadTimer, this.loginTimer]) if (timer) clearTimeout(timer);
    this.pingTimer = this.deadTimer = this.loginTimer = null;
  }

  /** Any message from Google means the connection is alive: ping after a quiet HEARTBEAT_MS, give up after twice that. */
  private heard(): void {
    if (!this.ready) return;
    if (this.pingTimer) clearTimeout(this.pingTimer);
    if (this.deadTimer) clearTimeout(this.deadTimer);
    this.pingTimer = setTimeout(() => this.send(TAG.ping, this.heartbeat()), HEARTBEAT_MS);
    this.deadTimer = setTimeout(() => this.fail("heartbeat_timeout"), HEARTBEAT_MS * 2);
  }

  private heartbeat(status?: bigint | null): Buffer {
    const body = new ProtoWriter();
    if (this.reportedStreamId !== this.streamId) {
      this.reportedStreamId = this.streamId;
      body.varint(2, this.streamId);
    }
    if (status) body.varint(3, status);
    return body.finish();
  }

  private send(tag: number, body: Buffer): void {
    if (this.socket && !this.ended) this.socket.write(frame(tag, body));
  }

  private onData(chunk: Buffer): void {
    if (this.ended) return;
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    if (this.buffer.length > MAX_FRAME_BYTES + 16) {
      this.fail("too_large");
      return;
    }
    try {
      while (!this.ended && this.socket) {
        if (this.needVersion) {
          if (this.buffer.length < 1) return;
          const version = this.buffer[0];
          if (version !== MCS_VERSION && version !== 38) {
            this.fail("bad_version");
            return;
          }
          this.needVersion = false;
          this.buffer = this.buffer.subarray(1);
        }
        if (this.buffer.length < 2) return;
        const size = readVarint(this.buffer, 1);
        if (!size) return;
        if (size.value > BigInt(MAX_FRAME_BYTES)) {
          this.fail("too_large");
          return;
        }
        const end = size.next + Number(size.value);
        if (this.buffer.length < end) return;
        const tag = this.buffer[0];
        const body = this.buffer.subarray(size.next, end);
        this.buffer = this.buffer.subarray(end);
        this.handle(tag, body);
      }
    } catch (error) {
      this.fail(error instanceof ProtoError ? "bad_frame" : "bad_message");
    }
  }

  private handle(tag: number, body: Buffer): void {
    switch (tag) {
      case TAG.loginResponse: {
        const fields = parseProto(body);
        if (fields.has(3)) {
          // Google turned the device down (an error in the login answer): this registration is done.
          this.fail("login_refused", true);
          return;
        }
        if (this.loginTimer) clearTimeout(this.loginTimer);
        this.loginTimer = null;
        this.ready = true;
        // They went with the login.
        this.memory.unacknowledged.length = 0;
        this.handlers.onReady();
        break;
      }
      case TAG.ping:
        this.send(TAG.ack, this.heartbeat(protoNumber(parseProto(body), 3)));
        break;
      case TAG.ack:
      case TAG.iq:
        break;
      case TAG.data:
        this.onDataMessage(parseProto(body));
        break;
      case TAG.close:
        this.fail("server_closed");
        return;
      case TAG.streamError:
        this.fail("stream_error");
        return;
      default:
        // Something this doesn't speak: ignored (not counted, as Chrome does).
        return;
    }
    this.streamId += 1;
    this.heard();
  }

  private onDataMessage(fields: ReturnType<typeof parseProto>): void {
    const persistentId = protoString(fields, 9);
    if (persistentId) {
      if (this.memory.seen.includes(persistentId)) return;
      this.memory.seen.push(persistentId);
      if (this.memory.seen.length > 200) this.memory.seen.splice(0, this.memory.seen.length - 200);
      this.memory.unacknowledged.push(persistentId);
      if (this.memory.unacknowledged.length > 50) this.memory.unacknowledged.splice(0, this.memory.unacknowledged.length - 50);
      // Tells Google it arrived, so it isn't sent again (firebase-messaging does the same).
      const ack = new ProtoWriter().string(1, persistentId);
      this.send(TAG.iq, new ProtoWriter().varint(2, 1 /* SET */).string(3, "").message(7, new ProtoWriter().varint(1, SELECTIVE_ACK).message(2, ack)).finish());
    }
    const appData = new Map<string, string>();
    for (const item of protoAllBytes(fields, 7)) {
      const pair = parseProto(item);
      const key = protoString(pair, 1);
      const value = protoString(pair, 2);
      if (key && value !== null && appData.size < 32) appData.set(key, value);
    }
    const raw = protoBytes(fields, 21);
    if (!raw || !appData.has("crypto-key")) {
      this.handlers.onDropped?.("not_encrypted");
      return;
    }
    let message: unknown;
    try {
      const plain = decryptPushMessage(raw, appData.get("crypto-key"), appData.get("encryption"), this.credentials.keys);
      message = JSON.parse(plain.toString("utf8"));
    } catch {
      this.handlers.onDropped?.("unreadable");
      return;
    }
    this.handlers.onMessage(message);
  }
}

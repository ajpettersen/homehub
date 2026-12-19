// Roborock's "V1" device protocol, only as much of it as HomeHub needs: the
// message frame a vacuum reads and writes over Roborock's cloud MQTT, its RPC
// payload, the Hawk signature for Roborock's home-data API, and the MQTT
// login derived from the account's keys.
//
// Ported to TypeScript from python-roborock 7.41.0
// (https://github.com/Python-roborock/python-roborock, roborock/protocol.py,
// roborock/protocols/v1_protocol.py, roborock/web_api/_hawk.py,
// roborock/mqtt/roborock_session.py), by humbertogontijo, Lash-L,
// allenporter and contributors, under the Apache License 2.0
// (http://www.apache.org/licenses/LICENSE-2.0). Changed for HomeHub: only the
// V1 ("1.0") frame over MQTT, only the commands in VACUUM_COMMANDS below, and
// no map, camera or local-network code at all.
//
// Roborock has no public API: this is what its own app does, so it can change.

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt } from "node:crypto";
import { crc32 } from "node:zlib";

/**
 * Every RPC method HomeHub ever sends a vacuum. Reading status, rooms and the
 * cleaning summary, and what a parent or Homie may do: start (or carry on
 * with a paused room or zone clean, which is what Start means then: app_start
 * would begin the whole house instead), pause, go back to the dock, and clean
 * rooms. Nothing that changes a setting, a schedule, a map, do-not-disturb,
 * firmware or the account, no remote control of the wheels, no camera, no
 * map. test:roborock-client fails if any other method name appears in the
 * client.
 */
export const VACUUM_READS = ["get_status", "get_room_mapping", "get_clean_summary"] as const;
export const VACUUM_ACTIONS = ["app_start", "resume_segment_clean", "resume_zoned_clean", "app_pause", "app_charge", "app_segment_clean"] as const;
export const VACUUM_COMMANDS = [...VACUUM_READS, ...VACUUM_ACTIONS] as const;
export type VacuumMethod = (typeof VACUUM_COMMANDS)[number];

export function isVacuumMethod(value: unknown): value is VacuumMethod {
  return typeof value === "string" && (VACUUM_COMMANDS as readonly string[]).includes(value);
}

/** Message protocols: an RPC request and its answer. Map (300/301) and others are never used. */
export const RPC_REQUEST = 101;
export const RPC_RESPONSE = 102;

const SALT = Buffer.from("TXdfu$jyZ#TZHsg4");

export function md5hex(text: string): string {
  return createHash("md5").update(text).digest("hex");
}

/** The timestamp's hex digits, shuffled the way the vacuum expects. */
export function encodeTimestamp(timestamp: number): string {
  const hex = (timestamp >>> 0).toString(16).padStart(8, "0");
  return [5, 6, 3, 7, 1, 2, 0, 4].map(index => hex[index]).join("");
}

function messageKey(timestamp: number, localKey: string): Buffer {
  return createHash("md5").update(Buffer.concat([Buffer.from(encodeTimestamp(timestamp)), Buffer.from(localKey), SALT])).digest();
}

export interface V1Message {
  seq: number;
  random: number;
  timestamp: number;
  protocol: number;
  payload: Buffer;
}

/**
 * Builds one frame: "1.0", seq, random, timestamp (u32 big-endian each),
 * protocol (u16), the payload encrypted (AES-128-ECB, PKCS#7, a per-message
 * key from the timestamp and the vacuum's local key) with its u16 length,
 * then a CRC32 of all of that.
 */
export function encodeV1Message(message: V1Message, localKey: string): Buffer {
  const cipher = createCipheriv("aes-128-ecb", messageKey(message.timestamp, localKey), null);
  const encrypted = Buffer.concat([cipher.update(message.payload), cipher.final()]);
  if (encrypted.length > 0xffff) throw new Error("payload too large");
  const head = Buffer.alloc(3 + 4 + 4 + 4 + 2 + 2);
  head.write("1.0", 0, "latin1");
  head.writeUInt32BE(message.seq >>> 0, 3);
  head.writeUInt32BE(message.random >>> 0, 7);
  head.writeUInt32BE(message.timestamp >>> 0, 11);
  head.writeUInt16BE(message.protocol, 15);
  head.writeUInt16BE(encrypted.length, 17);
  const body = Buffer.concat([head, encrypted]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body) >>> 0, 0);
  return Buffer.concat([body, checksum]);
}

/** Reads one frame, or null if it isn't a well-formed "1.0" frame for this key (wrong checksum, wrong key, junk). */
export function decodeV1Message(frame: Buffer, localKey: string): V1Message | null {
  if (frame.length < 23 || frame.length > 70_000) return null;
  if (frame.toString("latin1", 0, 3) !== "1.0") return null;
  const length = frame.readUInt16BE(17);
  if (frame.length !== 19 + length + 4) return null;
  const body = frame.subarray(0, 19 + length);
  if ((crc32(body) >>> 0) !== frame.readUInt32BE(19 + length)) return null;
  const timestamp = frame.readUInt32BE(11);
  try {
    const decipher = createDecipheriv("aes-128-ecb", messageKey(timestamp, localKey), null);
    const payload = Buffer.concat([decipher.update(frame.subarray(19, 19 + length)), decipher.final()]);
    return { seq: frame.readUInt32BE(3), random: frame.readUInt32BE(7), timestamp, protocol: frame.readUInt16BE(15), payload };
  } catch {
    return null;
  }
}

/** The account's keys, as Roborock returns them at sign-in (`rriot`). */
export interface RRiot {
  u: string;
  s: string;
  h: string;
  k: string;
  r: { r?: string; a: string; m: string; l?: string };
}

/** What a request carries so the answer can be told apart (python-roborock's SecurityData). */
export function securityData(rriot: RRiot): { endpoint: string; nonce: string } {
  return {
    endpoint: createHash("md5").update(rriot.k).digest().subarray(8, 14).toString("base64"),
    nonce: randomBytes(16).toString("hex"),
  };
}

/** One RPC request's payload, its id, and the frame fields. Only methods on the list above. */
export function rpcRequest(method: VacuumMethod, params: unknown[], rriot: RRiot, now = Date.now()): { id: number; message: V1Message } {
  if (!isVacuumMethod(method)) throw new Error("not an allowed vacuum command");
  const id = randomInt(10000, 32768);
  const timestamp = Math.floor(now / 1000);
  const inner = JSON.stringify({ id, method, params, security: securityData(rriot) });
  const payload = Buffer.from(JSON.stringify({ dps: { [String(RPC_REQUEST)]: inner }, t: timestamp }));
  return { id, message: { seq: randomInt(100000, 1000000), random: randomInt(10000, 100000), timestamp, protocol: RPC_REQUEST, payload } };
}

export type RpcAnswer = { id: number; result: unknown } | { id: number; error: unknown };

/** An RPC answer's id and result (or error), or null when the message is something else (status pushes, map data). */
export function rpcAnswer(message: V1Message): RpcAnswer | null {
  if (message.protocol !== RPC_RESPONSE) return null;
  let outer: unknown;
  try {
    outer = JSON.parse(message.payload.toString("utf8"));
  } catch {
    return null;
  }
  const dps = (outer as { dps?: unknown } | null)?.dps;
  const point = dps && typeof dps === "object" ? (dps as Record<string, unknown>)[String(RPC_RESPONSE)] : undefined;
  if (typeof point !== "string") return null;
  let inner: unknown;
  try {
    inner = JSON.parse(point);
  } catch {
    return null;
  }
  if (!inner || typeof inner !== "object") return null;
  const { id, result, error } = inner as { id?: unknown; result?: unknown; error?: unknown };
  if (typeof id !== "number") return null;
  return error !== undefined && error !== null ? { id, error } : { id, result };
}

/** The MQTT login and topics for one vacuum, from the account's keys. */
export function mqttParams(rriot: RRiot, duid: string): { username: string; password: string; publish: string; subscribe: string } {
  const username = md5hex(`${rriot.u}:${rriot.k}`).slice(2, 10);
  const password = md5hex(`${rriot.s}:${rriot.k}`).slice(16);
  return {
    username,
    password,
    publish: `rr/m/i/${rriot.u}/${username}/${duid}`,
    subscribe: `rr/m/o/${rriot.u}/${username}/${duid}`,
  };
}

function hawkValues(values: Record<string, string> | null | undefined): string {
  if (!values) return "";
  const joined = Object.keys(values).sort().map(key => `${key}=${values[key]}`).join("&");
  return md5hex(joined);
}

/** The Hawk header Roborock's home-data API ("rriot.r.a") wants on each request. */
export function hawkHeader(rriot: RRiot, path: string, options: { params?: Record<string, string>; now?: number; nonce?: string } = {}): string {
  const timestamp = Math.floor((options.now ?? Date.now()) / 1000);
  const nonce = options.nonce ?? randomBytes(6).toString("base64url");
  const prestr = [rriot.u, rriot.s, nonce, String(timestamp), md5hex(path), hawkValues(options.params), ""].join(":");
  const mac = createHmac("sha256", rriot.h).update(prestr).digest("base64");
  return `Hawk id="${rriot.u}",s="${rriot.s}",ts="${timestamp}",nonce="${nonce}",mac="${mac}"`;
}

/** Roborock's client id header for the sign-in API: base64 of md5(email + a per-connect random id). */
export function clientIdHeader(email: string, deviceIdentifier: string): string {
  return createHash("md5").update(email).update(deviceIdentifier).digest("base64");
}

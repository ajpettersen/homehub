// A small MQTT 5 client, just enough to talk to a Roborock vacuum through
// Roborock's cloud broker: connect with a username and password, subscribe to
// one topic per vacuum at QoS 0, publish at QoS 0, keep the connection alive,
// disconnect. Written here rather than adding a dependency: it is a few
// hundred lines, and the fake broker in test/fakeRoborock.mjs speaks the
// same small subset.
//
// Nothing is logged here. Errors carry a short problem code only.

import { connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";

export type MqttProblem = "unauthorized" | "refused" | "network" | "timeout" | "closed" | "protocol" | "not_allowed";

export class MqttError extends Error {
  readonly problem: MqttProblem;
  /** The broker's reason code, when it gave one (135 = not authorized, which Roborock also uses for rate limits). */
  readonly reasonCode: number | null;
  constructor(problem: MqttProblem, reasonCode: number | null = null) {
    super(`MQTT ${problem}${reasonCode !== null ? ` (${reasonCode})` : ""}`);
    this.name = "MqttError";
    this.problem = problem;
    this.reasonCode = reasonCode;
  }
}

/** The biggest packet accepted; Roborock's RPC answers are a few KB (map data, which is never asked for, would be bigger). */
const MAX_PACKET = 256 * 1024;

function varint(value: number): Buffer {
  const bytes: number[] = [];
  do {
    let byte = value % 128;
    value = Math.floor(value / 128);
    if (value > 0) byte |= 0x80;
    bytes.push(byte);
  } while (value > 0);
  return Buffer.from(bytes);
}

function str(text: string): Buffer {
  const body = Buffer.from(text, "utf8");
  const head = Buffer.alloc(2);
  head.writeUInt16BE(body.length, 0);
  return Buffer.concat([head, body]);
}

function packet(first: number, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from([first]), varint(body.length), body]);
}

function u16(value: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(value, 0);
  return b;
}

/** Reads a variable byte integer at `at`; null when incomplete or malformed. */
function readVarint(buffer: Buffer, at: number): { value: number; size: number } | null {
  let value = 0;
  let multiplier = 1;
  for (let i = 0; i < 4; i++) {
    if (at + i >= buffer.length) return null;
    const byte = buffer[at + i];
    value += (byte & 0x7f) * multiplier;
    if ((byte & 0x80) === 0) return { value, size: i + 1 };
    multiplier *= 128;
  }
  throw new MqttError("protocol");
}

export interface MqttOptions {
  /** "ssl://host:8883" (TLS), or "tcp://host:port" only where plain connections are allowed (tests). */
  url: string;
  username: string;
  password: string;
  allowPlain: boolean;
  keepaliveSeconds?: number;
  connectTimeoutMs?: number;
}

type Listener = (topic: string, payload: Buffer) => void;

export class MiniMqtt {
  private socket: Socket;
  private buffer: Buffer = Buffer.alloc(0);
  private listeners = new Set<Listener>();
  private nextId = 1;
  private pendingSubs = new Map<number, { resolve: () => void; reject: (err: Error) => void; timer: NodeJS.Timeout }>();
  private ping: NodeJS.Timeout | null = null;
  /** Set while a PINGREQ waits for its PINGRESP: a broker that stays quiet this long is gone. */
  private pong: NodeJS.Timeout | null = null;
  private onClose: ((err: MqttError) => void) | null = null;
  private connected: { resolve: () => void; reject: (err: Error) => void } | null = null;
  closed = false;

  private constructor(socket: Socket) {
    this.socket = socket;
  }

  static connect(options: MqttOptions): Promise<MiniMqtt> {
    let url: URL;
    try {
      url = new URL(options.url);
    } catch {
      return Promise.reject(new MqttError("not_allowed"));
    }
    const port = Number(url.port);
    if (!url.hostname || !Number.isInteger(port) || port <= 0) return Promise.reject(new MqttError("not_allowed"));
    const tls = url.protocol === "ssl:" || url.protocol === "mqtts:";
    if (!tls && !(options.allowPlain && (url.protocol === "tcp:" || url.protocol === "mqtt:"))) return Promise.reject(new MqttError("not_allowed"));
    const socket = tls
      ? tlsConnect({ host: url.hostname, port, servername: url.hostname, rejectUnauthorized: true })
      : netConnect({ host: url.hostname, port });
    const client = new MiniMqtt(socket);
    const keepalive = options.keepaliveSeconds ?? 45;
    return new Promise<MiniMqtt>((resolve, reject) => {
      const timer = setTimeout(() => {
        client.fail(new MqttError("timeout"));
      }, options.connectTimeoutMs ?? 10_000);
      client.connected = {
        resolve: () => {
          clearTimeout(timer);
          client.ping = setInterval(() => client.sendPing(keepalive), keepalive * 1000);
          client.ping.unref?.();
          resolve(client);
        },
        reject: err => {
          clearTimeout(timer);
          reject(err);
        },
      };
      socket.on("data", (chunk: Buffer | string) => client.receive(typeof chunk === "string" ? Buffer.from(chunk) : chunk));
      socket.on("error", () => client.fail(new MqttError("network")));
      socket.on("close", () => client.fail(new MqttError("closed")));
      socket.once(tls ? "secureConnect" : "connect", () => {
        // CONNECT: "MQTT", level 5, username + password + clean start, keepalive, no properties,
        // an empty client id (the broker assigns one, as python-roborock's client does).
        const body = Buffer.concat([
          str("MQTT"),
          Buffer.from([5, 0x80 | 0x40 | 0x02]),
          u16(keepalive),
          varint(0),
          str(""),
          str(options.username),
          str(options.password),
        ]);
        client.write(packet(0x10, body));
      });
    });
  }

  /** Called once if the connection drops after it was up. */
  whenClosed(listener: (err: MqttError) => void): void {
    this.onClose = listener;
  }

  onMessage(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribe(topic: string, timeoutMs = 10_000): Promise<void> {
    if (this.closed) return Promise.reject(new MqttError("closed"));
    const id = this.takeId();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingSubs.delete(id);
        reject(new MqttError("timeout"));
      }, timeoutMs);
      this.pendingSubs.set(id, { resolve, reject, timer });
      // SUBSCRIBE: packet id, no properties, the topic at QoS 0.
      this.write(packet(0x82, Buffer.concat([u16(id), varint(0), str(topic), Buffer.from([0x00])])));
    });
  }

  publish(topic: string, payload: Buffer): void {
    if (this.closed) throw new MqttError("closed");
    // PUBLISH at QoS 0: topic, no properties, the payload.
    this.write(packet(0x30, Buffer.concat([str(topic), varint(0), payload])));
  }

  close(): void {
    if (this.closed) return;
    try {
      this.socket.write(Buffer.from([0xe0, 0x00]));
    } catch {
      // closing anyway
    }
    this.shutDown(null);
    this.socket.end();
  }

  /**
   * PINGREQ; if no PINGRESP comes within 1.5x the keepalive, the connection is
   * dead (a dropped NAT entry or a broker that went away without closing it)
   * and the client fails, so the next command opens a fresh one.
   */
  private sendPing(keepaliveSeconds: number): void {
    if (this.closed) return;
    this.write(Buffer.from([0xc0, 0x00]));
    if (this.pong) return;
    this.pong = setTimeout(() => this.fail(new MqttError("timeout")), keepaliveSeconds * 1500);
    this.pong.unref?.();
  }

  private takeId(): number {
    const id = this.nextId;
    this.nextId = this.nextId >= 0xffff ? 1 : this.nextId + 1;
    return id;
  }

  private write(data: Buffer): void {
    if (!this.closed) this.socket.write(data);
  }

  private fail(err: MqttError): void {
    if (this.closed) return;
    this.shutDown(err);
    this.socket.destroy();
  }

  private shutDown(err: MqttError | null): void {
    this.closed = true;
    if (this.ping) clearInterval(this.ping);
    if (this.pong) clearTimeout(this.pong);
    this.pong = null;
    const failure = err ?? new MqttError("closed");
    if (this.connected) {
      this.connected.reject(failure);
      this.connected = null;
    }
    for (const sub of this.pendingSubs.values()) {
      clearTimeout(sub.timer);
      sub.reject(failure);
    }
    this.pendingSubs.clear();
    this.listeners.clear();
    const notify = this.onClose;
    this.onClose = null;
    if (err && notify) notify(err);
  }

  private receive(chunk: Buffer): void {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    try {
      for (;;) {
        if (this.buffer.length < 2) return;
        const length = readVarint(this.buffer, 1);
        if (!length) return;
        if (length.value > MAX_PACKET) throw new MqttError("protocol");
        const start = 1 + length.size;
        if (this.buffer.length < start + length.value) return;
        const first = this.buffer[0];
        const body = this.buffer.subarray(start, start + length.value);
        this.buffer = this.buffer.subarray(start + length.value);
        this.handle(first, body);
        if (this.closed) return;
      }
    } catch (err) {
      this.fail(err instanceof MqttError ? err : new MqttError("protocol"));
    }
  }

  private handle(first: number, body: Buffer): void {
    const type = first >> 4;
    switch (type) {
      case 2: { // CONNACK
        if (body.length < 2) throw new MqttError("protocol");
        const reason = body[1];
        const pending = this.connected;
        this.connected = null;
        if (!pending) return;
        if (reason === 0) {
          pending.resolve();
          return;
        }
        const err = new MqttError(reason === 134 || reason === 135 ? "unauthorized" : "refused", reason);
        pending.reject(err);
        this.fail(err);
        return;
      }
      case 9: { // SUBACK
        if (body.length < 3) throw new MqttError("protocol");
        const id = body.readUInt16BE(0);
        const props = readVarint(body, 2);
        if (!props) throw new MqttError("protocol");
        const codes = body.subarray(2 + props.size + props.value);
        const sub = this.pendingSubs.get(id);
        if (!sub) return;
        this.pendingSubs.delete(id);
        clearTimeout(sub.timer);
        if (codes.length === 0 || codes[0] >= 0x80) sub.reject(new MqttError(codes[0] === 135 ? "unauthorized" : "refused", codes[0] ?? null));
        else sub.resolve();
        return;
      }
      case 3: { // PUBLISH
        const qos = (first >> 1) & 0x03;
        if (body.length < 2) throw new MqttError("protocol");
        const topicLength = body.readUInt16BE(0);
        let at = 2 + topicLength;
        if (body.length < at) throw new MqttError("protocol");
        const topic = body.toString("utf8", 2, at);
        let packetId: number | null = null;
        if (qos > 0) {
          if (body.length < at + 2) throw new MqttError("protocol");
          packetId = body.readUInt16BE(at);
          at += 2;
        }
        const props = readVarint(body, at);
        if (!props) throw new MqttError("protocol");
        at += props.size + props.value;
        if (at > body.length) throw new MqttError("protocol");
        const payload = Buffer.from(body.subarray(at));
        // Subscribed at QoS 0, so the broker shouldn't send more; acknowledge QoS 1 anyway.
        if (qos === 1 && packetId !== null) this.write(Buffer.concat([Buffer.from([0x40, 0x02]), u16(packetId)]));
        for (const listener of [...this.listeners]) {
          try {
            listener(topic, payload);
          } catch {
            // a listener's problem never breaks the connection
          }
        }
        return;
      }
      case 13: // PINGRESP
        if (this.pong) clearTimeout(this.pong);
        this.pong = null;
        return;
      case 14: { // DISCONNECT from the broker
        const reason = body.length > 0 ? body[0] : 0;
        this.fail(new MqttError(reason === 135 ? "unauthorized" : "closed", reason));
        return;
      }
      default:
        return;
    }
  }
}

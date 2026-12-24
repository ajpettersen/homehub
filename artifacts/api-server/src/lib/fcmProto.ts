// The few protocol-buffer messages the Ring push listener (lib/ringPushClient.ts)
// exchanges with Google: a device check-in and the push connection's login,
// heartbeats, acknowledgements and data messages. Written out by hand so no
// protobuf library (and its logging) is needed; only the wire types those
// messages use: varint (0), 64-bit (1), length-delimited (2) and 32-bit (5).
// Field numbers follow Chromium's checkin.proto, android_checkin.proto and
// mcs.proto, as the push-receiver and firebase-messaging libraries do.

export type ProtoValue = { wire: 0 | 1 | 5; n: bigint } | { wire: 2; bytes: Buffer };
export type ProtoFields = Map<number, ProtoValue[]>;

export class ProtoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtoError";
  }
}

export function encodeVarint(value: number | bigint): Buffer {
  let n = BigInt.asUintN(64, BigInt(value));
  const bytes: number[] = [];
  do {
    let byte = Number(n & 0x7fn);
    n >>= 7n;
    if (n > 0n) byte |= 0x80;
    bytes.push(byte);
  } while (n > 0n);
  return Buffer.from(bytes);
}

/** A varint at `offset`, or null when the buffer ends inside it. Throws on one longer than 10 bytes. */
export function readVarint(buffer: Buffer, offset: number): { value: bigint; next: number } | null {
  let value = 0n;
  let shift = 0n;
  for (let index = offset; index < buffer.length; index++) {
    if (index - offset >= 10) throw new ProtoError("varint too long");
    const byte = buffer[index];
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: BigInt.asUintN(64, value), next: index + 1 };
    shift += 7n;
  }
  return null;
}

export class ProtoWriter {
  private readonly parts: Buffer[] = [];

  private key(field: number, wire: number): void {
    this.parts.push(encodeVarint((field << 3) | wire));
  }

  varint(field: number, value: number | bigint | boolean): this {
    this.key(field, 0);
    this.parts.push(encodeVarint(typeof value === "boolean" ? (value ? 1 : 0) : value));
    return this;
  }

  fixed64(field: number, value: bigint): this {
    this.key(field, 1);
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64LE(BigInt.asUintN(64, value));
    this.parts.push(bytes);
    return this;
  }

  bytes(field: number, value: Buffer): this {
    this.key(field, 2);
    this.parts.push(encodeVarint(value.length), value);
    return this;
  }

  string(field: number, value: string): this {
    return this.bytes(field, Buffer.from(value, "utf8"));
  }

  message(field: number, value: ProtoWriter): this {
    return this.bytes(field, value.finish());
  }

  finish(): Buffer {
    return Buffer.concat(this.parts);
  }
}

/** One message's fields by number. Throws ProtoError on anything malformed (never reads past the end). */
export function parseProto(buffer: Buffer): ProtoFields {
  const fields: ProtoFields = new Map();
  let offset = 0;
  while (offset < buffer.length) {
    const key = readVarint(buffer, offset);
    if (!key) throw new ProtoError("cut short");
    offset = key.next;
    const field = Number(key.value >> 3n);
    const wire = Number(key.value & 7n);
    if (field <= 0 || field > 536_870_911) throw new ProtoError("bad field");
    let value: ProtoValue;
    if (wire === 0) {
      const read = readVarint(buffer, offset);
      if (!read) throw new ProtoError("cut short");
      value = { wire: 0, n: read.value };
      offset = read.next;
    } else if (wire === 1 || wire === 5) {
      const size = wire === 1 ? 8 : 4;
      if (offset + size > buffer.length) throw new ProtoError("cut short");
      value = { wire, n: wire === 1 ? buffer.readBigUInt64LE(offset) : BigInt(buffer.readUInt32LE(offset)) };
      offset += size;
    } else if (wire === 2) {
      const length = readVarint(buffer, offset);
      if (!length) throw new ProtoError("cut short");
      const end = length.next + Number(length.value);
      if (length.value > BigInt(buffer.length) || end > buffer.length) throw new ProtoError("cut short");
      value = { wire: 2, bytes: buffer.subarray(length.next, end) };
      offset = end;
    } else {
      throw new ProtoError("unsupported wire type");
    }
    const list = fields.get(field);
    if (list) list.push(value);
    else fields.set(field, [value]);
  }
  return fields;
}

export function protoNumber(fields: ProtoFields, field: number): bigint | null {
  const value = fields.get(field)?.at(-1);
  return value && value.wire !== 2 ? value.n : null;
}

export function protoBytes(fields: ProtoFields, field: number): Buffer | null {
  const value = fields.get(field)?.at(-1);
  return value && value.wire === 2 ? value.bytes : null;
}

export function protoString(fields: ProtoFields, field: number): string | null {
  return protoBytes(fields, field)?.toString("utf8") ?? null;
}

export function protoAllBytes(fields: ProtoFields, field: number): Buffer[] {
  return (fields.get(field) ?? []).flatMap(value => (value.wire === 2 ? [value.bytes] : []));
}

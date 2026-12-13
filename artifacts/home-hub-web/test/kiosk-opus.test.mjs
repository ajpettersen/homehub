// Talk's Ogg Opus clips (src/lib/kioskOpus.ts): the container must be one a
// strict reader accepts, since the server forwards it to OpenAI as is.
import assert from "node:assert/strict";
import { makeOpusHead, oggOpus } from "../src/lib/kioskOpus.ts";

// An Ogg CRC written independently (bit by bit), to check the table version.
function crcBitwise(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 24;
    for (let i = 0; i < 8; i++) crc = crc & 0x80000000 ? ((crc << 1) ^ 0x04c11db7) >>> 0 : (crc << 1) >>> 0;
  }
  return crc >>> 0;
}

function pages(bytes) {
  const out = []; let at = 0;
  while (at < bytes.length) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + at);
    assert.equal(String.fromCharCode(...bytes.subarray(at, at + 4)), "OggS", `page at ${at}`);
    const segments = bytes[at + 26];
    const lacing = bytes.subarray(at + 27, at + 27 + segments);
    const bodyLength = lacing.reduce((sum, n) => sum + n, 0);
    const length = 27 + segments + bodyLength;
    const page = bytes.slice(at, at + length);
    const stored = view.getUint32(22, true);
    page.set([0, 0, 0, 0], 22);
    assert.equal(crcBitwise(page), stored, "page CRC");
    // Packets: a lacing value under 255 ends one.
    const packets = []; let size = 0, from = at + 27 + segments;
    for (const n of lacing) { size += n; if (n < 255) { packets.push(bytes.subarray(from, from + size)); from += size; size = 0; } }
    out.push({ flags: bytes[at + 5], granule: view.getBigInt64(6, true), serial: view.getUint32(14, true), sequence: view.getUint32(18, true), packets });
    at += length;
  }
  return out;
}

const head = makeOpusHead(48000);
assert.equal(head.length, 19);
assert.equal(String.fromCharCode(...head.subarray(0, 8)), "OpusHead");
assert.equal(head[8], 1); // version
assert.equal(head[9], 1); // mono
assert.equal(new DataView(head.buffer).getUint16(10, true), 312); // pre-skip
assert.equal(new DataView(head.buffer).getUint32(12, true), 48000);

// 6 s of 20 ms packets of varied sizes, one bigger than 255 bytes.
const packets = Array.from({ length: 300 }, (_, i) => ({ data: new Uint8Array(i === 7 ? 600 : 40 + (i % 50)).fill(i % 256), samples48: 960 }));
const bytes = new Uint8Array(await oggOpus(head, packets).arrayBuffer());
const list = pages(bytes);
assert.equal(list[0].flags, 0x02, "first page starts the stream");
assert.equal(list[0].packets.length, 1);
assert.deepEqual([...list[0].packets[0]], [...head]);
assert.equal(String.fromCharCode(...list[1].packets[0].subarray(0, 8)), "OpusTags");
assert.equal(list[1].granule, 0n);
assert.equal(list.at(-1).flags, 0x04, "last page ends the stream");
list.forEach((page, i) => { assert.equal(page.sequence, i); assert.equal(page.serial, list[0].serial); });
for (const page of list.slice(2, -1)) assert.equal(page.flags, 0);
// Every packet comes back whole, in order, and the granules count 48 kHz samples.
const back = list.slice(2).flatMap(page => page.packets);
assert.equal(back.length, packets.length);
back.forEach((packet, i) => assert.deepEqual([...packet], [...packets[i].data]));
let total = 0n;
for (const page of list.slice(2)) { total += BigInt(page.packets.length * 960); assert.equal(page.granule, total); }
assert.equal(list.at(-1).granule, 300n * 960n);
// Small enough: 6 s here is well under the server's 256 KB cap for compressed clips.
assert.ok(bytes.length < 256 * 1024);
console.log(`kiosk opus tests passed (${list.length} pages)`);

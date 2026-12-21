// Times the wall screen's wake listener without a browser or a microphone: runs
// public/kiosk-wake/worker.js in Node and feeds it a recording at real-time pace.
// node dev/wake-latency.mjs <public/kiosk-wake dir> <16 kHz say wav> <chunk ms> [trials] [offset ms]
// The keywords line is the server's split of "Homie" at sensitivity 5 (wakeKeywordLine);
// make the wav with: say -o x.wav --data-format=LEI16@16000 "Hey Homie"
import fs from "node:fs"; import vm from "node:vm"; import path from "node:path";
const dir = process.argv[2], wav = process.argv[3], chunkMs = Number(process.argv[4]), trials = Number(process.argv[5] ?? 5);
const sent = [];
import { createRequire } from "node:module"; globalThis.require = createRequire(import.meta.url); globalThis.module = { exports: {} }; globalThis.__dirname = process.argv[2]; globalThis.__filename = process.argv[2] + "/x.js";
for (const k of ["readFileSync", "openSync", "existsSync", "statSync"]) { const orig = fs[k]; fs[k] = (p, ...a) => orig(typeof p === "string" && p.startsWith("file://") ? new URL(p).pathname : p, ...a); }
globalThis.self = globalThis;
globalThis.location = { href: "file://" + dir + "/worker.js", search: "" };
globalThis.postMessage = m => sent.push(m) && onMsg(m);
let onMsg = () => {};
globalThis.importScripts = (...urls) => { for (const u of urls) vm.runInThisContext(fs.readFileSync(new URL(u).pathname, "utf8"), { filename: u }); };
vm.runInThisContext(fs.readFileSync(path.join(dir, "worker.js"), "utf8"));
// Emscripten in Node reads files by path: point locateFile at the folder.
const ready = new Promise((res, rej) => { onMsg = m => { if (m.type === "ready") res(); if (m.type === "error") rej(m.message); }; });
self.onmessage({ data: { type: "keywords", keywords: "▁HO M I E :1 #0.16 @HOMIE" } });
await ready;
const buf = fs.readFileSync(wav); let at = 12, dataAt = 0, len = 0;
while (at < buf.length) { const id = buf.toString("ascii", at, at + 4); const l = buf.readUInt32LE(at + 4); if (id === "data") { dataAt = at + 8; len = l; break; } at += 8 + l + (l % 2); }
const n16 = len / 2, rate = 48000, up = new Float32Array(n16 * 3);
for (let i = 0; i < up.length; i++) up[i] = buf.readInt16LE(dataAt + Math.floor(i / 3) * 2) / 32768;
const lead = 2 + Number(process.argv[6] ?? 0) / 1000, total = new Float32Array(Math.round(3.5 * rate) + up.length); total.set(up, Math.round(lead * rate));
let last = 0; for (let i = 0; i < n16; i++) if (Math.abs(buf.readInt16LE(dataAt + i * 2)) > 600) last = i;
const nameEnd = (lead + last / 16000) * 1000; // where the speech in the recording ends
const out = [];
for (let t = 0; t < trials; t++) {
  self.onmessage({ data: { type: "reset" } });
  let wakeAt = null;
  onMsg = m => { if (m.type === "wake" && wakeAt === null) wakeAt = performance.now(); };
  const size = Math.round(rate * chunkMs / 1000), start = performance.now();
  for (let off = 0; off < total.length; off += size) {
    const end = Math.min(total.length, off + size);
    const wait = start + (end / rate) * 1000 - performance.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    self.onmessage({ data: { type: "audio", samples: total.slice(off, end), rate, at: performance.now() } });
  }
  out.push(wakeAt === null ? "missed" : Math.round(wakeAt - start - nameEnd));
}
console.log(`chunk ${chunkMs} ms: wake after name ended (ms):`, out.join(", "));
process.exit(0);

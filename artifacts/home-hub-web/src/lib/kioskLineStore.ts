import type { ShowRole } from "./kioskGameChant.ts";

// ── The shows' fixed lines, kept on the tablet for weeks ────────────────────
//
// The server's own copies of what it has said go with every deploy, and the
// screen's (lib/kioskSpeechMemory.ts) with every reload, so the same intro and
// sign-offs were bought again on many days. This keeps the sound of the fixed
// ones (lib/kioskShowFixedLines.ts, nothing else) in the browser's own
// database (IndexedDB) on the wall tablet.
//
// Only sound the server sent whole, which it had checked on both sides, is
// kept, under the exact words and the exact voice and delivery it named
// (X-Speech-Voice, with a mark of how it was made). A line plays from here only while that is still the voice
// the server says it would use now (noteLineSounds, asked every minute), so a
// changed voice, style or wording never plays old sound.
//
// Everything here may fail without anyone noticing: missing, full, broken or
// slow storage just means the line is asked for as before.

export const LINE_KEEP_MS = 60 * 24 * 60 * 60_000;
export const LINES_MAX = 250;
export const LINE_BYTES_MAX = 48 * 1024 * 1024;
/** One line at most: about 20 seconds. */
const ONE_LINE_BYTES_MAX = 24_000 * 2 * 20;
/** A read slower than this isn't waited for: the line is asked for instead. */
const READ_WAIT_MS = 250;
/** After storage failed or was too slow it's left alone for a while, so a broken one can't cost every line its wait. */
const REST_MS = 60_000;
/** A line saved this far ahead of the clock means the clock was wrong then: it isn't trusted. */
const CLOCK_SLIP_MS = 24 * 60 * 60_000;

/** 16-bit mono 24 kHz samples, as the server sends them. */
export interface KeptLine {
  key: string; bytes: number; savedAt: number; usedAt: number;
  /** What the server calls the line, to say when a show played (lib/kioskShowRecord.ts); none while it doesn't save shows. */
  id?: string;
}
/** Where lines are kept: the browser's database, or a stand-in in the test. */
export interface LineBackend {
  list(): Promise<KeptLine[]>;
  read(key: string): Promise<ArrayBuffer | null>;
  write(line: KeptLine, pcm: ArrayBuffer): Promise<void>;
  touch(line: KeptLine): Promise<void>;
  remove(keys: string[]): Promise<void>;
}

const DB_NAME = "homehub-show-lines";

function indexedDbBackend(): LineBackend | null {
  if (typeof indexedDB === "undefined") return null;
  const open = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("lines", { keyPath: "key" });
      request.result.createObjectStore("sound");
    };
    request.onsuccess = () => {
      // Never in the way of another tab clearing or changing it.
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("blocked"));
  });
  open.catch(() => undefined);
  const run = async <T>(mode: IDBTransactionMode, work: (tx: IDBTransaction) => IDBRequest<T> | null): Promise<T | undefined> => {
    const tx = (await open).transaction(["lines", "sound"], mode);
    return new Promise<T | undefined>((resolve, reject) => {
      const request = work(tx);
      tx.oncomplete = () => resolve(request?.result);
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error("aborted"));
    });
  };
  return {
    list: async () => (await run<KeptLine[]>("readonly", tx => tx.objectStore("lines").getAll())) ?? [],
    read: async key => {
      const found = await run<unknown>("readonly", tx => tx.objectStore("sound").get(key));
      return found instanceof ArrayBuffer ? found : null;
    },
    write: async (line, pcm) => { await run("readwrite", tx => { tx.objectStore("lines").put(line); tx.objectStore("sound").put(pcm, line.key); return null; }); },
    touch: async line => { await run("readwrite", tx => { tx.objectStore("lines").put(line); return null; }); },
    remove: async keys => { await run("readwrite", tx => { for (const key of keys) { tx.objectStore("lines").delete(key); tx.objectStore("sound").delete(key); } return null; }); },
  };
}

let backend: LineBackend | null | undefined;
let restUntil = 0;
/** What is kept, once read; every change goes through here and to the backend. */
let index: Map<string, KeptLine> | null = null;
let loading: Promise<Map<string, KeptLine>> | null = null;

function store(): LineBackend | null {
  if (backend === undefined) {
    try { backend = indexedDbBackend(); } catch { backend = null; }
  }
  return backend;
}

const lineKey = (sound: string, text: string) => `${sound}\n${text}`;

async function lines(from: LineBackend): Promise<Map<string, KeptLine>> {
  if (index) return index;
  loading ??= from.list().then(list => {
    index = new Map(list.filter(line => typeof line?.key === "string" && line.bytes > 0 && Number.isFinite(line.savedAt) && Number.isFinite(line.usedAt)).map(line => [line.key, line]));
    return index;
  }).finally(() => { loading = null; });
  return loading;
}

// ── Whose voice is whose now ────────────────────────────────────────────────

type Speaker = ShowRole | "homie";
let sounds: Partial<Record<Speaker, string>> = {};
/** How the server makes speech now (its model, speed and delivery wording, as a short mark): older sound never plays. */
let made: string | null = null;
/** The server saves shows for parents, and needs every line's name: one kept without isn't used, so it's asked for (and named) once more. */
let named = false;
const SOUND = /^[a-z]{1,20}(\+[a-z-]{1,20})?$/;

/** What the server says it speaks in now: Homie's `sound`, and each announcer's (GET /api/kiosk/voice/speech `show`). */
export function noteLineSounds(homie: unknown, show: unknown): void {
  const roles = show && typeof show === "object" ? show as Record<string, unknown> : {};
  const next: Partial<Record<Speaker, string>> = {};
  for (const [who, sound] of [["homie", homie], ["host", roles.host], ["cohost", roles.cohost], ["rookie", roles.rookie]] as const) {
    if (typeof sound === "string" && SOUND.test(sound)) next[who] = sound;
  }
  sounds = next;
  named = roles.saves === true;
  made = typeof roles.made === "string" && /^[0-9a-f]{12}$/.test(roles.made) ? roles.made : null;
}

/** What a line in this voice (X-Speech-Voice) is kept under now, or null when the server hasn't said how it makes them. */
export function keptAs(voice: string | null): string | null {
  return made && voice && SOUND.test(voice) ? `${made} ${voice}` : null;
}

/** A line just came back in this voice: from now on that's the one (a voice changed since the last minute's answer). */
export function noteLineSound(role: ShowRole | undefined, sound: string | null): void {
  const who = role ?? "homie";
  if (sound && SOUND.test(sound) && sounds[who] !== undefined) sounds[who] = sound;
}

export function resetLineSounds(): void {
  sounds = {};
  made = null;
  named = false;
}

/** The voice this speaker has now, or null while the server hasn't said: then nothing kept is played. */
export function lineSound(role: ShowRole | undefined): string | null {
  return keptAs(sounds[role ?? "homie"] ?? null);
}

// ── Reading and keeping ─────────────────────────────────────────────────────

/** Plays since the last tidy, written down later (keepLine, tidyLines), never while a show plays. */
const used = new Map<string, number>();

/** Opens the store ahead of a show, while its card waits, so the first line isn't kept waiting by it. */
export function warmLines(): void {
  const from = store();
  if (from) void lines(from).catch(() => undefined);
}

/** The kept sound of this exact line in the voice its speaker has now, or null (ask the server). Never throws, never slow. */
export async function keptLine(text: string, role: ShowRole | undefined, now = Date.now()): Promise<Float32Array<ArrayBuffer> | null> {
  const sound = lineSound(role);
  const from = store();
  if (!sound || !from || now < restUntil) return null;
  const key = lineKey(sound, text);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const pcm = await Promise.race([
      (async () => {
        const line = (await lines(from)).get(key);
        if (!line || (named && !line.id) || now - line.savedAt > LINE_KEEP_MS || line.savedAt > now + CLOCK_SLIP_MS) return null;
        const found = await from.read(key);
        return found && found.byteLength === line.bytes ? found : null;
      })(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("slow")), READ_WAIT_MS); }),
    ]);
    if (!pcm || lineSound(role) !== sound) return null;
    used.set(key, now);
    const view = new DataView(pcm);
    const samples = new Float32Array(pcm.byteLength / 2);
    for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
    return samples;
  } catch {
    restUntil = now + REST_MS;
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The server's name for a line keptLine() just gave. */
export function keptLineName(text: string, role: ShowRole | undefined): string | null {
  const sound = lineSound(role);
  return (sound && index?.get(lineKey(sound, text))?.id) || null;
}

/** The server has no copy of these any more, so a saved show would lack them: dropped, and asked for again the next time. */
export async function forgetLines(ids: readonly string[]): Promise<void> {
  const from = store();
  if (!from || ids.length === 0) return;
  try {
    const all = await lines(from);
    const gone = [...all.values()].filter(line => line.id !== undefined && ids.includes(line.id)).map(line => line.key);
    if (gone.length === 0) return;
    for (const key of gone) all.delete(key);
    await from.remove(gone);
  } catch {
    restUntil = Date.now() + REST_MS;
  }
}

/** Whether this line is kept already in this voice. */
export async function lineIsKept(text: string, sound: string, now = Date.now()): Promise<boolean> {
  const from = store();
  if (!from) return true;
  try {
    const line = (await lines(from)).get(lineKey(sound, text));
    return line !== undefined && (!named || line.id !== undefined) && now - line.savedAt <= LINE_KEEP_MS;
  } catch {
    return true;
  }
}

/** Keeps a line the server sent whole; `sound` is keptAs() of the voice it came in. */
export async function keepLine(text: string, sound: string | null, pieces: readonly Float32Array[], now = Date.now(), id: string | null = null): Promise<void> {
  const from = store();
  const samples = pieces.reduce((sum, piece) => sum + piece.length, 0);
  if (!from || !sound || samples === 0 || samples * 2 > ONE_LINE_BYTES_MAX || now < restUntil) return;
  try {
    const pcm = new ArrayBuffer(samples * 2);
    const view = new DataView(pcm);
    let at = 0;
    for (const piece of pieces) for (const sample of piece) { view.setInt16(at, Math.max(-32768, Math.min(32767, Math.round(sample * 32768))), true); at += 2; }
    const all = await lines(from);
    const line: KeptLine = { key: lineKey(sound, text), bytes: pcm.byteLength, savedAt: now, usedAt: now, ...(id ? { id } : {}) };
    await makeRoom(from, all, now, line);
    await from.write(line, pcm);
    all.set(line.key, line);
  } catch {
    // Full or broken: nothing is kept for a while.
    restUntil = now + REST_MS;
  }
}

/** Old lines out, then the ones not played for longest until what's left (and `coming`) fits. */
async function makeRoom(from: LineBackend, all: Map<string, KeptLine>, now: number, coming?: KeptLine): Promise<void> {
  const gone = [...all.values()].filter(line => now - line.savedAt > LINE_KEEP_MS || line.savedAt > now + CLOCK_SLIP_MS || line.key === coming?.key);
  const left = [...all.values()].filter(line => !gone.includes(line)).sort((a, b) => a.usedAt - b.usedAt);
  let bytes = left.reduce((sum, line) => sum + line.bytes, coming?.bytes ?? 0);
  let count = left.length + (coming ? 1 : 0);
  while (left.length > 0 && (count > LINES_MAX || bytes > LINE_BYTES_MAX)) {
    const oldest = left.shift()!;
    gone.push(oldest);
    bytes -= oldest.bytes;
    count--;
  }
  if (gone.length === 0) return;
  for (const line of gone) all.delete(line.key);
  await from.remove(gone.map(line => line.key));
}

/** After a show: notes which lines played (the oldest unplayed go first) and drops what's too old. */
export async function tidyLines(now = Date.now()): Promise<void> {
  const from = store();
  if (!from || now < restUntil) return;
  try {
    const all = await lines(from);
    for (const [key, at] of [...used]) {
      used.delete(key);
      const line = all.get(key);
      if (!line) continue;
      line.usedAt = at;
      await from.touch({ ...line });
    }
    await makeRoom(from, all, now);
  } catch {
    restUntil = now + REST_MS;
  }
}

/** For tests: another place to keep lines, and a fresh start. */
export function setLineBackend(next: LineBackend | null): void {
  backend = next;
  index = null;
  loading = null;
  restUntil = 0;
  used.clear();
}

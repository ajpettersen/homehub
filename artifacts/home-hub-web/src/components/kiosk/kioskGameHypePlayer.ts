import { useSyncExternalStore } from "react";
import { holdKioskSound, kioskAudioReady, keepShowLines, kioskSpeechStoppedAll, onKioskSpeechStoppedAll, playClaps, speak, stopClaps, stopSpeaking } from "@/lib/kioskAudio";
import { overlayOverShow } from "@/lib/kioskCelebrate";
import { GAME_SOUND_MS, SKOL_CLAP_AT_MS, playGameSound, prepareGameSounds, startCrowdBed, stopGameSounds } from "@/lib/kioskGameSounds";
import { tabletVoiceInUse } from "@/lib/deviceSpeech";
import { stageDown, stageJump, stageLine, stageQuiet, stageUp } from "@/lib/kioskGameStage";
import { chantKey, showEnd, type ChantGame } from "@/lib/kioskGameChant";
import {
  CLAPS_MS, GAME_HYPE_KEY, SKOL_SAY_AT_MS, TALK_OVER_MS, closingMs, holdLeftMs, hypeCovered, hypeMemoryAfterPlay, hypePlaysLeft, hypeShowLines, hypeSounds,
  hypeStepMs, hypeWindow, nextShowLine, openingMs, readHypeMemory, skolRounds, type HypeCue, type HypeFamily, type HypeLine, type HypeMemory,
} from "@/lib/kioskGameHype";
import { SAMPLE_PLAYS_KEY, hypeSampleOpen, readSamplePlays, samplePlaysLeft } from "@/lib/kioskHypeSample";
import { NEWS_NEEDS_MS, NEWS_PLAYS_KEY, newsCursors, newsPlaysAfter, newsPlaysLeft, type BitCursors } from "@/lib/kioskNewsShow";
import { isQuietHour } from "@/lib/kioskPopups";
import { forgetLines, warmLines } from "@/lib/kioskLineStore";
import { createShowRecord, sendPlayedShow, type ShowRecord } from "@/lib/kioskShowRecord";
import { isShowFixedLine } from "@/lib/kioskShowFixedLines";
import { kioskCameraOpen } from "./KioskCameraView";

// ── The game hype's player (lib/kioskGameHype.ts) ───────────────────────────
//
// One store for the wall screen: useKioskGameChant publishes the game whose
// pop-up is up (and whether Talk, a ringing timer, cooking or a PIN pad is
// going), the pop-up's "Hype us up!" button starts and stops the hype, Home's
// pill and the wake listener ("stop") read it. While it plays the screen
// counts as making sound (holdKioskSound): no cheer, chant or follow-up
// listen starts in a gap between lines, and the wake listener won't take a
// drum or a horn for the name (gameCuePlaying). It stops at once on Stop, the X, a
// plain "stop" heard by the wake listener, Talk, a ringing timer, cooking, a
// PIN pad (all through the hook's stop), its game leaving the summary (it
// started, moved, or the Sports switch went off: the hook, hypeLostItsGame), a
// camera view, any `data-kiosk-overlay` (the bus countdown, a ringing timer's
// overlay) but its own cartoon stage, 10 PM, when the night clock covers Stop, or the game's start (the
// watch below, hypeCovered).
//
// The full-screen cartoon stage (lib/kioskGameStage.ts, KioskGameStage.tsx) is
// told what's being said from here, line by line, and goes when the hype ends,
// however it ends.
//
// The family news (lib/kioskNewsShow.ts) and the one-day sample play through
// here too, as a `ChantGame` that isn't a game: each has its own hours and its
// own count of plays (otherShow), everything else is the hype's.

/** Who the hype's lines belong to in the speech queue, so stopping it drops only them. */
export const HYPE_OWNER = "hype";
/** While it plays, a camera view, a full-screen overlay or the night clock coming up stops it within this long. */
const WATCH_MS = 500;

export interface GameHypeState {
  /** Today's game while its pop-up is up (it arrived and its time isn't over: showEnd), else null. */
  game: ChantGame | null;
  /** Talk, a ringing timer, cooking or a PIN pad: a hype doesn't start. */
  busy: boolean;
  /** The game (its pop-up key) whose hype is playing now. */
  playing: string | null;
  /** Hype plays left for `game` on this screen. */
  playsLeft: number;
  /** A second show on offer beside it (the news and the one-day sample on the same morning), with its own card and pill. */
  also: ChantGame | null;
  alsoLeft: number;
}

let state: GameHypeState = { game: null, busy: false, playing: null, playsLeft: 0, also: null, alsoLeft: 0 };
const listeners = new Set<() => void>();

function set(next: Partial<GameHypeState>): void {
  const merged = { ...state, ...next };
  if ((Object.keys(merged) as Array<keyof GameHypeState>).every(key => merged[key] === state[key])) return;
  state = merged;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function readHypeMemoryNow(): HypeMemory {
  try {
    return readHypeMemory(window.localStorage.getItem(GAME_HYPE_KEY));
  } catch {
    return readHypeMemory(null);
  }
}

export function writeHypeMemory(memory: HypeMemory): void {
  try { window.localStorage.setItem(GAME_HYPE_KEY, JSON.stringify(memory)); } catch { /* private mode: this page only */ }
}

/** A show with no game behind it: when it may start, and its own count of plays (its localStorage entry in, plays left or the next entry out). */
interface OtherShow { key: string; open: (now: number) => boolean; left: (raw: string | null) => number; after: (raw: string | null) => string }
function otherShow(game: ChantGame): OtherShow | null {
  if (game.sample) {
    return { key: SAMPLE_PLAYS_KEY, open: hypeSampleOpen, left: raw => samplePlaysLeft(readSamplePlays(raw)), after: raw => JSON.stringify([...readSamplePlays(raw), Date.now()]) };
  }
  const day = game.news;
  if (day) return { key: NEWS_PLAYS_KEY, open: now => now < game.at - NEWS_NEEDS_MS, left: raw => newsPlaysLeft(raw, day), after: raw => newsPlaysAfter(raw, day, game.newsNext) };
  return null;
}
function stored(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}
/** Where the news's lists of bits are up to on this screen, for that day's show. */
export function newsCursorsNow(day: string): BitCursors {
  return newsCursors(stored(NEWS_PLAYS_KEY), day);
}
/** Plays left on this screen. A show that isn't a game keeps its own count and never touches a real game's. */
export function hypePlaysLeftNow(game: ChantGame): number {
  const other = otherShow(game);
  return other ? other.left(stored(other.key)) : hypePlaysLeft(readHypeMemoryNow(), game);
}
function countPlay(game: ChantGame): void {
  const other = otherShow(game);
  if (!other) return writeHypeMemory(hypeMemoryAfterPlay(readHypeMemoryNow(), game, Date.now()));
  try { window.localStorage.setItem(other.key, other.after(stored(other.key))); } catch { /* private mode */ }
}

function sameShow(a: ChantGame, b: ChantGame | null): boolean {
  return b !== null && chantKey(a) === chantKey(b) && a.skol === b.skol && a.at === b.at && a.early?.from === b.early?.from && a.early?.until === b.early?.until && JSON.stringify(a.show) === JSON.stringify(b.show);
}
/** The hook's word on which game's pop-up is up (and the second show beside it), and whether the screen is busy. */
export function publishGameHype(game: ChantGame | null, busy: boolean, also: ChantGame | null = null): void {
  const known = [state.game, state.also];
  const kept = (next: ChantGame | null) => next && (known.find(one => sameShow(next, one)) ?? next);
  set({ game: kept(game), busy, playsLeft: game ? hypePlaysLeftNow(game) : 0, also: kept(also), alsoLeft: also ? hypePlaysLeftNow(also) : 0 });
  // Its sounds are made while the pop-up waits, so the tap starts at once.
  for (const one of [state.game, state.also]) {
    const sounds = one && !known.includes(one) ? hypeSounds(one) : null;
    if (sounds) void prepareGameSounds(sounds.set).catch(() => undefined);
    if (one && !known.includes(one)) warmLines();
  }
}
/** The show on offer with this pop-up key, and its plays left. */
export function hypeOffered(now: GameHypeState, popupKey: string): { game: ChantGame; left: number } | null {
  if (now.game && chantKey(now.game) === popupKey) return { game: now.game, left: now.playsLeft };
  return now.also && chantKey(now.also) === popupKey ? { game: now.also, left: now.alsoLeft } : null;
}

/** The family for the hype's starting lineup (first names the summary already carries). */
let family: HypeFamily = { kids: [], parents: [] };
export function publishHypeFamily(next: HypeFamily): void {
  family = next;
}

export function useGameHype(): GameHypeState {
  return useSyncExternalStore(subscribe, () => state);
}

export function gameHypePlaying(): boolean {
  return state.playing !== null;
}

/** Bumped to stop a hype under way. */
let run = 0;
let release: (() => void) | null = null;
/** Lets go of whatever the hype is waiting for (a cue, a beat) the moment it stops. */
let halt: () => void = () => undefined;
let halted: Promise<void> = Promise.resolve();

/** Drum, horn and arena cues under way (not the quiet crowd under the talk). */
let cues = 0;
/** So the wake listener doesn't take one for its name; "stop" still ends the hype through them. */
export function gameCuePlaying(): boolean {
  return cues > 0;
}

/** Stops the hype at once (no closing claps). */
export function stopGameHype(): void {
  run++;
  if (state.playing === null && !release) return;
  halt();
  stopSpeaking(HYPE_OWNER);
  stopClaps();
  stopGameSounds();
  release?.();
  release = null;
  stageDown();
  set({ playing: null });
}

/**
 * The "Hype us up!" button: an opener (claps, or the team's sound set), the
 * family's lineup and the pregame show supplied for this game (two
 * announcers, up to a few minutes) or the usual script (about a minute), each
 * line asked for while the ones before play, then a big finish; over by the
 * time the game starts. Call it in the tap, so sound that was held back until a touch can start. A play counts
 * when it starts (so a stop or a reload still counts it); none starts while
 * the screen is busy, outside its time (hypeWindow), in quiet hours or with no
 * plays left. With two shows on offer, `popupKey` says which; starting one
 * ends the other.
 */
export async function startGameHype(popupKey?: string): Promise<void> {
  const game = popupKey ? hypeOffered(state, popupKey)?.game : state.game;
  if (!game || state.playing === chantKey(game) || state.busy) return;
  const other = otherShow(game);
  if (!(other ? other.open(Date.now()) : hypeWindow(game, Date.now()) === "open") || isQuietHour(new Date())) return;
  if (hypePlaysLeftNow(game) <= 0) return;
  if (state.playing !== null) stopGameHype();
  const token = ++run;
  // Stop shows at once; sound may need a moment to be allowed.
  set({ playing: chantKey(game) });
  const ready = await kioskAudioReady();
  if (run !== token) return;
  if (!ready && !tabletVoiceInUse()) {
    set({ playing: null });
    return;
  }
  countPlay(game);
  set({ playsLeft: state.game ? hypePlaysLeftNow(state.game) : 0, alsoLeft: state.also ? hypePlaysLeftNow(state.also) : 0 });
  // The chant gives way (its own stop check sees the hype playing, so it adds no claps).
  stopSpeaking("chant");
  stopClaps();
  release = holdKioskSound();
  stageUp(game);
  halted = new Promise(resolve => { halt = resolve; });
  // Talk starting stops every line at once, a moment before the hook hears it's busy: that ends the hype too.
  const allStops = kioskSpeechStoppedAll();
  const stopped = () => run !== token || kioskSpeechStoppedAll() !== allStops;
  const unlisten = onKioskSpeechStoppedAll(() => { if (run === token) stopGameHype(); });
  const watch = window.setInterval(() => {
    if (stopped()) window.clearInterval(watch);
    // Anything that covers Stop (an overlay, a camera, the night clock from 10 PM), and the end of its time (the game's start, or sooner for an early show), ends it at once.
    else if (Date.now() >= showEnd(game) || hypeCovered(new Date(), overlayOverShow(), kioskCameraOpen())) stopGameHype();
  }, WATCH_MS);
  // What it does and when, so a parent can watch it again (lib/kioskShowRecord.ts).
  const record = createShowRecord(game);
  let toItsEnd = false;
  try {
    await playHype(game, stopped, record);
    toItsEnd = !stopped();
  } finally {
    const played = record.finish(toItsEnd);
    unlisten();
    window.clearInterval(watch);
    // Over, or everything was stopped: let go (a stopGameHype in between already did).
    if (run === token) stopGameHype();
    // In the background, a little later: the server is told what played, and the fixed lines' sound is put away
    // (never while another show plays).
    window.setTimeout(() => void (async () => {
      const forget = played ? await sendPlayedShow(played) : [];
      if (state.playing !== null) return;
      await forgetLines(forget);
      await keepShowLines(() => state.playing === null);
    })().catch(() => undefined), KEEP_AFTER_MS);
  }
}

const KEEP_AFTER_MS = 5_000;

const sleep = (ms: number) => new Promise<void>(resolve => { window.setTimeout(resolve, ms); });

/** Plays a cue; resolves `overMs` before it's over (talk may begin over its tail), or as soon as the hype stops. Never hangs. */
async function cue(name: HypeCue, record: ShowRecord, overMs = 0): Promise<void> {
  cues += 1;
  record.cue(name, GAME_SOUND_MS[name]);
  const played = playGameSound(name).catch(() => undefined);
  // The longest it can take, with time to be made the first time.
  const whole = Promise.race([played, halted, sleep(GAME_SOUND_MS[name] + 3_000)]).finally(() => { cues -= 1; });
  await (overMs > 0 ? Promise.race([whole, sleep(GAME_SOUND_MS[name] - overMs)]) : whole);
}

/** Lines asked for beyond the one being said, so a short one ("Be loud!") never leaves the next one still being made. */
const LINES_AHEAD = 2;

/**
 * The opener, the lines (two always asked for ahead, so each follows the one
 * before like people talking), then the finish: claps twice, or the arena's
 * big close, or the Vikings' drum rounds with "Skol!" on the clap and the horn.
 * With little time left before the start it goes straight to the last line,
 * and leaves out what doesn't fit after it.
 */
async function playHype(game: ChantGame, stopped: () => boolean, record: ShowRecord): Promise<void> {
  const lines = hypeShowLines(game, family, Math.random);
  const sounds = hypeSounds(game);
  const skols = skolRounds(game);
  const closing = closingMs(game);
  const msLeft = () => showEnd(game) - Date.now();
  const beganAt = Date.now();
  let openerOver = false;
  /** Queued and not yet over: how long each takes, and when it began. */
  const queued: Array<{ ms: number; beganAt: number | null }> = [];
  const ahead = () => queued.reduce(
    (sum, line) => sum + (line.beganAt === null ? line.ms : Math.max(0, line.ms - (Date.now() - line.beganAt))),
    openerOver ? 0 : Math.max(0, openingMs(game) - (Date.now() - beganAt)),
  );
  const said: Promise<void>[] = [];
  let next = 0;
  /** The line being said, and when its words came up. */
  let showing: { line: HypeLine; at: number } | null = null;
  let beatOver: Promise<void> = Promise.resolve();

  // Asked for with the last line, so both voices' "Skol!" is here before the drums.
  const queueSkols = () => {
    for (let i = 0; i < skols; i++) {
      let shown = 0;
      const before = async () => {
        await beatOver;
        if (stopped() || msLeft() < GAME_SOUND_MS["viking-skol-beat"]) return false;
        beatOver = cue("viking-skol-beat", record);
        shown = stageLine({ who: "all", text: "Skol!" }, false);
        await Promise.race([sleep(SKOL_SAY_AT_MS), halted]);
        // Everyone is up as the clap and the shout land.
        if (!stopped()) window.setTimeout(() => { if (!stopped()) { stageJump(); record.jump(); } }, SKOL_CLAP_AT_MS - SKOL_SAY_AT_MS);
        return !stopped();
      };
      const role = game.show ? (i % 2 ? "cohost" as const : "host" as const) : undefined;
      const names: Array<string | null> = [];
      let noted: { over(): void } | null = null;
      const done = speak("Skol!", HYPE_OWNER, heardAt => {
        if (stopped()) return;
        shown = stageLine({ who: "all", text: "Skol!" });
        noted = record.line(names, "all", false, heardAt);
      }, { prefetch: true, purpose: "hype", role, before, keep: true, names });
      said.push(done);
      void done.then(() => { stageQuiet(shown); noted?.over(); });
    }
  };

  const fill = (after?: Promise<unknown>) => {
    while (next < lines.length && !stopped() && queued.filter(line => line.beganAt === null).length < LINES_AHEAD) {
      const index = nextShowLine(lines, next, msLeft(), closing, ahead());
      next = index === null ? lines.length : index + 1;
      if (index !== null) {
        const line = lines[index];
        const entry: { ms: number; beganAt: number | null } = { ms: hypeStepMs(line), beganAt: null };
        queued.push(entry);
        const { cue: sting, pauseMs: pause } = line;
        const lead = sting ? async () => { entry.beganAt = Date.now(); await cue(sting, record, TALK_OVER_MS); return !stopped(); }
          // A quiet moment (before a trivia answer): Stop still ends it at once.
          : pause ? async () => { entry.beganAt = Date.now(); await Promise.race([sleep(pause), halted]); return !stopped(); } : undefined;
        // A line that's held (a joke's punchline) keeps the stage until its time is up; Stop still ends it at once.
        const held = index > 0 && lines[index - 1].holdMs !== undefined;
        const before = !held ? lead : async () => {
          const left = holdLeftMs(showing?.line, showing?.at ?? null, Date.now());
          if (left > 0) await Promise.race([sleep(left), halted]);
          return !stopped() && (lead ? lead() : true);
        };
        // On the stage while it's heard. The usual scripts have no role: Penny calls them.
        let shown = 0;
        const names: Array<string | null> = [];
        let noted: { over(): void } | null = null;
        const done = speak(line.text, HYPE_OWNER, heardAt => {
          entry.beganAt ??= Date.now();
          if (!stopped()) {
            shown = stageLine({ who: line.role ?? "host", text: line.text, lineup: line.lineup });
            noted = record.line(names, line.role ?? "host", line.lineup === true, heardAt);
            if (index === lines.length - 1) record.lastLine();
          }
          showing = { line, at: Date.now() };
          fill();
        }, { prefetch: true, purpose: game.news ? "news" : "hype", role: line.role, after, before, keep: isShowFixedLine(line.text, family.name), names });
        said.push(done);
        // Over, or it never made a sound: either way the next may go.
        void done.then(() => { stageQuiet(shown); noted?.over(); queued.splice(queued.indexOf(entry), 1); fill(); });
      }
      if (next >= lines.length) queueSkols();
    }
  };

  const claps = () => { record.cue("claps", CLAPS_MS); return playClaps(); };
  const opening = sounds ? cue(sounds.open, record, TALK_OVER_MS) : claps();
  fill(opening);
  await opening;
  openerOver = true;
  if (stopped()) return;
  const quietCrowd = sounds?.crowd ? startCrowdBed() : null;
  const crowd = quietCrowd ? record.cue("crowd-bed", 600_000) : null;
  // It grows as lines are queued.
  for (let i = 0; i < said.length; i++) await said[i];
  await beatOver;
  quietCrowd?.();
  crowd?.over();
  if (stopped()) return;
  stageJump();
  record.jump();
  if (sounds) {
    if (msLeft() >= GAME_SOUND_MS[sounds.close]) await cue(sounds.close, record);
    return;
  }
  await claps();
  if (!stopped()) await claps();
}

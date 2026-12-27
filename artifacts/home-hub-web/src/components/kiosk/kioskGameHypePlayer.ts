import { useSyncExternalStore } from "react";
import { holdKioskSound, kioskAudioReady, kioskSpeechStoppedAll, playClaps, speak, stopClaps, stopSpeaking } from "@/lib/kioskAudio";
import { overlayUp } from "@/lib/kioskCelebrate";
import { tabletVoiceInUse } from "@/lib/deviceSpeech";
import { chantKey, type ChantGame } from "@/lib/kioskGameChant";
import {
  CLOSING_ROUND_MS, GAME_HYPE_KEY, hypeCovered, hypeMemoryAfterPlay, hypePlaysLeft, hypeShowLines, hypeWindow, nextShowLine, readHypeMemory, skolRounds, type HypeFamily,
  type HypeLine, type HypeMemory,
} from "@/lib/kioskGameHype";
import { isQuietHour } from "@/lib/kioskPopups";
import { kioskCameraOpen } from "./KioskCameraView";

// ── The game hype's player (lib/kioskGameHype.ts) ───────────────────────────
//
// One store for the wall screen: useKioskGameChant publishes the game whose
// pop-up is up (and whether Talk, a ringing timer, cooking or a PIN pad is
// going), the pop-up's "Hype us up!" button starts and stops the hype, Home's
// pill and the wake listener ("stop") read it. While it plays the screen
// counts as making sound (holdKioskSound): no cheer, chant or follow-up
// listen starts in a gap between lines. It stops at once on Stop, the X, a
// plain "stop" heard by the wake listener, Talk, a ringing timer, cooking, a
// PIN pad (all through the hook's stop), its game leaving the summary (it
// started, moved, or the Sports switch went off: the hook, hypeLostItsGame), a
// camera view, any `data-kiosk-overlay` (the bus countdown, a ringing timer's
// overlay), 10 PM, when the night clock covers Stop, or the game's start (the
// watch below, hypeCovered).

/** Who the hype's lines belong to in the speech queue, so stopping it drops only them. */
export const HYPE_OWNER = "hype";
/** While it plays, a camera view, a full-screen overlay or the night clock coming up stops it within this long. */
const WATCH_MS = 500;

export interface GameHypeState {
  /** Today's game while its pop-up is up (it arrived and the game hasn't started), else null. */
  game: ChantGame | null;
  /** Talk, a ringing timer, cooking or a PIN pad: a hype doesn't start. */
  busy: boolean;
  /** The game (its pop-up key) whose hype is playing now. */
  playing: string | null;
  /** Hype plays left for `game` on this screen. */
  playsLeft: number;
}

let state: GameHypeState = { game: null, busy: false, playing: null, playsLeft: 0 };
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

/** The hook's word on which game's pop-up is up, and whether the screen is busy. */
export function publishGameHype(game: ChantGame | null, busy: boolean): void {
  const same = game && state.game && chantKey(game) === chantKey(state.game) && game.skol === state.game.skol
    && JSON.stringify(game.show) === JSON.stringify(state.game.show);
  set({ game: same ? state.game : game, busy, playsLeft: game ? hypePlaysLeft(readHypeMemoryNow(), game) : 0 });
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

/** Stops the hype at once (no closing claps). */
export function stopGameHype(): void {
  run++;
  if (state.playing === null && !release) return;
  stopSpeaking(HYPE_OWNER);
  stopClaps();
  release?.();
  release = null;
  set({ playing: null });
}

/**
 * The "Hype us up!" button: claps, the family's lineup, then the pregame show
 * supplied for this game (Homie and a co-host, up to about three minutes) or
 * the usual script (about a minute), each line asked for while the one before
 * plays, then claps again; over by the time the game starts. Call it in
 * the tap, so sound that was held back until a touch can start. A play counts
 * when it starts (so a stop or a reload still counts it); none starts while
 * the screen is busy, outside the fifteen minutes, in quiet hours or with no
 * plays left.
 */
export async function startGameHype(): Promise<void> {
  const game = state.game;
  if (!game || state.playing !== null || state.busy) return;
  if (hypeWindow(game, Date.now()) !== "open" || isQuietHour(new Date())) return;
  if (hypePlaysLeft(readHypeMemoryNow(), game) <= 0) return;
  const token = ++run;
  // Stop shows at once; sound may need a moment to be allowed.
  set({ playing: chantKey(game) });
  const ready = await kioskAudioReady();
  if (run !== token) return;
  if (!ready && !tabletVoiceInUse()) {
    set({ playing: null });
    return;
  }
  const memory = hypeMemoryAfterPlay(readHypeMemoryNow(), game, Date.now());
  writeHypeMemory(memory);
  set({ playsLeft: hypePlaysLeft(memory, game) });
  // The chant gives way (its own stop check sees the hype playing, so it adds no claps).
  stopSpeaking("chant");
  stopClaps();
  release = holdKioskSound();
  // Talk starting stops every line at once, a moment before the hook hears it's busy: that ends the hype too.
  const allStops = kioskSpeechStoppedAll();
  const stopped = () => run !== token || kioskSpeechStoppedAll() !== allStops;
  const watch = window.setInterval(() => {
    if (stopped()) window.clearInterval(watch);
    // Anything that covers Stop (an overlay, a camera, the night clock from 10 PM), and the game's start, ends it at once.
    else if (Date.now() >= game.at || hypeCovered(new Date(), overlayUp(), kioskCameraOpen())) stopGameHype();
  }, WATCH_MS);
  try {
    await playHype(hypeShowLines(game, family), stopped, skolRounds(game), () => game.at - Date.now());
  } finally {
    window.clearInterval(watch);
    // Over, or everything was stopped: let go (a stopGameHype in between already did).
    if (run === token) stopGameHype();
  }
}

/**
 * Claps, each line queued as the one before starts (so its audio is made
 * meanwhile), then claps twice (the Vikings: claps and "Skol!", a few rounds).
 * With little time left before the start it goes straight to the last line,
 * and leaves out what doesn't fit after it.
 */
async function playHype(lines: HypeLine[], stopped: () => boolean, skols: number, msLeft: () => number): Promise<void> {
  const said: Promise<void>[] = [];
  const closingMs = Math.max(1, skols) * CLOSING_ROUND_MS;
  let upTo = -1;
  const queue = (from: number, after?: Promise<unknown>) => {
    if (from <= upTo || stopped()) return;
    const index = nextShowLine(lines, from, msLeft(), closingMs);
    // Nothing more fits, or it was the last: later calls for the lines before it do nothing.
    upTo = index ?? lines.length;
    if (index === null) return;
    const { text, role } = lines[index];
    // The next line is queued at this one's first sound, or when it ends if it never made one.
    const done = speak(text, HYPE_OWNER, () => queue(index + 1), { prefetch: true, purpose: "hype", role, after });
    said.push(done);
    void done.then(() => queue(index + 1));
  };
  const opening = playClaps();
  queue(0, opening);
  await opening;
  for (let i = 0; i < said.length; i++) await said[i];
  for (let i = 0; i < skols; i++) {
    if (stopped() || msLeft() < CLOSING_ROUND_MS) return;
    await speak("Skol!", HYPE_OWNER, undefined, { prefetch: true, purpose: "hype", after: playClaps() });
  }
  if (stopped()) return;
  await playClaps();
  if (stopped() || skols > 0) return;
  await playClaps();
}

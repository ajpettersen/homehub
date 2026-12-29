import { useEffect, useRef } from "react";

// When the wall screens ask HomeHub what's playing. The Music tab, Home's Music
// tile, the gym's resting view and the Sonos rooms all go through here, so they
// ask quickly while someone is using the screen or something just changed, and
// slowly otherwise. Never from a hidden page. (They used to ask every 4 s, day
// and night, resting clock included, and Spotify told HomeHub to slow down.)
//
// This only decides when the screen asks HomeHub. How often HomeHub asks
// Spotify is the server's (api-server lib/kioskMusic.ts MUSIC_POLL); the screen
// tells it when nobody has touched it for a while (`idle=1`).

/** Just after a Pause, Play, skip or a voice command: the speakers take a moment to catch up. */
export const CHANGED_FOR_MS = 12_000;
const CHANGED_MS = 3_000;
/** The first look after a change. */
const AFTER_CHANGE_MS = 700;
/** Touched this recently: in use. */
export const IN_USE_FOR_MS = 2 * 60_000;
/** Untouched this long: most likely the resting or night clock, with nobody watching. */
const ASLEEP_AFTER_MS = 20 * 60_000;
/** A touch after this long untouched looks again at once. */
const WAKE_AFTER_MS = 30_000;

/** A look HomeHub hasn't answered by now is given up, so a hung one can't stop the looking (one at a time). */
export const MUSIC_POLL_TIMEOUT_MS = 15_000;

let touchedAt = Date.now();
let changedAt = -Infinity;
let listening = false;
interface Poller { run: () => void; plan: (delay?: number) => void }
const pollers = new Set<Poller>();

const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

/** How long until the next look. */
export function musicPollDelay(playing: boolean, now = Date.now()): number {
  if (now - changedAt < CHANGED_FOR_MS) return CHANGED_MS;
  const untouched = now - touchedAt;
  if (untouched < IN_USE_FOR_MS) return playing ? 5_000 : 10_000;
  if (untouched < ASLEEP_AFTER_MS) return playing ? 10_000 : 15_000;
  return playing ? 15_000 : 30_000;
}

/** What the server is told with each look; `choosing`: the speakers matter now (the Music tab just opened, or its places are open). */
export function musicPollQuery(choosing = false, now = Date.now()): string {
  if (choosing) return "?choosing=1";
  return now - touchedAt < IN_USE_FOR_MS ? "" : "?idle=1";
}

/** Someone touched the screen. */
export function noteMusicTouch(now = Date.now()): void {
  const woke = now - touchedAt >= WAKE_AFTER_MS;
  touchedAt = now;
  if (woke) for (const poller of [...pollers]) poller.run();
}

/** Music was just started, stopped or changed from here (a button or voice): look again soon, a few times. */
export function noteMusicCommand(now = Date.now()): void {
  changedAt = now;
  for (const poller of [...pollers]) poller.plan(AFTER_CHANGE_MS);
}

function onVisible(): void {
  if (!hidden()) for (const poller of [...pollers]) poller.run();
}
const onTouch = () => noteMusicTouch();

function listen(): void {
  if (listening || typeof document === "undefined") return;
  listening = true;
  // Capture: a button that stops the event still counts as someone being here.
  document.addEventListener("pointerdown", onTouch, { capture: true, passive: true });
  document.addEventListener("keydown", onTouch, { capture: true, passive: true });
  document.addEventListener("visibilitychange", onVisible);
}

/** Looks now, then goes on looking until the returned function is called. One look at a time. */
export function startMusicPoll(load: () => Promise<void>, playing: () => boolean): () => void {
  listen();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let looking = false;
  /** Something changed while a look was on its way: that one may be from before it. */
  let again: number | null = null;
  const plan = (delay = musicPollDelay(playing())) => {
    if (stopped) return;
    if (looking) { again = delay; return; }
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(run, delay);
  };
  const run = () => {
    if (stopped || hidden()) return;
    if (looking) { again = 0; return; }
    if (timer !== null) clearTimeout(timer);
    looking = true;
    again = null;
    void load().catch(() => undefined).then(() => {
      looking = false;
      const next = again;
      again = null;
      plan(next ?? undefined);
    });
  };
  const poller = { run, plan };
  pollers.add(poller);
  run();
  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    pollers.delete(poller);
  };
}

/** `load` must keep its identity between renders (useCallback); a new one looks at once. */
export function useMusicPoll(load: () => Promise<void>, enabled: boolean, playing: boolean): void {
  const isPlaying = useRef(playing);
  isPlaying.current = playing;
  useEffect(() => (enabled ? startMusicPoll(load, () => isPlaying.current) : undefined), [load, enabled]);
}

/** Tests only. */
export function resetMusicPolling(now = Date.now()): void {
  touchedAt = now;
  changedAt = -Infinity;
}

// The wall screen's two celebrations (owner's ask, 2026-12-15):
//  - a star burst when a kid earns stars at the screen (a chore Done, a
//    routine finished, Give stars): about 1.5 s of stars flying from where it
//    happened to that kid's stars chip, or rising and fading when no chip is
//    on screen (components/kiosk/KioskStarBurst.tsx);
//  - "Everyone's ready!" the first time on a school morning that every
//    morning routine is done (components/kiosk/KioskReadyCelebration.tsx).
// Both are calmer with prefers-reduced-motion (no flight, no confetti) and
// while the tablet is warm (fewer pieces), and neither starts while a ringing
// timer, the PIN pad (exit or Give stars), a camera or the departure
// takeover is up: those mark themselves with `data-kiosk-overlay`.
// Everything here is pure or a tiny event bus, so it can be tested in Node.

/** How long a burst flies. */
export const BURST_MS = 1_500;
/** How long "Everyone's ready!" stays unless tapped away. */
export const READY_MS = 4_500;
/** A celebration waiting behind an overlay gives up after this long (a burst is about the moment). */
export const BURST_WAIT_MS = 8_000;

export interface Calm { reduced: boolean; warm: boolean }

/** Stars in one burst: a few more for a bigger number, never a crowd. None with reduced motion (the "+N ★" stays). */
export function burstStarCount(stars: number, calm: Calm): number {
  if (calm.reduced || stars <= 0) return 0;
  const count = Math.min(12, 5 + Math.floor(Math.max(0, stars) / 5));
  return calm.warm ? Math.min(4, count) : count;
}

/** Confetti pieces for "Everyone's ready!". */
export function confettiCount(calm: Calm): number {
  return calm.reduced ? 0 : calm.warm ? 12 : 42;
}

/** A small seeded random (mulberry32), so a burst's shape can be tested and doesn't need Math.random. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Point { x: number; y: number }
export interface StarPath { delay: number; size: number; spread: Point; end: Point; turn: number }

/**
 * Each star leaves `from`, fans out by `spread`, then curves to `to` (or,
 * with no target, rises about 160 px and fades). Transforms and opacity only.
 */
export function burstPaths(count: number, from: Point, to: Point | null, seed: number): StarPath[] {
  const random = seeded(seed);
  return Array.from({ length: count }, (_, index) => {
    const angle = (index / Math.max(1, count)) * Math.PI * 2 + random() * 0.6;
    const reach = 40 + random() * 50;
    const spread = { x: Math.cos(angle) * reach, y: Math.sin(angle) * reach - 20 };
    const end = to
      ? { x: to.x - from.x, y: to.y - from.y }
      : { x: spread.x * 0.6, y: -140 - random() * 60 };
    return { delay: Math.round(random() * 160), size: 22 + Math.round(random() * 14), spread, end, turn: Math.round((random() - 0.5) * 300) };
  });
}

/** localStorage key for "Everyone's ready!" shown on this local day. */
export const READY_SHOWN_KEY = "homehub.kiosk.readyCelebrated";

/** Whether to celebrate now: on a school morning, everyone done, not yet shown today. */
export function shouldCelebrateReady(args: { schoolMorning: boolean; allDone: boolean; shownOn: string | null; today: string }): boolean {
  return args.schoolMorning && args.allDone && args.shownOn !== args.today;
}

/** Something that must never be covered or interrupted (a ringing timer, a PIN pad, a camera, the bus takeover). */
export function overlayUp(doc: { querySelector: (selector: string) => unknown } | null = typeof document === "undefined" ? null : document): boolean {
  return !!doc?.querySelector("[data-kiosk-overlay]");
}

/** The same for the pregame show itself: its own cartoon stage is an overlay to everything else, and must not end the show. */
export function overlayOverShow(doc: { querySelector: (selector: string) => unknown } | null = typeof document === "undefined" ? null : document): boolean {
  return !!doc?.querySelector("[data-kiosk-overlay]:not([data-kiosk-stage])");
}

// ── the burst's event bus ────────────────────────────────────────────────────

export interface BurstRequest {
  /** The kid's member id, when known (chores, Give stars). */
  kidId?: string | null;
  /** The kid's name, when that's all there is (routines). */
  kidName?: string | null;
  stars: number;
  /** Where it flies from; else where the screen was last tapped; else the middle. */
  from?: Point | null;
}

type Listener = (request: BurstRequest & { from: Point }) => void;
const listeners = new Set<Listener>();
let lastTap: Point | null = null;

/** The wall screen's root calls this on every tap, so a burst starts under the finger. */
export function noteTap(point: Point): void {
  lastTap = point;
}

export function celebrateStars(request: BurstRequest): void {
  if (!(request.stars > 0)) return;
  const middle = typeof window === "undefined" ? { x: 0, y: 0 } : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  const from = request.from ?? lastTap ?? middle;
  for (const listener of listeners) listener({ ...request, from });
}

export function onStarBurst(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** First name, lowercased: how a stars chip is found from a routine's kid name. */
export function starsChipName(name: string): string {
  return name.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
}

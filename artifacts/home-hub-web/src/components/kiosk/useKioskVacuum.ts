// The vacuum on the kitchen wall screen (GET /api/kiosk/vacuum): what's going
// now, for the pop-up and Home's pill, and the card's Pause, Resume and Send
// home (POST /api/kiosk/vacuum/:key/pause|resume|home). Starting a clean stays
// voice and the app.
//
// One reader for the whole page (pages/Kiosk.tsx calls useKioskVacuumPoll);
// the pop-up and the pill read the same store. It asks the server every
// minute while nothing is going and every 30 s while a vacuum is, never while
// the page is hidden or the night clock's hours are on (Kiosk passes
// `enabled` false then). The server answers from its own cache and reads the
// vacuum itself at most every 5 minutes idle, 45 s while it's going. After a
// voice command (nudgeKioskVacuum) or a button, it asks once more 9 s later,
// once the vacuum has had time to change: one extra ask, never a loop.

import { useEffect, useSyncExternalStore } from "react";
import type { WallVacuumAction, WallVacuumLike, WallVacuumPhase, WallVacuumsLike } from "@/lib/kioskPopups";

export const VACUUM_IDLE_POLL_MS = 60_000;
export const VACUUM_GOING_POLL_MS = 30_000;
/** After a command: ask again once the server reads the vacuum again (8 s after it). */
export const VACUUM_NUDGE_MS = 9_000;
/** A failing server: the last answer is kept this long, then nothing is shown (no "cleaning" left up for hours). */
export const VACUUM_KEEP_MS = 10 * 60_000;
/** What a button did is shown at once and kept against older answers this long (the vacuum takes a moment to change). */
export const VACUUM_HOLD_MS = 8_000;
const GIVE_UP_MS = 20_000;

const PHASES: ReadonlySet<string> = new Set<WallVacuumPhase>(["cleaning", "paused", "returning", "washing", "emptying", "charging", "stuck"]);
const ACTIONS: readonly WallVacuumAction[] = ["pause", "resume", "home"];
const KEY = /^[A-Za-z0-9_-]{22}$/;
const NOTHING: WallVacuumsLike = { vacuums: [] };

function words(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max ? value.trim() : null;
}

/** The server's answer, checked (at most 4 vacuums, the fields the card shows); null when it isn't one. Exported for tests. */
export function readVacuumAnswer(value: unknown): WallVacuumsLike | null {
  if (!value || typeof value !== "object" || !Array.isArray((value as { vacuums?: unknown }).vacuums)) return null;
  const vacuums: WallVacuumLike[] = [];
  for (const item of (value as { vacuums: unknown[] }).vacuums.slice(0, 4)) {
    const v = item as Partial<Record<keyof WallVacuumLike, unknown>> | null;
    if (!v || typeof v.key !== "string" || !KEY.test(v.key) || typeof v.phase !== "string" || !PHASES.has(v.phase)) continue;
    const battery = typeof v.battery === "number" && Number.isFinite(v.battery) && v.battery >= 0 && v.battery <= 100 ? Math.round(v.battery) : null;
    const rooms = Array.isArray(v.rooms) ? v.rooms.map(room => words(room, 40)).filter((room): room is string => room !== null).slice(0, 8) : [];
    const can = Array.isArray(v.can) ? ACTIONS.filter(action => (v.can as unknown[]).includes(action)) : [];
    vacuums.push({ key: v.key, name: words(v.name, 40), phase: v.phase as WallVacuumPhase, battery, rooms, help: words(v.help, 80), can });
  }
  return { vacuums };
}

// ── The store ───────────────────────────────────────────────────────────────

let current: WallVacuumsLike | null = null;
let lastOkAt = 0;
/** What a button just did, shown until the vacuum has had time to change. */
let hold: { key: string; phase: WallVacuumPhase; can: WallVacuumAction[]; until: number } | null = null;
const listeners = new Set<() => void>();

function publish(next: WallVacuumsLike | null): void {
  current = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** An answer with a button's result laid over it while that's fresh. Exported for tests. */
export function withHold(answer: WallVacuumsLike, held: typeof hold, now: number): WallVacuumsLike {
  if (!held || now >= held.until) return answer;
  return { vacuums: answer.vacuums.map(vacuum => vacuum.key === held.key ? { ...vacuum, phase: held.phase, can: held.can } : vacuum) };
}

/** What a button's success means at once, before the vacuum says so: paused, cleaning again, or on its way home. */
export function afterAction(action: WallVacuumAction): { phase: WallVacuumPhase; can: WallVacuumAction[] } {
  if (action === "pause") return { phase: "paused", can: ["resume", "home"] };
  if (action === "resume") return { phase: "cleaning", can: ["pause", "home"] };
  return { phase: "returning", can: [] };
}

/** The vacuums going now (null until the first answer), for the pop-up and Home's pill. */
export function useKioskVacuums(): WallVacuumsLike | null {
  return useSyncExternalStore(subscribe, () => current);
}

// ── Asking ──────────────────────────────────────────────────────────────────

let poller: { nudge: () => void } | null = null;

/** After a voice command that may have moved the vacuum: one more ask, 9 s from now (a second nudge replaces the first). */
export function nudgeKioskVacuum(): void {
  poller?.nudge();
}

/** Asks the server while `enabled` (paired, outside the night clock's hours) and the page is visible. Call once, in Kiosk. */
export function useKioskVacuumPoll(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) {
      // The night clock's hours (or not paired yet): nothing shown, nothing asked. At 6 AM it asks at once.
      hold = null;
      publish(null);
      return;
    }
    let stopped = false;
    let timer = 0;
    let nudgeTimer = 0;
    let request: AbortController | null = null;
    const going = () => (current?.vacuums.length ?? 0) > 0;
    const later = (ms: number) => {
      window.clearTimeout(timer);
      if (!stopped) timer = window.setTimeout(() => void ask(), ms);
    };
    const ask = async () => {
      if (stopped || request) return;
      // Hidden (a parent's computer, the tablet asleep): nothing until it's shown again (onVisibility asks then).
      if (document.visibilityState !== "visible") return;
      request = new AbortController();
      const giveUp = window.setTimeout(() => request?.abort(), GIVE_UP_MS);
      try {
        const response = await fetch("/api/kiosk/vacuum", { cache: "no-store", signal: request.signal });
        const answer = response.ok ? readVacuumAnswer(await response.json()) : null;
        if (!stopped && answer) {
          lastOkAt = Date.now();
          publish(withHold(answer, hold, Date.now()));
        } else if (!stopped && (response.status === 401 || response.status === 403)) {
          // Not this screen's (unpaired, the gym screen): nothing to show.
          publish(NOTHING);
        }
      } catch {
        // Offline, or given up: the next ask.
      } finally {
        window.clearTimeout(giveUp);
        request = null;
      }
      if (!stopped && current && current.vacuums.length > 0 && Date.now() - lastOkAt > VACUUM_KEEP_MS) publish(NOTHING);
      later(going() ? VACUUM_GOING_POLL_MS : VACUUM_IDLE_POLL_MS);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") { window.clearTimeout(timer); void ask(); }
      else window.clearTimeout(timer);
    };
    document.addEventListener("visibilitychange", onVisibility);
    poller = {
      nudge: () => {
        window.clearTimeout(nudgeTimer);
        nudgeTimer = window.setTimeout(() => { window.clearTimeout(timer); void ask(); }, VACUUM_NUDGE_MS);
      },
    };
    void ask();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      window.clearTimeout(nudgeTimer);
      request?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
      poller = null;
    };
  }, [enabled]);
}

export type VacuumSendResult = { ok: true } | { ok: false; message: string };

const TRY_AGAIN = "Couldn't reach the vacuum. Try again in a little while.";

/** A button on the vacuum's card: Pause, Resume or Send home. Shows what it did at once, then asks again in 9 s. */
export async function sendKioskVacuum(key: string, action: WallVacuumAction): Promise<VacuumSendResult> {
  if (!KEY.test(key) || !ACTIONS.includes(action)) return { ok: false, message: TRY_AGAIN };
  try {
    const response = await fetch(`/api/kiosk/vacuum/${key}/${action}`, { method: "POST", cache: "no-store" });
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: unknown } | null;
      // The server's own fixed sentences (routes/kioskVacuum.ts), never Roborock's words.
      return { ok: false, message: words(body?.error, 120) ?? TRY_AGAIN };
    }
    hold = { key, ...afterAction(action), until: Date.now() + VACUUM_HOLD_MS };
    if (current) publish(withHold(current, hold, Date.now()));
    nudgeKioskVacuum();
    return { ok: true };
  } catch {
    return { ok: false, message: TRY_AGAIN };
  }
}

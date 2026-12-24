// Someone at the door, or motion at a camera (GET /api/kiosk/ring/doorbell). The server remembers what
// Ring's push (or the parents' doorbell watch) told it; this only asks the server, never Ring. Each answer is
// the pop-ups to show now: a ring from the last two minutes at a doorbell allowed on the wall screen, and
// motion from the last minute at an allowed camera a parent set to pop up on motion (an opaque id, the kind,
// the time, the camera's key and the family's name for it), plus a short tag (`v`).
//
// The screen sends the tag back and the server holds the ask until what's shown changes (a ring, motion, a
// pop-up ending) or 25 s pass, so a ring reaches the screen within a second of the server hearing it rather
// than on a 20-second poll. It asks again right after each answer (at least a second apart), only while the
// page is visible. An older server answers at once with `doorbell` only and waitMs 20 s: that still works.

import { useEffect, useState } from "react";
import type { DoorEventLike, DoorStateLike } from "@/lib/kioskPopups";

/** When the server doesn't say (an older one) or something failed: ask again after this, as before. */
const FALLBACK_MS = 20_000;
/** Never ask more often than this. */
const MIN_GAP_MS = 1_000;
/** An ask the server holds longer than this (25 s plus the network) is given up and asked again. */
const GIVE_UP_MS = 40_000;

const NOTHING: DoorStateLike = { events: [] };

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= 200 ? value : null;
}

/** The server's answer, checked; null when it isn't one. Exported for tests. */
export function readDoorAnswer(value: unknown): { door: DoorStateLike; tag: string | null; waitMs: number } | null {
  if (!value || typeof value !== "object") return null;
  const answer = value as { events?: unknown; doorbell?: unknown; v?: unknown; waitMs?: unknown };
  const events: DoorEventLike[] = [];
  if (Array.isArray(answer.events)) {
    for (const item of answer.events.slice(0, 6)) {
      const event = item as Partial<DoorEventLike> | null;
      const id = text(event?.id);
      const at = text(event?.at);
      if (!id || !at || (event?.kind !== "ring" && event?.kind !== "motion")) continue;
      events.push({ id, kind: event.kind, at, cameraKey: text(event.cameraKey), name: text(event.name) });
    }
  } else {
    // An older server: one ring at most.
    const ring = answer.doorbell as Partial<DoorEventLike> | null | undefined;
    const id = text(ring?.id);
    const at = text(ring?.at);
    if (id && at) events.push({ id, kind: "ring", at, cameraKey: text(ring?.cameraKey), name: text(ring?.name) });
  }
  const tag = typeof answer.v === "string" && /^[\w-]{1,16}$/.test(answer.v) ? answer.v : null;
  const waitMs = typeof answer.waitMs === "number" && Number.isFinite(answer.waitMs) && answer.waitMs >= 0 && answer.waitMs <= 60_000 ? answer.waitMs : FALLBACK_MS;
  return { door: events.length > 0 ? { events } : NOTHING, tag, waitMs };
}

export function useKioskDoorbell(enabled: boolean): DoorStateLike | null {
  const [door, setDoor] = useState<DoorStateLike | null>(null);
  useEffect(() => {
    if (!enabled) { setDoor(null); return; }
    let stopped = false;
    let timer = 0;
    let request: AbortController | null = null;
    // What this screen shows, as the server's tag. "none" to start, so the first ask already waits when
    // there's nothing to show.
    let tag = "none";
    let shownKey = "";
    const later = (ms: number) => {
      if (!stopped) timer = window.setTimeout(() => void ask(), Math.max(MIN_GAP_MS, ms));
    };
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", onVisible);
      if (!stopped) { window.clearTimeout(timer); void ask(); }
    };
    const ask = async () => {
      if (stopped) return;
      if (document.visibilityState !== "visible") {
        // Hidden (a parent's computer): nothing until it's shown again.
        document.addEventListener("visibilitychange", onVisible);
        return;
      }
      request = new AbortController();
      const giveUp = window.setTimeout(() => request?.abort(), GIVE_UP_MS);
      let next = FALLBACK_MS;
      try {
        const response = await fetch(`/api/kiosk/ring/doorbell?v=${encodeURIComponent(tag)}`, { cache: "no-store", signal: request.signal });
        const answer = response.ok ? readDoorAnswer(await response.json()) : null;
        if (!stopped && answer) {
          if (answer.tag) tag = answer.tag;
          const key = answer.door.events.map(event => event.id).join(",");
          if (key !== shownKey) {
            shownKey = key;
            setDoor(answer.door);
          }
          next = answer.waitMs;
        }
      } catch {
        // Offline, or given up: the next ask.
      } finally {
        window.clearTimeout(giveUp);
        request = null;
      }
      later(next);
    };
    void ask();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      request?.abort();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled]);
  return door;
}

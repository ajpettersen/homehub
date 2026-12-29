import { useCallback, useEffect, useRef, useState } from "react";
import { playChime } from "@/lib/kioskAudio";
import {
  checkKey, checkRefusal, leftUnsaved, noChecks, notSavedYet, retryAfterMs, storedChecks, tapFields, withCheck, withPending, type PendingCheck, type PendingChecks,
} from "@/lib/gymChecks";
import type { GymSectionState, GymToday } from "@/lib/gymScreen";
import type { GymSection } from "@/lib/gymSections";

const STORE = "homehub.gym.checks";
/** The day (its date) it was noticed that an earlier day's check never saved: said until the next check. */
const MISSED = "homehub.gym.checks.missed";
const TIMEOUT_MS = 10_000;

const store = (next: PendingChecks) => {
  try {
    if (Object.keys(next.items).length) localStorage.setItem(STORE, JSON.stringify(next));
    else localStorage.removeItem(STORE);
  } catch { /* memory still has it */ }
};

/** The day it is here, as the server writes one. */
const dayOf = (at: number | string) => new Date(at).toLocaleDateString("en-CA");

/**
 * The parents' checks on the gym screen: shown at once, then saved one at a time. One that can't be saved stays checked,
 * is kept in this browser (a reload, the PIN locking) and is tried again until the server has it, with a line on the
 * screen meanwhile. `today` is what the server last said; the answer has the checks laid over it.
 */
export function useGymChecks({ today, open, timezone, onSaved, onLocked, onUnpaired, reload }: {
  today: GymToday | null;
  /** The workouts are unlocked: only then can a check be saved. */
  open: boolean;
  timezone: () => string;
  /** The server has it: its own count of the workout. */
  onSaved: (workoutId: string, saved: { done: boolean; sections: GymSectionState[] | null }) => void;
  onLocked: () => void;
  onUnpaired: () => void;
  /** Read today's workouts again (a check that no longer fits them). */
  reload: () => void;
}) {
  const [pending, setPending] = useState<PendingChecks | null>(null);
  const [refused, setRefused] = useState(false);
  const [missed, setMissed] = useState(false);
  const now = useRef<PendingChecks | null>(null);
  /** When each was tapped, by a clock nobody can set. */
  const tapped = useRef(new Map<string, number>());
  const sending = useRef(false);
  const due = useRef(new Map<string, number>());
  const timer = useRef<number | undefined>(undefined);
  const latest = useRef({ open, timezone, onSaved, onLocked, onUnpaired, reload });
  latest.current = { open, timezone, onSaved, onLocked, onUnpaired, reload };

  const keep = useCallback((next: PendingChecks) => {
    now.current = next;
    setPending(next);
    store(next);
  }, []);

  const send = useCallback(async (): Promise<void> => {
    window.clearTimeout(timer.current);
    if (sending.current || !latest.current.open || !now.current) return;
    const waiting = Object.entries(now.current.items).map(([key, item]) => ({ key, item, at: due.current.get(key) ?? 0 })).sort((a, b) => a.at - b.at);
    if (!waiting.length) return;
    const { key, item, at } = waiting[0];
    if (at > Date.now()) {
      timer.current = window.setTimeout(() => void send(), at - Date.now());
      return;
    }
    sending.current = true;
    const path = item.section ? `sections/${item.section}` : item.done ? "complete" : "reopen";
    let status: number | null = null;
    let body: { done?: boolean; sections?: GymSectionState[]; code?: string; stale?: boolean } | null = null;
    const since = tapped.current.get(item.at);
    const tap = tapFields(item, Date.now(), since === undefined ? undefined : performance.now() - since);
    if (!item.sent) {
      // Marked before it goes, so a reload in the middle still knows.
      now.current = { ...now.current, items: { ...now.current.items, [key]: { ...item, sent: true } } };
      store(now.current);
    }
    try {
      const response = await fetch(`/api/kiosk/workout/${encodeURIComponent(item.workoutId)}/${path}`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timezone: latest.current.timezone(), done: item.done, ...tap }), signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = response.status;
      body = await response.json().catch(() => null);
    } catch { /* no answer: again */ }
    sending.current = false;
    const settle = (change: PendingCheck | null) => {
      // Tapped again meanwhile: the newer one is still to be sent.
      if (now.current?.items[key]?.at !== item.at) return;
      const items = { ...now.current.items };
      if (change) items[key] = change; else delete items[key];
      keep({ ...now.current, items });
    };
    if (status !== null && status >= 200 && status < 300) {
      due.current.delete(key);
      const done = typeof body?.done === "boolean" ? body.done : item.done;
      latest.current.onSaved(item.workoutId, { done, sections: Array.isArray(body?.sections) ? body.sections : null });
      settle(null);
      // Someone changed it since (in the app, on another screen): theirs stands, and the screen shows it.
      if (body?.stale) setRefused(true);
      else if (item.done && done) void playChime("reminder");
    } else {
      const refusal = checkRefusal(status, body?.code);
      if (refusal === "drop") {
        due.current.delete(key);
        // Its day ended before it could be saved: said on the new day too.
        if (dayOf(item.at) !== dayOf(Date.now())) try { localStorage.setItem(MISSED, dayOf(Date.now())); } catch { /* said now at least */ }
        settle(null);
        setRefused(true);
        latest.current.reload();
      } else if (refusal === "locked") {
        // Kept for after the PIN.
        latest.current.onLocked();
        return;
      } else {
        if (status === 401 || status === 403) latest.current.onUnpaired();
        const quiet = refusal === "quiet";
        due.current.set(key, Date.now() + retryAfterMs(item.tries + 1, quiet));
        settle({ ...item, sent: true, tries: item.tries + 1, quiet });
      }
    }
    void send();
  }, [keep]);

  // The day's kept checks, once today is known; another day's are dropped.
  const date = today?.date ?? null;
  useEffect(() => {
    if (!date || now.current?.date === date) return;
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(STORE);
      if (leftUnsaved(raw, date)) localStorage.setItem(MISSED, date);
      setMissed(localStorage.getItem(MISSED) === date);
    } catch { /* none kept */ }
    due.current.clear();
    tapped.current.clear();
    keep(storedChecks(raw, date));
  }, [date, keep]);
  useEffect(() => {
    if (!open || !date) return;
    // Unlocked, back online or on screen again: don't wait out a back-off.
    const again = () => { due.current.clear(); void send(); };
    again();
    window.addEventListener("online", again);
    return () => { window.removeEventListener("online", again); window.clearTimeout(timer.current); };
  }, [open, date, send]);
  useEffect(() => {
    if (!refused) return;
    const clear = window.setTimeout(() => setRefused(false), 6_000);
    return () => window.clearTimeout(clear);
  }, [refused]);

  const onCheck = useCallback((workoutId: string, section: GymSection | null, done: boolean) => {
    if (!date) return;
    const item: PendingCheck = { workoutId, section, done, at: new Date().toISOString(), tries: 0 };
    const key = checkKey(item);
    due.current.delete(key);
    tapped.current.set(item.at, performance.now());
    setRefused(false);
    setMissed(false);
    try { localStorage.removeItem(MISSED); } catch { /* it goes with the day */ }
    keep({ date, items: { ...(now.current?.date === date ? now.current : noChecks(date)).items, [key]: item } });
    void send();
  }, [date, keep, send]);

  return {
    today: today && withPending(today, pending),
    onCheck,
    /** A check is still to be saved (not one the server can't keep yet: that would hold a new version off for good). */
    unsaved: Object.values(pending?.items ?? {}).some(item => !item.quiet),
    /** What to say about saving, if anything. */
    line: notSavedYet(pending) ? "Not saved yet. Trying again." : refused ? "That workout changed, so that check wasn't saved."
      : missed ? "An earlier day's check didn't save. Mark it in the app." : null,
  };
}

/** The server's answer laid over what it last said (or the check itself, when it only said yes). */
export function savedToday(today: GymToday, workoutId: string, saved: { done: boolean; sections: GymSectionState[] | null }): GymToday {
  return { ...today, workouts: today.workouts.map(workout => workout.id !== workoutId ? workout
    : saved.sections ? { ...workout, done: saved.done, sections: saved.sections }
      : withCheck(workout, { section: null, done: saved.done, at: new Date().toISOString() })) };
}

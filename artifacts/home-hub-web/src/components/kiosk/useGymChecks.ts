import { useCallback, useEffect, useRef, useState } from "react";
import { playChime } from "@/lib/kioskAudio";
import {
  checkKey, checkRefusal, noChecks, notSavedYet, retryAfterMs, storedChecks, withCheck, withPending, type PendingCheck, type PendingChecks,
} from "@/lib/gymChecks";
import type { GymSectionState, GymToday } from "@/lib/gymScreen";
import type { GymSection } from "@/lib/gymSections";

const STORE = "homehub.gym.checks";
const TIMEOUT_MS = 10_000;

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
  const now = useRef<PendingChecks | null>(null);
  const sending = useRef(false);
  const due = useRef(new Map<string, number>());
  const timer = useRef<number | undefined>(undefined);
  const latest = useRef({ open, timezone, onSaved, onLocked, onUnpaired, reload });
  latest.current = { open, timezone, onSaved, onLocked, onUnpaired, reload };

  const keep = useCallback((next: PendingChecks) => {
    now.current = next;
    setPending(next);
    try {
      if (Object.keys(next.items).length) localStorage.setItem(STORE, JSON.stringify(next));
      else localStorage.removeItem(STORE);
    } catch { /* memory still has it */ }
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
    let body: { done?: boolean; sections?: GymSectionState[]; code?: string } | null = null;
    try {
      const response = await fetch(`/api/kiosk/workout/${encodeURIComponent(item.workoutId)}/${path}`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timezone: latest.current.timezone(), done: item.done, at: item.at }), signal: AbortSignal.timeout(TIMEOUT_MS),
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
      const done = item.section ? body?.done === true : item.done;
      latest.current.onSaved(item.workoutId, { done, sections: Array.isArray(body?.sections) ? body.sections : null });
      settle(null);
      if (item.done && done) void playChime("reminder");
    } else {
      const refusal = checkRefusal(status, body?.code);
      if (refusal === "drop") {
        due.current.delete(key);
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
        settle({ ...item, tries: item.tries + 1, quiet });
      }
    }
    void send();
  }, [keep]);

  // The day's kept checks, once today is known; another day's are dropped.
  const date = today?.date ?? null;
  useEffect(() => {
    if (!date || now.current?.date === date) return;
    let raw: string | null = null;
    try { raw = localStorage.getItem(STORE); } catch { /* none kept */ }
    due.current.clear();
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
    setRefused(false);
    keep({ date, items: { ...(now.current?.date === date ? now.current : noChecks(date)).items, [key]: item } });
    void send();
  }, [date, keep, send]);

  return {
    today: today && withPending(today, pending),
    onCheck,
    /** What to say about saving, if anything. */
    line: notSavedYet(pending) ? "Not saved yet. Trying again." : refused ? "That workout changed, so that check wasn't saved." : null,
  };
}

/** The server's answer laid over what it last said (or the check itself, when it only said yes). */
export function savedToday(today: GymToday, workoutId: string, saved: { done: boolean; sections: GymSectionState[] | null }): GymToday {
  return { ...today, workouts: today.workouts.map(workout => workout.id !== workoutId ? workout
    : saved.sections ? { ...workout, done: saved.done, sections: saved.sections }
      : withCheck(workout, { section: null, done: saved.done, at: new Date().toISOString() })) };
}

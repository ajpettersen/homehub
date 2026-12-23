// Dropping an "up for grabs" bonus chore a kid took (owner, 2026-12-23: "if
// they accidentally grab one, they should be able to drop it"). Free within
// 2 minutes of grabbing it, else half its stars; the server works the cost out
// and refuses a drop that would cost more than this sheet showed (the free
// minutes ran out while it was open), answering with the new cost to show.
// The chore goes back up for grabs, and the kid can take it again later.
// Stars come off at most once per chore a day and twice a day in all (the
// screen can't tell who taps); past that it's free, and the sheet says why.

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Hand, Loader2, X } from "lucide-react";
import { FitText } from "./KioskFitText";
import { KIOSK_TAP } from "./kioskSizes";
import { kioskSheetRoot, useCloseAfter } from "./kioskSheet";
import type { KioskChore } from "./kioskTypes";

/** The sheet closes by itself if nobody decides (a kid walked away). */
const DROP_SHEET_CLOSE_MS = 60_000;

/** "Free for 1 more minute" / "Free for 45 more seconds", from the milliseconds left. */
export function freeTimeLeft(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds > 60) {
    const minutes = Math.ceil(seconds / 60);
    return `${minutes} more ${minutes === 1 ? "minute" : "minutes"}`;
  }
  return `${seconds} more ${seconds === 1 ? "second" : "seconds"}`;
}

/** What the sheet says dropping costs right now. */
export function dropCostLine(cost: number, freeMsLeft: number, waived: "posting" | "daily" | null = null): string {
  if (freeMsLeft > 0) return `It's free for ${freeTimeLeft(freeMsLeft)}.`;
  if (cost > 0) return `You'll lose ${cost} ${cost === 1 ? "star" : "stars"}.`;
  if (waived === "posting") return "It's free: stars came off for this one today already.";
  if (waived === "daily") return "It's free: no more stars come off today.";
  return "It's free.";
}

export function DropGrabSheet({ chore, memberId, compact, onClose, onChanged }: {
  chore: KioskChore; memberId: string; compact: boolean; onClose: () => void;
  /** Something changed on the server (dropped, or it was already gone or done): reload the summary. */
  onChanged: () => void;
}) {
  useCloseAfter(onClose, DROP_SHEET_CLOSE_MS);
  const grab = chore.grab;
  const freeUntil = grab?.freeUntil ? Date.parse(grab.freeUntil) : 0;
  const [now, setNow] = useState(() => Date.now());
  // The cost after the free minutes; a 409 from the server can raise it (it knows best).
  const [cost, setCost] = useState(grab?.cost ?? 0);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // The server said the free minutes are over (this screen's clock may run a little behind).
  const [freeOver, setFreeOver] = useState(false);
  const freeLeft = freeOver ? 0 : Math.max(0, freeUntil - now);
  const ticking = freeLeft > 0;
  useEffect(() => {
    if (!ticking) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ticking]);

  // What this sheet is showing as the cost when the kid taps Drop.
  const shownCost = freeLeft > 0 ? 0 : cost;
  const drop = async () => {
    if (saving) return;
    setSaving(true);
    setNote(null);
    try {
      const response = await fetch(`/api/kiosk/chores/${encodeURIComponent(chore.id)}/drop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberId, expectedCost: shownCost }),
      });
      const body = await response.json().catch(() => null) as { error?: string; code?: string; cost?: number } | null;
      if (response.ok) { onChanged(); onClose(); return; }
      if (response.status === 409 && body?.code === "cost_changed" && typeof body.cost === "number") {
        // The free minutes ran out: say the real cost and ask again.
        setFreeOver(true);
        setCost(body.cost);
        setNote("The free minutes ran out.");
        return;
      }
      setNote(body?.error ?? "That didn't work. Try again.");
      if (response.status === 404 || response.status === 409) onChanged();
    } catch {
      setNote("No connection. Try again in a moment.");
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div data-kiosk-overlay className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label="Drop this chore?" onClick={onClose}>
      <div onClick={event => event.stopPropagation()}
        className={`flex max-h-full w-[min(40rem,100%)] flex-col gap-4 overflow-hidden rounded-[2.25rem] bg-card text-foreground shadow-2xl ${compact ? "p-5" : "p-7"}`}>
        <div className="flex shrink-0 items-center gap-3">
          <Hand className="h-9 w-9 shrink-0 text-amber-600" aria-hidden="true" />
          <h2 className={`min-w-0 flex-1 font-serif font-semibold ${compact ? "text-2xl" : "text-3xl"}`}><FitText min={0.7}>Drop it?</FitText></h2>
          <button type="button" onClick={onClose} aria-label="Close" style={{ minHeight: KIOSK_TAP, minWidth: KIOSK_TAP }}
            className="flex shrink-0 items-center justify-center rounded-full active:bg-muted">
            <X className="h-6 w-6" />
          </button>
        </div>
        {/* The whole name, wrapping between words: never "…". */}
        <p className="break-words text-xl font-semibold">{chore.title}</p>
        {/* While the free minutes tick, the line they end on sits under this one, unseen: it can take another line
            ("It's free: stars came off…"), and the sheet keeps its size, so Drop doesn't move under a finger. */}
        <div className="grid">
          <p className="text-xl [grid-area:1/1]">{dropCostLine(cost, freeLeft, freeOver ? null : grab?.waived ?? null)} It goes back up for grabs.</p>
          {ticking && <p className="invisible text-xl [grid-area:1/1]" aria-hidden="true">{dropCostLine(cost, 0, grab?.waived ?? null)} It goes back up for grabs.</p>}
        </div>
        {note && <p role="alert" className="text-lg font-semibold text-amber-700 dark:text-amber-300">{note}</p>}
        <div className="flex shrink-0 gap-3">
          <button type="button" onClick={onClose} style={{ minHeight: KIOSK_TAP + 8 }}
            className="flex-1 rounded-2xl border-2 border-border bg-muted px-4 text-lg font-semibold">
            Keep it
          </button>
          <button type="button" disabled={saving} onClick={() => void drop()} style={{ minHeight: KIOSK_TAP + 8 }}
            className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-primary px-4 text-lg font-semibold text-primary-foreground disabled:opacity-60">
            {saving && <Loader2 className="h-5 w-5 animate-spin" />}
            {shownCost > 0 ? `Drop it · −${shownCost}` : "Drop it"}
          </button>
        </div>
      </div>
    </div>,
    kioskSheetRoot(),
  );
}

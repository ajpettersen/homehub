// "Who did it?": a kids' home job any kid may do (Maintenance → "Kids can do
// this" with no one picked). Done at the wall screen asks which kid, and their
// Done then waits for a parent's OK like a paid chore (api-server
// lib/maintenanceKidJobs.ts). Used by Kids → Chores' Done (KioskChoreRow.tsx)
// and the Maintenance tab.

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Hand, Loader2, X } from "lucide-react";
import { FitText } from "./KioskFitText";
import { KioskAvatar } from "./KioskAvatar";
import { StarBadge } from "./StarBadge";
import type { KioskKid } from "./KidRequests";

/** Untouched this long, it closes by itself (nothing was saved). */
const IDLE_MS = 45_000;

/**
 * Drawn over the whole screen, inside the wall screen's own element (so it's dark when the screen is), never
 * inside a frosted card (whose blur would hold a fixed overlay inside it). `onPick` saves; a message back is
 * shown and the sheet stays open.
 */
export function WhoDidItSheet({ anchor, title, stars, kids, onPick, onClose }: {
  /** Any element on the wall screen: the sheet is drawn in its `[data-kiosk-root]`. */
  anchor: Element | null;
  title: string; stars: number; kids: KioskKid[];
  onPick: (kid: KioskKid) => Promise<string | null>;
  onClose: () => void;
}) {
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (saving) return;
    const timer = window.setTimeout(onClose, IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [saving, error, onClose]);

  const pick = async (kid: KioskKid) => {
    if (saving) return;
    setSaving(kid.id);
    setError(null);
    const problem = await onPick(kid);
    setSaving(null);
    if (problem) setError(problem);
    else onClose();
  };
  const host = anchor?.closest("[data-kiosk-root]") ?? document.body;
  const cols = kids.length === 4 ? 2 : Math.max(1, Math.min(kids.length, 3));
  return createPortal(
    // data-kiosk-overlay: celebrations wait behind it, like every full-screen overlay (lib/kioskCelebrate.ts).
    <div data-kiosk-overlay className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4" onClick={() => { if (!saving) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label="Who did it?" onClick={event => event.stopPropagation()}
        className="flex max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-[2.25rem] bg-card p-6 shadow-2xl">
        <div className="mb-4 flex shrink-0 items-center gap-3">
          <h2 className="flex min-w-0 flex-1 items-center gap-3 font-serif text-3xl font-semibold">
            <Hand className="h-9 w-9 shrink-0 text-amber-600" aria-hidden="true" />
            <FitText className="min-w-0 flex-1">Who did it?</FitText>
          </h2>
          <button type="button" onClick={onClose} disabled={!!saving} className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full active:bg-muted disabled:opacity-40" aria-label="Close">
            <X className="h-6 w-6" />
          </button>
        </div>
        {/* The job's whole name: it wraps, never "…". */}
        <p className="mb-4 flex min-w-0 shrink-0 items-center gap-3 text-xl font-semibold">
          <span className="min-w-0 flex-1 break-words">{title}</span>
          <StarBadge stars={stars} />
        </p>
        <div className="grid min-h-0 gap-3 overflow-hidden" style={{ gridTemplateColumns: `repeat(${cols},minmax(0,1fr))`, gridAutoRows: "minmax(0,9rem)" }}>
          {kids.slice(0, 9).map(kid => (
            <button key={kid.id} type="button" disabled={!!saving} onClick={() => void pick(kid)}
              className="flex min-h-0 min-w-0 flex-col items-center justify-center gap-2 rounded-3xl border-2 border-border bg-background p-3 active:border-primary active:bg-primary/10 disabled:opacity-60">
              {saving === kid.id
                ? <Loader2 className="h-16 w-16 animate-spin text-muted-foreground" aria-label="Saving" />
                : <KioskAvatar memberId={kid.id} name={kid.name} initials={kid.initials} color={kid.color} className="h-16 w-16 text-xl font-semibold" />}
              <span className="w-full text-center"><FitText className="mx-auto text-xl font-semibold" min={0.7}>{kid.name}</FitText></span>
            </button>
          ))}
        </div>
        <p className="mt-4 shrink-0 text-lg text-muted-foreground">A parent says OK in the app, then the stars come.</p>
        {error && <p role="alert" className="mt-2 shrink-0 text-lg font-semibold text-destructive">{error}</p>}
      </div>
    </div>,
    host,
  );
}

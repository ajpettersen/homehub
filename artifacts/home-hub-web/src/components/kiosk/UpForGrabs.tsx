import { FitText } from "./KioskFitText";
import { useEffect, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Hand, Loader2, Star, X } from "lucide-react";
import { StarBadge } from "./StarBadge";
import { KidPicture } from "./KidPicture";
import { getResolvedTimeZone } from "@/lib/dateOnly";
import type { KioskKid } from "./KidRequests";
import { KioskAvatar } from "./KioskAvatar";

// "Up for grabs": bonus chores a parent posted in the app. A kid taps one and
// picks their name, and the server gives them their own copy, due today, to
// check off like any chore (points as usual; paid ones wait for a parent).
// The screen only takes a spot: it can't post, change or remove one. A copy
// not done within 24 hours goes back up for grabs (costing half its stars),
// and a kid who took the wrong one can drop it at once for free (here, or
// with Drop on the chore: DropGrab.tsx). A kid holds at most 3 still to do;
// the server refuses a 4th with a plain message, shown here.

/** `icon`: its picture (a routine icon key), missing from older servers. */
export interface KioskPosting { id: string; title: string; points: number; paid: boolean; spotsLeft: number; takenBy: string[]; icon?: string }

const PAGE = 6;
/**
 * A chore's row plus the gap under it, planned at its tallest: the whole name wraps (three lines of text-lg
 * and "2 spots left", never "…"); a shorter one just leaves room on the page.
 */
const ROW = 112 + 12;
/** Everything around the rows: the sheet's padding, title row and Back/Next. */
const CHROME = { compact: 40 + 68 + 72, normal: 56 + 76 + 72 };
/** Two columns only on a wide screen: beside its picture, a chore's name needs a column about 440 px wide (a portrait tablet has the height for one). */
const TWO_COLUMNS = 1000;

/** Chores per page: up to six, fewer when a short window can't fit three rows (nothing is cut off). */
function usePageSize(compact: boolean): { perPage: number; cols: number } {
  const read = () => ({ width: window.innerWidth, height: window.innerHeight });
  const [size, setSize] = useState(read);
  useEffect(() => {
    const update = () => setSize(read());
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  const cols = size.width >= TWO_COLUMNS ? 2 : 1;
  // The backdrop's padding: max(1rem, 4vh) above the sheet, 1rem below.
  const outside = Math.max(16, size.height * 0.04) + 16;
  const rows = Math.max(1, Math.floor((size.height - outside - CHROME[compact ? "compact" : "normal"] + 12) / ROW));
  return { perPage: Math.min(PAGE, rows * cols), cols };
}
/** Long enough to read "It's yours!" and tap "Wrong one? Drop it". */
const DONE_CLOSE_MS = 8_000;

type Step =
  | { kind: "pick" }
  | { kind: "who"; posting: KioskPosting }
  | { kind: "done"; posting: KioskPosting; kid: KioskKid; choreId: string }
  | { kind: "dropped"; posting: KioskPosting };

function KidDot({ kid }: { kid: KioskKid }) {
  // Their photo, else letters that tell kids apart (KioskAvatar.tsx).
  return <KioskAvatar memberId={kid.id} name={kid.name} initials={kid.initials} color={kid.color} className="h-16 w-16 text-xl font-semibold" />;
}

function Worth({ posting }: { posting: KioskPosting }) {
  if (posting.points <= 0 && !posting.paid) return null;
  return (
    <span className="flex shrink-0 items-center gap-1 text-lg font-semibold tabular-nums text-amber-700 dark:text-amber-300">
      <StarBadge stars={posting.points} />
      {posting.paid && <span className="ml-1 text-base">💵</span>}
    </span>
  );
}

export function UpForGrabsSheet({ postings, kids, compact, onClose, onDone }: {
  postings: KioskPosting[]; kids: KioskKid[]; compact: boolean; onClose: () => void; onDone: () => void;
}) {
  const [step, setStep] = useState<Step>(() => (postings.length === 1 ? { kind: "who", posting: postings[0] } : { kind: "pick" }));
  const [page, setPage] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (step.kind !== "done" && step.kind !== "dropped") return;
    const timer = window.setTimeout(onClose, DONE_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [step, onClose]);

  const take = async (posting: KioskPosting, kid: KioskKid) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(`/api/kiosk/chores/${encodeURIComponent(posting.id)}/grab`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberId: kid.id, timezone: getResolvedTimeZone() }),
      });
      const body = await response.json().catch(() => null) as { error?: string; choreId?: string } | null;
      if (!response.ok) { setError(body?.error ?? "Couldn't take it. Try again."); onDone(); return; }
      setStep({ kind: "done", posting, kid, choreId: String(body?.choreId ?? "") });
      onDone();
    } catch {
      setError("No connection. Try again in a moment.");
    } finally {
      setSaving(false);
    }
  };

  // Took the wrong one: dropping it straight away is free (within 2 minutes of taking it).
  const dropNow = async (done: { posting: KioskPosting; kid: KioskKid; choreId: string }) => {
    if (saving || !done.choreId) return;
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(`/api/kiosk/chores/${encodeURIComponent(done.choreId)}/drop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberId: done.kid.id, expectedCost: 0 }),
      });
      const body = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) { setError(body?.error ?? "Couldn't drop it. Use Drop on the chore instead."); return; }
      setStep({ kind: "dropped", posting: done.posting });
      onDone();
    } catch {
      setError("No connection. Try again in a moment.");
    } finally {
      setSaving(false);
    }
  };

  const { perPage, cols } = usePageSize(compact);
  const pages = Math.max(1, Math.ceil(postings.length / perPage));
  const current = Math.min(page, pages - 1);
  const shown = postings.slice(current * perPage, current * perPage + perPage);
  const free = step.kind === "who" ? kids.filter(kid => !step.posting.takenBy.includes(kid.id)) : [];
  const title = step.kind === "pick" ? "Up for grabs" : step.kind === "who" ? "Who's taking it?" : step.kind === "done" ? "It's yours!" : "Dropped";

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/40 p-4 pt-[max(1rem,4vh)]" onClick={onClose}>
      <div
        role="dialog"
        aria-label={title}
        onClick={event => event.stopPropagation()}
        className={`flex max-h-full w-full max-w-5xl flex-col overflow-hidden rounded-[2.25rem] bg-card shadow-2xl ${compact ? "p-5" : "p-7"}`}
      >
        <div className={`flex shrink-0 items-center gap-3 ${compact ? "mb-3" : "mb-5"}`}>
          {step.kind === "who" && postings.length > 1 && (
            <button type="button" onClick={() => { setError(null); setStep({ kind: "pick" }); }} className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full active:bg-muted" aria-label="Back to the list">
              <ChevronLeft className="h-6 w-6" />
            </button>
          )}
          <h2 className={`flex min-w-0 flex-1 items-center gap-3 font-serif font-semibold ${compact ? "text-2xl" : "text-3xl"}`}>
            <Hand className="h-9 w-9 shrink-0 text-amber-600" aria-hidden="true" />
            <FitText className="min-w-0 flex-1">{title}</FitText>
          </h2>
          <button type="button" onClick={onClose} className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full active:bg-muted" aria-label="Close">
            <X className="h-6 w-6" />
          </button>
        </div>

        {step.kind === "pick" && (
          <>
            <div className="grid min-h-0 gap-3" style={{ gridTemplateColumns: `repeat(${cols},minmax(0,1fr))` }}>
              {shown.map(posting => (
                <button key={posting.id} type="button" onClick={() => { setError(null); setStep({ kind: "who", posting }); }}
                  className="flex min-h-20 min-w-0 items-center gap-3 rounded-3xl border-2 border-border bg-background px-4 py-2 text-left active:border-primary active:bg-primary/10">
                  <KidPicture icon={posting.icon} />
                  <span className="min-w-0 flex-1">
                    <span className={`block break-words font-semibold leading-snug ${posting.title.length > 28 ? "text-lg" : "text-xl"}`}>{posting.title}</span>
                    {posting.spotsLeft > 1 && <span className="block text-base text-muted-foreground">{posting.spotsLeft} spots left</span>}
                  </span>
                  <Worth posting={posting} />
                </button>
              ))}
            </div>
            {pages > 1 && (
              <div className="mt-4 flex shrink-0 items-center justify-between">
                <button type="button" disabled={current === 0} onClick={() => setPage(current - 1)} className="flex min-h-14 items-center gap-2 rounded-full bg-muted px-6 text-lg font-semibold disabled:opacity-40">
                  <ChevronLeft className="h-6 w-6" /> Back
                </button>
                <span className="text-lg tabular-nums text-muted-foreground">{current + 1} of {pages}</span>
                <button type="button" disabled={current >= pages - 1} onClick={() => setPage(current + 1)} className="flex min-h-14 items-center gap-2 rounded-full bg-muted px-6 text-lg font-semibold disabled:opacity-40">
                  Next <ChevronRight className="h-6 w-6" />
                </button>
              </div>
            )}
          </>
        )}

        {step.kind === "who" && (
          <div className="flex min-h-0 flex-col gap-4">
            <p className="flex min-w-0 items-center gap-3 text-xl font-semibold">
              <span className="min-w-0 break-words">{step.posting.title}</span>
              <Worth posting={step.posting} />
            </p>
            {free.length === 0 ? (
              <p className="text-xl text-muted-foreground">Everyone who can has already taken this one.</p>
            ) : (
              <div className="grid min-h-0 gap-3 overflow-hidden"
                style={{ gridTemplateColumns: `repeat(${free.length === 4 ? 2 : Math.max(1, Math.min(free.length, 3))},minmax(0,1fr))`, gridAutoRows: "minmax(0,9rem)" }}>
                {free.slice(0, 9).map(kid => (
                  <button key={kid.id} type="button" disabled={saving} onClick={() => void take(step.posting, kid)}
                    className="flex min-h-0 min-w-0 flex-col items-center justify-center gap-2 rounded-3xl border-2 border-border bg-background p-3 active:border-primary active:bg-primary/10 disabled:opacity-60">
                    <KidDot kid={kid} />
                    <span className="w-full text-center"><FitText className="mx-auto text-xl font-semibold" min={0.7}>{kid.name}</FitText></span>
                  </button>
                ))}
              </div>
            )}
            {saving && <p className="flex items-center gap-2 text-xl text-muted-foreground"><Loader2 className="h-6 w-6 animate-spin" /> Taking it…</p>}
            {error && <p role="alert" className="text-lg font-semibold text-destructive">{error}</p>}
          </div>
        )}

        {step.kind === "done" && (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 py-4 text-center">
            <span className="flex h-20 w-20 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300"><Check className="h-12 w-12" /></span>
            <p className="max-w-2xl break-words text-xl">{step.posting.title}</p>
            <p className="max-w-2xl text-xl text-muted-foreground">
              It's on {step.kid.name}'s chores now. Check it off when it's done{step.posting.points > 0 ? ` for ${step.posting.points} stars` : ""}.
              {" "}Not done in a day, it goes back up for grabs.
            </p>
            <div className="mt-2 flex flex-wrap items-center justify-center gap-3">
              {step.choreId && (
                <button type="button" disabled={saving} onClick={() => void dropNow(step)}
                  className="flex min-h-14 items-center gap-2 rounded-full border-2 border-border bg-muted px-6 text-lg font-semibold disabled:opacity-60">
                  {saving && <Loader2 className="h-5 w-5 animate-spin" />} Wrong one? Drop it
                </button>
              )}
              <button type="button" onClick={onClose} className="min-h-14 rounded-full bg-primary px-10 text-lg font-semibold text-primary-foreground">OK</button>
            </div>
            {error && <p role="alert" className="text-lg font-semibold text-destructive">{error}</p>}
          </div>
        )}

        {step.kind === "dropped" && (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 py-4 text-center">
            <p className="max-w-2xl break-words text-xl">{step.posting.title}</p>
            <p className="max-w-2xl text-xl text-muted-foreground">Dropped, for free. It's back up for grabs.</p>
            <button type="button" onClick={onClose} className="mt-2 min-h-14 rounded-full bg-primary px-10 text-lg font-semibold text-primary-foreground">OK</button>
          </div>
        )}
      </div>
    </div>
  );
}

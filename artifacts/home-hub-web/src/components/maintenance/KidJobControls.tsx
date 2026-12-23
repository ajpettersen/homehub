import { useEffect, useState } from "react";
import { Loader2, Star } from "lucide-react";
import { personStyle } from "@/lib/personColors";
import { KID_JOB_STAR_CHOICES, KidJobApiError, kidJobsApi, type KidJob } from "@/lib/maintenanceKidJobs";

// "Kids can do this" in a maintenance task's details (parents only): the task
// shows up in Kids → Chores (and on the wall screen's Maintenance tab) with
// its stars. A kid checking it off waits for a parent's OK there; approving
// pays the stars once and marks the task done (next due date from the day
// the kid did it).

interface Kid { id: string | number; name: string; color?: string | null }

export function KidJobControls({ taskId, job, kids, notReady, reload }: {
  taskId: string;
  job: KidJob | undefined;
  kids: Kid[];
  notReady: boolean;
  reload: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [starsText, setStarsText] = useState(String(job?.points ?? 10));
  useEffect(() => { setStarsText(String(job?.points ?? 10)); }, [job?.points]);
  if (kids.length === 0) return null;

  const save = async (next: { points: number; memberId: string | null } | null) => {
    setBusy(true);
    setError(null);
    try {
      if (next) await kidJobsApi(`/maintenance-kid-jobs/${taskId}`, { method: "PUT", body: next });
      else await kidJobsApi(`/maintenance-kid-jobs/${taskId}`, { method: "DELETE" });
      await reload();
    } catch (err) {
      setError(err instanceof KidJobApiError ? err.message : "Couldn't save. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const typedStars = () => {
    const n = Number(starsText);
    return Number.isInteger(n) && n >= 0 && n <= 1000 ? n : null;
  };
  const waitingKid = job?.waitingMemberId ? kids.find(kid => String(kid.id) === job.waitingMemberId) : undefined;
  // 44 px tall on phones, for a finger (like the supply dropdown above it); the card's usual small chips from md up.
  const chipBase = "inline-flex min-h-11 items-center rounded-full border px-2.5 text-xs font-bold transition-all disabled:opacity-50 md:min-h-0 md:py-1";
  const chip = (active: boolean) => `${chipBase} ${
    active ? "bg-foreground text-background border-foreground" : "border-border text-muted-foreground hover:border-foreground/40"
  }`;

  return (
    <div onClick={e => e.stopPropagation()} data-testid={`kid-job-${taskId}`}>
      <label className="flex min-h-11 items-center gap-2 text-sm font-semibold md:min-h-0">
        <input
          type="checkbox"
          className="h-4 w-4 accent-primary"
          checked={!!job}
          disabled={busy || notReady}
          onChange={event => void save(event.target.checked ? { points: typedStars() ?? 10, memberId: null } : null)}
        />
        Kids can do this
        {busy && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-label="Saving" />}
      </label>
      {notReady && <p className="pl-6 text-xs text-muted-foreground md:mt-1">Kids' home jobs need a database update first.</p>}
      {!job && !notReady && (
        <p className="pl-6 text-xs text-muted-foreground md:mt-1">It shows up in Kids → Chores with stars. A kid's Done waits for your OK.</p>
      )}
      {job && (
        <div className="space-y-2 pl-6 md:mt-2">
          <div>
            <p className="mb-1 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Stars</p>
            <div className="flex flex-wrap items-center gap-1.5">
              {KID_JOB_STAR_CHOICES.map(stars => (
                <button key={stars} type="button" disabled={busy} className={chip(job.points === stars)}
                  onClick={() => { setStarsText(String(stars)); void save({ points: stars, memberId: job.memberId }); }}>
                  <Star className="mr-0.5 inline h-3 w-3 -translate-y-px" aria-hidden="true" />{stars}
                </button>
              ))}
              <input
                type="number"
                inputMode="numeric"
                min={0}
                max={1000}
                step={1}
                value={starsText}
                disabled={busy}
                aria-label="Stars for this job"
                onChange={event => setStarsText(event.target.value)}
                onBlur={() => {
                  const n = typedStars();
                  if (n === null) { setError("Stars should be a whole number from 0 to 1000."); return; }
                  if (n !== job.points) void save({ points: n, memberId: job.memberId });
                }}
                className="h-11 w-16 rounded-lg border border-border bg-background px-2 text-xs font-semibold tabular-nums md:h-7"
              />
            </div>
          </div>
          <div>
            <p className="mb-1 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Who</p>
            <div className="flex flex-wrap gap-1.5">
              <button type="button" disabled={busy} className={chip(job.memberId === null)}
                onClick={() => void save({ points: job.points, memberId: null })}>
                Any kid
              </button>
              {kids.map(kid => {
                const active = job.memberId === String(kid.id);
                return (
                  <button key={kid.id} type="button" disabled={busy}
                    className={`${chipBase} ${active ? "border-transparent shadow-sm" : "border-border text-muted-foreground hover:border-foreground/40"}`}
                    style={active ? personStyle(kid.color ?? null) : undefined}
                    onClick={() => void save({ points: job.points, memberId: String(kid.id) })}>
                    {kid.name}
                  </button>
                );
              })}
            </div>
          </div>
          {job.waiting && (
            <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">
              {waitingKid ? `${waitingKid.name} did it` : "A kid did it"} · waiting for your OK in Kids → Chores
            </p>
          )}
        </div>
      )}
      {error && <p role="alert" className="mt-1 pl-6 text-xs font-medium text-destructive">{error}</p>}
    </div>
  );
}

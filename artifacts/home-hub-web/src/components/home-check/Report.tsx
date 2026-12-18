import { useMemo, useState } from "react";
import { Link } from "wouter";
import { format, parseISO } from "date-fns";
import { AlertTriangle, Check, Loader2, Trash2, Wrench } from "lucide-react";
import { ConfirmActionDialog } from "@/components/ui/confirm-action-dialog";
import { HomeCheckApiError, homeCheckApi, photoUrl, withZone, type CheckPhoto, type Finding, type HomeCheck, type Mark } from "@/lib/homeCheck";
import { CONFIDENCE_LABEL, SEVERITY_LABEL, SEVERITY_ORDER, SEVERITY_SHORT, WHO_LABEL, costLabel, problemText, type Severity } from "@/lib/homeCheckRules";

// The report: what the photos show, worst first. Every finding sits on the
// photo it came from, with the spot outlined, and can be added to
// Maintenance, or marked as already known or wrong.

interface Props {
  check: HomeCheck;
  onChanged: () => Promise<void>;
  /** Send the photos that failed again. */
  onRetry: () => Promise<void>;
  onDeleted: () => void;
}

type MarkState = { mark: Mark | null; taskId: number | null };

// Outlines have to show on any photo, so they don't follow the theme.
const OUTLINE: Record<Severity, string> = { fix_now: "#ef4444", this_season: "#f59e0b", watch: "#38bdf8" };
const BADGE: Record<Severity, string> = {
  fix_now: "bg-destructive text-destructive-foreground",
  // Dark text: white on amber is about 2:1.
  this_season: "bg-amber-500 text-amber-950",
  watch: "bg-muted text-foreground",
};
// How tall a finding's photo may get. An upright one is held to about half a phone screen; a wide one only on a very short screen, so it fills the card's width.
const TALLEST = { upright: "[--tall:min(20rem,50svh)] @xl:[--tall:min(24rem,70svh)]", wide: "[--tall:min(30rem,70svh)]" };
// A severity's name above a line in the short version, so the colour isn't the only cue.
const KICKER: Record<Severity, string> = { fix_now: "text-destructive", this_season: "text-muted-foreground", watch: "text-muted-foreground" };

export function Report({ check, onChanged, onRetry, onDeleted }: Props) {
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [showFine, setShowFine] = useState(false);

  const shotTitle = useMemo(() => new Map(check.shots.map(shot => [shot.key, shot.title])), [check.shots]);
  const findings = useMemo(() => check.photos.flatMap(photo => (photo.review?.findings ?? []).map((finding, index) => ({ photo, finding, index }))), [check.photos]);
  const reviewed = check.photos.filter(photo => photo.review);
  const failed = check.photos.filter(photo => !photo.review);
  const fine = reviewed.filter(photo => photo.review!.findings.length === 0 && photo.review!.quality !== "retake");
  const retakes = reviewed.filter(photo => photo.review!.quality === "retake");
  // The same label photographed twice is listed once.
  const labels = reviewed.filter(photo => photo.review!.equipment).filter((photo, index, all) => {
    const key = (item: CheckPhoto) => { const label = item.review!.equipment!; return `${label.kind}|${label.model}|${label.serial}`.toLowerCase(); };
    return all.findIndex(other => key(other) === key(photo)) === index;
  });
  const cantTell = [...new Set(reviewed.flatMap(photo => photo.review!.cantTell))];
  const nextTime = check.summary?.nextTime ?? [];
  const when = format(parseISO(check.createdAt), "MMM d, yyyy");
  const unseen = check.photos.some(photo => !photo.review);
  const headline = check.summary?.headline
    || (findings.length ? "Here's what your photos show." : unseen ? "Nothing to fix in the photos that were looked at." : "Nothing in these photos needs fixing.");
  const nameOf = (photo: CheckPhoto) => shotTitle.get(photo.shot) ?? photo.review?.subject ?? "Photo";

  const retry = async () => {
    setRetrying(true);
    setRetryError("");
    try {
      await onRetry();
    } catch (err) {
      setRetryError(err instanceof HomeCheckApiError ? err.message : "Couldn't try again.");
      setRetrying(false);
    }
  };
  const remove = async () => {
    setDeleting(true);
    setDeleteError(null);
    try {
      await homeCheckApi(`/${check.id}`, { method: "DELETE" });
      onDeleted();
    } catch (err) {
      setDeleteError(err instanceof HomeCheckApiError ? err.message : "Couldn't delete it. Try again.");
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <p className="text-sm text-muted-foreground">
          {when} · {check.photos.length} photo{check.photos.length === 1 ? "" : "s"}
          {check.comparedTo && <> · compared with {format(parseISO(check.comparedTo), "MMM d")}</>}
        </p>
        {/* A long headline steps down a size, so the counts and the first thing to fix still show on a phone's first screen. */}
        <p className={`mt-2 break-words font-serif font-bold leading-snug text-foreground ${headline.length > 160 ? "text-base sm:text-xl" : "text-xl sm:text-2xl"}`} data-testid="home-check-headline">
          {headline}
        </p>
        <ul className="mt-3 flex flex-wrap gap-2" aria-label="In this report">
          {SEVERITY_ORDER.map(severity => {
            const count = findings.filter(item => item.finding.severity === severity).length;
            return count > 0 && (
              <li key={severity} className={`inline-flex min-h-7 items-center rounded-full px-3 text-sm font-bold ${BADGE[severity]}`}>{count} {SEVERITY_SHORT[severity]}</li>
            );
          })}
          {findings.length === 0 && failed.length === 0 && (
            <li className="inline-flex min-h-7 items-center gap-1.5 rounded-full bg-primary/10 px-3 text-sm font-bold text-primary"><Check className="h-4 w-4" strokeWidth={3} /> Nothing to fix</li>
          )}
          {failed.length > 0 && (
            <li className="inline-flex min-h-7 items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-3 text-sm font-bold text-foreground">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" /> {failed.length} not looked at
            </li>
          )}
        </ul>
      </div>

      {!!check.summary?.items.length && (
        <section aria-label="The short version" className="rounded-2xl border border-border bg-card p-4">
          <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">The short version</h2>
          <ol className="space-y-4">
            {check.summary.items.map((item, index) => (
              <li key={`${item.title}-${index}`} className="flex gap-3">
                <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${BADGE[item.severity]}`} aria-hidden>{index + 1}</span>
                <div className="min-w-0 break-words">
                  <p className={`text-xs font-bold ${KICKER[item.severity]}`}>{SEVERITY_LABEL[item.severity]}</p>
                  <p className="font-bold leading-snug text-foreground">{item.title}</p>
                  {item.nextStep && <p className="mt-0.5 text-sm text-foreground">{item.nextStep}</p>}
                  {item.reasoning && <p className="mt-0.5 text-sm text-muted-foreground">{item.reasoning}</p>}
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}

      {failed.length > 0 && (
        <div className="flex flex-col gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm sm:flex-row sm:items-center sm:justify-between" role="status">
          <p className="flex items-start gap-2 text-foreground">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span className="min-w-0 break-words">{failed.length} photo{failed.length === 1 ? "" : "s"} couldn't be looked at. {problemText(failed[0].problem)} {retryError}</span>
          </p>
          <button type="button" onClick={() => void retry()} disabled={retrying}
            className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border-2 border-amber-600/40 bg-background px-4 text-sm font-bold text-foreground disabled:opacity-60">
            {retrying && <Loader2 className="h-4 w-4 animate-spin" />} Try {failed.length === 1 ? "it" : "them"} again
          </button>
        </div>
      )}

      {SEVERITY_ORDER.map(severity => {
        const group = findings.filter(item => item.finding.severity === severity);
        if (!group.length) return null;
        return (
          <section key={severity} aria-label={SEVERITY_LABEL[severity]} className="@container space-y-3">
            <h2 className="flex items-center gap-2 font-serif text-lg font-bold text-foreground sm:text-xl">
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${BADGE[severity]}`}>{group.length}</span> {SEVERITY_LABEL[severity]}
            </h2>
            {group.map(({ photo, finding, index }) => (
              <FindingCard key={`${photo.id}-${index}`} check={check} photo={photo} finding={finding} index={index} place={nameOf(photo)} onChanged={onChanged} />
            ))}
          </section>
        );
      })}

      {retakes.length > 0 && (
        <section aria-label="Photos to retake" className="rounded-2xl border border-border bg-card p-4">
          <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">Worth retaking next time</h2>
          <ul className="space-y-3">
            {retakes.map(photo => <PhotoLine key={photo.id} check={check} photo={photo} title={nameOf(photo)} text={photo.review!.retakeTip || "This one was hard to make out."} />)}
          </ul>
        </section>
      )}

      {labels.length > 0 && (
        <section aria-label="Labels it read" className="rounded-2xl border border-border bg-card p-4">
          <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">Labels it read</h2>
          <ul className="space-y-3">
            {labels.map(photo => {
              const label = photo.review!.equipment!;
              const note = check.summary?.equipment.find(item => item.kind.toLowerCase() === label.kind.toLowerCase())?.note;
              return (
                <li key={photo.id} className="break-words text-sm">
                  <p className="font-bold text-foreground">{label.kind}{label.made && <span className="font-medium text-muted-foreground"> · made {label.made}</span>}</p>
                  <p className="break-words text-muted-foreground">
                    {[label.make, label.model && `model ${label.model}`, label.serial && `serial ${label.serial}`].filter(Boolean).join(" · ")}
                  </p>
                  {label.madeHow && <p className="text-muted-foreground">{label.madeHow}</p>}
                  {note && <p className="text-foreground">{note}</p>}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {fine.length > 0 && (
        <section aria-label="Looked fine" className="rounded-2xl border border-border bg-card p-4">
          <button type="button" onClick={() => setShowFine(value => !value)} aria-expanded={showFine}
            className="flex min-h-11 w-full items-center justify-between gap-3 text-left">
            <span className="flex items-center gap-2 font-bold text-foreground"><Check className="h-4 w-4 text-primary" strokeWidth={3} /> {fine.length} photo{fine.length === 1 ? "" : "s"} looked fine</span>
            <span className="text-sm font-semibold text-primary">{showFine ? "Hide" : "Show"}</span>
          </button>
          {showFine && (
            <ul className="mt-2 space-y-3">
              {fine.map(photo => <PhotoLine key={photo.id} check={check} photo={photo} title={nameOf(photo)} text={[photo.review!.looksFine || "Nothing to flag.", photo.review!.sinceLast].filter(Boolean).join(" ")} />)}
            </ul>
          )}
        </section>
      )}

      {(cantTell.length > 0 || nextTime.length > 0) && (
        <section aria-label="What these photos couldn't settle" className="rounded-2xl border border-border bg-card p-4">
          {cantTell.length > 0 && (
            <>
              <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">Couldn't tell from these photos</h2>
              <ul className="mb-4 list-disc space-y-1 break-words pl-5 text-sm text-foreground">{cantTell.map(line => <li key={line}>{line}</li>)}</ul>
            </>
          )}
          {nextTime.length > 0 && (
            <>
              <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">Next time, also photograph</h2>
              <ul className="list-disc space-y-1 break-words pl-5 text-sm text-foreground">{nextTime.map(line => <li key={line}>{line}</li>)}</ul>
            </>
          )}
        </section>
      )}

      <div className="flex flex-col items-start gap-1 border-t border-border pt-4 text-sm text-muted-foreground">
        <p>This is a reading of photos, not an inspection. For anything about gas, wiring or structure, have a professional look.</p>
        <button type="button" onClick={() => setConfirmDelete(true)} className="inline-flex min-h-11 items-center gap-2 font-semibold text-muted-foreground hover:text-destructive">
          <Trash2 className="h-4 w-4" /> Delete this home check and its photos
        </button>
      </div>
      <ConfirmActionDialog open={confirmDelete} onOpenChange={setConfirmDelete} title="Delete this home check?"
        description="Its photos and report are removed for good. Tasks you added to Maintenance stay."
        confirmLabel="Delete" destructive pending={deleting} error={deleteError} onConfirm={remove} />
    </div>
  );
}

function PhotoLine({ check, photo, title, text }: { check: HomeCheck; photo: CheckPhoto; title: string; text: string }) {
  return (
    <li className="flex gap-3">
      <a href={photoUrl(check.id, photo.id)} target="_blank" rel="noreferrer" className="shrink-0" aria-label={`Open the photo of ${title}`}>
        <img src={photoUrl(check.id, photo.id, "small")} alt="" loading="lazy" className="h-16 w-16 rounded-xl bg-muted object-cover" />
      </a>
      <div className="min-w-0 break-words text-sm">
        <p className="font-bold text-foreground">{title}</p>
        <p className="text-muted-foreground">{text}</p>
      </div>
    </li>
  );
}

function FindingCard({ check, photo, finding, index, place, onChanged }: {
  check: HomeCheck; photo: CheckPhoto; finding: Finding; index: number; place: string; onChanged: () => Promise<void>;
}) {
  const saved = photo.marks[String(index)];
  const [state, setState] = useState<MarkState>({ mark: saved?.mark ?? null, taskId: saved?.taskId ?? null });
  const [busy, setBusy] = useState<"task" | "mark" | null>(null);
  const [error, setError] = useState("");
  const cost = costLabel(finding.costLow, finding.costHigh);
  const shape = photo.width > 0 && photo.height > 0 ? Math.round(photo.width / photo.height * 1000) / 1000 : 1;

  const send = async (body: { mark?: Mark | null; addTask?: true }) => {
    setBusy(body.addTask ? "task" : "mark");
    setError("");
    try {
      setState(await homeCheckApi<MarkState>(`/${check.id}/findings/${photo.id}/${index}`, { method: "PUT", body: withZone(body) }));
      void onChanged();
    } catch (err) {
      setError(err instanceof HomeCheckApiError ? err.message : "That didn't save. Try again.");
    } finally {
      setBusy(null);
    }
  };
  const chip = (mark: Mark, label: string) => (
    <button type="button" onClick={() => void send({ mark: state.mark === mark ? null : mark })} disabled={busy !== null || (state.taskId !== null && mark !== "useful")}
      aria-pressed={state.mark === mark}
      className={`inline-flex min-h-11 items-center justify-center rounded-xl border-2 px-3 text-sm font-bold disabled:opacity-50 ${state.mark === mark ? "border-primary bg-primary/10 text-primary" : "border-border bg-background text-muted-foreground hover:text-foreground"}`}>
      {label}
    </button>
  );

  return (
    <article className={`overflow-hidden rounded-2xl border bg-card shadow-sm @xl:flex @xl:items-start ${finding.severity === "fix_now" ? "border-destructive/40" : "border-border"}`} data-testid="home-check-finding">
      {/* The picture keeps its own shape (the outline is placed by it), but an upright one stops at half a phone screen and sits centred.
          Beside the text only when the card itself is wide enough (36rem), whatever the window: a tablet's sidebar leaves it narrow. */}
      <a href={photoUrl(check.id, photo.id)} target="_blank" rel="noreferrer" aria-label={`Open the photo of ${place}`}
        className={`flex justify-center bg-muted @xl:m-4 @xl:mr-0 @xl:w-2/5 @xl:shrink-0 @xl:overflow-hidden @xl:rounded-xl ${TALLEST[shape < 1 ? "upright" : "wide"]}`}>
        <span className="relative block" style={{ aspectRatio: `${photo.width} / ${photo.height}`, width: `min(100%, calc(var(--tall) * ${shape}))` }}>
          <img src={photoUrl(check.id, photo.id, "small")} alt={`${place}: ${finding.title}`} loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
          {finding.box && (
            <span aria-hidden className="absolute rounded-md"
              style={{
                left: `${finding.box.x * 100}%`, top: `${finding.box.y * 100}%`, width: `${finding.box.w * 100}%`, height: `${finding.box.h * 100}%`,
                border: `3px solid ${OUTLINE[finding.severity]}`, boxShadow: "0 0 0 2px rgba(255,255,255,0.9), inset 0 0 0 1px rgba(0,0,0,0.35)",
              }} />
          )}
        </span>
      </a>
      <div className="min-w-0 flex-1 space-y-2 break-words p-4">
        <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{place}</p>
        <h3 className="text-lg font-bold leading-snug text-foreground">{finding.title}</h3>
        <dl className="space-y-2 text-sm leading-relaxed">
          {finding.evidence && <div><dt className="inline font-bold text-foreground">What it sees: </dt><dd className="inline text-foreground">{finding.evidence}</dd></div>}
          {photo.review?.sinceLast && <div><dt className="inline font-bold text-foreground">Since last time: </dt><dd className="inline text-foreground">{photo.review.sinceLast}</dd></div>}
          {finding.why && <div><dt className="inline font-bold text-foreground">Why it matters: </dt><dd className="inline text-foreground">{finding.why}</dd></div>}
          <div><dt className="inline font-bold text-foreground">What to do: </dt><dd className="inline text-foreground">{finding.action}</dd></div>
        </dl>
        <p className="text-sm text-muted-foreground">{[WHO_LABEL[finding.who], cost, CONFIDENCE_LABEL[finding.confidence]].filter(Boolean).join(" · ")}</p>
        {/* Add to Maintenance across the top, the two marks sharing the row under it: three in a row never fit beside the photo. */}
        <div className="grid grid-cols-2 gap-2 pt-1">
          {state.taskId !== null ? (
            <Link href="/tasks?view=maintenance" className="col-span-2 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary/10 px-3 text-sm font-bold text-primary">
              <Check className="h-4 w-4" strokeWidth={3} /> In Maintenance
            </Link>
          ) : (
            <button type="button" onClick={() => void send({ addTask: true })} disabled={busy !== null}
              className="col-span-2 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-60">
              {busy === "task" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wrench className="h-4 w-4" />} Add to Maintenance
            </button>
          )}
          {chip("knew", "Already knew")}
          {chip("wrong", "Not right")}
        </div>
        {error && <p className="text-sm font-medium text-destructive" role="alert">{error}</p>}
      </div>
    </article>
  );
}

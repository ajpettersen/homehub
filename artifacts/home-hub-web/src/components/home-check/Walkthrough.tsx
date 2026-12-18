import { useState, type ChangeEvent } from "react";
import { FolderOpen, Loader2, Video } from "lucide-react";
import { HomeCheckApiError, homePlanApi, withZone, type HomeCheck } from "@/lib/homeCheck";
import { problemText } from "@/lib/homeCheckRules";
import { stillsFromVideo } from "@/lib/homeCheckVideo";

// The first step of a home's first check: film a walk-through, and the home
// gets its own list of photos to take from then on. The video is read here,
// on the phone; only small stills picked from it are sent.

interface Props {
  check: HomeCheck;
  /** Re-read the check (it carries where the walk-through stands). */
  onChanged: () => Promise<void>;
  /** Making the list was interrupted and asking again didn't work: offer the way on instead of a spinner. */
  stuck?: boolean;
}

type Busy =
  | { step: "reading"; done: number; total: number }
  | { step: "sending"; done: number; total: number }
  | { step: "starting" }
  | null;

const TIPS = [
  "Start where the equipment is: water heater, furnace, electrical panel, anything with pipes or wires.",
  "Open the cabinet under each sink, and look behind the washer and dryer.",
  "The basement or crawl space, and the attic hatch if it's easy.",
  "Outside, one slow lap around the house.",
  "Lights on. Walk slowly and hold still for a second on each thing.",
  "Best with nobody in the shot, and mail and screens out of view: stills from the video are what gets looked at.",
];

export function Walkthrough({ check, onChanged, stuck }: Props) {
  const { plan, property } = check;
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState("");
  const [leaving, setLeaving] = useState(false);

  const fail = (err: unknown, fallback: string) => setError(err instanceof HomeCheckApiError ? err.message : fallback);

  const make = async () => {
    setBusy({ step: "starting" });
    setError("");
    try {
      await homePlanApi(property.id, "make", withZone());
      await onChanged();
    } catch (err) {
      fail(err, "Couldn't start. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const film = async (file: File) => {
    setError("");
    setBusy({ step: "reading", done: 0, total: plan.limits.frames });
    try {
      const stills = await stillsFromVideo(file, plan.limits.frames, (done, total) => setBusy({ step: "reading", done, total }));
      if (stills.length < plan.limits.minFrames) {
        throw new HomeCheckApiError("That video didn't show enough to work from. Film with the lights on, for at least half a minute.", 0);
      }
      await homePlanApi(property.id, "film");
      for (const [index, still] of stills.entries()) {
        setBusy({ step: "sending", done: index, total: stills.length });
        await homePlanApi(property.id, "frames", { image: still.image, at: still.at });
      }
      setBusy({ step: "starting" });
      await homePlanApi(property.id, "make", withZone());
      await onChanged();
    } catch (err) {
      fail(err, "That video didn't go through. Try again.");
      await onChanged().catch(() => undefined);
    } finally {
      setBusy(null);
    }
  };
  const picked = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void film(file);
  };

  /** "Skip" with no list yet; "Keep my list" when filming again. */
  const leave = async () => {
    setLeaving(true);
    setError("");
    try {
      await homePlanApi(property.id, plan.hasList ? "cancel" : "skip");
      await onChanged();
    } catch (err) {
      fail(err, "Couldn't do that. Try again.");
      setLeaving(false);
    }
  };

  const interrupted = plan.status === "planning" && plan.stalled && !!stuck;
  if (plan.status === "planning" && !interrupted) {
    return (
      <Progress title={`Making ${property.name}'s photo list…`}
        body="Looking through the stills from your video. This takes a minute or two. You can leave this page; it keeps going." />
    );
  }
  if (busy?.step === "reading") {
    return <Progress title="Picking stills from your video…" body="This happens on your phone. The video isn't uploaded." done={busy.done} total={busy.total} />;
  }
  if (busy?.step === "sending") {
    return <Progress title="Sending the stills…" body="Keep this page open." done={busy.done} total={busy.total} unit="stills" />;
  }
  if (busy?.step === "starting") return <Progress title="Starting…" body="" />;

  // Every still arrived but the list didn't get made: one tap tries again, without filming again.
  // (Stills from a video that only half arrived carry no problem, and are replaced by the next video.)
  const waiting = (interrupted || (plan.status === "filming" && !!plan.problem)) && plan.frames >= plan.limits.minFrames;
  const off = !plan.modelReady;
  // Today's allowance is used up: trying again today can only fail.
  const tomorrow = plan.problem === "limit";
  // One filled button in the card: "Try again" while stills are waiting, otherwise "Film it now".
  const pick = "relative inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-xl px-5 text-sm font-bold has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring";
  const filled = "bg-primary text-primary-foreground hover:bg-primary/90 has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-card";
  const outlined = "border-2 border-border bg-background text-foreground hover:border-primary/50";

  return (
    <div data-testid="home-check-walkthrough">
      <div className="rounded-2xl border border-border bg-card p-4 sm:p-5">
        {/* Balanced, so a phone doesn't leave "through" alone on the second line. */}
        <h2 className="text-balance break-words font-serif text-xl font-bold text-foreground">
          {plan.hasList ? "Film a new walk-through" : "First, a quick video walk-through"}
        </h2>

        {/* What went wrong comes before the how-to: its one tap is all that's needed. */}
        {waiting && (
          <div className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-sm text-foreground" role="status">
            <p className="break-words">
              {interrupted ? "Making the list was interrupted." : `The list didn't get made. ${problemText(plan.problem)}`}{" "}
              {tomorrow ? "The stills from your video are kept until then." : "The stills from your video are kept."}
            </p>
            {!tomorrow && (
              <button type="button" onClick={() => void make()} disabled={off}
                className="mt-2 inline-flex min-h-11 items-center rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
                Try again
              </button>
            )}
          </div>
        )}

        <p className={`break-words text-sm text-foreground ${waiting ? "mt-3" : "mt-1.5"}`}>
          Walk through {property.name} filming with your phone, 2 to 4 minutes. HomeHub picks stills from the video and
          makes this home's own list of photos to take: what it actually has, and where each thing is. Every home check after this uses that list.
        </p>

        <ul className="mt-3 space-y-1.5 text-sm text-muted-foreground">
          {TIPS.map(tip => (
            <li key={tip} className="flex gap-2">
              <span className="mt-[0.45rem] h-1.5 w-1.5 shrink-0 rounded-full bg-primary/50" aria-hidden />
              <span>{tip}</span>
            </li>
          ))}
        </ul>

        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          <label className={`${pick} ${waiting && !tomorrow ? outlined : filled} ${off ? "pointer-events-none opacity-50" : ""}`}>
            <Video className="h-4 w-4" /> Film it now
            <input type="file" accept="video/*" capture="environment" className="sr-only" onChange={picked} disabled={off} />
          </label>
          <label className={`${pick} ${outlined} ${off ? "pointer-events-none opacity-50" : ""}`}>
            <FolderOpen className="h-4 w-4" /> Choose a video
            <input type="file" accept="video/*" className="sr-only" onChange={picked} disabled={off} />
          </label>
        </div>
        {error && <p className="mt-3 text-sm font-medium text-destructive" role="alert">{error}</p>}
        {off && <p className="mt-3 text-sm text-muted-foreground">Home check isn't switched on yet.</p>}

        <p className="mt-4 text-xs text-muted-foreground">
          The video stays on your phone. Up to {plan.limits.frames} stills from it are sent to HomeHub and on to Anthropic's Claude to make the list.
          The stills your list shows are kept with it; the rest are deleted once it's made.
        </p>

        {/* The way out belongs to this card, under a rule, like the "Film a walk-through" link on the photo list. The page's own "Delete this home check" sits apart, below. */}
        <div className="mt-3 border-t border-border pt-2">
          <button type="button" onClick={() => void leave()} disabled={leaving}
            className="inline-flex min-h-11 items-center gap-2 text-left text-sm font-semibold text-primary underline-offset-2 hover:underline disabled:opacity-60">
            {leaving && <Loader2 className="h-4 w-4 shrink-0 animate-spin" />}
            {plan.hasList ? "Keep the list I have" : "Skip this and use the standard list"}
          </button>
        </div>
      </div>
    </div>
  );
}

function Progress({ title, body, done, total, unit }: { title: string; body: string; done?: number; total?: number; unit?: string }) {
  const counted = typeof done === "number" && typeof total === "number" && total > 0;
  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-center px-6 py-14 text-center" role="status">
      <Loader2 className="h-7 w-7 animate-spin text-primary" />
      <h2 className="mt-4 text-balance break-words font-serif text-xl font-bold text-foreground">{title}</h2>
      {body && <p className="mt-2 text-balance text-sm text-muted-foreground">{body}</p>}
      {counted && (
        <div className="mt-5 w-full">
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
            <div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${Math.round(done / total * 100)}%` }} />
          </div>
          {unit && <p className="mt-2 text-sm font-semibold text-foreground">{done} of {total} {unit}</p>}
        </div>
      )}
    </div>
  );
}

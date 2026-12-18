import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useParams } from "wouter";
import { ChevronLeft, Loader2, Trash2 } from "lucide-react";
import { ConfirmActionDialog } from "@/components/ui/confirm-action-dialog";
import { HomeCheckApiError, homeCheckApi, homePlanApi, withZone, type HomeCheck } from "@/lib/homeCheck";
import { problemText } from "@/lib/homeCheckRules";
import { TakePhotos } from "@/components/home-check/TakePhotos";
import { Walkthrough } from "@/components/home-check/Walkthrough";
import { QuickQuestions } from "@/components/home-check/QuickQuestions";
import { Report } from "@/components/home-check/Report";

/**
 * A home check (`/home-check/:id`, started from Maintenance): photograph set
 * spots around a home, answer a few quick questions, read what the photos
 * show. A home's first check starts by offering a filmed walk-through, which
 * makes that home's own list of spots. The reviewing happens on the server; this page asks how it's going
 * and can be left and come back to. Parents only.
 */
export default function HomeCheckPage() {
  const params = useParams<{ id: string }>();
  const checkId = Number(params.id);
  const [, navigate] = useLocation();
  const [check, setCheck] = useState<HomeCheck | null>(null);
  const [error, setError] = useState<HomeCheckApiError | null>(null);
  const [retrying, setRetrying] = useState(false);
  const nudged = useRef("");
  const [listStuck, setListStuck] = useState(false);

  const load = useCallback(async () => {
    try {
      setCheck(await homeCheckApi<HomeCheck>(`/${checkId}`));
      setError(null);
    } catch (err) {
      setError(err instanceof HomeCheckApiError ? err : new HomeCheckApiError("Couldn't load this home check.", 0));
    }
  }, [checkId]);
  useEffect(() => { void load(); }, [load]);

  const status = check?.status;
  // The walk-through comes before the photos: offered once (until it's filmed or skipped), and whenever one is under way.
  const plan = check?.plan;
  const filming = status === "taking" && !!plan
    && (plan.status === "filming" || plan.status === "planning" || (plan.status === "none" && check?.photos.length === 0));
  const working = status === "asking" || status === "reviewing" || (filming && plan?.status === "planning");
  // While the server is working, ask how it's going.
  useEffect(() => {
    if (!working) return;
    const timer = window.setInterval(() => void load(), 2500);
    return () => window.clearInterval(timer);
  }, [working, load]);

  const askQuestions = useCallback(async () => {
    await homeCheckApi(`/${checkId}/questions`, { method: "POST", body: withZone() });
    await load();
  }, [checkId, load]);
  const review = useCallback(async (answers?: Record<string, string>) => {
    await homeCheckApi(`/${checkId}/review`, { method: "POST", body: withZone(answers ? { answers } : {}) });
    await load();
  }, [checkId, load]);

  // Work a restart interrupted is asked for again, once per stage. Nothing to
  // ask about the photos: straight on to the review.
  const noQuestions = status === "questions" && check?.questions.length === 0 && !check.problem;
  useEffect(() => {
    if (!check || !(check.stalled || noQuestions)) return;
    const key = `${check.id}:${check.status}:${check.stalled}`;
    if (nudged.current === key) return;
    nudged.current = key;
    void (check.status === "asking" ? askQuestions() : review()).catch(() => undefined);
  }, [check, noQuestions, askQuestions, review]);
  // The same for a home's list that a restart interrupted.
  const listStalled = filming && !!plan?.stalled;
  const propertyId = check?.property.id;
  useEffect(() => {
    if (!listStalled || !propertyId || nudged.current === `list:${propertyId}`) return;
    nudged.current = `list:${propertyId}`;
    void homePlanApi(propertyId, "make", withZone()).then(() => { setListStuck(false); return load(); }, () => setListStuck(true));
  }, [listStalled, propertyId, load]);

  if (error && !check) {
    if (error.status === 403) return <Message title="This one's for parents" body="Home checks are done from a parent's account." />;
    if (error.notReady) return <Message title="Not switched on yet" body="Home check arrives with the next update. Nothing you need to do." />;
    if (error.status === 404) return <Message title="That home check is gone" body="It may have been deleted." action={<BackLink />} />;
    return <Message title="Couldn't load this home check" body="Check your connection and try again."
      action={<button type="button" onClick={() => void load()} className="min-h-11 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground">Try again</button>} />;
  }
  if (!check) return <div className="flex flex-1 items-center justify-center p-10"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;

  const answering = status === "questions" && !check.problem && check.questions.length > 0;
  const tryAgain = async () => {
    setRetrying(true);
    try { await review(); } catch { /* the page says what's wrong on the next read */ } finally { setRetrying(false); }
  };

  return (
    <div className={`mx-auto w-full ${answering ? "max-w-md" : "max-w-2xl"}`} data-testid="home-check-page">
      {/* While it asks its questions a phone gets a one-line header, so the answers fit above the tab bar. */}
      <header className={answering ? "mb-1 flex items-center justify-between gap-3 sm:mb-4 sm:block" : "mb-4"}>
        <BackLink />
        <h1 className={`min-w-0 break-words font-serif font-bold text-foreground sm:mt-1 sm:text-3xl ${answering ? "text-right text-base sm:text-left" : "mt-1 text-2xl"}`}>
          Home check <span className="text-muted-foreground">· {check.property.name}</span>
        </h1>
      </header>

      {filming && <Walkthrough check={check} onChanged={load} stuck={listStuck} />}
      {status === "taking" && !filming && <TakePhotos check={check} onChanged={load} onDone={askQuestions} />}

      {status === "asking" && (
        <Working title={`Taking a first look at your ${check.photos.length} photo${check.photos.length === 1 ? "" : "s"}…`}
          body="In a moment it may ask a few quick questions about things a camera can't show." />
      )}

      {status === "questions" && check.problem && (
        <Message title="The review didn't finish" body={`${problemText(check.problem)} Your photos and answers are safe.`}
          action={<button type="button" onClick={() => void tryAgain()} disabled={retrying} className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-primary px-6 text-sm font-bold text-primary-foreground disabled:opacity-60">{retrying && <Loader2 className="h-4 w-4 animate-spin" />} Try again</button>} />
      )}
      {status === "questions" && !check.problem && check.questions.length > 0 && <QuickQuestions check={check} onAnswered={review} />}
      {noQuestions && <Working title="Looking closely at each photo…" body="This takes a minute or two." />}

      {status === "reviewing" && (
        <Working title="Looking closely at each photo…" body="This takes a minute or two. You can leave this page; it keeps going."
          progress={check.progress} />
      )}

      {status === "done" && <Report check={check} onChanged={load} onRetry={() => review()} onDeleted={() => navigate("/tasks?view=maintenance")} />}

      {/* An unfinished check can be thrown away too (a home has one at a time). The report has its own. */}
      {(status === "taking" || status === "questions") && <StartOver checkId={check.id} onDeleted={() => navigate("/tasks?view=maintenance")} />}
    </div>
  );
}

function StartOver({ checkId, onDeleted }: { checkId: number; onDeleted: () => void }) {
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setDeleting(true);
    setError(null);
    try {
      await homeCheckApi(`/${checkId}`, { method: "DELETE" });
      onDeleted();
    } catch (err) {
      setError(err instanceof HomeCheckApiError ? err.message : "Couldn't delete it. Try again.");
      setDeleting(false);
    }
  };
  return (
    <div className="mt-6 text-center">
      <button type="button" onClick={() => setOpen(true)} className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-muted-foreground hover:text-destructive">
        <Trash2 className="h-4 w-4" /> Delete this home check and its photos
      </button>
      <ConfirmActionDialog open={open} onOpenChange={setOpen} title="Delete this home check?"
        description="Its photos are removed for good. You can start a new one any time."
        confirmLabel="Delete" destructive pending={deleting} error={error} onConfirm={remove} />
    </div>
  );
}

const BackLink = () => (
  <Link href="/tasks?view=maintenance" className="-ml-1 inline-flex min-h-11 shrink-0 items-center gap-0.5 text-sm font-semibold text-primary underline-offset-2 hover:underline">
    <ChevronLeft className="h-4 w-4" aria-hidden="true" /> Maintenance
  </Link>
);

function Working({ title, body, progress }: { title: string; body: string; progress?: { done: number; total: number } }) {
  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-center px-6 py-14 text-center" role="status">
      <Loader2 className="h-7 w-7 animate-spin text-primary" />
      <h2 className="mt-4 text-balance break-words font-serif text-xl font-bold text-foreground">{title}</h2>
      <p className="mt-2 text-balance text-sm text-muted-foreground">{body}</p>
      {progress && progress.total > 0 && (
        <div className="mt-5 w-full">
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
            <div className="h-full rounded-full bg-primary transition-[width] duration-500" style={{ width: `${Math.round(progress.done / progress.total * 100)}%` }} />
          </div>
          <p className="mt-2 text-sm font-semibold text-foreground">{progress.done} of {progress.total} photos</p>
        </div>
      )}
    </div>
  );
}

function Message({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-center px-6 py-14 text-center">
      <h1 className="font-serif text-2xl font-bold text-foreground">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{body}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams } from "wouter";
import { Camera, Loader2 } from "lucide-react";
import { HomeCheckApiError, dueHomeChecks, homeCheckApi, homeCheckHref, homeCheckOverview } from "@/lib/homeCheck";
import { dueCheckText } from "@/lib/homeCheckRules";

type Problem = { title: string; body: string };

function problemFor(err: unknown, fallback: Problem): Problem {
  const failed = err instanceof HomeCheckApiError ? err : null;
  if (failed?.status === 403) return { title: "This one's for parents", body: "Home checks are done from a parent's account." };
  if (failed?.notReady) return { title: "Not switched on yet", body: "Home check arrives with the next update. Nothing you need to do." };
  if (failed?.status === 404) return { title: "That home isn't here", body: "It may have been removed." };
  return fallback;
}

/**
 * /home-check/start/:propertyId — where a "time for a home check" reminder
 * leads (Home's row and the phone alert). A check already under way opens at
 * once. Otherwise it asks: opening a link never starts one by itself, since
 * a link can come from anywhere and starting makes a visit (and, on a home
 * with many, lets its oldest one go). Parents only, like the rest.
 */
export default function HomeCheckStart() {
  const params = useParams<{ propertyId: string }>();
  const [, navigate] = useLocation();
  const propertyId = params.propertyId ?? "";
  const [problem, setProblem] = useState<Problem | null>(null);
  const [ready, setReady] = useState(false);
  const [name, setName] = useState("");
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState("");
  const asked = useRef("");

  useEffect(() => {
    if (asked.current === propertyId) return;
    asked.current = propertyId;
    setProblem(null);
    setReady(false);
    setName("");
    if (!/^[1-9]\d{0,8}$/.test(propertyId)) {
      setProblem({ title: "That home isn't here", body: "It may have been removed." });
      return;
    }
    let current = true;
    homeCheckOverview(propertyId).then(
      overview => {
        if (!current) return;
        if (!overview.ready) setProblem({ title: "Not switched on yet", body: "Home check arrives with the next update. Nothing you need to do." });
        else if (overview.activeId) navigate(homeCheckHref(overview.activeId), { replace: true });
        else setReady(true);
      },
      (err: unknown) => {
        if (current) setProblem(problemFor(err, { title: "Couldn't open the home check", body: "Check your connection and try again from Maintenance." }));
      },
    );
    // The home's name, when it's one that's due. Without it the page just doesn't name the home.
    dueHomeChecks().then(due => {
      if (current) setName(due.find(home => String(home.propertyId) === propertyId)?.name ?? "");
    }, () => undefined);
    return () => { current = false; };
  }, [propertyId, navigate]);

  const start = async () => {
    setStarting(true);
    setStartError("");
    try {
      const made = await homeCheckApi<{ id: number }>("", { method: "POST", body: { propertyId } });
      navigate(homeCheckHref(made.id), { replace: true });
    } catch (err) {
      const known = problemFor(err, { title: "", body: "" });
      if (known.title) setProblem(known);
      else setStartError(err instanceof HomeCheckApiError ? err.message : "Couldn't start a home check. Try again.");
      setStarting(false);
    }
  };

  if (problem) {
    return (
      <div className="mx-auto flex w-full max-w-md flex-col items-center px-6 py-14 text-center" data-testid="home-check-start-problem">
        {/* The Home check page's own small message (Message in pages/HomeCheck.tsx): same sizes and spacing. */}
        <h1 className="text-balance break-words font-serif text-2xl font-bold text-foreground">{problem.title}</h1>
        <p className="mt-2 text-balance text-sm text-muted-foreground">{problem.body}</p>
        <Link href="/tasks?view=maintenance" className="mt-5 inline-flex min-h-11 items-center rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground hover:bg-primary/90">
          Go to Maintenance
        </Link>
      </div>
    );
  }
  if (!ready) {
    return (
      <div className="flex flex-1 items-center justify-center p-10" role="status" aria-label="Opening the home check">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }
  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-center px-6 py-14 text-center" data-testid="home-check-start">
      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary" aria-hidden="true">
        <Camera className="h-6 w-6" />
      </span>
      <h1 className="mt-4 text-balance break-words font-serif text-2xl font-bold text-foreground">{dueCheckText(name)}</h1>
      <p className="mt-2 text-balance text-sm text-muted-foreground">
        Photograph the same spots again and see what changed. You can stop partway and pick it up later.
      </p>
      <button type="button" onClick={() => void start()} disabled={starting}
        className="mt-5 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-60">
        {starting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />} Start a home check
      </button>
      {startError && <p className="mt-3 text-sm font-medium text-destructive" role="alert">{startError}</p>}
      <Link href="/tasks?view=maintenance" className="mt-3 inline-flex min-h-11 items-center px-3 text-sm font-semibold text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
        Not now
      </Link>
    </div>
  );
}

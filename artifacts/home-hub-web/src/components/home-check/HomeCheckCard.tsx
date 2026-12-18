import { useCallback, useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { format, parseISO } from "date-fns";
import { Bell, Camera, ChevronRight, Loader2 } from "lucide-react";
import { HomeCheckApiError, homeCheckApi, homeCheckHref, homeCheckOverview, saveHomeReminder, type CheckOverview } from "@/lib/homeCheck";
import { countsLabel, REMIND_CHOICES, remindFromValue, reminderLine, remindValue } from "@/lib/homeCheckRules";

// A home's photo check-ups, on its Maintenance view (pages/Maintenance.tsx):
// start one, pick up the one under way, or open an earlier report. Parents
// only: for anyone else (and before the migration) the card isn't there.
// "Remind me" is how often this home comes due: Home then shows a row and
// parents' phones get one alert (Settings → Notifications has the switch).

const SHOWN = 3;

export function HomeCheckCard({ property }: { property: { id: string; name: string } }) {
  const [, navigate] = useLocation();
  const [data, setData] = useState<CheckOverview | null>(null);
  const [hidden, setHidden] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [remindError, setRemindError] = useState("");

  const load = useCallback(async () => {
    try {
      setData(await homeCheckOverview(property.id));
      setHidden(false);
    } catch {
      // Not a parent, not switched on, or it simply failed: say nothing here.
      setHidden(true);
    }
  }, [property.id]);
  useEffect(() => {
    setData(null);
    setError("");
    setRemindError("");
    void load();
  }, [load]);

  if (hidden || !data?.ready) return null;

  const start = async () => {
    setStarting(true);
    setError("");
    try {
      const made = await homeCheckApi<{ id: number }>("", { method: "POST", body: { propertyId: property.id } });
      navigate(homeCheckHref(made.id));
    } catch (err) {
      setError(err instanceof HomeCheckApiError ? err.message : "Couldn't start a home check. Try again.");
      setStarting(false);
    }
  };
  const remind = async (value: string) => {
    setSaving(true);
    setRemindError("");
    try {
      const { every, dueDay, nextDay, showing } = await saveHomeReminder(property.id, remindFromValue(value));
      setData(current => (current ? { ...current, reminder: { every, dueDay, nextDay, showing } } : current));
    } catch (err) {
      setRemindError(err instanceof HomeCheckApiError ? err.message : "Couldn't save that. Try again.");
    } finally {
      setSaving(false);
    }
  };
  const reminder = data.reminder ?? null;
  const finished = data.checks.filter(check => check.status === "done").slice(0, SHOWN);
  const active = data.checks.find(check => check.id === data.activeId);

  return (
    <section className="space-y-3 rounded-2xl border border-border bg-card p-4 shadow-sm" aria-label="Home check" data-testid="home-check-card">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        {/* The heading is the rental card's (RentalTurnovers): a plain icon beside a serif title. */}
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 font-serif text-lg font-bold text-foreground sm:text-xl">
            <Camera className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" /> Home check
          </h2>
          <p className="mt-0.5 break-words text-sm text-muted-foreground">
            {finished.length || active
              ? `Photograph the same spots again and see what changed at ${property.name}.`
              : data.plan === "none"
                ? `Film a quick walk-through of ${property.name} to get its own photo list, then photograph those spots and see what's worth fixing.`
                : `Photograph a few spots around ${property.name} and get what's worth fixing, from your own photos.`}
          </p>
        </div>
        {active ? (
          <Link href={homeCheckHref(active.id)} className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90">
            {active.status === "taking" ? `Keep going · ${active.photoCount} photo${active.photoCount === 1 ? "" : "s"}` : "See how it's going"}
          </Link>
        ) : (
          // Quiet, like "Connect a calendar" beside it: the page's one filled button is Add Task.
          <button type="button" onClick={() => void start()} disabled={starting}
            className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border-2 border-primary/30 bg-primary/5 px-4 text-sm font-bold text-primary hover:bg-primary/10 disabled:opacity-60">
            {starting && <Loader2 className="h-4 w-4 animate-spin" />} Start a home check
          </button>
        )}
      </div>
      {error && <p className="text-sm font-medium text-destructive" role="alert">{error}</p>}
      {reminder && (
        // The heading row's shape again: words on the left, the control on the card's right edge
        // (under the button). On a phone the line about when goes below, at the card's full width.
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 border-t border-border pt-3" data-testid="home-check-reminder">
          <label htmlFor={`home-check-remind-${property.id}`} className="flex items-center gap-2 text-sm font-bold text-foreground">
            <Bell className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" /> Remind me
          </label>
          {/* The spinner hangs off the picker's left, so saving never moves it. */}
          <div className="relative sm:row-span-2">
            {saving && <Loader2 className="absolute right-full top-1/2 mr-2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" aria-hidden="true" />}
            {/* The page's own form controls (Add Task's pickers): a native picker, so phones show their own. */}
            <select id={`home-check-remind-${property.id}`} value={remindValue(reminder.every)} disabled={saving}
              onChange={event => void remind(event.target.value)}
              className="min-h-11 max-w-full rounded-xl border-2 border-border bg-background px-3 text-sm font-medium text-foreground focus:border-primary focus:outline-none disabled:opacity-60">
              {REMIND_CHOICES.map(choice => <option key={remindValue(choice.every)} value={remindValue(choice.every)}>{choice.label}</option>)}
            </select>
          </div>
          <p className="col-span-2 break-words text-sm text-muted-foreground sm:col-span-1" aria-live="polite">
            <span className={reminder.showing ? "font-medium text-foreground" : undefined}>{reminderLine(reminder, day => format(parseISO(day), "MMM d, yyyy"))}</span>
            {reminder.every ? " It shows on Home, and on your phone if notifications are on." : ""}
          </p>
          {remindError && <p className="col-span-2 text-sm font-medium text-destructive" role="alert">{remindError}</p>}
        </div>
      )}
      {finished.length > 0 && (
        <ul className="-mb-2 divide-y divide-border border-t border-border">
          {finished.map(check => (
            <li key={check.id}>
              <Link href={homeCheckHref(check.id)} className="flex min-h-12 items-center justify-between gap-3 py-2 text-sm text-foreground hover:text-primary">
                <span className="min-w-0">
                  <span className="font-semibold">{format(parseISO(check.createdAt), "MMM d, yyyy")}</span>
                  <span className="text-muted-foreground"> · {countsLabel(check.counts)}</span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

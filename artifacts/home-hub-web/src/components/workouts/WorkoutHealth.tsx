import { Fragment, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { Flame, Repeat2, Trophy } from "lucide-react";
import { CardBones } from "@/components/brand/PageSkeleton";
import { WorkoutReminderSetting } from "@/components/workouts/WorkoutReminderSetting";

type WorkoutType = "strength" | "cardio" | "mobility" | "other";
type TypeTotals = { type: WorkoutType; sessions: number; minutes: number; sets: number; volumeLbs: number };
type PeriodTotals = {
  done: number; skipped: number; moved: number; missed: number; toDo: number; together: number; minutes: number;
  byType: TypeTotals[];
};
type TrendWeek = { weekStart: string; done: number; skipped: number; minutes: number };
export type WorkoutHealthData = {
  today: string; weekStart: string; monthStart: string;
  week: PeriodTotals; month: PeriodTotals;
  streaks: { weeks: number; bestWeeks: number; doneInARow: number };
  trend: TrendWeek[];
  hasData: boolean;
};

const TYPE_LABEL: Record<WorkoutType, string> = { strength: "Strength", cardio: "Cardio", mobility: "Mobility", other: "Other" };

async function readHealth(): Promise<WorkoutHealthData> {
  const response = await fetch("/api/workout-health", { credentials: "include", cache: "no-store" });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

function minutesLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

function Stat({ label, value, hint, testId }: { label: string; value: string | number; hint?: string; testId: string }) {
  return (
    <div className="min-w-0 rounded-2xl border border-border bg-card p-3 sm:p-4" data-testid={testId}>
      <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="mt-1 break-words font-serif text-2xl font-bold leading-tight text-foreground sm:text-3xl sm:leading-none">{value}</p>
      {hint && <p className="mt-1.5 truncate text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** Workouts done per week, 12 weeks; hover or focus a bar for its numbers. A table carries the same for screen readers. */
function TrendChart({ trend, weekStart }: { trend: TrendWeek[]; weekStart: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(4, ...trend.map(week => week.done));
  const shown = hover === null ? null : trend[hover];
  return (
    <figure className="flex flex-col rounded-2xl border border-border bg-card p-4" data-testid="health-trend">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-bold text-foreground">Workouts done each week</span>
        <span className="text-xs text-muted-foreground" aria-live="polite">
          {shown
            ? `Week of ${format(new Date(`${shown.weekStart}T12:00:00`), "MMM d")}: ${shown.done} done${shown.skipped ? `, ${shown.skipped} skipped` : ""}, ${minutesLabel(shown.minutes)}`
            : "Last 12 weeks"}
        </span>
      </figcaption>
      <div className="relative mt-4 h-36 lg:h-auto lg:min-h-36 lg:flex-1">
        {(max % 2 === 0 ? [0, max / 2, max] : [0, max]).map(tick => (
          <div key={tick} className="absolute inset-x-0 border-t border-border/60" style={{ bottom: `${(tick / max) * 100}%` }} aria-hidden="true">
            <span className="absolute -top-2 right-full mr-1 hidden text-[10px] tabular-nums text-muted-foreground sm:block">{tick}</span>
          </div>
        ))}
        <div className="absolute inset-0 flex items-end gap-[2px]" aria-hidden="true">
          {trend.map((week, index) => {
            const current = week.weekStart === weekStart;
            return (
              <div
                key={week.weekStart}
                className="flex h-full min-w-0 flex-1 cursor-default items-end justify-center"
                onMouseEnter={() => setHover(index)}
                onMouseLeave={() => setHover(null)}
                onClick={() => setHover(hover === index ? null : index)}
              >
                <div
                  className={`w-full max-w-7 rounded-t-[4px] transition-opacity ${current ? "bg-primary" : "bg-primary/70"} ${hover !== null && hover !== index ? "opacity-50" : ""}`}
                  style={{ height: week.done ? `${(week.done / max) * 100}%` : "2px" }}
                />
              </div>
            );
          })}
        </div>
      </div>
      <div className="mt-1.5 flex h-4 gap-[2px] text-[10px] tabular-nums text-muted-foreground" aria-hidden="true">
        {trend.map((week, index) => {
          const last = index === trend.length - 1;
          return (
            <span key={week.weekStart} className="relative min-w-0 flex-1">
              {(index % 3 === 2 || last) && (
                <span className={`absolute top-0 whitespace-nowrap ${last ? "right-0" : "left-1/2 -translate-x-1/2"}`}>
                  {week.weekStart === weekStart ? "This wk" : format(new Date(`${week.weekStart}T12:00:00`), "MMM d")}
                </span>
              )}
            </span>
          );
        })}
      </div>
      <table className="sr-only">
        <caption>Workouts done each week, last 12 weeks</caption>
        <thead><tr><th>Week of</th><th>Done</th><th>Skipped</th><th>Minutes</th></tr></thead>
        <tbody>
          {trend.map(week => (
            <tr key={week.weekStart}><td>{week.weekStart}</td><td>{week.done}</td><td>{week.skipped}</td><td>{week.minutes}</td></tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

/**
 * Workouts → Health: your own numbers from HomeHub's workouts (yours, and
 * "Together" ones you're in). Nothing from Apple Health or a watch: a web
 * app can't read those.
 */
export function WorkoutHealth() {
  const [range, setRange] = useState<"week" | "month">("week");
  const query = useQuery({ queryKey: ["workout-health"], queryFn: readHealth, retry: false });

  if (query.isLoading) {
    return <div className="space-y-3">{[1, 2, 3].map(index => <CardBones key={index} lines={2} />)}</div>;
  }
  if (query.isError || !query.data) {
    const forbidden = query.error instanceof Error && query.error.message === "403";
    return (
      <div className="rounded-3xl border-2 border-dashed border-border p-6 text-center">
        <p className="text-sm font-medium text-muted-foreground" role="alert">
          {forbidden ? "Health shows a parent's own workouts. Sign in with your own account to see yours." : "Couldn't load your health numbers."}
        </p>
        {!forbidden && <button type="button" onClick={() => query.refetch()} className="mt-3 rounded-xl border border-border bg-background px-4 py-2 text-sm font-bold">Try again</button>}
      </div>
    );
  }

  const data = query.data;
  const period = range === "week" ? data.week : data.month;
  const periodName = range === "week" ? "this week" : format(new Date(`${data.monthStart}T12:00:00`), "MMMM");
  const planned = period.done + period.skipped + period.missed;

  return (
    <section aria-labelledby="health-heading" className="space-y-4" data-testid="workout-health">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 id="health-heading" className="font-serif text-2xl font-bold">Your health</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">Only your workouts and Together ones you're in. Nobody else sees these.</p>
        </div>
        <div className="flex rounded-xl bg-muted/60 p-1" role="radiogroup" aria-label="Time range">
          {(["week", "month"] as const).map(value => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={range === value}
              data-testid={`health-range-${value}`}
              onClick={() => setRange(value)}
              className={`min-h-11 rounded-lg px-3 sm:min-h-9 text-sm font-bold transition-colors ${range === value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
            >
              {value === "week" ? "This week" : "This month"}
            </button>
          ))}
        </div>
      </div>

      {!data.hasData ? (
        <div className="rounded-3xl border-2 border-dashed border-border bg-muted/20 p-6 text-center">
          <p className="font-bold">Nothing to count yet</p>
          <p className="mt-1 text-sm text-muted-foreground">Check off, skip or move a workout on This week and it shows up here.</p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3 md:grid-cols-2 lg:grid-cols-4">
            <Stat testId="health-done" label="Done" value={period.done} hint={period.together ? `${period.together} together` : planned ? `of ${planned} planned so far` : undefined} />
            <Stat testId="health-skipped" label="Skipped" value={period.skipped} hint={period.missed ? `${period.missed} not marked` : undefined} />
            <Stat testId="health-moved" label="Moved" value={period.moved} hint={period.toDo ? `${period.toDo} still to do` : undefined} />
            <Stat testId="health-time" label="Time" value={minutesLabel(period.minutes)} hint={`Done ${periodName}`} />
          </div>

          <div className="grid gap-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <TrendChart trend={data.trend} weekStart={data.weekStart} />
            <div className="space-y-3">
              <div className="rounded-2xl border border-border bg-card p-4" data-testid="health-streaks">
                <p className="text-sm font-bold text-foreground">Streaks</p>
                <ul className="mt-3 space-y-2.5 text-sm">
                  <li className="flex items-center gap-2.5"><Flame className="h-4 w-4 shrink-0 text-primary" /><span><strong>{data.streaks.weeks}</strong> {data.streaks.weeks === 1 ? "week" : "weeks"} in a row with a workout</span></li>
                  <li className="flex items-center gap-2.5"><Trophy className="h-4 w-4 shrink-0 text-primary" /><span>Best: <strong>{data.streaks.bestWeeks}</strong> {data.streaks.bestWeeks === 1 ? "week" : "weeks"} (last 3 months)</span></li>
                  <li className="flex items-center gap-2.5"><Repeat2 className="h-4 w-4 shrink-0 text-primary" /><span><strong>{data.streaks.doneInARow}</strong> planned {data.streaks.doneInARow === 1 ? "workout" : "workouts"} done in a row</span></li>
                </ul>
              </div>
              <div className="rounded-2xl border border-border bg-card p-4" data-testid="health-types">
                <p className="text-sm font-bold text-foreground">By type, {periodName}</p>
                {period.byType.length === 0 ? (
                  <p className="mt-2 text-sm text-muted-foreground">Nothing done yet.</p>
                ) : (
                  <ul className="mt-2 divide-y divide-border">
                    {period.byType.map(row => (
                      <li key={row.type} className="flex items-baseline justify-between gap-3 py-2 text-sm">
                        <span className="font-bold">{TYPE_LABEL[row.type]}</span>
                        <span className="text-right text-muted-foreground tabular-nums">
                          {[
                            `${row.sessions} ${row.sessions === 1 ? "workout" : "workouts"}`,
                            minutesLabel(row.minutes),
                            row.sets > 0 ? `${row.sets} ${row.sets === 1 ? "set" : "sets"}` : null,
                            row.volumeLbs > 0 ? `${row.volumeLbs.toLocaleString()} lb lifted` : null,
                          ].filter(Boolean).map((part, index) => (
                            <Fragment key={index}>{index > 0 && " · "}<span className="whitespace-nowrap">{part}</span></Fragment>
                          ))}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      <div className="rounded-2xl border border-border bg-card p-4">
        <WorkoutReminderSetting />
      </div>
      <p className="text-xs text-muted-foreground">
        Counted from workouts in HomeHub only. Apple Health, Google Fit and watches can't be read by a web app, so steps, heart rate and sleep aren't here.
      </p>
    </section>
  );
}

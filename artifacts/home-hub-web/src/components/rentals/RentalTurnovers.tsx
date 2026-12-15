import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { formatDistanceToNowStrict, parseISO, format } from "date-fns";
import { AlertTriangle, BedDouble, CalendarRange, Check, Loader2, Settings2, Sparkles, Undo2 } from "lucide-react";
import { settingsLink } from "@/lib/settingsLinks";
import {
  RentalApiError, clockLabel, dayLabel, nightsBetween, problemText, rentalApi, timezoneQuery,
  type PropertyTurnovers, type RentalCleaning,
} from "@/lib/rentals";

// A property's guest stays and turnover cleanings, on its Properties view
// (pages/Maintenance.tsx). Cleanings sit next to the property's maintenance
// because that's where its upkeep already lives and the property switcher
// already picks the cabin; they aren't maintenance tasks, though: they come
// and go with the bookings.

const SHOWN = 4;

export function useRentalTurnovers(propertyId: string | undefined) {
  const [data, setData] = useState<PropertyTurnovers | null>(null);
  const [error, setError] = useState<RentalApiError | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    if (!propertyId) return;
    setLoading(true);
    try {
      setData(await rentalApi<PropertyTurnovers>(`/properties/${encodeURIComponent(propertyId)}?${timezoneQuery()}`));
      setError(null);
    } catch (err) {
      setError(err instanceof RentalApiError ? err : new RentalApiError("Couldn't load guest stays.", 0));
    } finally {
      setLoading(false);
    }
  }, [propertyId]);
  useEffect(() => {
    setData(null);
    setError(null);
    void load();
  }, [load]);
  return { data, error, loading, reload: load };
}

export function RentalTurnovers({ property }: { property: { id: string; name: string; type: string } }) {
  const { data, error, loading, reload } = useRentalTurnovers(property.id);
  const [showAll, setShowAll] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [showStays, setShowStays] = useState(false);
  useEffect(() => { setShowAll(false); setShowDone(false); setShowStays(false); }, [property.id]);

  // Before the migration, for a kid's account without access, or when it simply failed: say nothing here.
  if (error?.notReady || error?.status === 403) return null;
  if (!data) {
    if (error) {
      return (
        <section className="rounded-2xl border border-border bg-card p-4 text-sm text-muted-foreground" aria-label="Guest stays and cleanings">
          Guest stays couldn't load. <button type="button" onClick={() => void reload()} className="font-bold text-primary underline-offset-2 hover:underline">Try again</button>
        </section>
      );
    }
    return loading && property.type === "cabin"
      ? <div className="h-24 animate-pulse rounded-2xl border border-border bg-card" aria-hidden />
      : null;
  }

  if (!data.connected) {
    // Only a cabin is nudged, and only for someone who can set it up.
    if (property.type !== "cabin" || !data.canManage) return null;
    return (
      <section className="flex flex-col gap-3 rounded-2xl border-2 border-dashed border-border bg-card p-4 sm:flex-row sm:items-center sm:justify-between" aria-label="Guest stays and cleanings">
        <div className="flex items-start gap-3">
          <CalendarRange className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
          <div>
            <p className="font-bold">Rent {property.name} out?</p>
            <p className="text-sm text-muted-foreground">Connect its Airbnb or VRBO calendar and HomeHub schedules a cleaning after every stay.</p>
          </div>
        </div>
        <Link href={settingsLink("connections", "rental-calendars")} className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-xl border-2 border-primary/30 bg-primary/5 px-4 text-sm font-bold text-primary hover:bg-primary/10">
          Connect a calendar
        </Link>
      </section>
    );
  }

  const open = data.cleanings.filter(cleaning => cleaning.status !== "done");
  const done = data.cleanings.filter(cleaning => cleaning.status === "done").reverse();
  const visible = showAll ? open : open.slice(0, SHOWN);
  const failing = data.calendars.filter(calendar => calendar.problem);
  const stays = showStays ? data.stays : data.stays.slice(0, 3);

  return (
    <section className="space-y-3 rounded-2xl border border-border bg-card p-4 shadow-sm" aria-label="Guest stays and cleanings" data-testid="rental-turnovers">
      <div className="flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-serif text-lg font-bold sm:text-xl">
          <Sparkles className="h-5 w-5 shrink-0 text-primary" /> Turnover cleanings
        </h2>
        {data.canManage && (
          <Link href={settingsLink("connections", "rental-calendars")} className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-2 text-sm font-semibold text-muted-foreground hover:text-foreground" aria-label="Rental calendar settings">
            <Settings2 className="h-4 w-4" /> <span className="hidden sm:inline">Settings</span>
          </Link>
        )}
      </div>

      {failing.map(calendar => (
        <p key={calendar.id} className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-foreground" role="status">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <span>
            <strong>{calendar.label}</strong>: {problemText(calendar.problem)}
            {calendar.lastSyncedAt && <> Showing what it said {formatDistanceToNowStrict(parseISO(calendar.lastSyncedAt), { addSuffix: true })}.</>}
          </span>
        </p>
      ))}

      {open.length === 0 ? (
        <p className="rounded-xl bg-muted/40 px-3 py-3 text-sm text-muted-foreground">No cleanings to do. Bookings show up here as guests reserve.</p>
      ) : (
        <ul className="space-y-2">
          {visible.map((cleaning, index) => (
            <CleaningRow key={cleaning.stayId} cleaning={cleaning} data={data} onChanged={reload}
              showChecklist={index === 0 || cleaning.status !== "upcoming" || cleaning.checklistDone.length > 0} />
          ))}
        </ul>
      )}
      {open.length > SHOWN && (
        <button type="button" onClick={() => setShowAll(value => !value)} className="min-h-11 text-sm font-bold text-primary">
          {showAll ? "Show fewer" : `Show ${open.length - SHOWN} more`}
        </button>
      )}

      {done.length > 0 && (
        <div>
          <button type="button" onClick={() => setShowDone(value => !value)} className="min-h-11 text-sm font-semibold text-muted-foreground hover:text-foreground" aria-expanded={showDone}>
            {showDone ? "Hide" : "Show"} done recently ({done.length})
          </button>
          {showDone && (
            <ul className="mt-1 space-y-2">
              {done.map(cleaning => <CleaningRow key={cleaning.stayId} cleaning={cleaning} data={data} onChanged={reload} showChecklist={cleaning.checklistDone.length > 0} />)}
            </ul>
          )}
        </div>
      )}

      {data.stays.length > 0 && (
        <div className="border-t border-border pt-3">
          <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">Coming up</h3>
          <ul className="space-y-1">
            {stays.map(stay => (
              <li key={`${stay.kind}-${stay.checkIn}-${stay.checkOut}`} className="flex items-center gap-2 text-sm">
                <BedDouble className={`h-4 w-4 shrink-0 ${stay.kind === "reserved" ? "text-primary" : "text-muted-foreground/60"}`} />
                <span className={stay.kind === "reserved" ? "font-medium" : "text-muted-foreground"}>
                  {format(parseISO(stay.checkIn), "MMM d")} – {format(parseISO(stay.checkOut), "MMM d")}
                </span>
                <span className="text-muted-foreground">
                  {stay.kind === "reserved" ? `Guests · ${nightsBetween(stay.checkIn, stay.checkOut)} night${nightsBetween(stay.checkIn, stay.checkOut) === 1 ? "" : "s"}` : "Blocked"}
                  {stay.kind === "reserved" && stay.checkIn <= data.today && data.today < stay.checkOut && " · here now"}
                </span>
              </li>
            ))}
          </ul>
          {data.stays.length > 3 && (
            <button type="button" onClick={() => setShowStays(value => !value)} className="mt-1 min-h-11 text-sm font-bold text-primary">
              {showStays ? "Show fewer" : `Show all ${data.stays.length}`}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** The checklist shows on the cleaning that's next (or late), and on any already started: not on every one ahead. */
function CleaningRow({ cleaning, data, onChanged, showChecklist }: { cleaning: RentalCleaning; data: PropertyTurnovers; onChanged: () => Promise<void>; showChecklist: boolean }) {
  const [marking, setMarking] = useState(false);
  const [cleanedBy, setCleanedBy] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [checked, setChecked] = useState(cleaning.checklistDone);
  useEffect(() => setChecked(cleaning.checklistDone), [cleaning.checklistDone]);
  const { checkInTime, checkOutTime, checklist } = data.settings;
  const done = cleaning.status === "done";

  const act = async (run: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await run();
      setMarking(false);
      setCleanedBy("");
      await onChanged();
    } catch (err) {
      setError((err as Error).message || "That didn't save. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const toggleItem = async (item: string) => {
    const next = !checked.includes(item);
    setChecked(list => next ? [...list, item] : list.filter(entry => entry !== item));
    try {
      const result = await rentalApi<{ checklistDone: string[] }>(`/cleanings/${cleaning.stayId}/checklist`, { method: "PUT", body: { item, done: next } });
      setChecked(result.checklistDone);
    } catch (err) {
      setChecked(cleaning.checklistDone);
      setError((err as Error).message);
    }
  };

  const tone = done ? "border-border bg-muted/30"
    : cleaning.status === "overdue" ? "border-destructive/40 bg-destructive/5"
    : cleaning.sameDay || cleaning.status === "today" ? "border-amber-500/40 bg-amber-500/5"
    : "border-border bg-background";

  return (
    <li className={`rounded-xl border p-3 ${tone}`} data-testid="rental-cleaning">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 font-bold">
            <span className={done ? "text-muted-foreground line-through decoration-1" : ""}>Clean {dayLabel(cleaning.date, data.today)}</span>
            {cleaning.status === "overdue" && <Badge tone="red">Overdue</Badge>}
            {!done && cleaning.sameDay && <Badge tone="amber">Same-day turnover</Badge>}
            {cleaning.cancelled && <Badge tone="muted">Stay cancelled</Badge>}
          </p>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Guests leave {clockLabel(checkOutTime)}
            {" · "}
            {cleaning.nextCheckIn
              ? <>next guests arrive <span className={cleaning.sameDay && !done ? "font-semibold text-foreground" : ""}>{cleaning.sameDay ? "the same day" : dayLabel(cleaning.nextCheckIn, data.today)}, {clockLabel(checkInTime)}</span></>
              : "no guests booked after yet"}
          </p>
          {done && (
            <p className="mt-1 flex items-center gap-1 text-sm font-medium text-emerald-700 dark:text-emerald-400">
              <Check className="h-4 w-4" /> Done{cleaning.cleanedAt ? ` ${format(parseISO(cleaning.cleanedAt), "MMM d")}` : ""}{cleaning.cleanedBy ? ` by ${cleaning.cleanedBy}` : ""}
            </p>
          )}
        </div>
        {(data.canClean ?? data.canManage) && !marking && (
          done ? (
            <button type="button" disabled={busy} onClick={() => void act(() => rentalApi(`/cleanings/${cleaning.stayId}/done`, { method: "DELETE" }))}
              className="inline-flex min-h-11 shrink-0 items-center gap-1.5 self-start rounded-xl px-3 text-sm font-semibold text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50">
              <Undo2 className="h-4 w-4" /> Undo
            </button>
          ) : (
            <button type="button" onClick={() => setMarking(true)}
              className="inline-flex min-h-11 shrink-0 items-center gap-1.5 self-start rounded-xl bg-foreground px-4 text-sm font-bold text-background hover:bg-foreground/90">
              <Check className="h-4 w-4" /> Mark done
            </button>
          )
        )}
      </div>

      {checklist.length > 0 && showChecklist && (
        <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Checklist">
          {checklist.map(item => {
            const on = checked.includes(item);
            return (
              <li key={item}>
                <button type="button" role="checkbox" aria-checked={on} disabled={!(data.canClean ?? data.canManage)}
                  onClick={() => void toggleItem(item)}
                  className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors disabled:cursor-default ${on ? "border-primary/40 bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:border-foreground/40"}`}>
                  <span className={`flex h-3.5 w-3.5 items-center justify-center rounded-sm border ${on ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/50"}`}>
                    {on && <Check className="h-3 w-3" />}
                  </span>
                  {item}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {marking && (
        <form className="mt-3 flex flex-col gap-2 sm:flex-row" onSubmit={event => {
          event.preventDefault();
          void act(() => rentalApi(`/cleanings/${cleaning.stayId}/done`, { method: "POST", body: { cleanedBy: cleanedBy.trim() || null } }));
        }}>
          <label className="sr-only" htmlFor={`cleaned-by-${cleaning.stayId}`}>Who cleaned it (optional)</label>
          <input id={`cleaned-by-${cleaning.stayId}`} value={cleanedBy} onChange={event => setCleanedBy(event.target.value)} maxLength={60}
            placeholder="Who cleaned it? (optional)" autoFocus
            className="min-h-11 flex-1 rounded-xl border border-border bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary" />
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-50 sm:flex-none">
              {busy && <Loader2 className="h-4 w-4 animate-spin" />} Done
            </button>
            <button type="button" disabled={busy} onClick={() => { setMarking(false); setError(""); }} className="min-h-11 rounded-xl border border-border px-4 text-sm font-bold hover:bg-muted">
              Cancel
            </button>
          </div>
        </form>
      )}
      {error && <p className="mt-2 text-sm font-medium text-destructive" role="alert">{error}</p>}
    </li>
  );
}

function Badge({ tone, children }: { tone: "red" | "amber" | "muted"; children: ReactNode }) {
  const style = tone === "red" ? "bg-destructive text-destructive-foreground"
    : tone === "amber" ? "bg-amber-500/20 text-amber-900 dark:text-amber-200"
    : "bg-muted text-muted-foreground";
  return <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${style}`}>{children}</span>;
}

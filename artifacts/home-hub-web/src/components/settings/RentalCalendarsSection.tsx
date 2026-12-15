import { useCallback, useEffect, useState } from "react";
import { formatDistanceToNowStrict, parseISO } from "date-fns";
import { AlertTriangle, CheckCircle2, Loader2, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { ConfirmActionDialog } from "@/components/ui/confirm-action-dialog";
import { getResolvedTimeZone } from "@/lib/dateOnly";
import { RentalApiError, problemText, rentalApi, type RentalCalendarStatus } from "@/lib/rentals";

// Settings → Connections → Rental calendars: a property's Airbnb / VRBO / any
// iCal export link, arrival and departure times, and the per-stay checklist.
// Parents only. The link is sent once, when added, and never shown again.

interface RentalPropertySettings {
  propertyId: string;
  name: string;
  type: string;
  checkInTime: string;
  checkOutTime: string;
  checklist: string[];
  calendars: RentalCalendarStatus[];
}

const input = "min-h-11 w-full rounded-xl border border-border bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary";

export function RentalCalendarsSection() {
  const [properties, setProperties] = useState<RentalPropertySettings[] | null>(null);
  const [error, setError] = useState<RentalApiError | null>(null);
  const load = useCallback(async () => {
    try {
      const result = await rentalApi<{ properties: RentalPropertySettings[] }>("/settings");
      // Cabins first: they're the ones usually rented out.
      setProperties([...result.properties].sort((a, b) => Number(b.type === "cabin") - Number(a.type === "cabin")));
      setError(null);
    } catch (err) {
      setError(err instanceof RentalApiError ? err : new RentalApiError("Couldn't load rental calendars.", 0));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (error?.notReady) return <p className="text-sm text-muted-foreground">Rental calendars aren't switched on yet. They will be after the next database update.</p>;
  if (error?.status === 403) return <p className="text-sm text-muted-foreground">Only a parent can connect rental calendars.</p>;
  if (error) return <p className="text-sm text-destructive" role="alert">{error.message} <button type="button" className="font-bold underline" onClick={() => void load()}>Try again</button></p>;
  if (!properties) return <div className="h-24 animate-pulse rounded-xl bg-muted/50" aria-hidden />;
  if (properties.length === 0) return <p className="text-sm text-muted-foreground">Add your cabin under Account &amp; household → Properties first.</p>;

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">
        Rent a place out? Paste its calendar export link and HomeHub schedules a cleaning after every guest stay, due before the next guests arrive.
        Only dates are kept, never guests' names, phone numbers or reservation codes. Nothing shows on the wall screen.
      </p>
      {properties.map(property => <PropertyRentalSettings key={property.propertyId} property={property} onChanged={load} />)}
    </div>
  );
}

function PropertyRentalSettings({ property, onChanged }: { property: RentalPropertySettings; onChanged: () => Promise<void> }) {
  const connected = property.calendars.length > 0;
  const [adding, setAdding] = useState(false);
  return (
    <section className="space-y-3 rounded-2xl border border-border p-4" aria-label={property.name}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-bold">{property.name}</h3>
        {!connected && !adding && (
          <button type="button" onClick={() => setAdding(true)} className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border-2 border-primary/30 bg-primary/5 px-3 text-sm font-bold text-primary hover:bg-primary/10">
            <Plus className="h-4 w-4" /> Connect a calendar
          </button>
        )}
      </div>
      {property.calendars.map(calendar => <CalendarRow key={calendar.id} calendar={calendar} onChanged={onChanged} />)}
      {connected && !adding && property.calendars.length < 5 && (
        <button type="button" onClick={() => setAdding(true)} className="inline-flex min-h-11 items-center gap-1.5 text-sm font-bold text-primary">
          <Plus className="h-4 w-4" /> Add another calendar (VRBO, Booking.com…)
        </button>
      )}
      {adding && <AddCalendar propertyId={property.propertyId} onDone={async added => { setAdding(false); if (added) await onChanged(); }} />}
      {connected && <StaySettings property={property} onChanged={onChanged} />}
    </section>
  );
}

function CalendarRow({ calendar, onChanged }: { calendar: RentalCalendarStatus; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState<"refresh" | "remove" | null>(null);
  const [message, setMessage] = useState("");
  const [confirming, setConfirming] = useState(false);
  const run = async (what: "refresh" | "remove") => {
    setBusy(what);
    setMessage("");
    try {
      if (what === "refresh") await rentalApi(`/calendars/${calendar.id}/refresh`, { method: "POST" });
      else await rentalApi(`/calendars/${calendar.id}`, { method: "DELETE" });
      setConfirming(false);
      await onChanged();
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="rounded-xl bg-muted/30 p-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="font-semibold">{calendar.label} <span className="font-normal text-muted-foreground">· {calendar.source}</span></p>
          {calendar.problem ? (
            <p className="mt-0.5 flex items-start gap-1.5 text-sm text-amber-800 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {problemText(calendar.problem)}
            </p>
          ) : (
            <p className="mt-0.5 flex items-center gap-1.5 text-sm text-muted-foreground">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              {calendar.lastSyncedAt ? `Read ${formatDistanceToNowStrict(parseISO(calendar.lastSyncedAt), { addSuffix: true })}` : "Not read yet"}
            </p>
          )}
        </div>
        <div className="flex shrink-0 gap-1">
          <button type="button" disabled={!!busy} onClick={() => void run("refresh")} className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold hover:bg-muted disabled:opacity-50">
            {busy === "refresh" ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Check now
          </button>
          <button type="button" disabled={!!busy} onClick={() => setConfirming(true)} className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-destructive hover:bg-destructive/10 disabled:opacity-50">
            <Trash2 className="h-4 w-4" /> Remove
          </button>
        </div>
      </div>
      {message && <p className="mt-2 text-sm text-destructive" role="alert">{message}</p>}
      <ConfirmActionDialog
        open={confirming}
        onOpenChange={open => { if (!open && !busy) setConfirming(false); }}
        title="Remove this calendar?"
        description={`HomeHub forgets the ${calendar.label} link and the stays and cleanings it brought in, including ones marked done.`}
        confirmLabel="Remove"
        destructive
        pending={busy === "remove"}
        error={message || null}
        onConfirm={() => void run("remove")}
      />
    </div>
  );
}

function AddCalendar({ propertyId, onDone }: { propertyId: string; onDone: (added: boolean) => Promise<void> | void }) {
  const [label, setLabel] = useState("Airbnb");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [added, setAdded] = useState<number | null>(null);
  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      const result = await rentalApi<{ guestStays: number }>("/calendars", {
        method: "POST",
        body: { propertyId, label: label.trim(), url: url.trim(), timezone: getResolvedTimeZone() },
      });
      setUrl("");
      setAdded(result.guestStays);
    } catch (err) {
      const problem = err instanceof RentalApiError ? err.problem : undefined;
      setError(problem ? problemText(problem) : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (added !== null) {
    return (
      <div className="flex flex-col gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm sm:flex-row sm:items-center sm:justify-between" role="status">
        <span className="flex items-center gap-1.5"><CheckCircle2 className="h-4 w-4 text-emerald-600" /> Connected. {added === 0 ? "No guest stays booked right now." : `${added} guest stay${added === 1 ? "" : "s"} found.`}</span>
        <button type="button" onClick={() => void onDone(true)} className="min-h-11 rounded-xl bg-foreground px-4 font-bold text-background">OK</button>
      </div>
    );
  }
  return (
    <form className="space-y-3 rounded-xl border border-border p-3" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <div className="flex items-center justify-between">
        <p className="text-sm font-bold">Connect a rental calendar</p>
        <button type="button" onClick={() => void onDone(false)} className="flex h-11 w-11 items-center justify-center rounded-xl hover:bg-muted" aria-label="Cancel"><X className="h-4 w-4" /></button>
      </div>
      <ol className="list-decimal space-y-0.5 pl-5 text-sm text-muted-foreground">
        <li>In Airbnb, open <strong>Calendar</strong>, pick the listing, then <strong>Availability</strong>.</li>
        <li>Under <strong>Connect to another calendar</strong>, copy the <strong>export</strong> link (it ends in .ics).</li>
        <li>Paste it here. VRBO and others: use their calendar export (iCal) link the same way.</li>
      </ol>
      <div className="grid gap-2 sm:grid-cols-[10rem_1fr]">
        <label className="space-y-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
          Name
          <input className={input} value={label} onChange={event => setLabel(event.target.value)} maxLength={40} placeholder="Airbnb" />
        </label>
        <label className="space-y-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
          Export link
          <input className={input} value={url} onChange={event => setUrl(event.target.value)} required inputMode="url" type="url"
            autoComplete="off" spellCheck={false} placeholder="https://www.airbnb.com/calendar/ical/….ics" />
        </label>
      </div>
      <p className="text-xs text-muted-foreground">Keep this link private: anyone with it can see the listing's bookings. HomeHub stores it encrypted and never shows it again.</p>
      {error && <p className="text-sm font-medium text-destructive" role="alert">{error}</p>}
      <button type="submit" disabled={busy || !url.trim()} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-50">
        {busy && <Loader2 className="h-4 w-4 animate-spin" />} {busy ? "Reading the calendar…" : "Connect"}
      </button>
    </form>
  );
}

function StaySettings({ property, onChanged }: { property: RentalPropertySettings; onChanged: () => Promise<void> }) {
  const [checkInTime, setCheckInTime] = useState(property.checkInTime);
  const [checkOutTime, setCheckOutTime] = useState(property.checkOutTime);
  const [checklist, setChecklist] = useState(property.checklist);
  const [newItem, setNewItem] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const changed = checkInTime !== property.checkInTime || checkOutTime !== property.checkOutTime
    || checklist.join("\n") !== property.checklist.join("\n");

  const addItem = () => {
    const item = newItem.trim().slice(0, 60);
    if (!item || checklist.some(entry => entry.toLowerCase() === item.toLowerCase()) || checklist.length >= 15) return;
    setChecklist(list => [...list, item]);
    setNewItem("");
  };
  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await rentalApi(`/properties/${property.propertyId}/settings`, {
        method: "PUT",
        body: { checkInTime, checkOutTime, checklist, timezone: getResolvedTimeZone() },
      });
      setMessage({ ok: true, text: "Saved." });
      await onChanged();
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 border-t border-border pt-3">
      <div className="grid grid-cols-2 gap-2 sm:max-w-sm">
        <label className="space-y-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
          Guests leave
          <input type="time" className={input} value={checkOutTime} onChange={event => setCheckOutTime(event.target.value)} required />
        </label>
        <label className="space-y-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
          Guests arrive
          <input type="time" className={input} value={checkInTime} onChange={event => setCheckInTime(event.target.value)} required />
        </label>
      </div>
      <div>
        <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Every cleaning's checklist</p>
        <p className="mb-2 text-xs text-muted-foreground">Things to check each time: restock coffee, swap linens, take out trash… Your cleaner sees this list, so leave codes out of it.</p>
        {checklist.length > 0 && (
          <ul className="mb-2 flex flex-wrap gap-1.5">
            {checklist.map(item => (
              <li key={item} className="inline-flex items-center gap-1 rounded-full border border-border bg-background py-0.5 pl-3 pr-1 text-sm">
                {item}
                <button type="button" onClick={() => setChecklist(list => list.filter(entry => entry !== item))} className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-muted" aria-label={`Remove ${item}`}>
                  <X className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {checklist.length < 15 && (
          <div className="flex gap-2">
            <input className={input} value={newItem} onChange={event => setNewItem(event.target.value)} maxLength={60} placeholder="Add an item"
              onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); addItem(); } }} />
            <button type="button" onClick={addItem} disabled={!newItem.trim()} className="min-h-11 shrink-0 rounded-xl border border-border px-4 text-sm font-bold hover:bg-muted disabled:opacity-50">Add</button>
          </div>
        )}
      </div>
      <div className="flex items-center gap-3">
        <button type="button" disabled={busy || !changed} onClick={() => void save()} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-foreground px-4 text-sm font-bold text-background disabled:opacity-40">
          {busy && <Loader2 className="h-4 w-4 animate-spin" />} Save
        </button>
        {message && <span className={`text-sm ${message.ok ? "text-muted-foreground" : "text-destructive"}`} role={message.ok ? "status" : "alert"}>{message.text}</span>}
      </div>
    </div>
  );
}

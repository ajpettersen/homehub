import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getResolvedTimeZone } from "@/lib/dateOnly";

// Settings → Notifications → "What to tell me": a parent's own phone alerts
// (api-server lib/parentAlerts.ts). Parents only: the server answers 403 to
// everyone else and the section stays away.

type Kind = "connections" | "tabletHeat" | "thermostats" | "doorbell" | "kidsAsks" | "calendarIdeas" | "homeChecks" | "ringBattery" | "aiUsage";
type ParentAlerts = Record<Kind, boolean> & {
  quietHours: boolean;
  quietStart: string;
  quietEnd: string;
  timezone: string | null;
  available: boolean;
  /** A household admin: the only people the AI cost alert ever goes to. */
  admin?: boolean;
  householdTimezone: string;
};

export const PARENT_ALERTS_KEY = ["parent-alerts"] as const;

export async function readParentAlerts(): Promise<ParentAlerts> {
  const response = await fetch("/api/parent-alerts", { credentials: "include", cache: "no-store" });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

const KINDS: { kind: Kind; label: string; help: string; adminOnly?: boolean }[] = [
  { kind: "thermostats", label: "Thermostat alerts", help: "Too cold, too hot or not reporting, and when it's back to normal. Comes through quiet hours too." },
  { kind: "connections", label: "Something needs signing in again", help: "Spotify, Sonos, Ring, a thermostat or a calendar stops working." },
  { kind: "tabletHeat", label: "Wall tablet running hot", help: "When its battery gets too warm in the frame, and when it cools down." },
  { kind: "doorbell", label: "Doorbell rings", help: "Can take up to a minute or two to arrive. Not sent during quiet hours." },
  { kind: "ringBattery", label: "Ring camera batteries", help: "When a Ring camera's battery gets down to 20%, once until it's charged. Ring is checked about once an hour. Not sent during quiet hours." },
  { kind: "kidsAsks", label: "Kids' asks", help: "A grocery or reward ask waiting for you. At most one of each every 30 minutes." },
  { kind: "calendarIdeas", label: "Get-ready ideas from the calendar", help: "The evening before a trip or a big day, when there's something to get ready. Says how many, never what; add them on Home." },
  { kind: "aiUsage", label: "AI cost running high", adminOnly: true, help: "When HomeHub's AI features pass your line for a day or for 30 days. The amounts are in Settings → Advanced → AI usage and cost. Not sent during quiet hours." },
  { kind: "homeChecks", label: "Home checks", help: "When a home is due for its photo check-up. You pick how often on its Home check card in Maintenance. Daytime only." },
];

/** 00:00 to 23:30 in 30-minute steps. */
const TIMES = Array.from({ length: 48 }, (_, index) => `${String(Math.floor(index / 2)).padStart(2, "0")}:${index % 2 ? "30" : "00"}`);

function timeLabel(value: string): string {
  const [hours, minutes] = value.split(":").map(Number);
  return `${hours % 12 || 12}:${String(minutes).padStart(2, "0")} ${hours >= 12 ? "PM" : "AM"}`;
}

function zoneLabel(zone: string): string {
  try {
    const name = new Intl.DateTimeFormat(undefined, { timeZone: zone, timeZoneName: "long" }).formatToParts(new Date())
      .find(part => part.type === "timeZoneName")?.value;
    return name ?? zone.replace(/_/g, " ");
  } catch {
    return zone.replace(/_/g, " ");
  }
}

function Switch({ on, label, disabled, onToggle, testId }: { on: boolean; label: string; disabled: boolean; onToggle: () => void; testId: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      data-testid={testId}
      disabled={disabled}
      onClick={onToggle}
      className={`relative mt-0.5 inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors after:absolute after:-inset-y-2 after:inset-x-0 after:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-50 ${on ? "bg-primary" : "bg-muted-foreground/30"}`}
    >
      <span className={`inline-block h-5 w-5 rounded-full bg-background shadow transition-transform ${on ? "translate-x-6" : "translate-x-1"}`} />
    </button>
  );
}

export function ParentAlertsSetting() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: PARENT_ALERTS_KEY, queryFn: readParentAlerts, retry: false });
  const [draft, setDraft] = useState<ParentAlerts | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (query.data) setDraft(query.data); }, [query.data]);

  const save = async (change: Partial<ParentAlerts>) => {
    if (!draft) return;
    const before = draft;
    // Saving also records this device's zone, so quiet hours follow the parent's own clock.
    const next = { ...draft, ...change, timezone: getResolvedTimeZone() };
    setDraft(next);
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/parent-alerts", {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          connections: next.connections, tabletHeat: next.tabletHeat, thermostats: next.thermostats,
          doorbell: next.doorbell, kidsAsks: next.kidsAsks, calendarIdeas: next.calendarIdeas, homeChecks: next.homeChecks,
          ringBattery: next.ringBattery, aiUsage: next.aiUsage,
          quietHours: next.quietHours, quietStart: next.quietStart, quietEnd: next.quietEnd, timezone: next.timezone,
        }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(typeof body?.error === "string" ? body.error : "Couldn't save that. Try again.");
      }
      queryClient.setQueryData(PARENT_ALERTS_KEY, await response.json());
    } catch (err) {
      setDraft(before);
      setError(err instanceof Error ? err.message : "Couldn't save that. Try again.");
    } finally {
      setSaving(false);
    }
  };

  if (query.isError) return null;
  if (!draft) return <div className="h-40 animate-pulse rounded-xl bg-muted" />;

  const locked = saving || !draft.available;
  const zone = draft.timezone ?? draft.householdTimezone;
  const startOptions = TIMES.includes(draft.quietStart) ? TIMES : [...TIMES, draft.quietStart].sort();
  const endOptions = TIMES.includes(draft.quietEnd) ? TIMES : [...TIMES, draft.quietEnd].sort();
  return (
    <div className="space-y-4" data-testid="parent-alerts-setting">
      <ul className="divide-y divide-border rounded-xl border border-border bg-background/60">
        {KINDS.filter(entry => !entry.adminOnly || draft.admin).map(({ kind, label, help }) => (
          <li key={kind} className="flex items-start justify-between gap-3 px-3 py-3">
            <div className="min-w-0">
              <p className="text-sm font-bold text-foreground">{label}</p>
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{help}</p>
            </div>
            <Switch on={draft[kind]} label={label} disabled={locked} onToggle={() => save({ [kind]: !draft[kind] })} testId={`switch-parent-alert-${kind}`} />
          </li>
        ))}
      </ul>
      <div className="rounded-xl border border-border bg-background/60 px-3 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-bold text-foreground">Quiet hours</p>
            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">Nothing but thermostat alerts in this time. What's still going on arrives when it ends.</p>
          </div>
          <Switch on={draft.quietHours} label="Quiet hours" disabled={locked} onToggle={() => save({ quietHours: !draft.quietHours })} testId="switch-parent-alert-quiet" />
        </div>
        {draft.quietHours && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
            <label className="flex items-center gap-2">
              From
              <select value={draft.quietStart} disabled={locked} data-testid="select-quiet-start" onChange={event => save({ quietStart: event.target.value })} className="min-h-11 rounded-lg border border-border bg-background px-3 text-sm font-semibold text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50">
                {startOptions.map(value => <option key={value} value={value}>{timeLabel(value)}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-2">
              to
              <select value={draft.quietEnd} disabled={locked} data-testid="select-quiet-end" onChange={event => save({ quietEnd: event.target.value })} className="min-h-11 rounded-lg border border-border bg-background px-3 text-sm font-semibold text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50">
                {endOptions.map(value => <option key={value} value={value}>{timeLabel(value)}</option>)}
              </select>
            </label>
          </div>
        )}
        {draft.quietHours && (
          <p className="mt-2 text-xs text-muted-foreground">
            {draft.timezone === null && draft.householdTimezone === "UTC"
              ? "On UTC until you change anything here; then on this phone's time zone."
              : zoneLabel(zone)}
          </p>
        )}
      </div>
      {!draft.available && <p className="text-xs text-muted-foreground">These switches turn on after the next server update. Until then you get the defaults.</p>}
      <p className="text-xs text-muted-foreground">Just for you, and only on phones and computers where notifications are on (turn them on under This phone, at the end of this section).</p>
      {error && <p className="text-xs font-medium text-destructive" role="alert">{error}</p>}
    </div>
  );
}

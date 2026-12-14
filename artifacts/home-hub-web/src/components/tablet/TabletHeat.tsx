import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { Flame, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { settingsLink } from "@/lib/settingsLinks";

// The wall tablet's battery heat in the signed-in app (GET/PUT /api/tablet-heat):
// a banner on Home while the alert is up, and Settings → Wall screen →
// Tablet heat. Parents only; an admin sets the warning temperature.

export interface TabletHeatData {
  canManage: boolean;
  warnF: number;
  clearBelowF: number;
  defaultWarnF: number;
  range: [number, number];
  reading: { temperatureF: number; band: "fine" | "warm" | "hot"; percent: number | null; charging: string | null; reportedAt: string } | null;
  alert: { startedAt: string; peakF: number } | null;
}

const POLL_MS = 5 * 60_000;

async function loadTabletHeat(): Promise<TabletHeatData | null> {
  const response = await fetch("/api/tablet-heat", { cache: "no-store" });
  return response.ok ? await response.json() as TabletHeatData : null;
}

function timeOf(iso: string): string {
  const date = new Date(iso);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
}

/** Red banner while the tablet's heat alert is up. Shows nothing otherwise. */
export function TabletHeatBanner({ className = "" }: { className?: string }) {
  const [data, setData] = useState<TabletHeatData | null>(null);
  useEffect(() => {
    let cancelled = false;
    const load = () => loadTabletHeat().then(found => { if (!cancelled && found) setData(found); }).catch(() => undefined);
    void load();
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, []);
  if (!data?.alert) return null;
  const now = data.reading?.temperatureF ?? data.alert.peakF;
  return (
    <div role="alert" className={`rounded-2xl border border-destructive/40 bg-destructive/10 p-4 ${className}`} data-testid="tablet-heat-banner">
      <p className="flex items-start gap-2 text-sm font-semibold text-destructive">
        <Flame className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          The wall tablet is running hot: battery {now}°F{data.reading ? ` at ${timeOf(data.reading.reportedAt)}` : ""}. Check the airflow behind the frame.
          <span className="font-normal text-destructive/80"> · since {timeOf(data.alert.startedAt)}</span>
        </span>
      </p>
      <Link href={settingsLink("wall-screen", "tablet-heat")} className="mt-2 inline-block text-sm font-semibold text-destructive underline">Tablet heat</Link>
    </div>
  );
}

const CHARGING_WORDS: Record<string, string> = {
  charging: "charging", full: "full", not_charging: "plugged in, not charging", on_battery: "on battery",
};

/** Settings → Wall screen → Tablet heat. */
export function WallScreenTabletHeatSection() {
  const [data, setData] = useState<TabletHeatData | null>(null);
  const [warn, setWarn] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const load = useCallback(async () => {
    try {
      const found = await loadTabletHeat();
      if (!found) throw new Error();
      setData(found);
      setWarn(String(found.warnF));
    } catch {
      setMessage({ error: true, text: "Couldn't load this setting." });
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    if (!data || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/tablet-heat", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ warnF: Number(warn) }),
      });
      const body = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) throw new Error(body?.error ?? "Couldn't save that. Please try again.");
      setMessage({ error: false, text: "Saved. The tablet picks it up within 10 minutes." });
      await load();
    } catch (err) {
      setMessage({ error: true, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  if (!data) {
    return message
      ? <p role="alert" className="text-sm font-semibold text-destructive">{message.text}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;
  }
  const { reading } = data;
  const number = Number(warn);
  const valid = Number.isInteger(number) && number >= data.range[0] && number <= data.range[1];
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        The wall tablet charges all day inside its frame. The HomeHub wall screen app reports its battery temperature. When the
        battery stays at the warning temperature for a couple of minutes, parents get an alert on Home and in Activity, and the
        tablet shows its own small banner. Both clear once it's below {data.clearBelowF}°F (2° under the warning).
        Ask the wall screen "how hot is the tablet?" any time.
      </p>
      <p className="text-sm font-semibold text-foreground" data-testid="tablet-heat-reading">
        {reading
          ? `Battery ${reading.temperatureF}°F (${reading.band === "hot" ? "too hot" : reading.band})${reading.percent !== null ? ` · ${reading.percent}%` : ""}${reading.charging ? ` · ${CHARGING_WORDS[reading.charging] ?? reading.charging}` : ""} · ${timeOf(reading.reportedAt)}`
          : "No reading yet. It comes from the HomeHub wall screen app (version 8 or later)."}
      </p>
      <form className="flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); void save(); }}>
        <label className="text-xs font-semibold text-muted-foreground">
          Warn at (°F)
          <Input type="number" inputMode="numeric" className="mt-1 w-24" value={warn} onChange={event => setWarn(event.target.value)}
            min={data.range[0]} max={data.range[1]} step={1} disabled={!data.canManage || busy} aria-label="Tablet heat warning temperature" />
        </label>
        {data.canManage && number !== data.warnF && (
          <Button type="submit" size="sm" disabled={busy || !valid}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save
          </Button>
        )}
        <p className="text-xs text-muted-foreground">{data.range[0]}–{data.range[1]}°F. The usual is {data.defaultWarnF}°F.</p>
      </form>
      {!data.canManage && <p className="text-xs text-muted-foreground">A household administrator can change this.</p>}
      {message && <p role={message.error ? "alert" : "status"} className={`text-sm font-semibold ${message.error ? "text-destructive" : "text-emerald-700 dark:text-emerald-400"}`}>{message.text}</p>}
    </div>
  );
}

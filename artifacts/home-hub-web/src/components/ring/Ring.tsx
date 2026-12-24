import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { RingWatchButtons } from "@/components/ring/RingCameras";
import { AlertTriangle, BatteryFull, BatteryLow, BatteryMedium, Bell, BellRing, Cctv, PersonStanding, Plug, Wifi, WifiOff } from "lucide-react";
import { settingsLink } from "@/lib/settingsLinks";
import { LOW_BATTERY, ringLineText, ringLineTrouble, ringLines, type RingLine } from "@/lib/ringLines";

/** HomeHub shows Ring's device list and recent dings and motion, and a parent can watch a camera live (RingCameras.tsx). No recordings or controls. */
export type RingDeviceKind = "doorbell" | "camera" | "chime";

export interface RingDevice {
  name: string;
  kind: RingDeviceKind;
  battery: number | null;
  online: boolean | null;
}

export interface RingEvent {
  at: string;
  device: string;
  deviceKind: RingDeviceKind;
  kind: "ding" | "motion";
  answered: boolean | null;
}

interface RingStatus {
  connected: boolean;
  problem: string | null;
  problemMessage: string | null;
  readAt: string | null;
}

export interface RingSnapshot extends RingStatus {
  devices: RingDevice[];
  events: RingEvent[];
  eventsPartial: boolean;
  /** Ring's push is reaching HomeHub: rings and motion show up within seconds, so the page asks more often. */
  live: boolean;
}

const REFRESH_MS = 5 * 60_000;
/** While Ring's push is live, new rings and motion are in HomeHub's memory at once: look every minute (HomeHub only, never Ring). */
const LIVE_REFRESH_MS = 60_000;

/**
 * Loads the Ring devices and recent events (parents only), and again while the
 * page is open: every minute while Ring's push is live, else every five.
 */
export function useRing() {
  const [snapshot, setSnapshot] = useState<RingSnapshot | null>(null);
  const load = useCallback(async (): Promise<boolean> => {
    try {
      const [devicesResponse, eventsResponse] = await Promise.all([
        fetch("/api/ring/devices", { cache: "no-store" }),
        fetch("/api/ring/events", { cache: "no-store" }),
      ]);
      if (!devicesResponse.ok || !eventsResponse.ok) throw new Error();
      const devices = await devicesResponse.json() as RingStatus & { devices: RingDevice[] };
      const events = await eventsResponse.json() as RingStatus & { events: RingEvent[]; eventsPartial: boolean; live?: boolean };
      const live = events.live === true;
      setSnapshot({ ...devices, events: events.events, eventsPartial: events.eventsPartial, live });
      return live;
    } catch {
      // Keep whatever was shown; the next poll tries again.
      return false;
    }
  }, []);
  useEffect(() => {
    let stopped = false;
    let timer = 0;
    const tick = async () => {
      const live = await load();
      if (!stopped) timer = window.setTimeout(() => void tick(), live ? LIVE_REFRESH_MS : REFRESH_MS);
    };
    void tick();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [load]);
  return { snapshot, reload: load };
}

const KIND_LABEL: Record<RingDeviceKind, string> = { doorbell: "Doorbell", camera: "Camera", chime: "Chime" };

function DeviceIcon({ kind, className }: { kind: RingDeviceKind; className?: string }) {
  return kind === "camera" ? <Cctv className={className} /> : kind === "chime" ? <Bell className={className} /> : <BellRing className={className} />;
}

function Battery({ percent }: { percent: number | null }) {
  if (percent === null) {
    return <span className="inline-flex items-center gap-1 text-muted-foreground"><Plug className="h-4 w-4" /> Plugged in</span>;
  }
  const low = percent <= LOW_BATTERY;
  const Icon = low ? BatteryLow : percent < 60 ? BatteryMedium : BatteryFull;
  return (
    <span className={`inline-flex items-center gap-1 ${low ? "font-semibold text-destructive" : "text-muted-foreground"}`}>
      <Icon className="h-4 w-4" /> {percent}%{low ? " · low" : ""}
    </span>
  );
}

export function RingDeviceList({ devices }: { devices: RingDevice[] }) {
  if (devices.length === 0) return <p className="text-sm text-muted-foreground">Ring didn't list any doorbells, cameras or chimes on this account.</p>;
  return (
    <ul className="divide-y divide-border rounded-xl border border-border bg-card" data-testid="ring-devices">
      {devices.map((device, index) => (
        <li key={index} className="flex items-center gap-3 px-4 py-3">
          <DeviceIcon kind={device.kind} className="h-5 w-5 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold text-foreground">{device.name}</p>
            <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm">
              <span className="text-muted-foreground">{KIND_LABEL[device.kind]}</span>
              {device.kind !== "chime" && <Battery percent={device.battery} />}
            </p>
          </div>
          {device.online === true && <span className="inline-flex shrink-0 items-center gap-1 text-sm text-emerald-700 dark:text-emerald-400"><Wifi className="h-4 w-4" /> Online</span>}
          {device.online === false && <span className="inline-flex shrink-0 items-center gap-1 text-sm font-semibold text-destructive"><WifiOff className="h-4 w-4" /> Offline</span>}
        </li>
      ))}
    </ul>
  );
}

function dayLabel(date: Date, today: Date): string {
  const days = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return date.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

export function eventText(event: RingEvent): string {
  return event.kind === "ding" ? `Ring at ${event.device}` : `Motion at ${event.device}`;
}

/**
 * Dings and motion, newest first, under Today / Yesterday / a date. Words and times only.
 * `dense` is Home's "See all": the same small rows and corners as the card's lines above it.
 */
export function RingEventList({ events, limit, dense = false }: { events: RingEvent[]; limit?: number; dense?: boolean }) {
  const groups = useMemo(() => {
    const today = new Date();
    const result: { label: string; events: RingEvent[] }[] = [];
    for (const event of limit ? events.slice(0, limit) : events) {
      const label = dayLabel(new Date(event.at), today);
      const last = result[result.length - 1];
      if (last?.label === label) last.events.push(event);
      else result.push({ label, events: [event] });
    }
    return result;
  }, [events, limit]);
  if (events.length === 0) return <p className="text-sm text-muted-foreground">No rings or motion lately.</p>;
  return (
    <div className="space-y-3" data-testid="ring-events">
      {groups.map(group => (
        <div key={group.label}>
          <p className="mb-1 text-[11px] font-bold uppercase tracking-[.13em] text-muted-foreground">{group.label}</p>
          <ul className={dense ? "divide-y divide-border/70 rounded-2xl border border-border bg-card" : "divide-y divide-border rounded-xl border border-border bg-card"}>
            {group.events.map((event, index) => (
              <li key={index} className={dense ? "flex items-center gap-2.5 px-4 py-2 text-sm" : "flex items-center gap-3 px-4 py-2.5"}>
                {event.kind === "ding"
                  ? <BellRing className={`${dense ? "h-4 w-4" : "h-5 w-5"} shrink-0 text-primary`} />
                  : <PersonStanding className={`${dense ? "h-4 w-4" : "h-5 w-5"} shrink-0 text-muted-foreground`} />}
                <span className={`min-w-0 flex-1 break-words ${event.kind === "ding" ? "font-semibold text-foreground" : "text-foreground"}`}>{eventText(event)}</span>
                <time dateTime={event.at} className="shrink-0 text-sm tabular-nums text-muted-foreground">
                  {new Date(event.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
                </time>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

export function RingProblem({ snapshot }: { snapshot: RingSnapshot }) {
  if (!snapshot.problemMessage) return null;
  return (
    <p className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-4 py-3 text-sm font-semibold text-amber-800 dark:text-amber-300" role="status">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{snapshot.problemMessage}{snapshot.readAt ? " Showing what Ring last said." : ""}</span>
    </p>
  );
}

function LineIcon({ line }: { line: RingLine }) {
  const className = "mt-0.5 h-4 w-4 shrink-0";
  if (line.trouble === "offline") return <WifiOff className={`${className} text-destructive`} aria-hidden />;
  if (line.trouble === "battery") return <BatteryLow className={`${className} text-destructive`} aria-hidden />;
  if (line.ringAt) return <BellRing className={`${className} text-primary`} aria-hidden />;
  return <DeviceIcon kind={line.kind} className={`${className} text-muted-foreground`} />;
}

/**
 * One camera's line: "Driveway · motion 6:12 PM · 4 today", with what's wrong in red.
 * Each part after the name stays whole and the dot stays with what comes before it, so a
 * line that wraps on a phone breaks after a dot, never between "9:40" and "PM".
 */
function RingLineRow({ line, now }: { line: RingLine; now: Date }) {
  // A chime has no rings or motion of its own: it's only listed when something's wrong.
  const what = line.kind === "chime" ? null : ringLineText(line, now);
  const trouble = ringLineTrouble(line);
  const parts = [
    ...(what ? what.split(" · ").map(text => ({ text, className: "text-muted-foreground" })) : []),
    ...(trouble ? [{ text: trouble, className: "font-semibold text-destructive" }] : []),
  ];
  return (
    <li className="flex items-start gap-2.5 px-4 py-2 text-sm">
      <LineIcon line={line} />
      <p className="min-w-0 flex-1 break-words leading-snug">
        <span className={line.ringAt ? "font-semibold text-foreground" : "font-medium text-foreground"}>{line.name}</span>
        {parts.map((part, index) => (
          <Fragment key={index}>
            <span className="text-muted-foreground" aria-hidden>{"\u00a0·"}</span>{" "}
            <span className={`${part.text.length <= 28 ? "whitespace-nowrap" : ""} ${part.className}`}>{part.text}</span>
          </Fragment>
        ))}
      </p>
    </li>
  );
}

/**
 * Home page: one short line per camera (its latest ring or motion and today's
 * count, cameras that rang today first, offline or low batteries in red), and
 * every ring and motion one tap away. Only once Ring is connected. Parents
 * only (the server refuses anyone else).
 */
export function HomeRing({ className = "" }: { className?: string }) {
  const { snapshot } = useRing();
  const [all, setAll] = useState(false);
  if (!snapshot?.connected) return null;
  const now = new Date();
  const lines = ringLines(snapshot.devices, snapshot.events, now);
  // Nothing listed and nothing wrong: one calm line, not a row of "nothing lately" per camera.
  // Any listed ring or motion keeps the card (and its "See all").
  const quiet = snapshot.events.length === 0 && lines.every(line => !line.trouble);
  return (
    <section className={`space-y-2 ${className}`} aria-label="Ring" data-testid="home-ring">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-foreground">At the door</h2>
        <Link href={settingsLink("connections", "ring")} className="inline-flex min-h-11 items-center sm:min-h-10 rounded-lg px-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">Settings</Link>
      </div>
      <RingProblem snapshot={snapshot} />
      <RingWatchButtons />
      {!quiet && (
        // Home's card shape (For you, Today): 16 px corners, rows inset 16 px, "See all" as its footer.
        <div className="overflow-hidden rounded-2xl border border-border bg-card">
          <ul className="divide-y divide-border/70" data-testid="ring-lines">
            {lines.map(line => <RingLineRow key={line.name} line={line} now={now} />)}
          </ul>
          {snapshot.events.length > 0 && (
            <button
              type="button"
              onClick={() => setAll(value => !value)}
              aria-expanded={all}
              className="flex min-h-11 w-full items-center justify-center border-t border-border/70 text-sm font-medium text-primary hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary sm:min-h-10"
            >
              {all ? "Hide the list" : `See all ${snapshot.events.length}`}
            </button>
          )}
        </div>
      )}
      {quiet && !snapshot.problemMessage && (
        <p className="flex min-h-12 items-center gap-2.5 rounded-2xl border border-border/70 bg-card/60 px-4 py-1 text-sm text-muted-foreground">
          <BellRing className="h-4 w-4 shrink-0" aria-hidden /> No rings or motion lately.
        </p>
      )}
      {snapshot.eventsPartial && <p className="text-xs text-muted-foreground">Ring didn't answer for every camera, so some may be missing.</p>}
      {all && !quiet && <RingEventList events={snapshot.events} dense />}
    </section>
  );
}

import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { AlertTriangle, BatteryCharging, BatteryFull, BatteryLow, BatteryMedium, Disc3, Home as HomeIcon, Loader2, Pause, Play, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { settingsLink } from "@/lib/settingsLinks";

/**
 * The Roborock vacuums on Home, for parents: what each is doing, its battery,
 * when it last cleaned, and Start, Pause, Send home and Clean a room. No map
 * (it shows the house's layout): room names only. Read every 30 s, only while
 * Home is open and the page is showing; the server reads the vacuum at most
 * that often too.
 */
export type VacuumPhase = "cleaning" | "paused" | "returning" | "charging" | "docked" | "idle" | "stuck" | "offline" | "busy" | "unknown";

export interface VacuumCard {
  key: string;
  name: string;
  model: string;
  supported: boolean;
  phase: VacuumPhase;
  text: string;
  needsHelp: boolean;
  battery: number | null;
  lastCleanedAt: string | null;
  rooms: string[];
  readAt: string | null;
}

export interface VacuumsAnswer {
  status: "not_connected" | "reconnect" | "ok" | "unavailable";
  vacuums: VacuumCard[];
  stale: boolean;
}

const REFRESH_MS = 30_000;
/** After a command: look again sooner, so the card catches up with what the vacuum did. */
const AFTER_COMMAND_MS = 9_000;
const LOW_BATTERY = 20;

export function useVacuums() {
  const [answer, setAnswer] = useState<VacuumsAnswer | null>(null);
  const timer = useRef<number | null>(null);
  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/roborock/vacuums", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setAnswer(await response.json() as VacuumsAnswer);
    } catch {
      // Keep what was shown; the next look tries again.
    }
  }, []);
  useEffect(() => {
    const schedule = (ms: number) => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        // Only while the page is showing: nobody looking, nothing asked.
        if (document.visibilityState === "visible") void load();
        schedule(REFRESH_MS);
      }, ms);
    };
    void load();
    schedule(REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void load();
        schedule(REFRESH_MS);
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, [load]);
  const soon = useCallback(() => {
    window.setTimeout(() => { if (document.visibilityState === "visible") void load(); }, AFTER_COMMAND_MS);
  }, [load]);
  return { answer, reload: load, soon };
}

function ago(iso: string | null): string | null {
  if (!iso) return null;
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return null;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return minutes <= 1 ? "a minute ago" : `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return hours === 1 ? "an hour ago" : `${hours} hours ago`;
  return `${Math.round(hours / 24)} days ago`;
}

function Battery({ percent, charging }: { percent: number | null; charging: boolean }) {
  if (percent === null) return null;
  const low = percent <= LOW_BATTERY && !charging;
  const Icon = charging ? BatteryCharging : low ? BatteryLow : percent < 60 ? BatteryMedium : BatteryFull;
  return (
    <span className={`inline-flex items-center gap-1 ${low ? "font-semibold text-destructive" : "text-muted-foreground"}`}>
      <Icon className="h-4 w-4" aria-hidden /> {percent}%
    </span>
  );
}

type Action = "start" | "pause" | "home" | "rooms";

function VacuumTile({ card, onDone }: { card: VacuumCard; onDone: () => void }) {
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);

  const send = async (action: Action, rooms: string[] = []) => {
    setBusy(action);
    setError(null);
    setSaid(null);
    try {
      const response = await fetch(`/api/roborock/vacuums/${encodeURIComponent(card.key)}/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, rooms }),
      });
      const result = await response.json().catch(() => null) as { ok?: boolean; error?: string } | null;
      if (!response.ok || !result?.ok) throw new Error(result?.error ?? "The vacuum didn't take that.");
      setSaid(action === "pause" ? "Pausing…" : action === "home" ? "Going home…" : "Starting…");
      setPicking(false);
      setChosen([]);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The vacuum didn't take that.");
    } finally {
      setBusy(null);
    }
  };

  const working = card.phase === "cleaning" || card.phase === "returning";
  const lastCleaned = ago(card.lastCleanedAt);
  const charging = card.phase === "charging";
  const usable = card.supported && card.phase !== "offline";

  return (
    <div className="h-full space-y-3 rounded-2xl border border-border bg-card p-4 shadow-sm" data-testid="vacuum-tile">
      <div className="flex items-start gap-3">
        <span className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${card.needsHelp ? "bg-destructive/10 text-destructive" : working ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"}`}>
          {card.needsHelp ? <AlertTriangle className="h-5 w-5" aria-hidden /> : <Disc3 className={`h-5 w-5 ${working ? "motion-safe:animate-spin [animation-duration:3s]" : ""}`} aria-hidden />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="break-words font-semibold text-foreground">{card.name}</p>
          <p className={`break-words text-sm ${card.needsHelp ? "font-semibold text-destructive" : "text-foreground"}`}>
            {card.supported ? card.text : "HomeHub can't read or control this model yet."}
          </p>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
            <Battery percent={card.battery} charging={charging} />
            {lastCleaned && <span>Last cleaned {lastCleaned}</span>}
          </p>
        </div>
      </div>

      {usable && (
        <div className="flex flex-wrap gap-2">
          {card.phase === "cleaning" ? (
            <Button type="button" variant="outline" size="sm" className="min-h-10" onClick={() => void send("pause")} disabled={busy !== null}>
              {busy === "pause" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Pause className="mr-1.5 h-4 w-4" />}Pause
            </Button>
          ) : (
            <Button type="button" size="sm" className="min-h-10" onClick={() => void send("start")} disabled={busy !== null}>
              {busy === "start" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Play className="mr-1.5 h-4 w-4" />}{card.phase === "paused" ? "Resume" : "Start"}
            </Button>
          )}
          {card.phase !== "docked" && card.phase !== "charging" && (
            <Button type="button" variant="outline" size="sm" className="min-h-10" onClick={() => void send("home")} disabled={busy !== null}>
              {busy === "home" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <HomeIcon className="mr-1.5 h-4 w-4" />}Send home
            </Button>
          )}
          {card.rooms.length > 0 && (
            <Button type="button" variant="outline" size="sm" className="min-h-10" onClick={() => { setPicking(value => !value); setError(null); }} disabled={busy !== null} aria-expanded={picking}>
              <Sparkles className="mr-1.5 h-4 w-4" />Clean a room
            </Button>
          )}
        </div>
      )}

      {usable && picking && (
        <div className="space-y-2 rounded-xl bg-muted/50 p-3" data-testid="vacuum-rooms">
          <p className="text-sm text-muted-foreground">Pick the rooms to clean:</p>
          <div className="flex flex-wrap gap-2">
            {card.rooms.map(room => {
              const on = chosen.includes(room);
              return (
                <button key={room} type="button" aria-pressed={on}
                  onClick={() => setChosen(list => on ? list.filter(item => item !== room) : list.length >= 8 ? list : [...list, room])}
                  className={`min-h-10 rounded-full border px-3 text-sm font-medium transition-colors ${on ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-foreground hover:bg-muted"}`}>
                  {room}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" className="min-h-10" onClick={() => void send("rooms", chosen)} disabled={busy !== null || chosen.length === 0}>
              {busy === "rooms" && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              {chosen.length === 0 ? "Clean" : `Clean ${chosen.length === 1 ? "1 room" : `${chosen.length} rooms`}`}
            </Button>
            <Button type="button" variant="ghost" size="sm" className="min-h-10" onClick={() => { setPicking(false); setChosen([]); }} disabled={busy !== null}>Cancel</Button>
          </div>
        </div>
      )}

      {said && <p role="status" className="text-sm text-muted-foreground">{said}</p>}
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}

/** One quiet line for a connection that needs a parent, or Roborock not answering. */
function VacuumProblem({ answer }: { answer: VacuumsAnswer }) {
  const text = answer.status === "reconnect"
    ? "Roborock stopped accepting HomeHub's sign-in. Connect it again in Settings."
    : answer.status === "unavailable"
      ? "The vacuum isn't available right now."
      : answer.stale ? "Roborock didn't answer just now: this is the last reading." : null;
  if (!text) return null;
  return (
    <p className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-4 py-3 text-sm font-semibold text-amber-800 dark:text-amber-300">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{text}
    </p>
  );
}

export function VacuumList({ answer, onChanged }: { answer: VacuumsAnswer; onChanged: () => void }) {
  const count = answer.vacuums.length;
  return (
    <div className="@container space-y-3">
      <VacuumProblem answer={answer} />
      {count > 0 && (
        <div className="grid grid-cols-1 gap-3 @md:grid-cols-2">
          {answer.vacuums.map((card, index) => (
            <div key={card.key} className={`min-w-0 ${count % 2 === 1 && index === count - 1 ? "@md:col-span-2" : ""}`}>
              <VacuumTile card={card} onDone={onChanged} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Home → the vacuums, for parents; nothing until Roborock is connected. */
export function HomeVacuums({ className = "" }: { className?: string }) {
  const { answer, soon } = useVacuums();
  if (!answer || answer.status === "not_connected") return null;
  if (answer.vacuums.length === 0 && answer.status === "ok") return null;
  return (
    <section className={`space-y-2 ${className}`} aria-label="Vacuum" data-testid="home-vacuums">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-foreground">{answer.vacuums.length > 1 ? "Vacuums" : "Vacuum"}</h2>
        <Link href={settingsLink("connections", "roborock")} className="inline-flex min-h-11 items-center sm:min-h-10 rounded-lg px-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">Settings</Link>
      </div>
      <VacuumList answer={answer} onChanged={soon} />
    </section>
  );
}

import { useEffect, useRef, useState } from "react";
import { Loader2, Plus, X } from "lucide-react";

// Settings → Wall screen → Ticker: the one-line strip that shows scores,
// school news, countdowns, garbage night and the like, one line at a time.
// Each change saves straight away. The server has the same lists
// (lib/kioskTicker.ts on the api server).

interface Team { league: string; id: string; name: string }
interface League { id: string; label: string }
interface TickerSettings {
  enabled: boolean;
  kinds: Record<string, boolean>;
  teams: Team[];
  trashWeekday: number | null;
  recycling: "none" | "weekly" | "biweekly";
  recyclingStart: string | null;
}

// The calm mix (2026-12-14): today's games, one countdown, one fact, one joke, and one family thing.
const KINDS: Array<[string, string]> = [
  ["sports", "Sports"],
  ["countdowns", "Countdowns & birthdays"],
  ["fun", "Fun fact"],
  ["joke", "Joke of the day"],
];

/** Family things: at most one shows at a time, the most timely. */
const FAMILY_KINDS: Array<[string, string]> = [
  ["school", "School days off"],
  ["trash", "Garbage night"],
  ["stars", "Kids' stars"],
  ["family", "Just added (groceries, notes)"],
];

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const MINNESOTA: Team[] = [
  { league: "nfl", id: "16", name: "Minnesota Vikings" },
  { league: "nhl", id: "30", name: "Minnesota Wild" },
  { league: "mlb", id: "9", name: "Minnesota Twins" },
  { league: "nba", id: "16", name: "Minnesota Timberwolves" },
  { league: "wnba", id: "8", name: "Minnesota Lynx" },
  { league: "college-football", id: "135", name: "Minnesota Golden Gophers" },
  { league: "mens-college-basketball", id: "135", name: "Minnesota Golden Gophers" },
  { league: "womens-college-basketball", id: "135", name: "Minnesota Golden Gophers" },
];

function settingsFrom(value: unknown): TickerSettings | null {
  const found = value as Partial<TickerSettings> | null;
  if (!found || typeof found.enabled !== "boolean") return null;
  return {
    enabled: found.enabled,
    kinds: found.kinds ?? {},
    teams: Array.isArray(found.teams) ? found.teams : [],
    trashWeekday: typeof found.trashWeekday === "number" ? found.trashWeekday : null,
    recycling: found.recycling === "weekly" || found.recycling === "biweekly" ? found.recycling : "none",
    recyclingStart: typeof found.recyclingStart === "string" ? found.recyclingStart : null,
  };
}

export function WallScreenTickerSection() {
  const [saved, setSaved] = useState<TickerSettings | null>(null);
  const [settings, setSettings] = useState<TickerSettings | null>(null);
  const [leagues, setLeagues] = useState<League[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [league, setLeague] = useState("");
  const [teams, setTeams] = useState<Array<{ id: string; name: string }> | null>(null);
  const [teamsError, setTeamsError] = useState<string | null>(null);
  const [teamId, setTeamId] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetch("/api/household/kiosk-ticker", { cache: "no-store" })
      .then(response => response.ok ? response.json() : Promise.reject())
      .then(body => {
        if (cancelled) return;
        const found = settingsFrom(body);
        if (!found) throw new Error();
        setSaved(found);
        setSettings(found);
        setLeagues(Array.isArray(body.leagues) ? body.leagues : []);
      })
      .catch(() => { if (!cancelled) setMessage({ error: true, text: "Couldn't load this setting." }); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!league) { setTeams(null); return; }
    let cancelled = false;
    setTeams(null);
    setTeamsError(null);
    setTeamId("");
    fetch(`/api/household/kiosk-ticker/teams?league=${encodeURIComponent(league)}`, { cache: "no-store" })
      .then(async response => {
        const body = await response.json().catch(() => null) as { teams?: Array<{ id: string; name: string }>; error?: string } | null;
        if (!response.ok || !body?.teams) throw new Error(body?.error ?? "Couldn't load the teams.");
        if (!cancelled) setTeams(body.teams);
      })
      .catch(err => { if (!cancelled) setTeamsError((err as Error).message); });
    return () => { cancelled = true; };
  }, [league]);

  // A tap while a save is going isn't lost: the newest choice is saved as soon as the last save ends.
  const queued = useRef<TickerSettings | null>(null);
  const saving = useRef(false);
  const save = async (next: TickerSettings) => {
    setSettings(next);
    if (saving.current) { queued.current = next; return; }
    saving.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/household/kiosk-ticker", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      });
      const body = await response.json().catch(() => null) as (TickerSettings & { error?: string }) | null;
      if (!response.ok || !body) throw new Error(body?.error ?? "Couldn't save that. Please try again.");
      const found = settingsFrom(body) ?? next;
      setSaved(found);
      // A newer tap is waiting: keep showing it, not what this save sent.
      if (!queued.current) setSettings(found);
      setMessage({ error: false, text: "Saved. The wall screen picks it up within a few minutes." });
    } catch (err) {
      if (!queued.current) setSettings(saved);
      setMessage({ error: true, text: (err as Error).message });
    } finally {
      saving.current = false;
      setBusy(false);
      const after = queued.current;
      queued.current = null;
      if (after) void save(after);
    }
  };

  if (!settings) {
    return message
      ? <p role="alert" className="text-sm font-semibold text-destructive">{message.text}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;
  }

  const leagueLabel = (id: string) => leagues.find(entry => entry.id === id)?.label ?? id;
  const chip = (active: boolean) => `min-h-11 rounded-lg border px-3 text-sm font-semibold transition-colors disabled:opacity-70 ${active ? "border-primary/50 bg-primary/10 text-foreground" : "border-border bg-background text-muted-foreground hover:bg-muted"}`;
  const sportsOn = settings.enabled && settings.kinds.sports !== false;
  const trashOn = settings.enabled && settings.kinds.trash !== false;
  const addTeam = () => {
    const picked = teams?.find(team => team.id === teamId);
    if (!picked || settings.teams.some(team => team.league === league && team.id === picked.id)) return;
    void save({ ...settings, teams: [...settings.teams, { league, id: picked.id, name: picked.name }] });
    setAdding(false);
    setLeague("");
  };

  const kindSwitch = (kind: string, label: string) => {
    const on = settings.kinds[kind] !== false;
    return (
      <button key={kind} type="button" role="switch" aria-checked={on} disabled={busy}
        onClick={() => void save({ ...settings, kinds: { ...settings.kinds, [kind]: !on } })} className={chip(on)}>
        {label}
      </button>
    );
  };

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">
        A slow one-line strip across the top of the wall screen's Home, with a few things at a time: today's games (last night's
        scores in the morning), the next countdown, a fun fact, a joke and one family thing. Tap it there to read more. It hides
        itself when there's nothing to say and while a weather alert is up.
      </p>

      <label className="flex items-center gap-3 text-sm font-semibold">
        <input type="checkbox" className="h-5 w-5 accent-primary" checked={settings.enabled} disabled={busy}
          onChange={event => void save({ ...settings, enabled: event.target.checked })} />
        Show the ticker on the wall screen
      </label>

      {settings.enabled && (
        <div className="space-y-2">
          <p className="text-sm font-bold">What it shows</p>
          <div className="flex flex-wrap gap-2">
            {KINDS.map(([kind, label]) => kindSwitch(kind, label))}
          </div>
          <p className="pt-1 text-sm font-bold">Family things <span className="font-normal text-muted-foreground">(one at a time)</span></p>
          <div className="flex flex-wrap gap-2">
            {FAMILY_KINDS.map(([kind, label]) => kindSwitch(kind, label))}
          </div>
          <p className="text-xs text-muted-foreground">
            Countdowns include holidays, birthdays from Family, and the countdowns you add yourself. School days off come
            from the school calendars in Calendar &amp; weather. Sports also gives the School morning screen its Sports
            news button (ESPN's top headlines for your teams' leagues).
          </p>
        </div>
      )}

      {sportsOn && (
        <div className="space-y-2">
          <p className="text-sm font-bold">Teams</p>
          {settings.teams.length === 0 && <p className="text-sm text-muted-foreground">No teams yet.</p>}
          <ul className="flex flex-wrap gap-2">
            {settings.teams.map(team => (
              <li key={`${team.league}:${team.id}`} className="flex min-h-11 items-center gap-1 rounded-lg border border-border bg-background pl-3 text-sm">
                <span className="font-semibold">{team.name}</span>
                <span className="text-muted-foreground">· {leagueLabel(team.league)}</span>
                <button type="button" aria-label={`Remove ${team.name} (${leagueLabel(team.league)})`}
                  onClick={() => void save({ ...settings, teams: settings.teams.filter(entry => entry !== team) })}
                  className="flex h-11 w-10 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted">
                  <X className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
          {adding ? (
            <div className="flex flex-wrap items-center gap-2">
              <select aria-label="League" className="min-h-11 rounded-lg border border-border bg-background px-3 text-sm" value={league} onChange={event => setLeague(event.target.value)}>
                <option value="">League…</option>
                {leagues.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
              </select>
              {league && !teams && !teamsError && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
              {teams && (
                <select aria-label="Team" className="min-h-11 max-w-[16rem] rounded-lg border border-border bg-background px-3 text-sm" value={teamId} onChange={event => setTeamId(event.target.value)}>
                  <option value="">Team…</option>
                  {teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
                </select>
              )}
              <button type="button" disabled={!teamId || busy || settings.teams.length >= 12} onClick={addTeam} className={chip(true)}>Add</button>
              <button type="button" onClick={() => { setAdding(false); setLeague(""); }} className={chip(false)}>Cancel</button>
              {teamsError && <p role="alert" className="w-full text-sm text-destructive">{teamsError}</p>}
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy || settings.teams.length >= 12} onClick={() => setAdding(true)} className={`${chip(false)} inline-flex items-center gap-1`}>
                <Plus className="h-4 w-4" /> Add a team
              </button>
              <button type="button" disabled={MINNESOTA.every(team => settings.teams.some(entry => entry.league === team.league && entry.id === team.id))}
                onClick={() => void save({ ...settings, teams: [...settings.teams, ...MINNESOTA.filter(team => !settings.teams.some(entry => entry.league === team.league && entry.id === team.id))].slice(0, 12) })}
                className={chip(false)}>
                Add the Minnesota teams
              </button>
            </div>
          )}
          <p className="text-xs text-muted-foreground">Up to 12. Start times for the coming week, live scores and finals, from ESPN.</p>
        </div>
      )}

      {trashOn && (
        <div className="space-y-2">
          <p className="text-sm font-bold">Garbage night</p>
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-sm">
              <span className="sr-only">Pickup day</span>
              <select className="min-h-11 rounded-lg border border-border bg-background px-3 text-sm" disabled={busy}
                value={settings.trashWeekday ?? ""}
                onChange={event => {
                  const day = event.target.value === "" ? null : Number(event.target.value);
                  void save({ ...settings, trashWeekday: day, ...(day === null ? { recycling: "none", recyclingStart: null } : {}) });
                }}>
                <option value="">No pickup day set</option>
                {DAYS.map((day, index) => <option key={day} value={index}>Pickup on {day}</option>)}
              </select>
            </label>
            {settings.trashWeekday !== null && (
              <label className="text-sm">
                <span className="sr-only">Recycling</span>
                <select className="min-h-11 rounded-lg border border-border bg-background px-3 text-sm" disabled={busy}
                  value={settings.recycling}
                  onChange={event => {
                    const recycling = event.target.value as TickerSettings["recycling"];
                    if (recycling === "biweekly" && !settings.recyclingStart) { setSettings({ ...settings, recycling }); return; }
                    void save({ ...settings, recycling, recyclingStart: recycling === "biweekly" ? settings.recyclingStart : null });
                  }}>
                  <option value="none">No recycling</option>
                  <option value="weekly">Recycling every week</option>
                  <option value="biweekly">Recycling every other week</option>
                </select>
              </label>
            )}
            {settings.trashWeekday !== null && settings.recycling === "biweekly" && (
              <label className="flex items-center gap-2 text-sm">
                A recycling day:
                <input type="date" className="min-h-11 rounded-lg border border-border bg-background px-3 text-sm" disabled={busy}
                  value={settings.recyclingStart ?? ""}
                  onChange={event => { if (event.target.value) void save({ ...settings, recyclingStart: event.target.value }); }} />
              </label>
            )}
          </div>
          <p className="text-xs text-muted-foreground">Shows from 3 PM the evening before pickup.</p>
        </div>
      )}

      {busy && <Loader2 className="h-4 w-4 animate-spin text-primary" />}
      {message && <p role={message.error ? "alert" : "status"} className={`text-sm font-semibold ${message.error ? "text-destructive" : "text-emerald-700 dark:text-emerald-400"}`}>{message.text}</p>}
    </div>
  );
}

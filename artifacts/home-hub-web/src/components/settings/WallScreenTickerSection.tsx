import { useEffect, useRef, useState } from "react";
import { Loader2, Plus, X } from "lucide-react";
import { NIGHT_CLOCK } from "@/lib/kioskFrame";

// Settings → Wall screen → Ticker. Since 2026-12-15 the ticker shows only the
// Bible verse of the day (Berean Standard Bible), from the end of the night
// clock for a set number of hours, so this is its on/off and hours, plus the teams
// and switch for the School morning screen's Sports news (which shows once
// every morning routine is done). The older kinds and garbage night are still
// stored, but nothing shows them. Each change saves straight away. The server
// has the same lists (lib/kioskTicker.ts on the api server).

interface Team { league: string; id: string; name: string }
interface League { id: string; label: string }
interface TickerSettings {
  enabled: boolean;
  kinds: Record<string, boolean>;
  teams: Team[];
  trashWeekday: number | null;
  recycling: "none" | "weekly" | "biweekly";
  recyclingStart: string | null;
  /** Hours the verse shows after the night clock ends (1–12; 3 when the server doesn't say). */
  verseHours: number;
}

const VERSE_HOUR_CHOICES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
/** The night clock's end (lib/kioskFrame.ts), for the words under the hours. */
const formatHour = (hour: number) => `${hour % 12 === 0 ? 12 : hour % 12} ${hour < 12 || hour === 24 ? "AM" : "PM"}`;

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
    verseHours: typeof found.verseHours === "number" && Number.isInteger(found.verseHours) && found.verseHours >= 1 && found.verseHours <= 12 ? found.verseHours : 3,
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
  const sportsOn = settings.kinds.sports !== false;
  const addTeam = () => {
    const picked = teams?.find(team => team.id === teamId);
    if (!picked || settings.teams.some(team => team.league === league && team.id === picked.id)) return;
    void save({ ...settings, teams: [...settings.teams, { league, id: picked.id, name: picked.name }] });
    setAdding(false);
    setLeague("");
  };

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">
        One line across the top of the wall screen in the morning: a Bible verse for the day from the Berean Standard Bible
        (public domain), a new one each day. It starts when the night clock ends at {formatHour(NIGHT_CLOCK.endHour)}, every day,
        on Home and the School morning screen, and steps aside while a weather alert is up.
      </p>

      <div className="space-y-3">
        <label className="flex items-center gap-3 text-sm font-semibold">
          <input type="checkbox" className="h-5 w-5 accent-primary" checked={settings.enabled} disabled={busy}
            onChange={event => void save({ ...settings, enabled: event.target.checked })} />
          Show the verse of the day
        </label>

        {settings.enabled && (
          <div className="space-y-1 pl-8">
            <label className="flex flex-wrap items-center gap-3 text-sm font-semibold">
              Show for
              <select aria-label="Hours the verse shows" className="min-h-11 rounded-lg border border-border bg-background px-3 text-sm" value={settings.verseHours} disabled={busy}
                onChange={event => void save({ ...settings, verseHours: Number(event.target.value) })}>
                {VERSE_HOUR_CHOICES.map(hours => <option key={hours} value={hours}>{hours} {hours === 1 ? "hour" : "hours"}</option>)}
              </select>
            </label>
            <p className="text-xs text-muted-foreground">
              From {formatHour(NIGHT_CLOCK.endHour)} until {formatHour(NIGHT_CLOCK.endHour + settings.verseHours)}.
            </p>
          </div>
        )}

        <p className="text-xs text-muted-foreground">
          The Holy Bible, Berean Standard Bible, BSB is produced in cooperation with Bible Hub, Discovery Bible, unfoldingWord, Bible Aquifer,
          OpenBible.com, and the Berean Bible Translation Committee. This text of God's Word has been dedicated to the public domain.
        </p>
      </div>

      <div className="space-y-2">
        <label className="flex items-center gap-3 text-sm font-semibold">
          <input type="checkbox" className="h-5 w-5 accent-primary" checked={sportsOn} disabled={busy}
            onChange={event => void save({ ...settings, kinds: { ...settings.kinds, sports: event.target.checked } })} />
          Sports news on the School morning screen
        </label>
        <p className="text-xs text-muted-foreground">
          A button with ESPN's top five headlines for your teams' leagues. It appears once every kid's morning routine is done.
        </p>
      </div>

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
          <p className="text-xs text-muted-foreground">Up to 12. Their leagues decide which headlines Sports news shows.</p>
        </div>
      )}

      {busy && <Loader2 className="h-4 w-4 animate-spin text-primary" />}
      {message && <p role={message.error ? "alert" : "status"} className={`text-sm font-semibold ${message.error ? "text-destructive" : "text-emerald-700 dark:text-emerald-400"}`}>{message.text}</p>}
    </div>
  );
}

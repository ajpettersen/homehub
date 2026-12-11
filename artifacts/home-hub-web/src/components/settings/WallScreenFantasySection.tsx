import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, KeyRound, Loader2, Plus, ShieldCheck, Trash2, Trophy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

interface FantasyTeamOption { id: number; name: string; abbrev: string; owners: string[] }
interface FantasyLeague {
  id: number;
  sport: string;
  sportName: string;
  leagueId: string;
  name: string;
  season: number | null;
  hasLogin: boolean;
  problem: string | null;
  problemMessage: string | null;
  teams: FantasyTeamOption[];
  picks: Array<{ familyMemberId: number; teamId: number; teamName: string }>;
}
interface FantasyMember { id: number; name: string; role: string; color: string }

async function send(url: string, method: string, body?: unknown): Promise<{ ok: boolean; body: Record<string, unknown> | null }> {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { ok: response.ok, body: await response.json().catch(() => null) as Record<string, unknown> | null };
}

const errorText = (body: Record<string, unknown> | null, fallback: string): string =>
  typeof body?.error === "string" ? body.error : fallback;

/**
 * The two cookie fields for a private league. They are a full ESPN login, so
 * the page never gets them back from the server: they're write-only.
 */
function LoginFields({ espnS2, swid, onChange }: { espnS2: string; swid: string; onChange: (next: { espnS2: string; swid: string }) => void }) {
  return (
    <div className="space-y-3 rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 text-sm">
      <p className="flex items-start gap-2 font-semibold text-amber-800 dark:text-amber-300">
        <KeyRound className="mt-0.5 h-4 w-4 shrink-0" />
        Private league: HomeHub needs an ESPN login to read it.
      </p>
      <p className="text-muted-foreground">
        Making the league public is simpler and safer (see above). If you can't, copy two cookies from a computer that's
        signed in to ESPN: open the league on fantasy.espn.com, open the browser's developer tools, and under
        Application (Chrome) or Storage (Safari, Firefox) → Cookies → espn.com, copy the values of <code>espn_s2</code> and <code>SWID</code>.
      </p>
      <p className="text-muted-foreground">
        <strong className="text-foreground">These two values are a full ESPN login</strong> for that account: anyone who has them can use it.
        HomeHub stores them encrypted, uses them only to read this league, never shows them again, never logs them and never
        sends them to the wall screen. To cut them off later, remove the login here and sign out of ESPN everywhere (or change the ESPN password).
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="text-xs font-semibold">espn_s2</span>
          <Input value={espnS2} autoComplete="off" spellCheck={false} placeholder="AEB…" onChange={event => onChange({ espnS2: event.target.value, swid })} />
        </label>
        <label className="space-y-1">
          <span className="text-xs font-semibold">SWID</span>
          <Input value={swid} autoComplete="off" spellCheck={false} placeholder="{1A2B3C4D-…}" onChange={event => onChange({ espnS2, swid: event.target.value })} />
        </label>
      </div>
    </div>
  );
}

function LeagueCard({ league, members, onChanged }: { league: FantasyLeague; members: FantasyMember[]; onChanged: () => Promise<void> }) {
  const [picks, setPicks] = useState<Record<number, string>>(() =>
    Object.fromEntries(league.picks.map(pick => [pick.familyMemberId, String(pick.teamId)])));
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [login, setLogin] = useState({ espnS2: "", swid: "" });
  const [showLogin, setShowLogin] = useState(false);

  useEffect(() => {
    setPicks(Object.fromEntries(league.picks.map(pick => [pick.familyMemberId, String(pick.teamId)])));
  }, [league.picks]);

  const savePicks = async () => {
    setBusy("picks");
    setMessage(null);
    const chosen = Object.entries(picks).filter(([, teamId]) => teamId !== "")
      .map(([familyMemberId, teamId]) => ({ familyMemberId: Number(familyMemberId), teamId: Number(teamId) }));
    const result = await send(`/api/fantasy/leagues/${league.id}/picks`, "PUT", { picks: chosen }).catch(() => null);
    setBusy(null);
    if (!result?.ok) { setMessage({ ok: false, text: errorText(result?.body ?? null, "Couldn't save the teams.") }); return; }
    setMessage({ ok: true, text: "Saved. The wall screen's Teams tab shows them within a minute." });
    await onChanged();
  };

  const saveLogin = async () => {
    setBusy("login");
    setMessage(null);
    const result = await send(`/api/fantasy/leagues/${league.id}/login`, "PUT", login).catch(() => null);
    setBusy(null);
    if (!result?.ok) { setMessage({ ok: false, text: errorText(result?.body ?? null, "Couldn't save the ESPN login.") }); return; }
    setLogin({ espnS2: "", swid: "" });
    setShowLogin(false);
    setMessage({ ok: true, text: "ESPN accepted the login." });
    await onChanged();
  };

  const removeLogin = async () => {
    setBusy("unlogin");
    const result = await send(`/api/fantasy/leagues/${league.id}/login`, "DELETE").catch(() => null);
    setBusy(null);
    if (!result?.ok) { setMessage({ ok: false, text: errorText(result?.body ?? null, "Couldn't remove the login.") }); return; }
    setMessage({ ok: true, text: "The ESPN login is deleted from HomeHub." });
    await onChanged();
  };

  const remove = async () => {
    if (!window.confirm(`Stop showing ${league.name || "this league"} on the wall screen?`)) return;
    setBusy("remove");
    const result = await send(`/api/fantasy/leagues/${league.id}`, "DELETE").catch(() => null);
    setBusy(null);
    if (!result?.ok) { setMessage({ ok: false, text: errorText(result?.body ?? null, "Couldn't remove the league.") }); return; }
    await onChanged();
  };

  const needsLogin = league.problem === "private" || league.problem === "login_rejected";
  // While ESPN is down, keep showing the teams that were picked so nothing looks lost.
  const teamOptions = league.teams.length > 0 ? league.teams
    : league.picks.map(pick => ({ id: pick.teamId, name: pick.teamName || `Team ${pick.teamId}`, abbrev: "", owners: [] }));

  return (
    <div className="space-y-3 rounded-xl border border-border p-4" data-testid={`fantasy-league-${league.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-semibold">{league.name || `League ${league.leagueId}`}</p>
          <p className="text-xs text-muted-foreground">
            ESPN {league.sportName} · league {league.leagueId}{league.season ? ` · ${league.season} season` : ""}
          </p>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={() => void remove()} disabled={busy !== null} aria-label="Remove league">
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>

      {league.problemMessage && (
        <p className="flex items-start gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {league.problemMessage}
        </p>
      )}

      {league.hasLogin && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <ShieldCheck className="h-4 w-4 text-emerald-600" />
          <span className="text-muted-foreground">Private league: an ESPN login is saved (encrypted, never shown).</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void removeLogin()} disabled={busy !== null}>
            {busy === "unlogin" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null} Remove login
          </Button>
        </div>
      )}

      {(needsLogin || showLogin) && (
        <div className="space-y-2">
          <LoginFields espnS2={login.espnS2} swid={login.swid} onChange={setLogin} />
          <Button type="button" size="sm" onClick={() => void saveLogin()} disabled={busy !== null || !login.espnS2 || !login.swid}>
            {busy === "login" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <KeyRound className="mr-2 h-4 w-4" />}
            {league.hasLogin ? "Replace login" : "Save login"}
          </Button>
        </div>
      )}
      {!needsLogin && !showLogin && league.hasLogin && (
        <button type="button" className="text-xs text-muted-foreground underline" onClick={() => setShowLogin(true)}>Paste a new login</button>
      )}

      {teamOptions.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-semibold">Whose team is whose</p>
          {members.map(member => (
            <label key={member.id} className="flex items-center gap-3">
              <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: member.color }} />
              <span className="w-28 shrink-0 truncate text-sm">{member.name}</span>
              <select
                value={picks[member.id] ?? ""}
                onChange={event => setPicks({ ...picks, [member.id]: event.target.value })}
                className="h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm"
                aria-label={`${member.name}'s team`}
              >
                <option value="">No team</option>
                {teamOptions.map(team => (
                  <option key={team.id} value={team.id}>
                    {team.name}{team.owners.length ? ` (${team.owners.join(", ")})` : ""}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <Button type="button" size="sm" onClick={() => void savePicks()} disabled={busy !== null || league.teams.length === 0}>
            {busy === "picks" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null} Save teams
          </Button>
        </div>
      )}

      {message && (
        <p role="status" className={`text-sm font-semibold ${message.ok ? "text-emerald-700 dark:text-emerald-400" : "text-destructive"}`}>{message.text}</p>
      )}
    </div>
  );
}

/** Settings → Fantasy teams (Wall screen group): which ESPN leagues and teams the wall screen shows. */
export function WallScreenFantasySection() {
  const [data, setData] = useState<{ leagues: FantasyLeague[]; members: FantasyMember[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState("");
  const [login, setLogin] = useState({ espnS2: "", swid: "" });
  const [needsLogin, setNeedsLogin] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/fantasy/leagues", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setData(await response.json() as { leagues: FantasyLeague[]; members: FantasyMember[] });
      setError(null);
    } catch {
      setError("Couldn't load the fantasy leagues.");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const add = async () => {
    setAdding(true);
    setAddError(null);
    const body = needsLogin ? { link, ...login } : { link };
    const result = await send("/api/fantasy/leagues", "POST", body).catch(() => null);
    setAdding(false);
    if (!result?.ok) {
      const problem = result?.body?.problem;
      if (problem === "private" || problem === "login_rejected" || problem === "login_format") setNeedsLogin(true);
      setAddError(errorText(result?.body ?? null, "Couldn't add that league."));
      return;
    }
    setLink("");
    setLogin({ espnS2: "", swid: "" });
    setNeedsLogin(false);
    await load();
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Shows each kid's ESPN fantasy team on the wall screen's Teams tab: this week's score against their opponent,
        their record and place in the league, and which players still have to play. Kids can also ask Talk
        "how's my team doing?". It only reads from ESPN; nothing on the wall screen can change a lineup or the league.
        Football works now; basketball and baseball can come later.
      </p>
      <div className="space-y-1 rounded-xl border border-border bg-muted/40 p-4 text-sm">
        <p className="font-semibold">First, make each league public</p>
        <p className="text-muted-foreground">
          The league manager opens the league on fantasy.espn.com, goes to LM Tools → Basic Settings → Edit, and sets
          "Make League Viewable to Public" to Yes. Public only means someone with the link can see scores and rosters; it
          doesn't let anyone join or change anything.
        </p>
      </div>

      {data === null && !error && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>}
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}

      {data?.leagues.map(league => (
        <LeagueCard key={league.id} league={league} members={data.members} onChanged={load} />
      ))}

      {data && (
        <form className="space-y-2" onSubmit={event => { event.preventDefault(); void add(); }}>
          <label className="block space-y-1">
            <span className="text-sm font-semibold">Add a league</span>
            <Input
              value={link}
              inputMode="url"
              placeholder="https://fantasy.espn.com/football/league?leagueId=…"
              onChange={event => setLink(event.target.value)}
            />
            <span className="block text-xs text-muted-foreground">Open the league on ESPN's website and copy the address.</span>
          </label>
          {needsLogin && <LoginFields espnS2={login.espnS2} swid={login.swid} onChange={setLogin} />}
          <Button type="submit" disabled={adding || !link.trim()}>
            {adding ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : data.leagues.length ? <Plus className="mr-2 h-4 w-4" /> : <Trophy className="mr-2 h-4 w-4" />}
            Add league
          </Button>
          {addError && <p role="alert" className="text-sm font-semibold text-destructive">{addError}</p>}
        </form>
      )}
    </div>
  );
}

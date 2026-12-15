import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, KeyRound, Link as LinkIcon, Loader2, Plus, Search, Trash2, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { connectionsChanged } from "@/lib/connectionHealth";

interface FantasyTeamOption { id: number; name: string; abbrev: string; owners: string[] }
interface FantasyLeague {
  id: number;
  sport: string;
  sportName: string;
  leagueId: string;
  name: string;
  season: number | null;
  problem: string | null;
  problemMessage: string | null;
  teams: FantasyTeamOption[];
  picks: Array<{ familyMemberId: number; teamId: number; teamName: string }>;
}
interface FantasyMember { id: number; name: string; role: string; color: string }
interface EspnAccountStatus { connected: boolean; needsReconnect: boolean; updatedAt: string | null }
interface FoundLeague {
  sport: string; sportName: string; leagueId: string; season: number; leagueName: string;
  teamId: number | null; teamName: string; supported: boolean; added: boolean;
}

async function send(url: string, method: string, body?: unknown): Promise<{ ok: boolean; body: Record<string, unknown> | null }> {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  // Any change to the ESPN account can clear (or raise) the reconnect banner.
  if (response.ok && method !== "GET") connectionsChanged();
  return { ok: response.ok, body: await response.json().catch(() => null) as Record<string, unknown> | null };
}

/** A team the parent just pointed at (its link, or the account's own team): Settings asks whose it is. */
interface TeamSuggestion { leagueRowId: number; teamId: number; alreadyAdded: boolean }

const errorText = (body: Record<string, unknown> | null, fallback: string): string =>
  typeof body?.error === "string" ? body.error : fallback;

const KEY = "whitespace-nowrap rounded border border-border bg-muted px-1 py-px font-sans text-xs text-foreground";
const CODE = "rounded bg-muted px-1 py-px font-mono text-xs text-foreground";

function Steps() {
  return (
    <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
      <li>On a computer (not a phone), go to <strong className="text-foreground">espn.com</strong> and sign in with the ESPN account that has the kids' teams.</li>
      <li>
        Open the browser's developer tools: in Chrome or Edge, press <kbd className={KEY}>F12</kbd> (Windows) or <span className="whitespace-nowrap"><kbd className={KEY}>⌥ Option</kbd>+<kbd className={KEY}>⌘ Cmd</kbd>+<kbd className={KEY}>I</kbd></span> (Mac).
        In Safari, first turn on Settings → Advanced → "Show features for web developers", then press <span className="whitespace-nowrap"><kbd className={KEY}>⌥ Option</kbd>+<kbd className={KEY}>⌘ Cmd</kbd>+<kbd className={KEY}>I</kbd></span>.
      </li>
      <li>Open the <strong className="text-foreground">Application</strong> tab (Safari and Firefox call it <strong className="text-foreground">Storage</strong>), then <strong className="text-foreground">Cookies → https://www.espn.com</strong>.</li>
      <li>Find the row named <code className={CODE}>espn_s2</code> and copy its whole Value (it's long). Then find <code className={CODE}>SWID</code> and copy its Value, including the curly braces.</li>
      <li>Paste both below and press Connect.</li>
    </ol>
  );
}

/** The two values copied from a signed-in browser: the fallback when ESPN won't let HomeHub sign in. */
function CopyFromBrowser({ connected, onSaved }: { connected: boolean; onSaved: (text: string) => Promise<void> }) {
  const [espnS2, setEspnS2] = useState("");
  const [swid, setSwid] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    const result = await send("/api/fantasy/account", "PUT", { espnS2, swid }).catch(() => null);
    setBusy(false);
    if (!result?.ok) { setError(errorText(result?.body ?? null, "Couldn't save the ESPN account.")); return; }
    setEspnS2("");
    setSwid("");
    await onSaved(result.body?.checked === false
      ? "Saved, but ESPN couldn't be reached to check it. If the wall screen asks to reconnect, paste them again."
      : "ESPN accepted the account.");
  };

  return (
    <div className="space-y-3">
      <Steps />
      <p className="rounded-lg bg-muted/60 px-3 py-2 text-sm text-muted-foreground">
        <strong className="text-foreground">These two values are a full ESPN login</strong> for that account: anyone who has them can use it.
        HomeHub encrypts them, uses them only to read your leagues, never shows them again, never logs them and never sends them to the
        wall screen.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="text-xs font-semibold">espn_s2</span>
          <Input type="password" value={espnS2} autoComplete="off" spellCheck={false} placeholder="AEB…" onChange={event => setEspnS2(event.target.value)} />
        </label>
        <label className="space-y-1">
          <span className="text-xs font-semibold">SWID</span>
          <Input type="password" value={swid} autoComplete="off" spellCheck={false} placeholder="{1A2B3C4D-…}" onChange={event => setSwid(event.target.value)} />
        </label>
      </div>
      <Button type="button" variant="outline" onClick={() => void save()} disabled={busy || !espnS2.trim() || !swid.trim()}>
        {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <KeyRound className="mr-2 h-4 w-4" />}
        {connected ? "Reconnect with these values" : "Connect with these values"}
      </Button>
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}

/**
 * The household's one ESPN account. A parent signs in with the ESPN email and
 * password (HomeHub keeps only the login ESPN hands back, never the password);
 * when ESPN wants a captcha or a code, the copy-from-browser steps take over.
 */
function AccountCard({ account, onChanged }: { account: EspnAccountStatus; onChanged: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showCopy, setShowCopy] = useState(false);
  const [busy, setBusy] = useState<"sign-in" | "disconnect" | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const showForm = !account.connected || account.needsReconnect || editing;

  const done = async (text: string) => {
    setEditing(false);
    setShowCopy(false);
    setMessage({ ok: true, text });
    await onChanged();
  };

  const signIn = async () => {
    setBusy("sign-in");
    setMessage(null);
    const result = await send("/api/fantasy/account/sign-in", "POST", { email, password }).catch(() => null);
    setBusy(null);
    if (!result?.ok) {
      // Wrong password: let them retype it. Anything else: the typed password isn't needed again.
      if (result?.body?.kind !== "wrong_password") setPassword("");
      if (result?.body?.useBrowserSteps === true) setShowCopy(true);
      setMessage({ ok: false, text: errorText(result?.body ?? null, "Couldn't sign in to ESPN.") });
      return;
    }
    setPassword("");
    setEmail("");
    const leagues = typeof result.body?.leagues === "number" ? result.body.leagues : null;
    await done(leagues === null ? "Signed in to ESPN." : `Signed in to ESPN. It lists ${leagues} ${leagues === 1 ? "league" : "leagues"} for this account: press Find my leagues.`);
  };

  const disconnect = async () => {
    if (!window.confirm("Disconnect ESPN? Private leagues will stop showing on the wall screen until you connect it again.")) return;
    setBusy("disconnect");
    const result = await send("/api/fantasy/account", "DELETE").catch(() => null);
    setBusy(null);
    if (!result?.ok) { setMessage({ ok: false, text: errorText(result?.body ?? null, "Couldn't disconnect ESPN.") }); return; }
    setMessage({ ok: true, text: "Disconnected. HomeHub no longer has the ESPN account." });
    await onChanged();
  };

  return (
    <div className="space-y-3 rounded-xl border border-border p-4" data-testid="espn-account">
      <p className="flex items-center gap-2 font-semibold"><KeyRound className="h-4 w-4" /> ESPN account</p>

      {account.connected && !account.needsReconnect && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-1.5 text-sm font-semibold text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="h-4 w-4" /> Connected
          </span>
          {!editing && (
            <>
              <Button type="button" variant="outline" size="sm" onClick={() => setEditing(true)} disabled={busy !== null}>Sign in again</Button>
              <Button type="button" variant="outline" size="sm" onClick={() => void disconnect()} disabled={busy !== null}>
                {busy === "disconnect" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Unplug className="mr-2 h-4 w-4" />} Disconnect
              </Button>
            </>
          )}
        </div>
      )}
      {account.connected && account.needsReconnect && (
        <div className="space-y-2">
          <p className="flex items-start gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-sm font-semibold text-amber-800 dark:text-amber-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            ESPN stopped accepting the saved sign-in. That happens after about a year, or when the ESPN password changes.
            Sign in again below. Until then the wall screen asks the kids to get a parent.
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => void disconnect()} disabled={busy !== null}>
            <Unplug className="mr-2 h-4 w-4" /> Disconnect
          </Button>
        </div>
      )}
      {!account.connected && (
        <p className="text-sm text-muted-foreground">
          Private leagues need the ESPN account that has the kids' teams. If their leagues are public, you can skip this
          and paste a league's link below.
        </p>
      )}

      {showForm && (
        <div className="space-y-3">
          {/* No <form>, and "new-password": so the browser never fills in (or offers to save) the parent's HomeHub login here. */}
          <div className="space-y-2">
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="text-xs font-semibold">ESPN email</span>
                <Input type="text" inputMode="email" name="espn-account-email" value={email} autoComplete="off" spellCheck={false} placeholder="you@example.com" onChange={event => setEmail(event.target.value)} />
              </label>
              <label className="space-y-1">
                <span className="text-xs font-semibold">ESPN password</span>
                <Input
                  type="password"
                  name="espn-account-password"
                  value={password}
                  autoComplete="new-password"
                  onChange={event => setPassword(event.target.value)}
                  onKeyDown={event => { if (event.key === "Enter" && email.trim() && password && busy === null) void signIn(); }}
                />
              </label>
            </div>
            <p className="text-xs text-muted-foreground">
              HomeHub signs in to ESPN once and keeps only the sign-in ESPN gives back, encrypted. Your password is not saved or logged.
              The sign-in lasts about a year; changing the ESPN password ends it.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => void signIn()} disabled={busy !== null || !email.trim() || !password}>
                {busy === "sign-in" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <KeyRound className="mr-2 h-4 w-4" />} Sign in with ESPN
              </Button>
              {editing && <Button type="button" variant="ghost" onClick={() => { setEditing(false); setEmail(""); setPassword(""); setShowCopy(false); }}>Cancel</Button>}
            </div>
          </div>

          {message && (
            <p role="status" className={`text-sm font-semibold ${message.ok ? "text-emerald-700 dark:text-emerald-400" : "text-destructive"}`}>{message.text}</p>
          )}

          {showCopy ? (
            <div className="space-y-2 border-t border-border pt-3">
              <p className="text-sm font-semibold">Other way: copy the sign-in from your browser</p>
              <CopyFromBrowser connected={account.connected} onSaved={done} />
            </div>
          ) : (
            <button type="button" className="py-1 text-left text-sm text-muted-foreground underline" onClick={() => setShowCopy(true)}>
              Sign-in not working? Copy it from your browser instead
            </button>
          )}
        </div>
      )}

      {!showForm && message && (
        <p role="status" className={`text-sm font-semibold ${message.ok ? "text-emerald-700 dark:text-emerald-400" : "text-destructive"}`}>{message.text}</p>
      )}
    </div>
  );
}

/**
 * "Find my leagues": what the account is in this season, added with one tap. A league
 * that's already here still offers any of the account's teams in it that nobody has yet,
 * so a second kid's team can be given out from here too.
 */
function FindLeagues({ followed, onAdded, onSuggest }: {
  followed: FantasyLeague[];
  onAdded: () => Promise<void>;
  onSuggest: (suggestion: TeamSuggestion) => void;
}) {
  const [found, setFound] = useState<FoundLeague[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const find = async () => {
    setBusy("find");
    setError(null);
    try {
      const response = await fetch("/api/fantasy/account/leagues", { cache: "no-store" });
      const body = await response.json().catch(() => null) as { leagues?: FoundLeague[]; error?: string; needsReconnect?: boolean } | null;
      if (!response.ok || !body?.leagues) {
        setError(body?.error ?? "Couldn't ask ESPN for the account's leagues.");
        if (body?.needsReconnect) await onAdded();
        return;
      }
      setFound(body.leagues);
    } catch {
      setError("Couldn't ask ESPN for the account's leagues.");
    } finally {
      setBusy(null);
    }
  };

  const rowKey = (league: FoundLeague) => `${league.sport}:${league.leagueId}:${league.season}:${league.teamId ?? ""}`;
  // What's followed and picked now (Settings' own list), not what it was when ESPN was asked.
  const followedLeague = (league: FoundLeague) =>
    followed.find(item => item.sport === league.sport && item.leagueId === league.leagueId);
  const isPicked = (league: FoundLeague) =>
    league.teamId !== null && !!followedLeague(league)?.picks.some(pick => pick.teamId === league.teamId);

  /** Follows the league (or finds it, if it's already here) and asks whose team the account's team is. */
  const add = async (league: FoundLeague) => {
    setBusy(rowKey(league));
    setError(null);
    const result = await send("/api/fantasy/leagues", "POST", { sport: league.sport, leagueId: league.leagueId, teamId: league.teamId }).catch(() => null);
    setBusy(null);
    if (!result?.ok) { setError(errorText(result?.body ?? null, "Couldn't add that league.")); return; }
    setFound(current => current?.map(item => (item.sport === league.sport && item.leagueId === league.leagueId ? { ...item, added: true } : item)) ?? null);
    const id = Number(result.body?.id);
    if (Number.isInteger(id) && league.teamId !== null) onSuggest({ leagueRowId: id, teamId: league.teamId, alreadyAdded: result.body?.alreadyAdded === true });
    await onAdded();
  };

  return (
    <div className="space-y-2">
      <Button type="button" variant="outline" onClick={() => void find()} disabled={busy !== null}>
        {busy === "find" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Search className="mr-2 h-4 w-4" />} Find my leagues
      </Button>
      {found && found.length === 0 && <p className="text-sm text-muted-foreground">ESPN didn't list any leagues for this season. You can paste a league's link below.</p>}
      {found && found.length > 0 && (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {found.map(league => {
            const added = !!followedLeague(league);
            return (
            <li key={rowKey(league)} className="flex items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{league.leagueName || `League ${league.leagueId}`}</p>
                <p className="truncate text-xs text-muted-foreground">
                  ESPN {league.sportName} · {league.season}{league.teamName ? ` · ${league.teamName}` : ""}
                </p>
              </div>
              {added && (isPicked(league) || league.teamId === null)
                ? <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">Added</span>
                : added ? (
                  <Button type="button" size="sm" variant="outline" onClick={() => void add(league)} disabled={busy !== null}>
                    {busy === rowKey(league) ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null} Whose team?
                  </Button>
                )
                  : !league.supported ? <span className="text-xs text-muted-foreground">Not on the wall screen yet</span>
                    : (
                      <Button type="button" size="sm" onClick={() => void add(league)} disabled={busy !== null}>
                        {busy === rowKey(league) ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />} Add
                      </Button>
                    )}
            </li>
            );
          })}
        </ul>
      )}
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}

function LeagueCard({ league, members, suggestion, onSuggestionDone, onChanged }: {
  league: FantasyLeague;
  members: FantasyMember[];
  suggestion: TeamSuggestion | null;
  onSuggestionDone: () => void;
  onChanged: () => Promise<void>;
}) {
  const [picks, setPicks] = useState<Record<number, string>>(() =>
    Object.fromEntries(league.picks.map(pick => [pick.familyMemberId, String(pick.teamId)])));
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [whose, setWhose] = useState("");

  // Only when the saved picks really change: a reload after adding another league
  // must not wipe a choice made here that hasn't been saved yet.
  const savedPicks = JSON.stringify(league.picks.map(pick => [pick.familyMemberId, pick.teamId]));
  useEffect(() => {
    setPicks(Object.fromEntries(league.picks.map(pick => [pick.familyMemberId, String(pick.teamId)])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedPicks]);

  const unsaved = JSON.stringify(Object.entries(picks).filter(([, teamId]) => teamId !== "")
    .map(([member, teamId]) => [Number(member), Number(teamId)]).sort((a, b) => a[0] - b[0]))
    !== JSON.stringify(league.picks.map(pick => [pick.familyMemberId, pick.teamId]).sort((a, b) => a[0] - b[0]));

  const suggestedTeam = suggestion ? league.teams.find(team => team.id === suggestion.teamId) ?? null : null;
  const holder = suggestion ? members.find(member => picks[member.id] === String(suggestion.teamId)) : undefined;

  /** Saves one person's team and keeps everyone else's (the server merges). */
  const saveOne = async () => {
    if (!suggestion || !whose) return;
    setBusy("one");
    setMessage(null);
    const result = await send(`/api/fantasy/leagues/${league.id}/picks`, "PATCH", { familyMemberId: Number(whose), teamId: suggestion.teamId }).catch(() => null);
    setBusy(null);
    if (!result?.ok) { setMessage({ ok: false, text: errorText(result?.body ?? null, "Couldn't save that team.") }); return; }
    const name = members.find(member => String(member.id) === whose)?.name ?? "Their";
    setMessage({ ok: true, text: `Saved ${name}'s team. Everyone else's teams are unchanged.` });
    setWhose("");
    onSuggestionDone();
    await onChanged();
  };

  const savePicks = async () => {
    setBusy("picks");
    setMessage(null);
    const chosen = Object.entries(picks).filter(([, teamId]) => teamId !== "")
      .map(([familyMemberId, teamId]) => ({ familyMemberId: Number(familyMemberId), teamId: Number(teamId) }));
    const result = await send(`/api/fantasy/leagues/${league.id}/picks`, "PUT", { picks: chosen }).catch(() => null);
    setBusy(null);
    if (!result?.ok) { setMessage({ ok: false, text: errorText(result?.body ?? null, "Couldn't save the teams.") }); return; }
    setMessage({ ok: true, text: "Saved. The wall screen's Kids tab shows them under Teams within a minute." });
    await onChanged();
  };

  const remove = async () => {
    const picked = league.picks.length;
    if (!window.confirm(`Stop showing ${league.name || "this league"} on the wall screen?${picked > 0
      ? ` The ${picked === 1 ? "team picked" : `${picked} teams picked`} in it will be forgotten too. To add another person's team, pick it in this league instead.`
      : ""}`)) return;
    setBusy("remove");
    const result = await send(`/api/fantasy/leagues/${league.id}`, "DELETE").catch(() => null);
    setBusy(null);
    if (!result?.ok) { setMessage({ ok: false, text: errorText(result?.body ?? null, "Couldn't remove the league.") }); return; }
    await onChanged();
  };

  // While ESPN is down, keep showing the teams that were picked so nothing looks lost.
  const teamOptions = league.teams.length > 0 ? league.teams
    : league.picks.map(pick => ({ id: pick.teamId, name: pick.teamName || `Team ${pick.teamId}`, abbrev: "", owners: [] }));

  return (
    <div className="space-y-3 rounded-xl border border-border p-4" data-testid={`fantasy-league-${league.id}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{league.name || `League ${league.leagueId}`}</p>
          <p className="text-xs text-muted-foreground">
            ESPN {league.sportName} · league {league.leagueId}{league.season ? ` · ${league.season} season` : ""}
          </p>
        </div>
        <Button type="button" variant="ghost" size="sm" className="shrink-0" onClick={() => void remove()} disabled={busy !== null} aria-label="Remove league">
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>

      {league.problemMessage && (
        <p className="flex items-start gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {league.problemMessage}
        </p>
      )}

      {suggestion && suggestedTeam && (
        <div className="space-y-2 rounded-lg border border-primary/40 bg-primary/5 p-3" data-testid="fantasy-whose-team">
          <p className="text-sm font-semibold">
            {suggestion.alreadyAdded ? "This league is already here. " : ""}Whose team is {suggestedTeam.name}?
          </p>
          {holder && <p className="text-xs text-muted-foreground">It's picked for {holder.name} now.</p>}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <select
              value={whose}
              onChange={event => setWhose(event.target.value)}
              className="h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm sm:flex-1"
              aria-label={`Whose team is ${suggestedTeam.name}`}
            >
              <option value="">Choose a person…</option>
              {members.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
            </select>
            <div className="flex gap-2">
              <Button type="button" size="sm" onClick={() => void saveOne()} disabled={busy !== null || !whose}>
                {busy === "one" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null} Save
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={onSuggestionDone} disabled={busy !== null}>Not now</Button>
            </div>
          </div>
        </div>
      )}

      {teamOptions.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-semibold">Whose team is whose</p>
          {members.map(member => (
            <label key={member.id} className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
              <span className="flex min-w-0 items-center gap-2 sm:w-40 sm:shrink-0">
                <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: member.color }} />
                <span className="truncate text-sm">{member.name}</span>
              </span>
              <select
                value={picks[member.id] ?? ""}
                onChange={event => setPicks({ ...picks, [member.id]: event.target.value })}
                className="h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm sm:flex-1"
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
          {unsaved && <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">Not saved yet: press Save teams.</p>}
        </div>
      )}

      {message && (
        <p role="status" className={`text-sm font-semibold ${message.ok ? "text-emerald-700 dark:text-emerald-400" : "text-destructive"}`}>{message.text}</p>
      )}
    </div>
  );
}

/** Settings → Fantasy teams (Wall screen group): the ESPN account, its leagues, and whose team is whose. */
export function WallScreenFantasySection() {
  const [data, setData] = useState<{ account: EspnAccountStatus; leagues: FantasyLeague[]; members: FantasyMember[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState("");
  const [showLink, setShowLink] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [suggestion, setSuggestion] = useState<TeamSuggestion | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/fantasy/leagues", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setData(await response.json() as { account: EspnAccountStatus; leagues: FantasyLeague[]; members: FantasyMember[] });
      setError(null);
    } catch {
      setError("Couldn't load the fantasy leagues.");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const addByLink = async () => {
    setAdding(true);
    setAddError(null);
    const result = await send("/api/fantasy/leagues", "POST", { link }).catch(() => null);
    setAdding(false);
    if (!result?.ok) { setAddError(errorText(result?.body ?? null, "Couldn't add that league.")); return; }
    setLink("");
    const id = Number(result.body?.id);
    const teamId = Number(result.body?.suggestedTeamId);
    if (Number.isInteger(id) && Number.isInteger(teamId) && result.body?.suggestedTeamId !== null) {
      setSuggestion({ leagueRowId: id, teamId, alreadyAdded: result.body?.alreadyAdded === true });
    }
    await load();
  };

  const accountUsable = !!data?.account.connected && !data.account.needsReconnect;

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Shows each kid's ESPN fantasy team on the wall screen's Kids tab, under Teams: this week's score against their opponent,
        their record and place in the league, and which players still have to play. Kids can also ask Talk
        "how's my team doing?". It only reads from ESPN; nothing on the wall screen can change a lineup or the league.
        Football and baseball leagues work. In baseball's off-season it shows how each team finished last season.
      </p>

      {data === null && !error && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>}
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}

      {data && <AccountCard account={data.account} onChanged={load} />}
      {data && accountUsable && <FindLeagues followed={data.leagues} onAdded={load} onSuggest={setSuggestion} />}

      {data?.leagues.map(league => (
        <LeagueCard
          key={league.id}
          league={league}
          members={data.members}
          suggestion={suggestion?.leagueRowId === league.id ? suggestion : null}
          onSuggestionDone={() => setSuggestion(null)}
          onChanged={load}
        />
      ))}

      {data && (showLink || !accountUsable ? (
        <form className="space-y-2" onSubmit={event => { event.preventDefault(); void addByLink(); }}>
          <label className="block space-y-1">
            <span className="text-sm font-semibold">Add a league by its link</span>
            <Input
              value={link}
              inputMode="url"
              placeholder="https://fantasy.espn.com/football/league?leagueId=…"
              onChange={event => setLink(event.target.value)}
            />
            <span className="block text-xs text-muted-foreground">
              Open the league or a team on ESPN's website and copy the address. For a second person's team in a league
              that's already here, paste their team's link too, or pick it in the league below. A private league needs the ESPN account above;
              a league that's "viewable to the public" (LM Tools → Basic Settings) works without it.
            </span>
          </label>
          <Button type="submit" variant="outline" disabled={adding || !link.trim()}>
            {adding ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />} Add league
          </Button>
          {addError && <p role="alert" className="text-sm font-semibold text-destructive">{addError}</p>}
        </form>
      ) : (
        <button type="button" className="flex items-center gap-1.5 py-1 text-left text-sm text-muted-foreground underline" onClick={() => setShowLink(true)}>
          <LinkIcon className="h-4 w-4" /> Add a league by pasting its link instead
        </button>
      ))}
    </div>
  );
}

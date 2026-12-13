import { useEffect, useState } from "react";
import { CardBones, PageSkeleton } from "@/components/brand/PageSkeleton";
import { personStyle } from "@/lib/personColors";
import { Link } from "wouter";
import { AlertTriangle, Loader2, Settings as SettingsIcon, Trophy } from "lucide-react";
import { useGetMe, getGetMeQueryKey } from "@workspace/api-client-react";
import type { KioskFantasy, KioskFantasyEntry } from "@/components/kiosk/KioskFantasy";
import { settingsLink } from "@/lib/settingsLinks";

// The kids' ESPN fantasy teams, as the wall screen's Kids → Teams section shows them,
// through /api/app/teams (read-only, same server code). The sidebar only
// lists this page once a parent has picked teams in Settings → Fantasy teams.

type Player = NonNullable<KioskFantasyEntry["matchup"]>["starters"][number];
const POLL_MS = 60_000;

const pts = (value: number): string => value.toFixed(1);
const record = (team: { wins: number; losses: number; ties: number }) =>
  team.ties > 0 ? `${team.wins}-${team.losses}-${team.ties}` : `${team.wins}-${team.losses}`;
function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}
function kickoffLabel(kickoff: number | null): string {
  if (kickoff === null) return "Later";
  const date = new Date(kickoff);
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString([], { weekday: "short" })} ${time}`;
}

function GameBadge({ player }: { player: Player }) {
  if (player.game === "playing") {
    return <span className="flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-bold text-emerald-700 dark:text-emerald-400"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />Playing</span>;
  }
  if (player.game === "to_play") return <span className="rounded-full bg-sky-500/12 px-2 py-0.5 text-xs font-semibold text-sky-700 dark:text-sky-400">{kickoffLabel(player.kickoff)}</span>;
  if (player.game === "bye") return <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground">Bye</span>;
  if (player.game === "done") return <span className="px-2 py-0.5 text-xs font-semibold text-muted-foreground">Done</span>;
  return null;
}

function TeamCard({ entry }: { entry: KioskFantasyEntry }) {
  const team = entry.team;
  const matchup = entry.matchup;
  const leading = matchup?.opponent ? matchup.myPoints - matchup.opponent.points : 0;
  const status = !matchup ? null
    : matchup.result === "won" ? "Won this week! 🎉"
      : matchup.result === "lost" ? "Final: lost this week"
        : matchup.result === "tied" ? "Final: a tie"
          : matchup.bye ? "Bye week: no opponent"
            : matchup.leftToPlay === 0 ? "All players are done"
              : `${matchup.leftToPlay} still to play${matchup.playingNow ? ` · ${matchup.playingNow} playing now` : ""}`;

  return (
    <section className="flex flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-sm" aria-label={`${entry.memberName}'s team`}>
      <header className="flex items-center gap-3 border-b border-border bg-muted/20 px-4 py-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-bold" style={personStyle(entry.color)}>
          {entry.initials || entry.memberName.charAt(0)}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-bold text-foreground">{entry.memberName}</p>
          <p className="truncate text-xs text-muted-foreground">
            {entry.leagueName}{matchup ? ` · Week ${matchup.week}${matchup.playoff ? " · Playoffs" : ""}` : ""}
          </p>
        </div>
        {entry.stale && <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold text-amber-800 dark:text-amber-300">Not live</span>}
      </header>

      {!team ? (
        <div className="flex items-start gap-3 p-4">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
          <p className="text-sm text-muted-foreground">{entry.problem ?? "No scores yet."}</p>
        </div>
      ) : (
        <div className="p-4">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-lg font-bold text-foreground">{team.name}</p>
              <p className="text-sm text-muted-foreground">{record(team)} · {ordinal(team.standing)} of {team.teamCount}</p>
              {matchup && (
                <p className={`mt-1 font-serif text-4xl font-bold tabular-nums ${matchup.opponent && leading > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-foreground"}`}>{pts(matchup.myPoints)}</p>
              )}
              {matchup?.myProjected != null && <p className="text-xs text-muted-foreground">Projected {pts(matchup.myProjected)}</p>}
            </div>
            {matchup?.opponent && (
              <>
                <span className="mt-8 shrink-0 text-sm font-bold text-muted-foreground">vs</span>
                <div className="min-w-0 flex-1 text-right">
                  <p className="truncate text-lg font-bold text-foreground">{matchup.opponent.name}</p>
                  <p className="text-sm text-muted-foreground">{matchup.opponent.record}</p>
                  <p className={`mt-1 font-serif text-4xl font-bold tabular-nums ${leading < 0 ? "text-emerald-600 dark:text-emerald-400" : "text-foreground"}`}>{pts(matchup.opponent.points)}</p>
                  {matchup.opponent.projected != null && <p className="text-xs text-muted-foreground">Projected {pts(matchup.opponent.projected)}</p>}
                </div>
              </>
            )}
          </div>
          <p className="mt-3 text-sm font-semibold text-foreground">
            {status ?? (entry.seasonOver ? `Season over: finished ${ordinal(team.standing)} of ${team.teamCount}` : "No game this week")}
          </p>
          {entry.problem && <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">{entry.problem}</p>}

          {matchup && matchup.starters.length > 0 && (
            <ul className="mt-3 divide-y divide-border/60 border-t border-border" aria-label="Starters">
              {matchup.starters.map((player, index) => (
                <li key={`${player.slot}:${player.name}:${index}`} className="flex min-h-10 items-center gap-2 py-1.5">
                  <span className="w-11 shrink-0 rounded-md bg-muted/70 py-0.5 text-center text-[11px] font-bold text-muted-foreground">{player.slot}</span>
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                    {player.name}
                    {player.injury && <span className="ml-1.5 rounded bg-red-500/15 px-1 text-[10px] font-bold text-red-700 dark:text-red-400">{player.injury}</span>}
                  </span>
                  <GameBadge player={player} />
                  <span className={`w-12 shrink-0 text-right text-sm font-bold tabular-nums ${player.game === "to_play" || player.game === "bye" ? "text-muted-foreground/60" : "text-foreground"}`}>{pts(player.points)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

export default function TeamsPage() {
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const canSetUp = me?.role === "family" && !!me.isAdmin;
  const [data, setData] = useState<KioskFantasy | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch("/api/app/teams", { cache: "no-store" });
        if (!response.ok) throw new Error(String(response.status));
        const next = await response.json() as KioskFantasy;
        if (!cancelled) setData(next);
      } catch {
        if (!cancelled) setData(current => current ?? { configured: false, teams: [] });
      }
    };
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, POLL_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, []);

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-3 font-serif text-3xl font-bold text-foreground sm:text-4xl">
            <Trophy className="h-8 w-8 text-primary" /> Teams
          </h1>
          <p className="mt-2 text-lg text-muted-foreground">The kids' fantasy teams this week.</p>
        </div>
        {canSetUp && (
          <Link
            href={settingsLink("connections", "fantasy")}
            className="inline-flex min-h-10 items-center gap-2 self-start rounded-xl border border-border bg-card px-3 text-sm font-semibold text-muted-foreground shadow-sm transition-colors hover:border-primary/30 hover:text-primary sm:self-auto"
          >
            <SettingsIcon className="h-4 w-4" /> Team settings
          </Link>
        )}
      </div>

      {data === null ? (
        <PageSkeleton label="Loading teams…">
          <div className="grid gap-4 sm:grid-cols-2">{[0, 1].map(index => <CardBones key={index} lines={3} />)}</div>
        </PageSkeleton>
      ) : data.teams.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border bg-card px-6 py-12 text-center">
          <Trophy className="mx-auto mb-3 h-10 w-10 text-muted-foreground/50" />
          <p className="font-serif text-xl font-bold text-foreground">No teams picked yet</p>
          <p className="mt-1 text-sm text-muted-foreground">A household admin can pick each kid's team in Settings → Connections → ESPN fantasy.</p>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {data.teams.map(entry => <TeamCard key={entry.key} entry={entry} />)}
        </div>
      )}
    </div>
  );
}

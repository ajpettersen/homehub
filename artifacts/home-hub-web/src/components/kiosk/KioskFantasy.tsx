import { FitText } from "./KioskFitText";
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Trophy } from "lucide-react";

// The wall screen's Kids → Teams section: each kid's ESPN fantasy team, read-only. It
// talks only to /api/kiosk/fantasy; the server holds any ESPN login and never
// sends one here. Problems (private league, ESPN down) stay inside this tab.

type GameState = "to_play" | "playing" | "done" | "bye" | "unknown";
interface FantasyPlayer { name: string; slot: string; points: number; projected: number | null; game: GameState; kickoff: number | null; injury: string | null }
interface FantasyMatchup {
  week: number;
  /** "Week 15 · Playoffs", "Matchup 9", "Week 16 · Consolation" (made by the server). */
  label: string;
  /** Categories leagues: categories won-lost-tied ("6-3-1"), shown instead of points. */
  myCategories: string | null;
  playoff: boolean;
  consolation: boolean;
  bye: boolean;
  myPoints: number;
  myProjected: number | null;
  opponent: { name: string; abbrev: string; points: number; projected: number | null; record: string; categories: string | null } | null;
  result: "won" | "lost" | "tied" | null;
  starters: FantasyPlayer[];
  leftToPlay: number;
  playingNow: number;
}
export interface KioskFantasyEntry {
  key: string;
  /** ffl football (scored weekly); flb baseball (scored day by day). */
  sport: string;
  /** "points", "categories" (score is categories won) or "roto" (no matchups, just standings). */
  scoring: "points" | "categories" | "roto";
  /** The season the standings are from: last season's during baseball's off-season. */
  season: number | null;
  memberName: string;
  color: string;
  initials: string;
  leagueName: string;
  problem: string | null;
  stale: boolean;
  seasonOver: boolean;
  /** Knocked out of the playoffs (no game, not even consolation). */
  out: boolean;
  updatedAt: number | null;
  team: { name: string; abbrev: string; wins: number; losses: number; ties: number; standing: number; teamCount: number } | null;
  matchup: FantasyMatchup | null;
}
export interface KioskFantasy { configured: boolean; teams: KioskFantasyEntry[] }

const ACTIVE_POLL_MS = 60_000;
const IDLE_POLL_MS = 10 * 60_000;
const RETRY_MS = 15_000;

/** Whether the household has any teams (so Kids shows a Teams section), refreshed every minute while it is open. */
export function useKioskFantasy(active: boolean): KioskFantasy {
  const [data, setData] = useState<KioskFantasy>({ configured: false, teams: [] });
  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    const load = async () => {
      let ok = false;
      try {
        const response = await fetch("/api/kiosk/fantasy", { cache: "no-store" });
        if (response.ok) {
          const body = await response.json() as KioskFantasy;
          if (!cancelled && Array.isArray(body.teams)) { setData(body); ok = true; }
        }
      } catch {
        // Keep what we had.
      }
      // Until the first answer (the screen may still be pairing), try again soon.
      if (!cancelled) timer = window.setTimeout(() => void load(), ok ? (active ? ACTIVE_POLL_MS : IDLE_POLL_MS) : RETRY_MS);
    };
    void load();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [active]);
  return data;
}

const SPORT_NAMES: Record<string, string> = { ffl: "Football", flb: "Baseball", fba: "Basketball" };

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
  const today = new Date();
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return date.toDateString() === today.toDateString() ? time : `${date.toLocaleDateString([], { weekday: "short" })} ${time}`;
}

function GameBadge({ player, daily }: { player: FantasyPlayer; daily: boolean }) {
  if (player.game === "playing") {
    return <span className="flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-3 py-1 text-sm font-medium text-emerald-700 dark:text-emerald-400"><span className="h-2.5 w-2.5 animate-pulse rounded-full bg-emerald-500" />Playing</span>;
  }
  if (player.game === "to_play") return <span className="rounded-full bg-sky-500/12 px-3 py-1 text-sm font-medium text-sky-700 dark:text-sky-400">{kickoffLabel(player.kickoff)}</span>;
  if (player.game === "bye") return <span className="rounded-full bg-muted px-3 py-1 text-sm font-medium text-muted-foreground">{daily ? "No game" : "Bye"}</span>;
  if (player.game === "done") return <span className="px-3 py-1 text-sm font-medium text-muted-foreground">Done</span>;
  return null;
}

interface PagedRow { key: string; height: number; node: React.ReactNode; heading?: boolean }
export interface KioskKit {
  GLASS: string;
  PagedList: (props: { rows: PagedRow[]; resetKey?: string }) => React.ReactNode;
}

/** Starter rows: roomy on a tall screen, tighter where height is scarce (landscape, short windows) so a full lineup fits on one page. */
const PLAYER_ROW = 60;
const PLAYER_ROW_TIGHT = 50;
/** How far rows may shrink so a long lineup (baseball has 14 starters) still fits on one page. */
const PLAYER_ROW_MIN = 44;
/** The starters card's padding plus its heading, for capping it to the rows it holds. */
const STARTERS_CHROME = 60;
/** PagedList's Back/Next bar (PAGER_HEIGHT in Kiosk.tsx). */
const PAGER = 72;

/**
 * Row height for `count` starters in `space` px: the preferred height when it
 * fits, squeezed (down to PLAYER_ROW_MIN) to keep the lineup on one page, and
 * when it must page anyway, stretched so the pages come out even instead of a
 * full first page and a couple of rows alone in a big card.
 */
function starterRowHeight(count: number, space: number, preferred: number): number {
  if (count === 0 || space <= 0) return preferred;
  const single = space - STARTERS_CHROME;
  if (count * preferred <= single) return preferred;
  if (count * PLAYER_ROW_MIN <= single) return Math.floor(single / count);
  const paged = single - PAGER;
  const perPage = Math.max(1, Math.floor(paged / preferred));
  const pages = Math.ceil(count / perPage);
  return Math.max(preferred, Math.min(PLAYER_ROW, Math.floor(paged / Math.ceil(count / pages))));
}

/** A callback ref plus the element's height, kept current (the element may appear after the first render). */
function useHeight<T extends HTMLElement>(): [(element: T | null) => void, number] {
  const [element, setElement] = useState<T | null>(null);
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (!element) return;
    const observer = new ResizeObserver(() => setHeight(Math.floor(element.getBoundingClientRect().height)));
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, height];
}

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [query]);
  return matches;
}

/** `showPoints` is false in categories leagues, where a player's fantasy points mean nothing. */
function PlayerRow({ player, daily, showPoints }: { player: FantasyPlayer; daily: boolean; showPoints: boolean }) {
  return (
    <div className="flex w-full items-center gap-3 border-b border-border/40 px-1">
      <span className="w-14 shrink-0 rounded-lg bg-muted/70 py-1 text-center text-sm font-medium text-muted-foreground">{player.slot}</span>
      <FitText className="min-w-0 flex-1 text-xl" min={0.75} oneLine>
        {player.name}
        {player.injury && <span className="ml-2 rounded bg-red-500/15 px-1.5 text-sm font-medium text-red-700 dark:text-red-400">{player.injury}</span>}
      </FitText>
      <GameBadge player={player} daily={daily} />
      {showPoints && (
        <span className={`w-16 shrink-0 text-right text-xl font-medium tabular-nums ${player.game === "to_play" || player.game === "bye" ? "text-muted-foreground/60" : ""}`}>
          {pts(player.points)}
        </span>
      )}
    </div>
  );
}

function Scoreboard({ entry, glass }: { entry: KioskFantasyEntry; glass: string }) {
  const team = entry.team!;
  const matchup = entry.matchup;
  const leading = matchup?.opponent ? matchup.myPoints - matchup.opponent.points : 0;
  // Baseball scores day by day: "still to play" means today's games.
  const today = entry.sport !== "ffl" ? " today" : "";
  const status = !matchup ? null
    : matchup.result === "won" ? "You won this week! 🎉"
      : matchup.result === "lost" ? "Final: lost this week"
        : matchup.result === "tied" ? "Final: a tie"
          : matchup.bye ? "Bye week: no opponent"
            : matchup.leftToPlay === 0 ? (today ? "Today's games are done" : "All players are done")
              : `${matchup.leftToPlay} still to play${today}${matchup.playingNow ? ` · ${matchup.playingNow} playing now` : ""}`;
  return (
    <section className={`shrink-0 rounded-[1.75rem] px-6 py-4 ${glass}`} aria-label={`${entry.memberName}'s matchup`}>
      <p className="flex min-w-0 items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
        <Trophy className="h-4 w-4 shrink-0" />
        {/* The whole line gets smaller (then wraps) rather than cutting the league's name. */}
        <FitText className="min-w-0 flex-1" min={0.85}>
          {entry.leagueName}
          {matchup && <> · {matchup.label}</>}
          {!matchup && entry.seasonOver && entry.season && <> · {entry.season} season</>}
        </FitText>
      </p>
      <div className="mt-2 flex items-center gap-4">
        <div className="min-w-0 flex-1">
          <FitText className="text-xl font-semibold" min={0.7}>{team.name}</FitText>
          {/* Rotisserie has no won-lost record, and the status line below already gives its standing. */}
          {entry.scoring !== "roto" && <p className="break-words text-base text-muted-foreground">{record(team)} · {ordinal(team.standing)} of {team.teamCount}</p>}
          {matchup && (
            <p className={`text-5xl font-medium tabular-nums leading-tight ${matchup.opponent && leading > 0 ? "text-emerald-600 dark:text-emerald-400" : ""}`}>
              {matchup.myCategories ?? pts(matchup.myPoints)}
            </p>
          )}
          {matchup?.myProjected != null && <p className="text-base text-muted-foreground">Projected {pts(matchup.myProjected)}</p>}
        </div>
        {matchup?.opponent && (
          <>
            <span className="shrink-0 text-xl font-medium text-muted-foreground">vs</span>
            <div className="min-w-0 flex-1 text-right">
              <FitText className="text-xl font-semibold" min={0.7}>{matchup.opponent.name}</FitText>
              <p className="text-base text-muted-foreground">{matchup.opponent.record}</p>
              <p className={`text-5xl font-medium tabular-nums leading-tight ${leading < 0 ? "text-emerald-600 dark:text-emerald-400" : ""}`}>{matchup.opponent.categories ?? pts(matchup.opponent.points)}</p>
              {matchup.opponent.projected != null && <p className="text-base text-muted-foreground">Projected {pts(matchup.opponent.projected)}</p>}
            </div>
          </>
        )}
      </div>
      <p className="mt-2 break-words text-lg font-medium">
        {status ?? (entry.seasonOver
          ? (entry.sport === "flb" ? `Baseball starts in spring · finished ${ordinal(team.standing)} of ${team.teamCount} last season`
            : `Season over: finished ${ordinal(team.standing)} of ${team.teamCount}`)
          : entry.out ? `Out of the playoffs: finished the season ${ordinal(team.standing)} of ${team.teamCount}`
            : entry.scoring === "roto" ? `Rotisserie league: ${ordinal(team.standing)} of ${team.teamCount}`
              : "No game this week")}
      </p>
    </section>
  );
}

function Notice({ entry, glass }: { entry: KioskFantasyEntry; glass: string }) {
  return (
    <section className={`flex shrink-0 items-start gap-3 rounded-[1.75rem] px-6 py-5 ${glass}`}>
      <AlertTriangle className="mt-1 h-6 w-6 shrink-0 text-amber-600" />
      <div className="min-w-0">
        <FitText className="text-xl font-semibold" min={0.75}>{entry.memberName}'s team</FitText>
        <p className="break-words text-lg text-muted-foreground">{entry.problem ?? "No scores yet."}</p>
      </div>
    </section>
  );
}

/** One kid at a time, big; a row of name buttons picks whose team when there are several. */
export function FantasyTab({ fantasy, kit }: { fantasy: KioskFantasy; kit: KioskKit }) {
  const { GLASS, PagedList } = kit;
  const [selected, setSelected] = useState<string | null>(null);
  const entries = fantasy.teams;
  const entry = entries.find(candidate => candidate.key === selected) ?? entries[0];
  const sameNameTwice = (name: string) => entries.filter(other => other.memberName === name).length > 1;
  // Under a repeated name, the sport tells the buttons apart in a word (league
  // names tend to share a long prefix and truncate to the same text); two
  // leagues of the same sport fall back to the league name.
  const subtitle = (candidate: KioskFantasyEntry) => {
    const sport = SPORT_NAMES[candidate.sport];
    const sameSport = entries.filter(other => other.memberName === candidate.memberName && other.sport === candidate.sport).length > 1;
    return sport && !sameSport ? sport : candidate.leagueName;
  };

  const tight = useMedia("(orientation: landscape), (max-height: 1000px)");
  // The starters card's grid cell, measured so a long lineup can tighten its rows to fit.
  const [startersRef, startersSpace] = useHeight<HTMLDivElement>();
  const starterCount = entry?.matchup?.starters.length ?? 0;
  const rowHeight = starterRowHeight(starterCount, startersSpace, tight ? PLAYER_ROW_TIGHT : PLAYER_ROW);
  const rows = useMemo<PagedRow[]>(() => (entry?.matchup?.starters ?? []).map((player, index) => ({
    key: `${index}-${player.name}`,
    height: rowHeight,
    node: <PlayerRow player={player} daily={entry.sport !== "ffl"} showPoints={entry.scoring !== "categories"} />,
  })), [entry, rowHeight]);

  if (!entry) {
    return <section className={`rounded-[1.75rem] px-6 py-5 text-lg text-muted-foreground ${GLASS}`}>No teams yet. A parent can add them in HomeHub Settings → Connections → ESPN fantasy.</section>;
  }

  // Portrait: picker, scoreboard, then starters below. Landscape: picker and
  // scoreboard on the left, starters down the whole right side.
  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] gap-3 landscape:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] landscape:grid-rows-1">
      <div className="flex min-h-0 flex-col gap-3">
        {entries.length > 1 && (
          <div className={`flex shrink-0 flex-wrap gap-2 rounded-[1.75rem] p-2 ${GLASS}`} role="tablist" aria-label="Whose team">
            {entries.map(candidate => {
              const chosen = candidate.key === entry.key;
              const twice = sameNameTwice(candidate.memberName);
              return (
                <button
                  key={candidate.key}
                  type="button"
                  role="tab"
                  aria-selected={chosen}
                  onClick={() => setSelected(candidate.key)}
                  className={`flex min-h-12 min-w-0 flex-[1_1_8rem] items-center justify-center gap-2 rounded-[1.25rem] px-2 py-1 ${chosen ? "bg-primary text-primary-foreground" : "active:bg-muted"}`}
                >
                  {/* A live game shows as a pulsing dot on the colour swatch's corner, so it never takes room from (or sits on) the name. */}
                  <span className="relative h-3.5 w-3.5 shrink-0 rounded-full ring-2 ring-white/70" style={{ backgroundColor: candidate.color }}>
                    {candidate.matchup && candidate.matchup.playingNow > 0 && <span className="absolute -left-1.5 -top-1.5 h-2.5 w-2.5 animate-pulse rounded-full bg-emerald-500 ring-2 ring-white dark:ring-black/60" aria-label="playing now" />}
                  </span>
                  <span className="min-w-0 text-left">
                    <FitText min={0.75} className={`font-semibold leading-tight ${entries.length > 4 ? "text-base" : entries.length === 4 ? "text-lg landscape:max-[1400px]:text-base" : "text-lg"}`}>{candidate.memberName}</FitText>
                    {twice && <FitText min={0.8} className={`text-sm leading-tight ${chosen ? "text-primary-foreground/85" : "text-muted-foreground"}`}>{subtitle(candidate)}</FitText>}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        {entry.team ? <Scoreboard entry={entry} glass={GLASS} /> : <Notice entry={entry} glass={GLASS} />}
        {entry.team && entry.problem && (
          <p className={`shrink-0 break-words rounded-2xl px-4 py-2 text-base font-medium text-amber-800 dark:text-amber-300 ${GLASS}`}>{entry.problem}</p>
        )}
      </div>
      {/* Always rendered (empty without starters) so its height is known before the rows are laid out. */}
      <div ref={startersRef} className="flex min-h-0 flex-col">
        {rows.length > 0 && (
          <section
            className={`flex min-h-0 flex-1 flex-col rounded-[1.75rem] px-5 pb-3 pt-4 ${GLASS}`}
            style={{ maxHeight: STARTERS_CHROME + rows.length * rowHeight }}
            aria-label="Starters"
          >
            <h2 className="mb-1 shrink-0 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground"><FitText min={0.85}>{entry.memberName}'s starters</FitText></h2>
            <PagedList rows={rows} resetKey={entry.key} />
          </section>
        )}
      </div>
    </div>
  );
}

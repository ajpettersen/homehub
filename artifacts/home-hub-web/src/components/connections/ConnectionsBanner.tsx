import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { AlertTriangle, X } from "lucide-react";
import { getGetMeQueryKey, useGetMe } from "@workspace/api-client-react";
import { CONNECTIONS_QUERY_KEY } from "@/lib/connectionHealth";

/** One connection that needs a parent (GET /api/connections/health, routes/connections.ts). */
export interface ConnectionProblem {
  id: string;
  label: string;
  problem: "reconnect" | "update" | "offline" | "failing";
  message: string;
  settingsSection: string;
  href: string;
}

export { CONNECTIONS_QUERY_KEY };

/**
 * Which linked services need a parent. Only parents and admins ask; the
 * server answers anyone else with an empty list anyway.
 */
export function useConnectionProblems(): ConnectionProblem[] {
  return useConnectionHealth().problems;
}

/** Same, plus whether the list has actually arrived (an empty list while loading means nothing). */
export function useConnectionHealth(): { problems: ConnectionProblem[]; loaded: boolean } {
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const canFix = me?.role === "family" && (me.isAdmin || !!me.linkedFamilyMemberId);
  const { data } = useQuery({
    queryKey: CONNECTIONS_QUERY_KEY,
    enabled: canFix,
    queryFn: async () => {
      const response = await fetch("/api/connections/health", { credentials: "include", cache: "no-store" });
      if (!response.ok) throw new Error(`Connections failed: ${response.status}`);
      return (await response.json() as { problems: ConnectionProblem[] }).problems;
    },
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: true,
    staleTime: 60_000,
  });
  return { problems: canFix ? data ?? [] : [], loaded: canFix && data !== undefined };
}

const DISMISS_KEY = "homehub.connectionsBannerLater";
const fingerprint = (problems: ConnectionProblem[]) => problems.map(problem => `${problem.id}:${problem.problem}`).sort().join(",");

/** Short label for the button and the Settings tiles. */
export function fixLabel(problem: ConnectionProblem["problem"]): string {
  switch (problem) {
    case "reconnect": return "Sign in again";
    case "update": return "Sign in again";
    case "offline": return "Check it";
    case "failing": return "Fix it";
  }
}

/**
 * A banner on every signed-in page when something needs a parent: "Spotify
 * needs you to sign in again" with a button straight to its Settings card.
 * "Later" hides it for this browser session until something else breaks.
 */
export function ConnectionsBanner({ problems, loaded }: { problems: ConnectionProblem[]; loaded: boolean }) {
  const [hiddenFor, setHiddenFor] = useState<string | null>(() => {
    try { return sessionStorage.getItem(DISMISS_KEY); } catch { return null; }
  });
  const current = fingerprint(problems);
  useEffect(() => {
    // Everything fixed (a real answer, not "still loading"): forget "Later" so the next break shows again.
    if (loaded && problems.length === 0 && hiddenFor) {
      try { sessionStorage.removeItem(DISMISS_KEY); } catch { /* private mode */ }
      setHiddenFor(null);
    }
  }, [loaded, problems.length, hiddenFor]);
  if (problems.length === 0 || hiddenFor === current) return null;
  const [first, ...rest] = problems;

  return (
    <div role="status" className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950 shadow-sm dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100">
      <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600 dark:text-amber-300" aria-hidden />
      {/* On a phone the buttons drop to their own line instead of squeezing the words. */}
      <p className="min-w-[14rem] flex-1 text-sm font-semibold leading-snug">
        {first.message}
        {rest.length > 0 && (
          <span className="font-normal"> · and {rest.length === 1 ? rest[0].label : `${rest.length} more`}</span>
        )}
      </p>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <Link
          href={first.href}
          className="inline-flex min-h-10 items-center rounded-xl bg-amber-600 px-3 text-sm font-bold text-white hover:bg-amber-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-700 focus-visible:ring-offset-2"
        >
          {fixLabel(first.problem)}
        </Link>
        {rest.length > 0 && (
          <Link href="/settings" className="inline-flex min-h-10 items-center rounded-xl px-2 text-sm font-semibold underline-offset-2 hover:underline">
            See all
          </Link>
        )}
        <button
          type="button"
          onClick={() => {
            try { sessionStorage.setItem(DISMISS_KEY, current); } catch { /* private mode */ }
            setHiddenFor(current);
          }}
          aria-label="Hide until later"
          title="Later"
          className="flex h-10 w-10 items-center justify-center rounded-xl text-amber-800 hover:bg-amber-100 dark:text-amber-200 dark:hover:bg-amber-900/50"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

/** The little red count on Settings in the menus. */
export function ProblemCount({ count, className = "" }: { count: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <span
      className={`inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1.5 text-[11px] font-bold leading-none text-destructive-foreground ${className}`}
      aria-label={`${count} ${count === 1 ? "connection needs" : "connections need"} attention`}
    >
      {count}
    </span>
  );
}

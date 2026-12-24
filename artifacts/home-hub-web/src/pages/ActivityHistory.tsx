import { useState } from "react";
import { Link } from "wouter";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Archive, ChevronRight } from "lucide-react";
import {
  ACTIVITY_QUERY_KEY, ActivityRow, StillHappening, markItem, type ActivityItem, type NeedsLookRow,
} from "@/components/activity/HomeActivity";
import { HOME_SNOOZES_KEY, readHomeRow, useNeedsLookRows } from "@/components/home/useNeedsLookRows";
import { getResolvedTimeZone } from "@/lib/dateOnly";
import { closePushes } from "@/lib/pushClose";
import { ongoingLabel } from "@/lib/homeReadRules";

/** The first page also carries `stillHappening`: everything still going on, however old, listed only there. */
interface HistoryPage { items: ActivityItem[]; next: string | null; stillHappening?: ActivityItem[] }

async function loadPage(before: string | null): Promise<HistoryPage> {
  const params = new URLSearchParams({ timezone: getResolvedTimeZone() });
  if (before) params.set("before", before);
  const response = await fetch(`/api/activity/history?${params}`, { credentials: "include" });
  if (!response.ok) throw new Error(`Activity history failed: ${response.status}`);
  return response.json() as Promise<HistoryPage>;
}

interface Snoozes { snoozed: { key: string; until: string }[]; canSnooze: boolean }

async function loadSnoozes(): Promise<Snoozes> {
  const response = await fetch("/api/home/snoozes", { credentials: "include", cache: "no-store" });
  if (!response.ok) throw new Error(`Snoozes failed: ${response.status}`);
  return response.json() as Promise<Snoozes>;
}

/**
 * The Archive (owner, 2026-12-24: "I just want them to go to an archived
 * section once read"): everything from the last 30 days, read or not,
 * newest first (GET /api/activity/history). Home keeps only what this
 * person hasn't read; once read it's here. What's still happening (a
 * thermostat past its limit, a kid's ask, overdue maintenance) says so and
 * keeps its link, and comes back on Home on its interval
 * (api-server lib/comeBackRules.ts). Looking here marks nothing read;
 * opening one does, and closes its push on this phone.
 */
export default function ActivityHistory() {
  const { data, isLoading, isError, refetch, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: [...ACTIVITY_QUERY_KEY, "history"],
    queryFn: ({ pageParam }) => loadPage(pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: last => last.next,
  });
  const ongoing = data?.pages[0]?.stillHappening ?? [];
  const ongoingIds = new Set(ongoing.map(item => item.id));
  // A row that ended or began while paging is still listed once.
  const items = (data?.pages.flatMap(page => page.items) ?? []).filter(item => !ongoingIds.has(item.id));
  // Home's own rows (overdue maintenance, a home due for its check) aren't activity items: while they're true they're listed first.
  const homeRows = useNeedsLookRows();
  const snoozes = useQuery({ queryKey: HOME_SNOOZES_KEY, queryFn: loadSnoozes, retry: false });
  const [openedHere, setOpenedHere] = useState<ReadonlySet<string>>(new Set());

  const openItem = (item: ActivityItem) => {
    closePushes([item.pushTag]);
    if (item.unread) {
      setOpenedHere(before => new Set([...before, item.id]));
      void markItem(item.id, true).catch(() => undefined);
    }
  };
  const openRow = (row: NeedsLookRow) => {
    closePushes([row.pushTag]);
    if (snoozes.data?.canSnooze) void readHomeRow(row.id).catch(() => undefined);
  };

  const hasOngoing = homeRows.length > 0 || ongoing.length > 0;
  /** Nothing but what's still happening: no empty card under it. */
  const onlyOngoing = hasOngoing && !isLoading && !isError && items.length === 0 && !hasNextPage;

  return (
    // Left, like Home and the "Back to Home" button above it.
    <div className="max-w-3xl space-y-5">
      <div>
        <h1 className="flex items-center gap-3 font-serif text-3xl font-bold text-foreground sm:text-4xl">
          <Archive className="h-8 w-8 text-primary" /> Archive
        </h1>
        <p className="mt-1 text-sm text-muted-foreground sm:mt-2 sm:text-base">Everything from the last 30 days, newest first. What’s still happening comes back on Home.</p>
      </div>

      {/* Its own card, so it's clear where what still needs doing ends. */}
      {hasOngoing && (
        <section aria-labelledby="archive-ongoing" className="overflow-hidden rounded-2xl border border-border bg-card">
          <h2 id="archive-ongoing" className="px-4 pb-0.5 pt-2.5 text-xs font-semibold text-muted-foreground">Still happening</h2>
          <ul className="divide-y divide-border">
            {homeRows.map(row => <HomeRowLine key={row.id} row={row} onOpen={() => openRow(row)} />)}
            {ongoing.map(item => (
              <ActivityRow key={item.id} item={openedHere.has(item.id) ? { ...item, unread: false } : item} onOpen={() => openItem(item)} />
            ))}
          </ul>
        </section>
      )}

      {!onlyOngoing && <div className="overflow-hidden rounded-2xl border border-border bg-card">
        {isLoading ? (
          <div className="space-y-3 p-4" aria-hidden>
            {[0, 1, 2, 3].map(i => <div key={i} className="hh-bone h-10 rounded-lg" />)}
          </div>
        ) : isError && items.length === 0 ? (
          <div className="flex items-center justify-between gap-3 p-4 text-sm text-muted-foreground" role="alert">
            Couldn’t load the archive.
            <button type="button" onClick={() => void refetch()} className="min-h-10 rounded-lg border border-border px-3 font-semibold text-foreground hover:bg-muted">
              Try again
            </button>
          </div>
        ) : items.length === 0 && !hasNextPage ? (
          <p className="p-4 text-sm text-muted-foreground">Nothing here yet. Things you’ve read on Home land here.</p>
        ) : (
          <ul className="divide-y divide-border">
            {items.map(item => (
              <ActivityRow key={item.id} item={openedHere.has(item.id) ? { ...item, unread: false } : item} onOpen={() => openItem(item)} />
            ))}
          </ul>
        )}
        {hasNextPage && (
          <button
            type="button"
            onClick={() => void fetchNextPage()}
            disabled={isFetchingNextPage}
            className="flex min-h-11 w-full items-center justify-center border-t border-border text-sm font-semibold text-primary hover:bg-primary/5 disabled:opacity-50"
          >
            {isFetchingNextPage ? "Loading…" : "Show older"}
          </button>
        )}
      </div>}
    </div>
  );
}

/** One of Home's own rows, while it's still true: its icon, its words, "Still waiting" and its link. */
function HomeRowLine({ row, onOpen }: { row: NeedsLookRow; onOpen: () => void }) {
  return (
    <li>
      <Link href={row.link} onClick={onOpen} className="block min-w-0 hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
        <div className="flex min-h-14 items-center gap-3 py-2.5 pl-4 pr-4">
          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${row.quiet ? "bg-primary/10 text-primary" : "bg-destructive/10 text-destructive"}`} aria-hidden>
            <row.icon className="h-4 w-4" />
          </span>
          <p className="min-w-0 flex-1 text-sm leading-snug text-foreground">
            <span className="break-words">{row.text}</span>
            <StillHappening label={ongoingLabel(row.id)} />
          </p>
          <span className="w-2.5 shrink-0" aria-hidden />
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        </div>
      </Link>
    </li>
  );
}

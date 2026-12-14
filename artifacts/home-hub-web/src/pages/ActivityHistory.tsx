import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { ArrowLeft, Bell } from "lucide-react";
import { ACTIVITY_QUERY_KEY, ActivityRow, type ActivityItem } from "@/components/activity/HomeActivity";

interface HistoryPage { items: ActivityItem[]; next: string | null }

async function loadPage(before: string | null): Promise<HistoryPage> {
  const query = before ? `?before=${encodeURIComponent(before)}` : "";
  const response = await fetch(`/api/activity/history${query}`, { credentials: "include" });
  if (!response.ok) throw new Error(`Activity history failed: ${response.status}`);
  return response.json() as Promise<HistoryPage>;
}

/**
 * Everything from the last 30 days, read or not, newest first (GET
 * /api/activity/history). Home keeps only what's new; this is where the
 * rest goes. Looking here marks nothing read.
 */
export default function ActivityHistory() {
  const { data, isLoading, isError, refetch, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: [...ACTIVITY_QUERY_KEY, "history"],
    queryFn: ({ pageParam }) => loadPage(pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: last => last.next,
  });
  const items = data?.pages.flatMap(page => page.items) ?? [];

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div>
        <Link href="/" className="inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-primary hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden /> Home
        </Link>
        <h1 className="mt-1 flex items-center gap-3 font-serif text-3xl font-bold text-foreground sm:text-4xl">
          <Bell className="h-8 w-8 text-primary" /> All activity
        </h1>
        <p className="mt-2 text-lg text-muted-foreground">What the family did in the last 30 days, newest first.</p>
      </div>

      <div className="overflow-hidden rounded-2xl border border-border bg-card">
        {isLoading ? (
          <div className="space-y-3 p-4" aria-hidden>
            {[0, 1, 2, 3].map(i => <div key={i} className="hh-bone h-10 rounded-lg" />)}
          </div>
        ) : isError && items.length === 0 ? (
          <div className="flex items-center justify-between gap-3 p-4 text-sm text-muted-foreground" role="alert">
            Couldn’t load activity.
            <button type="button" onClick={() => void refetch()} className="min-h-10 rounded-lg border border-border px-3 font-semibold text-foreground hover:bg-muted">
              Try again
            </button>
          </div>
        ) : items.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">Nothing in the last 30 days.</p>
        ) : (
          <ul className="divide-y divide-border">
            {items.map(item => <ActivityRow key={item.id} item={item} />)}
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
      </div>
    </div>
  );
}

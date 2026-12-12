import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { formatDistanceToNowStrict } from "date-fns";
import { Bell, CheckCheck, ChevronRight } from "lucide-react";
import { personColor } from "@/lib/personColors";

/** One line of Home → Activity (GET /api/activity, routes/activity.ts). */
export interface ActivityItem {
  id: string;
  kind: string;
  actorName: string;
  actorColor: string | null;
  mine: boolean;
  text: string;
  link: string | null;
  at: string;
  unread: boolean;
}

interface ActivityFeed { items: ActivityItem[]; unreadCount: number }

export const ACTIVITY_QUERY_KEY = ["household-activity"] as const;
const SHOWN_AT_FIRST = 5;

async function loadActivity(): Promise<ActivityFeed> {
  const response = await fetch("/api/activity", { credentials: "include" });
  if (!response.ok) throw new Error(`Activity failed: ${response.status}`);
  return response.json() as Promise<ActivityFeed>;
}

/** "just now", "5m", "3h", "2d": short enough for a phone row. */
export function timeAgo(iso: string, now = Date.now()): string {
  const at = new Date(iso).getTime();
  if (!Number.isFinite(at)) return "";
  if (now - at < 60_000) return "just now";
  return formatDistanceToNowStrict(at, { addSuffix: false })
    .replace(/ seconds?/, "s").replace(/ minutes?/, "m").replace(/ hours?/, "h")
    .replace(/ days?/, "d").replace(/ months?/, "mo").replace(/ years?/, "y");
}

/**
 * Home → Activity: what the family has been doing (chores checked off,
 * groceries added, meals planned…), newest first, with a dot on what this
 * account hasn't seen yet. Parents also see money, points and kids' requests.
 */
export function HomeActivity({ className = "" }: { className?: string }) {
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ACTIVITY_QUERY_KEY,
    queryFn: loadActivity,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
  const markRead = useMutation({
    mutationFn: async () => {
      const response = await fetch("/api/activity/read", { method: "POST", credentials: "include" });
      if (!response.ok) throw new Error(`Mark read failed: ${response.status}`);
    },
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: ACTIVITY_QUERY_KEY });
      const before = queryClient.getQueryData<ActivityFeed>(ACTIVITY_QUERY_KEY);
      if (before) {
        queryClient.setQueryData<ActivityFeed>(ACTIVITY_QUERY_KEY, {
          items: before.items.map(item => ({ ...item, unread: false })),
          unreadCount: 0,
        });
      }
      return { before };
    },
    onError: (_err, _vars, context) => {
      if (context?.before) queryClient.setQueryData(ACTIVITY_QUERY_KEY, context.before);
    },
  });

  const items = data?.items ?? [];
  const unread = data?.unreadCount ?? 0;
  const shown = expanded ? items : items.slice(0, SHOWN_AT_FIRST);

  return (
    <section className={`space-y-3 ${className}`} aria-labelledby="home-activity-heading">
      <div className="flex items-center gap-2">
        <h2 id="home-activity-heading" className="flex items-center gap-2">
          <Bell className="h-5 w-5 text-primary" />
          <span className="font-serif text-2xl font-bold text-foreground">Activity</span>
          {unread > 0 && (
            <span className="rounded-full bg-primary px-2 py-0.5 text-xs font-bold text-primary-foreground" aria-label={`${unread} new`}>
              {unread} new
            </span>
          )}
        </h2>
        {unread > 0 && (
          <button
            type="button"
            onClick={() => markRead.mutate()}
            disabled={markRead.isPending}
            className="ml-auto inline-flex min-h-10 items-center gap-1 rounded-xl px-2 text-sm font-semibold text-primary hover:bg-primary/10 disabled:opacity-50"
          >
            <CheckCheck className="h-4 w-4" /> Mark all read
          </button>
        )}
      </div>

      <div className="overflow-hidden rounded-2xl border border-border bg-card">
        {isLoading ? (
          <div className="space-y-3 p-4" aria-hidden>
            {[0, 1, 2].map(i => <div key={i} className="h-10 animate-pulse rounded-lg bg-muted" />)}
          </div>
        ) : isError ? (
          <div className="flex items-center justify-between gap-3 p-4 text-sm text-muted-foreground" role="alert">
            Couldn’t load activity.
            <button type="button" onClick={() => void refetch()} className="min-h-10 rounded-lg border border-border px-3 font-semibold text-foreground hover:bg-muted">
              Try again
            </button>
          </div>
        ) : items.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">
            Nothing yet. When someone checks off a chore, adds groceries or plans a meal, it shows up here.
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {shown.map(item => <ActivityRow key={item.id} item={item} />)}
          </ul>
        )}
        {items.length > SHOWN_AT_FIRST && (
          <button
            type="button"
            onClick={() => setExpanded(open => !open)}
            className="flex min-h-11 w-full items-center justify-center border-t border-border text-sm font-semibold text-primary hover:bg-primary/5"
            aria-expanded={expanded}
          >
            {expanded ? "Show less" : `Show ${items.length - SHOWN_AT_FIRST} more`}
          </button>
        )}
      </div>
    </section>
  );
}

function ActivityRow({ item }: { item: ActivityItem }) {
  const body = (
    <div className="flex min-h-14 items-center gap-3 px-4 py-2.5">
      <span
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold text-white shadow-[0_0_0_1px_rgba(0,0,0,0.15)]"
        style={{ backgroundColor: personColor(item.actorColor) }}
        aria-hidden
      >
        {item.actorName.trim().charAt(0).toUpperCase() || "?"}
      </span>
      <p className="min-w-0 flex-1 text-sm leading-snug text-foreground">
        <span className="font-bold">{item.mine ? "You" : item.actorName}</span>{" "}
        <span className="break-words">{item.text}</span>
      </p>
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
        <time dateTime={item.at} title={new Date(item.at).toLocaleString()}>{timeAgo(item.at)}</time>
      </span>
      {item.unread
        ? <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-primary" aria-label="New" />
        : <span className="w-2.5 shrink-0" aria-hidden />}
      {item.link && <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />}
    </div>
  );
  if (!item.link) return <li>{body}</li>;
  return (
    <li>
      <Link href={item.link} className="block hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
        {body}
      </Link>
    </li>
  );
}

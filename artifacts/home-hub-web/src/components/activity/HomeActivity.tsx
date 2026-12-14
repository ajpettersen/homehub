import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { formatDistanceToNowStrict } from "date-fns";
import { Bell, Check, CheckCheck, ChevronRight, CircleCheck } from "lucide-react";
import { personStyle } from "@/lib/personColors";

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
  /** Still waiting on someone (a kid's ask, a hot tablet…): stays on Home until it's dealt with. */
  needsAction: boolean;
}

interface ActivityFeed {
  items: ActivityItem[];
  unreadCount: number;
  /** Where "new" started for this visit; sent back as keepFrom so nothing vanishes while it's on screen. */
  readAt: string;
  /** Anything in the history that isn't on Home. */
  hasEarlier: boolean;
  /** One item can be marked read on its own (migration 0113 applied). */
  canMarkItems?: boolean;
}

export const ACTIVITY_QUERY_KEY = ["household-activity"] as const;
const SHOWN_AT_FIRST = 5;
/** How long the card has to be on screen before what it shows counts as seen. */
const SEEN_AFTER_MS = 1500;

async function loadActivity(keepFrom: string | null): Promise<ActivityFeed> {
  const query = keepFrom ? `?keepFrom=${encodeURIComponent(keepFrom)}` : "";
  const response = await fetch(`/api/activity${query}`, { credentials: "include" });
  if (!response.ok) throw new Error(`Activity failed: ${response.status}`);
  return response.json() as Promise<ActivityFeed>;
}

async function markReadUpTo(upTo: string | null): Promise<void> {
  const response = await fetch("/api/activity/read", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(upTo ? { upTo } : {}),
  });
  if (!response.ok) throw new Error(`Mark read failed: ${response.status}`);
}

async function markItem(id: string, read: boolean): Promise<void> {
  const response = await fetch(`/api/activity/${encodeURIComponent(id)}/read`, { method: read ? "POST" : "DELETE", credentials: "include" });
  if (!response.ok) throw new Error(`Mark item failed: ${response.status}`);
}

/** How long "Undo" stays after one item is marked read. */
const UNDO_MS = 6000;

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
 * Home → Activity: only what this account hasn't seen yet (chores checked
 * off, groceries added, meals planned…), plus anything still waiting on a
 * parent. Once the card has been on screen, what it shows counts as read
 * and is archived on the next visit (or at once with "Mark all read");
 * everything stays in the full history at /activity.
 */
export function HomeActivity({ className = "" }: { className?: string }) {
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  // A fresh key per visit, so the last visit's list never flashes up before it's archived.
  const [visit] = useState(() => Date.now());
  const keepFrom = useRef<string | null>(null);
  const queryKey = [...ACTIVITY_QUERY_KEY, visit] as const;
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey,
    queryFn: async () => {
      const feed = await loadActivity(keepFrom.current);
      keepFrom.current ??= feed.readAt;
      return feed;
    },
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });

  const markAllRead = useMutation({
    mutationFn: () => markReadUpTo(null),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey });
      const before = queryClient.getQueryData<ActivityFeed>(queryKey);
      if (before) {
        const left = before.items.filter(item => item.needsAction).map(item => ({ ...item, unread: false }));
        queryClient.setQueryData<ActivityFeed>(queryKey, {
          ...before,
          items: left,
          unreadCount: 0,
          hasEarlier: before.hasEarlier || left.length < before.items.length,
        });
      }
      return { before };
    },
    // Archive now, not on the next visit: the next load starts from the new read time.
    onSuccess: () => {
      keepFrom.current = null;
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: (_err, _vars, context) => {
      if (context?.before) queryClient.setQueryData(queryKey, context.before);
    },
  });

  // One item marked read: off Home at once, with a short Undo. Per account
  // (the server keeps it in household_activity_item_reads).
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [undo, setUndo] = useState<{ id: string; failed?: boolean } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(undoTimer.current), []);
  const showUndo = (next: { id: string; failed?: boolean } | null) => {
    clearTimeout(undoTimer.current);
    setUndo(next);
    if (next) undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS);
  };
  const setHiddenId = (id: string, on: boolean) => setHidden(before => {
    const next = new Set(before);
    if (on) next.add(id); else next.delete(id);
    return next;
  });
  const markOne = (item: ActivityItem) => {
    setHiddenId(item.id, true);
    showUndo({ id: item.id });
    markItem(item.id, true).catch(() => {
      setHiddenId(item.id, false);
      showUndo({ id: item.id, failed: true });
    });
  };
  const undoOne = (id: string) => {
    showUndo(null);
    setHiddenId(id, false);
    void markItem(id, false).catch(() => setHiddenId(id, true)).finally(() => void queryClient.invalidateQueries({ queryKey }));
  };

  const items = (data?.items ?? []).filter(item => !hidden.has(item.id));
  const unread = items.filter(item => item.unread).length;
  const canMark = data?.canMarkItems === true;
  const shown = expanded ? items : items.slice(0, SHOWN_AT_FIRST);

  // Seen: once the card has been on screen a moment, what it shows is read
  // (up to the newest item shown, so anything arriving later is still new).
  // Read is one read-up-to time, so it waits while any new item is still
  // folded behind "Show more": that would archive rows nobody saw.
  const cardRef = useRef<HTMLElement>(null);
  const seenUpTo = useRef<string | null>(null);
  const allNewShown = items.every(item => !item.unread || shown.includes(item));
  const newestUnread = allNewShown
    ? items.filter(item => item.unread).reduce<string | null>((newest, item) => (!newest || item.at > newest ? item.at : newest), null)
    : null;
  useEffect(() => {
    const card = cardRef.current;
    if (!card || !newestUnread || (seenUpTo.current && seenUpTo.current >= newestUnread)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new IntersectionObserver(([entry]) => {
      clearTimeout(timer);
      if (!entry?.isIntersecting) return;
      timer = setTimeout(() => {
        seenUpTo.current = newestUnread;
        void markReadUpTo(newestUnread).catch(() => { seenUpTo.current = null; });
      }, SEEN_AFTER_MS);
    }, { threshold: 0.25 });
    observer.observe(card);
    return () => { clearTimeout(timer); observer.disconnect(); };
  }, [newestUnread]);

  const historyLink = (
    <Link href="/activity" className="inline-flex min-h-10 items-center gap-1 font-semibold text-primary hover:underline">
      See all activity <ChevronRight className="h-4 w-4" aria-hidden />
    </Link>
  );

  return (
    <section ref={cardRef} className={`space-y-3 ${className}`} aria-labelledby="home-activity-heading">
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
            onClick={() => markAllRead.mutate()}
            disabled={markAllRead.isPending}
            className="ml-auto inline-flex min-h-10 items-center gap-1 rounded-xl px-2 text-sm font-semibold text-primary hover:bg-primary/10 disabled:opacity-50"
          >
            <CheckCheck className="h-4 w-4" /> Mark all read
          </button>
        )}
      </div>

      {undo && (
        <p className="flex min-h-10 items-center justify-between gap-3 rounded-xl bg-muted px-4 text-sm text-foreground" role="status">
          {undo.failed ? "Couldn’t mark that read. Try again in a moment." : "Marked read."}
          {!undo.failed && (
            <button type="button" onClick={() => undoOne(undo.id)} className="min-h-10 rounded-lg px-2 font-semibold text-primary hover:bg-primary/10">
              Undo
            </button>
          )}
        </p>
      )}

      {isLoading ? (
        <div className="space-y-3 rounded-2xl border border-border bg-card p-4" aria-hidden>
          {[0, 1].map(i => <div key={i} className="hh-bone h-10 rounded-lg" />)}
        </div>
      ) : isError ? (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-card p-4 text-sm text-muted-foreground" role="alert">
          Couldn’t load activity.
          <button type="button" onClick={() => void refetch()} className="min-h-10 rounded-lg border border-border px-3 font-semibold text-foreground hover:bg-muted">
            Try again
          </button>
        </div>
      ) : items.length === 0 ? (
        // Caught up: one quiet line, not an empty card.
        data?.hasEarlier ? (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-2xl border border-border bg-card px-4 py-2 text-sm">
            <span className="inline-flex items-center gap-2 text-muted-foreground">
              <CircleCheck className="h-4 w-4 text-primary" aria-hidden /> You’re all caught up.
            </span>
            {historyLink}
          </div>
        ) : (
          <p className="rounded-2xl border border-border bg-card p-4 text-sm text-muted-foreground">
            Nothing yet. When someone checks off a chore, adds groceries or plans a meal, it shows up here.
          </p>
        )
      ) : (
        <div className="overflow-hidden rounded-2xl border border-border bg-card">
          <ul className="divide-y divide-border">
            {shown.map(item => (
              <ActivityRow key={item.id} item={item} onDone={canMark && !item.needsAction ? () => markOne(item) : undefined} />
            ))}
          </ul>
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
          {data?.hasEarlier && (
            <div className="flex justify-center border-t border-border px-4 text-sm">{historyLink}</div>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * One Activity line. With `onDone` (Home, not "Needs a look" items) it has a
 * check button, and on a phone a swipe left does the same.
 */
export function ActivityRow({ item, onDone }: { item: ActivityItem; onDone?: () => void }) {
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const body = (
    <div className={`flex min-h-14 items-center gap-3 py-2.5 pl-4 ${onDone ? "pr-2" : "pr-4"}`}>
      <span
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold shadow-[0_0_0_1px_rgba(0,0,0,0.15)]"
        style={personStyle(item.actorColor)}
        aria-hidden
      >
        {item.actorName.trim().charAt(0).toUpperCase() || "?"}
      </span>
      <p className="min-w-0 flex-1 text-sm leading-snug text-foreground">
        <span className="font-bold">{item.mine ? "You" : item.actorName}</span>{" "}
        <span className="break-words">{item.text}</span>
        {item.needsAction && (
          <span className="ml-1.5 inline-block rounded-full bg-accent px-2 py-0.5 align-middle text-[11px] font-bold text-accent-foreground">
            Needs a look
          </span>
        )}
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
  const main = item.link
    ? (
      <Link href={item.link} className="block min-w-0 flex-1 hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
        {body}
      </Link>
    )
    : <div className="min-w-0 flex-1">{body}</div>;
  if (!onDone) return <li>{main}</li>;
  return (
    <li
      className="flex items-center"
      onTouchStart={event => {
        const touch = event.touches[0];
        swipeStart.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
      }}
      onTouchEnd={event => {
        const start = swipeStart.current;
        const touch = event.changedTouches[0];
        swipeStart.current = null;
        if (!start || !touch) return;
        const dx = touch.clientX - start.x;
        if (dx < -70 && Math.abs(touch.clientY - start.y) < 30) onDone();
      }}
    >
      {main}
      <button
        type="button"
        onClick={onDone}
        className="mr-2 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        aria-label={`Mark read: ${item.mine ? "You" : item.actorName} ${item.text}`}
        title="Mark read"
      >
        <Check className="h-4 w-4" aria-hidden />
      </button>
    </li>
  );
}

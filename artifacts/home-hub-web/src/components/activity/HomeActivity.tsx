import { useRef } from "react";
import { Link } from "wouter";
import { formatDistanceToNowStrict } from "date-fns";
import { Check, ChevronRight, type LucideIcon } from "lucide-react";
import { personStyle } from "@/lib/personColors";

/**
 * Activity (GET /api/activity, routes/activity.ts): the data Home's "For you"
 * list (components/home/HomeForYou.tsx) and /activity (pages/ActivityHistory.tsx)
 * share, and the row the history draws.
 */

/** One activity line. */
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

/**
 * Something Home already knows needs a parent that isn't an Activity item
 * (overdue maintenance): shown first in Home's "For you" list, gone once it's
 * dealt with. Never marked read: it's a count of what's still to do; it can
 * only be hidden for today (`id` is its key in routes/homeSnoozes.ts).
 */
export interface NeedsLookRow {
  id: string;
  text: string;
  link: string;
  icon: LucideIcon;
}

export interface ActivityFeed {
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
/** How long Home's list has to be on screen before what it shows counts as seen. */
export const SEEN_AFTER_MS = 1500;

export async function loadActivity(keepFrom: string | null): Promise<ActivityFeed> {
  const query = keepFrom ? `?keepFrom=${encodeURIComponent(keepFrom)}` : "";
  const response = await fetch(`/api/activity${query}`, { credentials: "include" });
  if (!response.ok) throw new Error(`Activity failed: ${response.status}`);
  return response.json() as Promise<ActivityFeed>;
}

export async function markReadUpTo(upTo: string | null): Promise<void> {
  const response = await fetch("/api/activity/read", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(upTo ? { upTo } : {}),
  });
  if (!response.ok) throw new Error(`Mark read failed: ${response.status}`);
}

export async function markItem(id: string, read: boolean): Promise<void> {
  const response = await fetch(`/api/activity/${encodeURIComponent(id)}/read`, { method: read ? "POST" : "DELETE", credentials: "include" });
  if (!response.ok) throw new Error(`Mark item failed: ${response.status}`);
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
 * One Activity line. With `onDone` (Home, not "Needs a look" items) it has a
 * check button, and on a phone a swipe left does the same.
 */
export function ActivityRow({ item, onDone, keepSpace = false }: { item: ActivityItem; onDone?: () => void; keepSpace?: boolean }) {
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
  // A "Needs a look" row has no check; keep its time and dot in line with the others.
  if (!onDone) return keepSpace ? <li className="flex items-center">{main}<span className="mr-2 w-10 shrink-0" aria-hidden /></li> : <li>{main}</li>;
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
        className="mr-2 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary [&:hover>span]:border-primary [&:hover>span]:bg-primary/10"
        aria-label={`Mark read: ${item.mine ? "You" : item.actorName} ${item.text}`}
        title="Mark read"
      >
        <span className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-border transition-colors">
          <Check className="h-3.5 w-3.5" aria-hidden />
        </span>
      </button>
    </li>
  );
}

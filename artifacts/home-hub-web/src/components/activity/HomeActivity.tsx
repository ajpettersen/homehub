import { ongoingLabel } from "@/lib/homeReadRules";
import { Link } from "wouter";
import { formatDistanceToNowStrict } from "date-fns";
import { ChevronRight, type LucideIcon } from "lucide-react";
import { PersonAvatar } from "@/components/PersonAvatar";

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
  /** When it was last put in front of this account: `at`, or later when it came back (still happening). "Read up to" uses this. */
  noticedAt?: string;
  /** It came back after it was read, because it's still happening. */
  cameBack?: boolean;
  unread: boolean;
  /** Still waiting on someone (a kid's ask, a hot tablet…): "Needs a look" on Home, "Still happening" in the Archive. */
  needsAction: boolean;
  /** The tag of its push, to close that push on this phone once it's read here (lib/pushClose.ts). */
  pushTag?: string | null;
}

/** When "read" counts from for this item. */
export const noticedOf = (item: ActivityItem) => item.noticedAt ?? item.at;

/**
 * Something Home already knows needs a parent that isn't an Activity item
 * (overdue maintenance, a home due for its check): shown first in Home's
 * "For you" list. Read like any item (seen, checked off or opened); then it
 * waits in the Archive until its next daily come-back, 9 AM, while it's
 * still true (`id` is its key in routes/homeSnoozes.ts, `read: true`).
 */
export interface NeedsLookRow {
  id: string;
  text: string;
  link: string;
  icon: LucideIcon;
  /** A nudge, not a problem: the icon wears the calm tint instead of the red one. */
  quiet?: boolean;
  /** The tag of its push, if it has one (a home check's). */
  pushTag?: string;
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
  /** Read but still going on (the Archive's "Still happening" group), for the caught-up line. */
  stillHappening?: number;
}

export const ACTIVITY_QUERY_KEY = ["household-activity"] as const;
/** How long Home's list has to be on screen before what it shows counts as seen. */
export const SEEN_AFTER_MS = 1500;

export async function loadActivity(keepFrom: string | null, timezone?: string): Promise<ActivityFeed> {
  const params = new URLSearchParams();
  if (keepFrom) params.set("keepFrom", keepFrom);
  // For a parent who never saved a zone: when waiting things come back (9 AM on their clock).
  if (timezone) params.set("timezone", timezone);
  const query = params.toString() ? `?${params}` : "";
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
 * One line of the Archive (pages/ActivityHistory.tsx): who, what, when, a
 * dot while it's unread, and a quiet "Still happening" while it is, so it
 * can still be dealt with from here. Opening it (`onOpen`) counts as reading it.
 */
export function ActivityRow({ item, onOpen }: { item: ActivityItem; onOpen?: () => void }) {
  const body = (
    <div className="flex min-h-14 items-center gap-3 py-2.5 pl-4 pr-4">
      <PersonAvatar name={item.actorName} color={item.actorColor} className="h-8 w-8 shrink-0 text-sm font-bold shadow-[0_0_0_1px_rgba(0,0,0,0.15)]" decorative />
      <p className="min-w-0 flex-1 text-sm leading-snug text-foreground">
        <span className="font-bold">{item.mine ? "You" : item.actorName}</span>{" "}
        <span className="break-words">{item.text}</span>
        {item.needsAction && <StillHappening label={ongoingLabel(item.kind)} />}
      </p>
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
        <time dateTime={item.at} title={new Date(item.at).toLocaleString()}>{timeAgo(item.at)}</time>
      </span>
      {item.unread
        ? <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-primary" aria-label="New" />
        : <span className="w-2.5 shrink-0" aria-hidden />}
      {/* Its space is kept with nothing to open, so the times line up. */}
      {item.link ? <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden /> : <span className="w-4 shrink-0" aria-hidden />}
    </div>
  );
  return (
    <li>
      {item.link
        ? (
          <Link href={item.link} onClick={onOpen} className="block min-w-0 hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
            {body}
          </Link>
        )
        : body}
    </li>
  );
}

/**
 * The Archive's quiet mark on something that hasn't ended yet ("Still
 * waiting" or "Still happening", `ongoingLabel`): its own line
 * under the words up to laptop width (so it's always in the same place),
 * after them from there. Its gap is a space, not a margin, so it never
 * starts a line indented.
 */
export function StillHappening({ label }: { label: string }) {
  return (
    <>
      {" "}
      <span className="mt-1 block lg:mt-0 lg:inline">
        <span className="inline-block whitespace-nowrap rounded-full border border-border px-2 py-0.5 align-middle text-[11px] font-semibold text-muted-foreground">
          {label}
        </span>
      </span>
    </>
  );
}

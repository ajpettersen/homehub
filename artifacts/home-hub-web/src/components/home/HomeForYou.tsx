import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { Check, ChevronRight, CircleCheck, X } from "lucide-react";
import { personStyle } from "@/lib/personColors";
import {
  ACTIVITY_QUERY_KEY, SEEN_AFTER_MS, loadActivity, markItem, markReadUpTo, timeAgo,
  type ActivityFeed, type ActivityItem, type NeedsLookRow,
} from "@/components/activity/HomeActivity";
import { useSetupSuggestions } from "@/components/settings/SettingsSuggestions";
import { useMusic } from "@/components/music/MusicContext";

/**
 * Home's one "For you" list (owner, 2026-12-15: "notifications and also things I
 * have not set up yet, with an ability to cross them off or ignore them"):
 *
 * - **Needs a look**: what still waits on a parent (overdue maintenance from the
 *   dashboard, then activity items the server marks `needsAction`: kids' asks,
 *   the hot tablet, thermostat alerts, broken connections). They leave by
 *   themselves once dealt with, so the only button is "Not today", which hides
 *   one for this person until their midnight (routes/homeSnoozes.ts, migration
 *   0123; not offered before it's applied).
 * - **New**: unread activity. The check marks one read for this account
 *   (migration 0113); ignoring is the same thing. Once the list has been on
 *   screen a moment, what it shows counts as read (archived on the next visit).
 * - **Not set up yet**: Settings' suggestions (GET /api/settings/suggestions),
 *   each with "Set up" and a hide that is the same per-person dismissal Settings
 *   uses, so hiding it here hides it there too.
 *
 * Every cross-off gets one Undo line under the list for a few seconds. A
 * suggestion's hide is sent to the server only once that Undo has gone.
 */

const SNOOZES_KEY = ["home-snoozes"] as const;
const NOTIFICATIONS_AT_FIRST = 6;
const SETUP_AT_FIRST = 3;
const UNDO_MS = 6000;

interface Snoozes { snoozed: { key: string; until: string }[]; canSnooze: boolean }

async function loadSnoozes(): Promise<Snoozes> {
  const response = await fetch("/api/home/snoozes", { credentials: "include", cache: "no-store" });
  if (!response.ok) throw new Error(`Snoozes failed: ${response.status}`);
  return response.json() as Promise<Snoozes>;
}

/** This device's next midnight: "Not today" ends with the person's own day. */
export function nextLocalMidnight(now = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
}

async function snooze(key: string): Promise<void> {
  const response = await fetch("/api/home/snoozes", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key, until: nextLocalMidnight().toISOString() }),
  });
  if (!response.ok) throw new Error(`Snooze failed: ${response.status}`);
}

async function unsnooze(key: string): Promise<void> {
  await fetch(`/api/home/snoozes/${encodeURIComponent(key)}`, { method: "DELETE", credentials: "include" });
}

type Crossed =
  | { kind: "read"; item: ActivityItem }
  | { kind: "snooze"; key: string }
  | { kind: "setup"; id: string };


export function HomeForYou({ clerkId, needsLook = [], hatchVisible = true, className = "" }: {
  clerkId: string;
  /** Home rows that aren't activity items (overdue maintenance). */
  needsLook?: NeedsLookRow[];
  /** Hatch's section needs the Kids tab. */
  hatchVisible?: boolean;
  className?: string;
}) {
  const queryClient = useQueryClient();

  // ── Activity: a fresh key per visit, so the last visit's list never flashes up before it's archived.
  const [visit] = useState(() => Date.now());
  const keepFrom = useRef<string | null>(null);
  const activityKey = [...ACTIVITY_QUERY_KEY, visit] as const;
  const activity = useQuery({
    queryKey: activityKey,
    queryFn: async () => {
      const feed = await loadActivity(keepFrom.current);
      keepFrom.current ??= feed.readAt;
      return feed;
    },
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
  const feed = activity.data;
  const canMark = feed?.canMarkItems === true;

  // ── Not today
  const snoozes = useQuery({ queryKey: SNOOZES_KEY, queryFn: loadSnoozes, retry: false, refetchOnWindowFocus: true });
  const canSnooze = snoozes.data?.canSnooze === true;
  const [snoozedHere, setSnoozedHere] = useState<ReadonlySet<string>>(new Set());
  const now = Date.now();
  const snoozed = new Set([
    ...(snoozes.data?.snoozed ?? []).filter(entry => new Date(entry.until).getTime() > now).map(entry => entry.key),
    ...snoozedHere,
  ]);

  // ── Not set up yet
  const setup = useSetupSuggestions(clerkId, item => item.id !== "hatch" || hatchVisible);

  // ── Cross-offs and their Undo
  const [readHere, setReadHere] = useState<ReadonlyMap<string, string>>(new Map());
  const [undo, setUndo] = useState<{ crossed: Crossed[]; failed?: string } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Suggestion hides waiting for their Undo to pass before they reach the server. */
  const pendingSetup = useRef<Set<string>>(new Set());
  const sendSetup = useRef(setup.send);
  sendSetup.current = setup.send;
  const flushSetup = () => {
    for (const id of pendingSetup.current) void sendSetup.current(id);
    pendingSetup.current.clear();
  };
  useEffect(() => () => { clearTimeout(undoTimer.current); flushSetup(); }, []);
  const showUndo = (next: { crossed: Crossed[]; failed?: string } | null) => {
    clearTimeout(undoTimer.current);
    setUndo(next);
    if (next) undoTimer.current = setTimeout(() => { setUndo(null); flushSetup(); }, UNDO_MS);
  };
  const addCrossed = (entry: Crossed) => showUndo({ crossed: [...(undo && !undo.failed ? undo.crossed : []), entry] });

  const setRead = (item: ActivityItem, on: boolean) => setReadHere(before => {
    const next = new Map(before);
    if (on) next.set(item.id, item.at); else next.delete(item.id);
    return next;
  });
  const setSnoozed = (key: string, on: boolean) => setSnoozedHere(before => {
    const next = new Set(before);
    if (on) next.add(key); else next.delete(key);
    return next;
  });

  const markRead = (item: ActivityItem) => {
    setRead(item, true);
    addCrossed({ kind: "read", item });
    markItem(item.id, true).catch(() => {
      setRead(item, false);
      showUndo({ crossed: [], failed: "Couldn’t mark that read. Try again in a moment." });
    });
  };
  const notToday = (key: string) => {
    setSnoozed(key, true);
    addCrossed({ kind: "snooze", key });
    snooze(key).catch(() => {
      setSnoozed(key, false);
      showUndo({ crossed: [], failed: "Couldn’t hide that. Try again in a moment." });
    });
  };
  const hideSetup = (id: string) => {
    setup.hideHere(id);
    pendingSetup.current.add(id);
    addCrossed({ kind: "setup", id });
  };
  const undoAll = (crossed: Crossed[]) => {
    showUndo(null);
    const reads: Promise<unknown>[] = [];
    for (const entry of crossed) {
      if (entry.kind === "read") { setRead(entry.item, false); reads.push(markItem(entry.item.id, false)); }
      if (entry.kind === "snooze") {
        setSnoozed(entry.key, false);
        void unsnooze(entry.key).finally(() => void queryClient.invalidateQueries({ queryKey: SNOOZES_KEY }));
      }
      if (entry.kind === "setup") { pendingSetup.current.delete(entry.id); setup.unhideHere(entry.id); }
    }
    flushSetup();
    if (reads.length > 0) void Promise.allSettled(reads).finally(() => void queryClient.invalidateQueries({ queryKey: activityKey }));
  };

  const markAllRead = useMutation({
    mutationFn: () => markReadUpTo(null),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: activityKey });
      const before = queryClient.getQueryData<ActivityFeed>(activityKey);
      if (before) {
        const left = before.items.filter(item => item.needsAction).map(item => ({ ...item, unread: false }));
        queryClient.setQueryData<ActivityFeed>(activityKey, { ...before, items: left, unreadCount: 0, hasEarlier: true });
      }
      return { before };
    },
    // Archive now, not on the next visit: the next load starts from the new read time.
    onSuccess: () => {
      keepFrom.current = null;
      void queryClient.invalidateQueries({ queryKey: activityKey });
    },
    onError: (_err, _vars, context) => {
      if (context?.before) queryClient.setQueryData(activityKey, context.before);
    },
  });

  // ── What's listed
  const items = (feed?.items ?? []).filter(item => readHere.get(item.id) !== item.at);
  const needing = [
    ...needsLook.filter(row => !snoozed.has(row.id)).map(row => ({ type: "row" as const, row })),
    ...items.filter(item => item.needsAction && !snoozed.has(`activity:${item.id}`)).map(item => ({ type: "item" as const, item })),
  ];
  const fresh = items.filter(item => !item.needsAction);
  const notifications = [...needing.map(entry => ({ group: "needs" as const, entry })), ...fresh.map(item => ({ group: "new" as const, item }))];
  const [allNotifications, setAllNotifications] = useState(false);
  const [allSetup, setAllSetup] = useState(false);
  const shownNotifications = allNotifications ? notifications : notifications.slice(0, NOTIFICATIONS_AT_FIRST);
  const shownNeeds = shownNotifications.filter(row => row.group === "needs").map(row => row.entry!);
  const shownNew = shownNotifications.filter(row => row.group === "new").map(row => row.item!);
  const shownSetup = allSetup ? setup.shown : setup.shown.slice(0, SETUP_AT_FIRST);
  const unread = items.filter(item => item.unread).length;

  // Seen: once the list has been on screen a moment, what it shows is read
  // (up to the newest item shown, so anything arriving later is still new).
  // It waits while any new item is folded behind "Show more".
  const listRef = useRef<HTMLElement>(null);
  const seenUpTo = useRef<string | null>(null);
  const visibleUnread = items.filter(item => item.unread && (item.needsAction ? !snoozed.has(`activity:${item.id}`) : true));
  const allNewShown = visibleUnread.every(item => shownNew.includes(item) || shownNeeds.some(entry => entry.type === "item" && entry.item === item));
  const newestUnread = allNewShown
    ? visibleUnread.reduce<string | null>((newest, item) => (!newest || item.at > newest ? item.at : newest), null)
    : null;
  useEffect(() => {
    const list = listRef.current;
    if (!list || !newestUnread || (seenUpTo.current && seenUpTo.current >= newestUnread)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new IntersectionObserver(([entry]) => {
      clearTimeout(timer);
      if (!entry?.isIntersecting) return;
      timer = setTimeout(() => {
        seenUpTo.current = newestUnread;
        void markReadUpTo(newestUnread).catch(() => { seenUpTo.current = null; });
      }, SEEN_AFTER_MS);
    }, { threshold: 0.25 });
    observer.observe(list);
    return () => { clearTimeout(timer); observer.disconnect(); };
  }, [newestUnread]);

  const historyLink = (
    <Link href="/activity" className="inline-flex min-h-11 shrink-0 sm:min-h-10 items-center gap-0.5 rounded-lg px-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">
      All activity <ChevronRight className="h-4 w-4" aria-hidden />
    </Link>
  );
  const undoLine = undo && <UndoLine undo={undo} onUndo={undoAll} />;
  const total = notifications.length + setup.shown.length;

  if (activity.isLoading) {
    return <div className={`hh-bone h-14 rounded-2xl ${className}`} aria-label="Loading" role="status" />;
  }

  if (total === 0) {
    // Caught up: one quiet line, not an empty card.
    return (
      <section ref={listRef} className={`space-y-2 ${className}`} aria-label="For you" data-testid="home-for-you">
        {activity.isError && <LoadError onRetry={() => void activity.refetch()} />}
        <div className="flex flex-wrap items-center justify-between gap-x-3 rounded-2xl border border-border/70 bg-card/60 py-1 pl-4 pr-2 text-sm">
          <span className="inline-flex min-h-10 items-center gap-2 text-muted-foreground">
            <CircleCheck className="h-4 w-4 text-primary" aria-hidden /> All caught up
          </span>
          {historyLink}
        </div>
        {undoLine}
      </section>
    );
  }

  return (
    <section ref={listRef} className={`space-y-2 ${className}`} aria-labelledby="home-for-you-heading" data-testid="home-for-you">
      <div className="flex items-center gap-1">
        <h2 id="home-for-you-heading" className="flex items-center gap-2 text-lg font-semibold text-foreground">
          For you
          {/* Only what needs a look or is new: setup suggestions aren't news. */}
          {notifications.length > 0 && (
            <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-semibold tabular-nums text-primary" aria-label={`${notifications.length} to look at`}>{notifications.length}</span>
          )}
        </h2>
        <span className="flex-1" />
        {unread > 1 && (
          <button
            type="button"
            onClick={() => markAllRead.mutate()}
            disabled={markAllRead.isPending}
            className="inline-flex min-h-11 items-center rounded-lg px-1.5 text-sm font-medium text-muted-foreground hover:text-foreground disabled:opacity-50 sm:min-h-10"
          >
            Mark all read
          </button>
        )}
        {historyLink}
      </div>

      {activity.isError && <LoadError onRetry={() => void activity.refetch()} />}

      <div className="overflow-hidden rounded-2xl border border-border bg-card">
        {shownNeeds.length > 0 && (
          <Group title="Needs a look">
            {shownNeeds.map(entry => entry.type === "row" ? (
              <Row
                key={entry.row.id}
                href={entry.row.link}
                lead={<IconLead><entry.row.icon className="h-4 w-4" /></IconLead>}
                action={canSnooze ? <NotTodayButton label={entry.row.text} onClick={() => notToday(entry.row.id)} /> : null}
              >
                <span className="break-words">{entry.row.text}</span>
              </Row>
            ) : (
              <Row
                key={entry.item.id}
                href={entry.item.link}
                lead={<Avatar item={entry.item} />}
                meta={entry.item.at}
                action={canSnooze ? <NotTodayButton label={`${entry.item.actorName} ${entry.item.text}`} onClick={() => notToday(`activity:${entry.item.id}`)} /> : null}
              >
                <ActivityText item={entry.item} />
              </Row>
            ))}
          </Group>
        )}
        {shownNew.length > 0 && (
          <Group title="New" divided={shownNeeds.length > 0}>
            {shownNew.map(item => (
              <Row
                key={item.id}
                href={item.link}
                lead={<Avatar item={item} />}
                meta={item.at}
                onSwipe={canMark ? () => markRead(item) : undefined}
                action={canMark ? (
                  <RowButton label={`Mark read: ${item.mine ? "You" : item.actorName} ${item.text}`} title="Mark read" onClick={() => markRead(item)}>
                    <span className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-border transition-colors group-hover:border-primary group-hover:bg-primary/10">
                      <Check className="h-3.5 w-3.5" aria-hidden />
                    </span>
                  </RowButton>
                ) : null}
              >
                <ActivityText item={item} />
              </Row>
            ))}
          </Group>
        )}
        {notifications.length > NOTIFICATIONS_AT_FIRST && (
          <MoreButton open={allNotifications} onClick={() => setAllNotifications(open => !open)}
            label={allNotifications ? "Show fewer" : `Show ${notifications.length - NOTIFICATIONS_AT_FIRST} more`} />
        )}
        {shownSetup.length > 0 && (
          <Group title="Not set up yet" divided={notifications.length > 0}>
            {shownSetup.map(item => (
              <Row
                key={item.id}
                href={item.href}
                lead={<IconLead quiet><item.icon className="h-4 w-4" /></IconLead>}
                hint={item.why}
                action={
                  <RowButton label={`Hide "${item.title}"`} title="Not interested" onClick={() => hideSetup(item.id)}>
                    <X className="h-4 w-4" aria-hidden />
                  </RowButton>
                }
                cta="Set up"
              >
                <span className="font-medium">{item.title}</span>
              </Row>
            ))}
          </Group>
        )}
        {setup.shown.length > SETUP_AT_FIRST && (
          <MoreButton open={allSetup} onClick={() => setAllSetup(open => !open)}
            label={allSetup ? "Show fewer" : `Show all ${setup.shown.length}`} />
        )}
      </div>
      {undoLine}
    </section>
  );
}

function Group({ title, divided = false, children }: { title: string; divided?: boolean; children: ReactNode }) {
  return (
    <div className={divided ? "border-t border-border" : undefined}>
      <h3 className="px-4 pb-0.5 pt-2.5 text-xs font-semibold text-muted-foreground">{title}</h3>
      <ul className="divide-y divide-border/70">{children}</ul>
    </div>
  );
}

/**
 * One line: who or what, the words, then its one button. The whole line opens
 * where it points; the button sits outside the link. `onSwipe` (a phone's swipe
 * left) does the same as the button.
 */
function Row({ href, lead, meta, hint, cta, action, onSwipe, children }: {
  href: string | null;
  lead: ReactNode;
  /** An ISO time, shown as "5m". */
  meta?: string;
  /** A second, quieter line. */
  hint?: string;
  /** A small label at the end of the link ("Set up"). */
  cta?: string;
  action: ReactNode;
  onSwipe?: () => void;
  children: ReactNode;
}) {
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const body = (
    <div className="flex min-h-12 items-center gap-3 py-2 pl-4 pr-2">
      {lead}
      <p className="min-w-0 flex-1 text-sm leading-snug text-foreground">
        {children}
        {/* On phones the time follows the words, so they get the row's width. */}
        {meta && <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground sm:hidden" aria-hidden><span className="px-1">·</span>{timeAgo(meta)}</span>}
        {hint && <span className="block text-[13px] leading-snug text-muted-foreground">{hint}</span>}
      </p>
      {meta && (
        <time dateTime={meta} title={new Date(meta).toLocaleString()} className="hidden shrink-0 text-xs tabular-nums text-muted-foreground sm:block">{timeAgo(meta)}</time>
      )}
      {cta && <span className="hidden shrink-0 rounded-full border border-primary/30 px-2.5 py-1 text-xs font-semibold text-primary sm:inline">{cta}</span>}
      {href && <ChevronRight className={`h-4 w-4 shrink-0 text-muted-foreground/70 ${cta ? "sm:hidden" : ""}`} aria-hidden />}
    </div>
  );
  return (
    <li
      className="flex items-center"
      onTouchStart={onSwipe ? event => {
        const touch = event.touches[0];
        swipeStart.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
      } : undefined}
      onTouchEnd={onSwipe ? event => {
        const start = swipeStart.current;
        const touch = event.changedTouches[0];
        swipeStart.current = null;
        if (!start || !touch) return;
        if (touch.clientX - start.x < -70 && Math.abs(touch.clientY - start.y) < 30) onSwipe();
      } : undefined}
    >
      {href ? (
        <Link href={href} className="block min-w-0 flex-1 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
          {body}
        </Link>
      ) : <div className="min-w-0 flex-1">{body}</div>}
      {/* One width from sm up, so times, arrows and buttons line up across the groups
          ("Not today" is wider than a round button); kept even with no button (before its migration). */}
      <div className="flex min-w-2 shrink-0 items-center justify-center pr-1.5 sm:w-[5.25rem]">{action}</div>
    </li>
  );
}

function RowButton({ label, title, onClick, children }: { label: string; title: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={title}
      className="group flex h-11 w-11 shrink-0 sm:h-10 sm:w-10 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      {children}
    </button>
  );
}

function NotTodayButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Hide for today: ${label}`}
      title="Hide until tomorrow"
      className="min-h-11 shrink-0 whitespace-nowrap rounded-full px-2.5 sm:min-h-10 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      Not today
    </button>
  );
}

function IconLead({ quiet = false, children }: { quiet?: boolean; children: ReactNode }) {
  return (
    <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${quiet ? "bg-primary/10 text-primary" : "bg-destructive/10 text-destructive"}`} aria-hidden>
      {children}
    </span>
  );
}

function Avatar({ item }: { item: ActivityItem }) {
  return (
    <span
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold shadow-[0_0_0_1px_rgba(0,0,0,0.15)]"
      style={personStyle(item.actorColor)}
      aria-hidden
    >
      {item.actorName.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}

function ActivityText({ item }: { item: ActivityItem }) {
  return (
    <>
      <span className="font-semibold">{item.mine ? "You" : item.actorName}</span>{" "}
      <span className="break-words">{item.text}</span>
    </>
  );
}

function MoreButton({ open, onClick, label }: { open: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={open}
      className="flex min-h-11 w-full items-center justify-center border-t sm:min-h-10 border-border/70 text-sm font-medium text-primary hover:bg-primary/5"
    >
      {label}
    </button>
  );
}

function LoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <p className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-card py-1 pl-4 pr-2 text-sm text-muted-foreground" role="alert">
      Couldn’t load what’s new.
      <button type="button" onClick={onRetry} className="min-h-11 rounded-lg sm:min-h-10 px-2 font-semibold text-foreground hover:bg-muted">Try again</button>
    </p>
  );
}

function undoText(crossed: Crossed[]): string {
  if (crossed.length > 1) return `${crossed.length} cleared.`;
  const only = crossed[0];
  if (only?.kind === "snooze") return "Hidden until tomorrow.";
  if (only?.kind === "setup") return "Hidden here and in Settings.";
  return "Marked read.";
}

/**
 * "Marked read. Undo" under the list, so the rows above never move under a
 * second tap. Sticky: with "Show more" open the list is taller than a phone,
 * so it stays at the bottom of the screen while the list is in view, and
 * settles under the list at its end. On phones it rests just above the tab
 * bar, or above the music bar when that shows (both are fixed, so their
 * heights are repeated here: Shell's tab bar and MusicPlayer's bar; the
 * page's 1 rem padding adds to the offset). From 768 px it clears the
 * assistant's "Ask HomeHub" button, which floats over the column's corner
 * until Home's column steps aside for it at 1024 px.
 */
function UndoLine({ undo, onUndo }: { undo: { crossed: Crossed[]; failed?: string }; onUndo: (crossed: Crossed[]) => void }) {
  const musicBar = !!useMusic()?.visible;
  const phoneBottom = musicBar
    ? "bottom-[calc(max(env(safe-area-inset-bottom),0.75rem)+8.25rem)]"
    : "bottom-[calc(max(env(safe-area-inset-bottom),0.75rem)+3.75rem)]";
  return (
    <p className={`sticky ${phoneBottom} z-10 flex min-h-11 items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 text-sm text-foreground shadow-lg md:bottom-12 lg:bottom-4`} role="status">
      {undo.failed ?? undoText(undo.crossed)}
      {!undo.failed && (
        <button type="button" onClick={() => onUndo(undo.crossed)} className="min-h-11 rounded-lg sm:min-h-10 px-2 font-semibold text-primary hover:bg-primary/10">
          Undo
        </button>
      )}
    </p>
  );
}

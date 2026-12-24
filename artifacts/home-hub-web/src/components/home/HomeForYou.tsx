import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { CalendarCheck, Check, ChevronRight, CircleCheck, X } from "lucide-react";
import {
  ACTIVITY_QUERY_KEY, SEEN_AFTER_MS, loadActivity, markItem, markReadUpTo, noticedOf, timeAgo,
  type ActivityFeed, type ActivityItem, type NeedsLookRow,
} from "@/components/activity/HomeActivity";
import { closePushes } from "@/lib/pushClose";
import { isSomeoneHere, watchPresence } from "@/lib/presence";
import { caughtUpLine, checkTapGuard } from "@/lib/homeReadRules";
import { HOME_SNOOZES_KEY, readHomeRow } from "@/components/home/useNeedsLookRows";
import { useSetupSuggestions } from "@/components/settings/SettingsSuggestions";
import { PersonAvatar } from "@/components/PersonAvatar";
import { getLocalDateOnly, getResolvedTimeZone } from "@/lib/dateOnly";
import {
  CALENDAR_IDEAS_KEY, actOnIdea, canAddAsChore, choreButtonLabel, ideaHint, loadCalendarIdeas, primaryAction,
  type CalendarIdea,
} from "@/lib/calendarIdeas";

/**
 * Home's one "For you" list (owner, 2026-12-15: "notifications and also things I
 * have not set up yet, with an ability to cross them off or ignore them"):
 *
 * - **Needs a look**: what still waits on a parent (overdue maintenance from the
 *   dashboard and homes due for their check, then activity items the server
 *   marks `needsAction`: kids' asks, the hot tablet, thermostat alerts, broken
 *   connections, low Ring camera batteries).
 * - **New**: unread activity.
 *
 * Read means archived (owner, 2026-12-24): once the list has been on screen a
 * moment, what it shows counts as read, "Needs a look" too, and it's in the
 * Archive (/activity) from the next visit. The check (or a swipe left)
 * archives one at once (migration 0113 for activity items, 0123 for Home's
 * own rows); opening one reads it too. What's still happening comes back as
 * new on its interval (api-server lib/comeBackRules.ts). Reading one here
 * closes its push on this phone (lib/pushClose.ts).
 * - **Get ready**: prep ideas from tomorrow's and the next day's family events
 *   (lib/calendarIdeas.ts; parents only, the server sends nobody else any).
 *   "Add as chore" (one each for the kids it's for, 0 stars), "Add to-do"
 *   (House projects) or "Not needed". Nothing is added until a parent taps.
 * - **Not set up yet**: Settings' suggestions (GET /api/settings/suggestions),
 *   each with "Set up" and a hide that is the same per-person dismissal Settings
 *   uses, so hiding it here hides it there too.
 *
 * Every cross-off gets one Undo line under the list for a few seconds. A
 * suggestion's hide is sent to the server only once that Undo has gone.
 */

const SNOOZES_KEY = HOME_SNOOZES_KEY;
const readNamed = readHomeRow;
const NOTIFICATIONS_AT_FIRST = 6;
const SETUP_AT_FIRST = 3;
const UNDO_MS = 6000;
/** Seen with nobody at the screen: look again this often until someone is. */
const PRESENCE_RECHECK_MS = 2000;

interface Snoozes { snoozed: { key: string; until: string }[]; canSnooze: boolean }

async function loadSnoozes(): Promise<Snoozes> {
  const response = await fetch("/api/home/snoozes", { credentials: "include", cache: "no-store" });
  if (!response.ok) throw new Error(`Snoozes failed: ${response.status}`);
  return response.json() as Promise<Snoozes>;
}

async function unsnooze(key: string): Promise<void> {
  await fetch(`/api/home/snoozes/${encodeURIComponent(key)}`, { method: "DELETE", credentials: "include" });
}

type Crossed =
  | { kind: "read"; item: ActivityItem }
  | { kind: "named"; key: string }
  | { kind: "setup"; id: string }
  | { kind: "idea"; id: number; did: "chore" | "todo" | "dismiss" };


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
      const feed = await loadActivity(keepFrom.current, getResolvedTimeZone());
      keepFrom.current ??= feed.readAt;
      return feed;
    },
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
  const feed = activity.data;
  const canMark = feed?.canMarkItems === true;

  // ── Home's own rows read (and older "Not today"s): hidden until they come back
  const snoozes = useQuery({ queryKey: SNOOZES_KEY, queryFn: loadSnoozes, retry: false, refetchOnWindowFocus: true });
  const canReadNamed = snoozes.data?.canSnooze === true;
  /** Checked off here: gone at once. */
  const [snoozedHere, setSnoozedHere] = useState<ReadonlySet<string>>(new Set());
  /** Seen here: read, but kept on screen until the next visit, like activity items. */
  const [keptNamed, setKeptNamed] = useState<ReadonlySet<string>>(new Set());
  const now = Date.now();
  const snoozed = new Set([
    ...(snoozes.data?.snoozed ?? []).filter(entry => new Date(entry.until).getTime() > now && !keptNamed.has(entry.key)).map(entry => entry.key),
    ...snoozedHere,
  ]);

  // ── Get ready (calendar ideas)
  const ideasQuery = useQuery({
    queryKey: CALENDAR_IDEAS_KEY,
    queryFn: () => loadCalendarIdeas(getResolvedTimeZone()),
    retry: false,
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: true,
  });
  const [ideasDoneHere, setIdeasDoneHere] = useState<ReadonlySet<number>>(new Set());
  const [ideaBusy, setIdeaBusy] = useState<number | null>(null);
  const today = getLocalDateOnly();
  const ideas = (ideasQuery.data?.ideas ?? []).filter(idea => !ideasDoneHere.has(idea.id));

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
    if (on) next.set(item.id, noticedOf(item)); else next.delete(item.id);
    return next;
  });
  const setSnoozed = (key: string, on: boolean) => setSnoozedHere(before => {
    const next = new Set(before);
    if (on) next.add(key); else next.delete(key);
    return next;
  });

  // A double tap on a check: the next row slides up under the finger, so the second tap is ignored.
  const checkTap = useRef(checkTapGuard());
  const markRead = (item: ActivityItem) => {
    if (!checkTap.current()) return;
    setRead(item, true);
    addCrossed({ kind: "read", item });
    closePushes([item.pushTag]);
    markItem(item.id, true).catch(() => {
      setRead(item, false);
      showUndo({ crossed: [], failed: "Couldn’t mark that read. Try again in a moment." });
    });
  };
  const markNamedRead = (row: NeedsLookRow) => {
    if (!checkTap.current()) return;
    setSnoozed(row.id, true);
    addCrossed({ kind: "named", key: row.id });
    closePushes([row.pushTag]);
    readNamed(row.id).catch(() => {
      setSnoozed(row.id, false);
      showUndo({ crossed: [], failed: "Couldn’t mark that read. Try again in a moment." });
    });
  };
  /** Opening one reads it (it's gone from Home on the next visit, like one seen). */
  const opened = (entry: { item: ActivityItem } | { row: NeedsLookRow }) => {
    if ("item" in entry) {
      closePushes([entry.item.pushTag]);
      if (canMark && entry.item.unread) void markItem(entry.item.id, true).catch(() => undefined);
    } else {
      closePushes([entry.row.pushTag]);
      if (canReadNamed) void readNamed(entry.row.id).catch(() => undefined);
    }
  };
  const setIdeaDone = (id: number, on: boolean) => setIdeasDoneHere(before => {
    const next = new Set(before);
    if (on) next.add(id); else next.delete(id);
    return next;
  });
  const actIdea = (idea: CalendarIdea, did: "chore" | "todo" | "dismiss") => {
    if (ideaBusy !== null) return;
    setIdeaBusy(idea.id);
    // Adding waits for the server (it makes the chores); "Not needed" goes at once.
    if (did === "dismiss") { setIdeaDone(idea.id, true); addCrossed({ kind: "idea", id: idea.id, did }); }
    actOnIdea(idea.id, did, getResolvedTimeZone()).then(() => {
      if (did !== "dismiss") { setIdeaDone(idea.id, true); addCrossed({ kind: "idea", id: idea.id, did }); }
    }, (err: unknown) => {
      setIdeaDone(idea.id, false);
      showUndo({ crossed: [], failed: err instanceof Error ? err.message : "Couldn’t do that. Try again in a moment." });
      void queryClient.invalidateQueries({ queryKey: CALENDAR_IDEAS_KEY });
    }).finally(() => setIdeaBusy(null));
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
      if (entry.kind === "named") {
        setSnoozed(entry.key, false);
        void unsnooze(entry.key).finally(() => void queryClient.invalidateQueries({ queryKey: SNOOZES_KEY }));
      }
      if (entry.kind === "setup") { pendingSetup.current.delete(entry.id); setup.unhideHere(entry.id); }
      if (entry.kind === "idea") {
        const id = entry.id;
        reads.push(actOnIdea(id, "undo", getResolvedTimeZone()).then(() => setIdeaDone(id, false), () => {
          showUndo({ crossed: [], failed: "Couldn’t undo that. Change it in Kids or Tasks." });
        }).finally(() => void queryClient.invalidateQueries({ queryKey: CALENDAR_IDEAS_KEY })));
      }
    }
    flushSetup();
    if (reads.length > 0) void Promise.allSettled(reads).finally(() => void queryClient.invalidateQueries({ queryKey: activityKey }));
  };

  const markAllRead = useMutation({
    mutationFn: async () => {
      // Home's own rows too: read like the rest, back at their next 9 AM if still true.
      const named = canReadNamed ? needsLook.filter(row => !snoozed.has(row.id)) : [];
      await Promise.all([markReadUpTo(null), ...named.map(row => readNamed(row.id))]);
    },
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: activityKey });
      const before = queryClient.getQueryData<ActivityFeed>(activityKey);
      closePushes([...(before?.items ?? []).map(item => item.pushTag), ...needsLook.map(row => row.pushTag)]);
      if (before) queryClient.setQueryData<ActivityFeed>(activityKey, { ...before, items: [], unreadCount: 0, hasEarlier: true });
      const hidden = canReadNamed ? needsLook.map(row => row.id) : [];
      for (const key of hidden) setSnoozed(key, true);
      return { before, hidden };
    },
    // Archive now, not on the next visit: the next load starts from the new read time.
    onSuccess: () => {
      keepFrom.current = null;
      void queryClient.invalidateQueries({ queryKey: activityKey });
    },
    onError: (_err, _vars, context) => {
      if (context?.before) queryClient.setQueryData(activityKey, context.before);
      for (const key of context?.hidden ?? []) setSnoozed(key, false);
    },
  });

  // ── What's listed
  const items = (feed?.items ?? []).filter(item => readHere.get(item.id) !== noticedOf(item));
  const namedShown = needsLook.filter(row => !snoozed.has(row.id));
  const needing = [
    ...namedShown.map(row => ({ type: "row" as const, row })),
    // An older "Not today" still hides its item until it runs out.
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
  const unread = items.filter(item => item.unread).length + (canReadNamed ? namedShown.filter(row => !keptNamed.has(row.id)).length : 0);

  // Seen: once the list has been on screen a moment, what it shows is read,
  // "Needs a look" too (up to the newest item shown, so anything arriving or
  // coming back later is still new). It waits while any of them is folded
  // behind "Show more". What was read stays on screen until the next visit.
  const listRef = useRef<HTMLElement>(null);
  const seenUpTo = useRef<string | null>(null);
  const visibleUnread = items.filter(item => item.unread && (item.needsAction ? !snoozed.has(`activity:${item.id}`) : true));
  const namedUnread = canReadNamed ? namedShown.filter(row => !keptNamed.has(row.id)) : [];
  const allNewShown = visibleUnread.every(item => shownNew.includes(item) || shownNeeds.some(entry => entry.type === "item" && entry.item === item))
    && namedUnread.every(row => shownNeeds.some(entry => entry.type === "row" && entry.row.id === row.id));
  const newestUnread = allNewShown
    ? visibleUnread.reduce<string | null>((newest, item) => (!newest || noticedOf(item) > newest ? noticedOf(item) : newest), null)
    : null;
  const seenUnreadItems = useRef<ActivityItem[]>([]);
  seenUnreadItems.current = visibleUnread;
  const namedToRead = allNewShown ? namedUnread : [];
  const namedKeys = namedToRead.map(row => row.id).join(",");
  const namedRows = useRef<NeedsLookRow[]>([]);
  namedRows.current = namedToRead;
  useEffect(() => { watchPresence(); }, []);
  useEffect(() => {
    const list = listRef.current;
    const itemsDue = !!newestUnread && !(seenUpTo.current && seenUpTo.current >= newestUnread);
    if (!list || (!itemsDue && !namedKeys)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new IntersectionObserver(([entry]) => {
      clearTimeout(timer);
      if (!entry?.isIntersecting) return;
      const read = () => {
        // A screen nobody is at reads nothing: wait until someone is (visible, focused, touched lately).
        if (!isSomeoneHere()) { timer = setTimeout(read, PRESENCE_RECHECK_MS); return; }
        const rows = namedRows.current;
        closePushes([...(itemsDue ? seenUnreadItems.current.map(item => item.pushTag) : []), ...rows.map(row => row.pushTag)]);
        if (itemsDue && newestUnread) {
          seenUpTo.current = newestUnread;
          void markReadUpTo(newestUnread).catch(() => { seenUpTo.current = null; });
        }
        if (rows.length > 0) {
          setKeptNamed(before => new Set([...before, ...rows.map(row => row.id)]));
          for (const row of rows) void readNamed(row.id).catch(() => undefined);
        }
      };
      timer = setTimeout(read, SEEN_AFTER_MS);
    }, { threshold: 0.25 });
    observer.observe(list);
    return () => { clearTimeout(timer); observer.disconnect(); };
  }, [newestUnread, namedKeys]);

  const historyLink = (
    <Link href="/activity" className="inline-flex min-h-11 shrink-0 sm:min-h-10 items-center gap-0.5 rounded-lg px-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">
      Archive <ChevronRight className="h-4 w-4" aria-hidden />
    </Link>
  );
  const undoLine = undo && <UndoLine undo={undo} onUndo={undoAll} />;
  const total = notifications.length + ideas.length + setup.shown.length;
  // Read but not over: activity in the Archive's "Still happening", and Home's own rows read until they come back.
  const stillGoing = (feed?.stillHappening ?? 0) + needsLook.filter(row => snoozed.has(row.id)).length;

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
            <CircleCheck className="h-4 w-4 text-primary" aria-hidden />
            {stillGoing > 0 ? (
              <span>
                All caught up ·{" "}
                <Link href="/activity" className="inline-flex min-h-11 items-center font-medium underline-offset-2 sm:min-h-10 hover:text-foreground hover:underline" aria-label={`${caughtUpLine(stillGoing)}: open the Archive`}>
                  {stillGoing} still happening
                </Link>
              </span>
            ) : caughtUpLine(0)}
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
          {notifications.length + ideas.length > 0 && (
            <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-semibold tabular-nums text-primary" aria-label={`${notifications.length + ideas.length} to look at`}>{notifications.length + ideas.length}</span>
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
                onOpen={() => opened({ row: entry.row })}
                lead={<IconLead quiet={entry.row.quiet}><entry.row.icon className="h-4 w-4" /></IconLead>}
                onSwipe={canReadNamed ? () => markNamedRead(entry.row) : undefined}
                action={canReadNamed ? <ReadButton label={entry.row.text} onClick={() => markNamedRead(entry.row)} /> : null}
              >
                <span className="break-words">{entry.row.text}</span>
              </Row>
            ) : (
              <Row
                key={entry.item.id}
                href={entry.item.link}
                onOpen={() => opened({ item: entry.item })}
                lead={<Avatar item={entry.item} />}
                meta={entry.item.at}
                onSwipe={canMark ? () => markRead(entry.item) : undefined}
                action={canMark ? <ReadButton label={`${entry.item.mine ? "You" : entry.item.actorName} ${entry.item.text}`} onClick={() => markRead(entry.item)} /> : null}
              >
                <ActivityText item={entry.item} />
              </Row>
            ))}
          </Group>
        )}
        {ideas.length > 0 && (
          <Group title="Get ready" divided={shownNeeds.length > 0}>
            {ideas.map(idea => (
              <IdeaRow key={idea.id} idea={idea} today={today} busy={ideaBusy === idea.id} disabled={ideaBusy !== null} onAct={did => actIdea(idea, did)} />
            ))}
          </Group>
        )}
        {shownNew.length > 0 && (
          <Group title="New" divided={shownNeeds.length > 0 || ideas.length > 0}>
            {shownNew.map(item => (
              <Row
                key={item.id}
                href={item.link}
                onOpen={() => opened({ item })}
                lead={<Avatar item={item} />}
                meta={item.at}
                onSwipe={canMark ? () => markRead(item) : undefined}
                action={canMark ? <ReadButton label={`${item.mine ? "You" : item.actorName} ${item.text}`} onClick={() => markRead(item)} /> : null}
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
          <Group title="Not set up yet" divided={notifications.length + ideas.length > 0}>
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
function Row({ href, lead, meta, hint, cta, action, onSwipe, onOpen, children }: {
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
  /** Opening it (following its link). */
  onOpen?: () => void;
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
      {href
        ? <ChevronRight className={`h-4 w-4 shrink-0 text-muted-foreground/70 ${cta ? "sm:hidden" : ""}`} aria-hidden />
        // Its space from sm up, so the times line up; on phones the words get it.
        : <span className="hidden w-4 shrink-0 sm:block" aria-hidden />}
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
        <Link href={href} onClick={onOpen} className="block min-w-0 flex-1 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
          {body}
        </Link>
      ) : <div className="min-w-0 flex-1">{body}</div>}
      {/* One width from sm up, so times, arrows and buttons line up across the groups;
          kept even with no button (before its migration). */}
      <div className="flex min-w-2 shrink-0 items-center justify-center pr-1.5 sm:w-[5.25rem]">{action}</div>
    </li>
  );
}

/**
 * A "Get ready" idea: what to do, then "Cabin trip tomorrow · for Holden &
 * Daphne", then its buttons on their own line (they don't fit beside the words
 * on a phone). The one that fits who it's for leads.
 */
function IdeaRow({ idea, today, busy, disabled, onAct }: {
  idea: CalendarIdea;
  today: string;
  busy: boolean;
  disabled: boolean;
  onAct: (did: "chore" | "todo" | "dismiss") => void;
}) {
  const lead = primaryAction(idea);
  const button = (primary: boolean) => `inline-flex min-h-11 items-center rounded-full px-3 text-sm font-semibold sm:min-h-9 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
    primary ? "bg-primary text-primary-foreground hover:bg-primary/90" : "border border-border text-foreground hover:bg-muted"}`;
  const chore = canAddAsChore(idea) && (
    <button key="chore" type="button" className={button(lead === "chore")} disabled={disabled} onClick={() => onAct("chore")}
      aria-label={`${choreButtonLabel(idea)}: ${idea.title}`}>
      {choreButtonLabel(idea)}
    </button>
  );
  const todo = (
    <button key="todo" type="button" className={button(lead === "todo")} disabled={disabled} onClick={() => onAct("todo")}
      aria-label={`Add to-do: ${idea.title}`}>
      Add to-do
    </button>
  );
  return (
    <li className="py-2.5 pl-4 pr-2" data-testid="calendar-idea" aria-busy={busy || undefined}>
      <div className="flex items-start gap-3">
        <IconLead quiet><CalendarCheck className="h-4 w-4" /></IconLead>
        <p className="min-w-0 flex-1 text-sm leading-snug text-foreground">
          <span className="break-words font-medium">{idea.title}</span>
          <span className="block break-words text-[13px] leading-snug text-muted-foreground">{ideaHint(idea, today)}</span>
        </p>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 pl-11">
        {lead === "chore" ? [chore, todo] : [todo, chore]}
        <button type="button" disabled={disabled} onClick={() => onAct("dismiss")} aria-label={`Not needed: ${idea.title}`}
          className="inline-flex min-h-11 items-center rounded-full px-2.5 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50 sm:min-h-9 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
          Not needed
        </button>
      </div>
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

/** The check: read it now, so it's in the Archive (it comes back if it's still happening). */
function ReadButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <RowButton label={`Mark read: ${label}`} title="Mark read" onClick={onClick}>
      <span className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-border transition-colors group-hover:border-primary group-hover:bg-primary/10">
        <Check className="h-3.5 w-3.5" aria-hidden />
      </span>
    </RowButton>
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
    <PersonAvatar name={item.actorName} color={item.actorColor} className="h-8 w-8 shrink-0 text-sm font-bold shadow-[0_0_0_1px_rgba(0,0,0,0.15)]" decorative />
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
  if (only?.kind === "named") return "Marked read.";
  if (only?.kind === "setup") return "Hidden here and in Settings.";
  if (only?.kind === "idea") {
    if (only.did === "chore") return "Added to Kids → Chores, 0 stars.";
    if (only.did === "todo") return "Added to House projects.";
    return "Skipped.";
  }
  return "Marked read.";
}

/**
 * "Marked read. Undo" under the list, so the rows above never move under a
 * second tap. Sticky: with "Show more" open the list is taller than a phone,
 * so it stays at the bottom of the screen while the list is in view, and
 * settles under the list at its end. On phones it rests 8 px above the tab
 * bar (its height is --phone-tab-bar; the page's 1 rem padding adds to the
 * offset, hence the minus). From 768 px it clears the
 * assistant's "Ask HomeHub" button, which floats over the column's corner
 * until Home's column steps aside for it at 1024 px.
 */
function UndoLine({ undo, onUndo }: { undo: { crossed: Crossed[]; failed?: string }; onUndo: (crossed: Crossed[]) => void }) {
  const phoneBottom = "bottom-[calc(var(--phone-tab-bar)-0.5rem)]";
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

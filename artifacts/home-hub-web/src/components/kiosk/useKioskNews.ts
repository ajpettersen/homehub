import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { chantKey, type ChantGame } from "@/lib/kioskGameChant";
import { newsFacts } from "@/lib/kioskNewsFacts";
import { newsGame, newsOpen, newsSchoolDay, newsSwitchedOn, newsWindow } from "@/lib/kioskNewsShow";
import { listenedName, onListenedName } from "@/lib/kioskWakeName";
import type { KioskDeparture } from "./departureTimes";
import { newsCursorsNow, useGameHype } from "./kioskGameHypePlayer";
import type { KioskSummary } from "./kioskTypes";

/** So a score sent in while the family eats breakfast still makes the show. */
const ITEMS_EVERY_MS = 2 * 60_000;

/** Local work only: `window.__kioskFakeNews = true` (dev/kiosk-fake-summary.js) shows the news while the switch is off. */
function newsOn(now: number): boolean {
  return newsSwitchedOn(now) || (import.meta.env.DEV && !!(window as unknown as { __kioskFakeNews?: unknown }).__kioskFakeNews);
}

/**
 * No headlines for now (security review, 2026-12-27): a word list can't promise that one about a death or an injury
 * never reaches the kids. The teams' own games are still said.
 */
const NEWS_HEADLINES = false as boolean;

/**
 * The family news while it's on offer (lib/kioskNewsShow.ts), else null: the
 * same shape as a game with a supplied show, so the game pop-up, the button,
 * the player and the stage take it as they are (useKioskGameChant). The words
 * are put together again whenever the summary or the time changes, so a
 * cancelled event is gone from the next play, and nothing is stored. `summary`
 * is null while the screen has only its saved copy or is offline: old news
 * isn't news. Besides what was sent in (below), the one thing asked for is the
 * moderated sports headlines (GET /api/kiosk/sports-news), once a morning, only
 * inside the window.
 */
export function useKioskNews(input: {
  summary: KioskSummary | null; now: Date; schoolDay: boolean; everyoneHome: boolean;
  departures: readonly KioskDeparture[];
}): ChantGame | null {
  const { summary, now, everyoneHome, departures } = input;
  const schoolDay = newsSchoolDay(input.schoolDay, now.getTime());
  const shown = newsOn(now.getTime()) ? summary : null;
  const day = shown?.today ?? "";

  // What a parent or the assistant sent in for today, and (a yes or no, nothing more) whether the kids are done with
  // what comes first on a school morning (GET /api/kiosk/news): every two minutes, only in the morning.
  const [sent, setSent] = useState<{ day: string; ready: boolean; items: readonly unknown[] } | null>(null);
  const morning = shown !== null && now.getHours() >= 6 && now.getHours() < 11;
  useEffect(() => {
    if (!morning) return;
    let gone = false;
    const ask = () => {
      if (document.visibilityState === "hidden") return;
      void fetch(`/api/kiosk/news?timezone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`, { cache: "no-store" })
        .then(response => (response.ok ? response.json() as Promise<{ ready?: unknown; items?: unknown }> : null))
        .then(body => { if (!gone && body) setSent({ day, ready: body.ready === true, items: Array.isArray(body.items) ? body.items : [] }); })
        // The news plays without them.
        .catch(() => undefined);
    };
    ask();
    const timer = window.setInterval(ask, ITEMS_EVERY_MS);
    return () => { gone = true; window.clearInterval(timer); };
  }, [morning, day]);
  const today = sent?.day === day ? sent : null;

  const span = shown ? newsWindow({ now, schoolDay, departures, ready: today?.ready }) : null;
  const open = newsOpen(span, now.getTime());
  const until = open ? span!.until : null;

  const [headlines, setHeadlines] = useState<{ day: string; items: Array<{ headline: string }> } | null>(null);
  const asked = useRef("");
  useEffect(() => {
    if (!NEWS_HEADLINES || !open || asked.current === day) return;
    asked.current = day;
    void fetch("/api/kiosk/sports-news", { cache: "no-store" })
      .then(response => (response.ok ? response.json() as Promise<{ available?: unknown; items?: unknown }> : null))
      .then(body => {
        if (body && body.available !== false && Array.isArray(body.items)) {
          setHeadlines({ day, items: (body.items as Array<{ headline?: unknown } | null>).flatMap(item => (typeof item?.headline === "string" ? [{ headline: item.headline }] : [])).slice(0, 5) });
        }
      })
      // No headline today.
      .catch(() => undefined);
  }, [open, day]);

  const wakeName = useSyncExternalStore(onListenedName, listenedName);
  const minute = Math.floor(now.getTime() / 60_000);
  const items = today?.items;
  const fresh = useMemo(() => {
    if (!shown || until === null) return null;
    // The screen's own day only: at midnight the last summary is still yesterday's.
    if (shown.today !== now.toLocaleDateString("en-CA")) return null;
    const facts = newsFacts({ summary: { ...shown, departures: [...departures] }, now, schoolDay, everyoneHome, items, wakeName, headlines: headlines?.day === shown.today ? headlines.items : [] });
    return newsGame(facts, until, now.getTime(), newsCursorsNow(shown.today));
  }, [shown, until, minute, schoolDay, everyoneHome, headlines, items, departures, wakeName]); // eslint-disable-line react-hooks/exhaustive-deps

  // A show under way stays as it began, with its Stop, through a missed refresh; the player ends it by the window's end.
  const { playing } = useGameHype();
  const last = useRef<ChantGame | null>(null);
  const going = last.current !== null && playing === chantKey(last.current);
  if (!going) last.current = fresh;
  return last.current;
}

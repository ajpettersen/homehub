import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Newspaper, X } from "lucide-react";
import { KIOSK_TAP, KIOSK_TEXT } from "./kioskSizes";
import { kioskSheetRoot, useCloseAfter } from "./KioskMenuSheet";

// The School morning screen's "Sports news" button (owner's ask, 2026-12-14):
// ESPN's top five headlines for the household's ticker teams' leagues, from
// GET /api/kiosk/sports-news (the server fetches, caches and moderates them).
// Words only: no links, pictures or anything that opens. Five fixed rows that
// truncate, so the card never scrolls; it closes on a tap, Close, Escape, or
// by itself after a minute. Only on the morning screen, nowhere else on Home.
// Since 2026-12-15 (owner's ask) the button appears once every morning
// routine is done, and the card then opens by itself once that morning
// (`autoOpen`; remembered per day in localStorage) when Sports is on and
// there are headlines; the button stays for opening it again.

export interface SportsNewsItem { id: string; league: string; headline: string; description: string | null }

const CLOSE_AFTER_MS = 60_000;
/** Asked again when opened if the last answer is older than this (the server caches 20 minutes anyway). */
const STALE_MS = 10 * 60_000;
const ROWS = 5;

type NewsState = { available: boolean; items: SportsNewsItem[]; at: number; failed: boolean } | null;

function useSportsNews() {
  const [news, setNews] = useState<NewsState>(null);
  const alive = useRef(true);
  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/kiosk/sports-news", { cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      const body = await response.json() as { available?: unknown; items?: unknown };
      const items = Array.isArray(body.items) ? (body.items as SportsNewsItem[]).filter(item => item && typeof item.headline === "string").slice(0, ROWS) : [];
      if (alive.current) setNews({ available: body.available !== false, items, at: Date.now(), failed: false });
    } catch {
      if (alive.current) setNews(previous => ({ available: previous?.available ?? true, items: previous?.items ?? [], at: Date.now(), failed: true }));
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    void load();
    return () => { alive.current = false; };
  }, [load]);
  return { news, load };
}

/** Remembers the day the card opened by itself, so it does that once a morning (a reload doesn't repeat it). */
const POPPED_KEY = "homehub.kiosk.sportsNews.popped";
const poppedOn = () => { try { return localStorage.getItem(POPPED_KEY); } catch { return null; } };
const rememberPopped = (day: string) => { try { localStorage.setItem(POPPED_KEY, day); } catch { /* private mode: it may pop again after a reload */ } };

/**
 * The header button. Hidden when the household switched sports off in Settings.
 * `autoOpen`: the day ("YYYY-MM-DD") to open the card by itself once, while
 * nothing more important is up (the caller passes null while a timer rings,
 * the PIN pad or a camera is up); null: never by itself.
 */
export function SportsNewsButton({ glass, label = "Sports news", autoOpen = null }: { glass: string; label?: string; autoOpen?: string | null }) {
  const { news, load } = useSportsNews();
  const [open, setOpen] = useState(false);
  const due = autoOpen !== null && poppedOn() !== autoOpen;
  // Fresh headlines first: the button may have loaded them long before the last routine was ticked.
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!due || asked.current === autoOpen) return;
    asked.current = autoOpen;
    if (!news || news.failed || Date.now() - news.at > STALE_MS) void load();
  }, [due, autoOpen, news, load]);
  useEffect(() => {
    if (!due || asked.current !== autoOpen || !news || news.failed || Date.now() - news.at > STALE_MS) return;
    // Sports off or nothing to show: no card (and it may still pop later that morning if headlines come).
    if (!news.available || news.items.length === 0) return;
    rememberPopped(autoOpen!);
    setOpen(true);
  }, [due, autoOpen, news]);
  if (news && !news.available) return null;
  const show = () => {
    if (!news || news.failed || Date.now() - news.at > STALE_MS) void load();
    setOpen(true);
  };
  return (
    <>
      <button type="button" onClick={show} style={{ minHeight: KIOSK_TAP }} aria-label="Sports news: the top five headlines"
        className={`flex shrink-0 items-center gap-2 rounded-2xl px-5 active:scale-[0.98] ${glass} ${KIOSK_TEXT.button}`}>
        <Newspaper className="h-5 w-5" /> {label}
      </button>
      {open && <SportsNewsSheet news={news} onClose={() => setOpen(false)} />}
    </>
  );
}

function SportsNewsSheet({ news, onClose }: { news: NewsState; onClose: () => void }) {
  useCloseAfter(onClose, CLOSE_AFTER_MS);
  const items = news?.items ?? [];
  const message = !news ? "Loading the headlines…" : items.length === 0 ? "No sports news right now. Try again in a little while." : null;
  return createPortal(
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/35 p-6 backdrop-blur-sm"
      role="dialog" aria-modal="true" aria-label="Sports news" onClick={onClose}>
      <div className="flex h-[min(42rem,100%)] w-[min(60rem,100%)] flex-col overflow-hidden rounded-[2rem] border border-border/60 bg-background/95 p-6 text-foreground shadow-2xl">
        <div className="flex shrink-0 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/12 text-primary"><Newspaper className="h-5 w-5" /></span>
          <h2 className="min-w-0 flex-1 truncate text-2xl font-semibold">Sports news</h2>
          <span className={`hidden shrink-0 text-muted-foreground sm:block ${KIOSK_TEXT.meta}`}>From ESPN</span>
          <button type="button" onClick={onClose} aria-label="Close" style={{ minHeight: KIOSK_TAP, minWidth: KIOSK_TAP }}
            className={`flex shrink-0 items-center justify-center gap-1 rounded-2xl border-2 border-border bg-muted px-4 ${KIOSK_TEXT.button}`}>
            <X className="h-5 w-5" /> Close
          </button>
        </div>
        {message ? (
          <p className={`flex min-h-0 flex-1 items-center justify-center text-center text-muted-foreground ${KIOSK_TEXT.body}`}>{message}</p>
        ) : (
          <ol className="mt-3 grid min-h-0 flex-1 overflow-hidden" style={{ gridTemplateRows: `repeat(${ROWS}, minmax(0, 1fr))` }}>
            {items.map((item, index) => (
              <li key={item.id || index} className="flex min-h-0 min-w-0 items-center gap-4 border-b border-border/50 last:border-b-0">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-lg font-semibold tabular-nums" aria-hidden>{index + 1}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xl font-semibold leading-snug">{item.headline}</span>
                  <span className={`block truncate text-muted-foreground ${KIOSK_TEXT.meta}`}>
                    <span className="font-medium">{item.league}</span>{item.description ? ` · ${item.description}` : ""}
                  </span>
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>,
    kioskSheetRoot(),
  );
}

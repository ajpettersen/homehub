// The wall screen's Kids → Money: each kid's To split, Spend, Invest and Give
// (server: routes/kioskMoney.ts, lib/walletBuckets.ts). The screen may only
// split a kid's own To split money among their buckets, and ask (never move)
// to move unlocked Invest money to Spend; a parent says yes in the app. A
// split can be undone from this screen for 10 s (Undo in the "Nice!" sheet);
// its Give match is paid once that has passed, but Give shows it doubled at
// once (`giveComing`), and the screen looks again until it has landed.
// Invest always says when its next locked money opens ("$5.00 opens Fri,
// Jan 16"), on every screen shape, or "$X ready" once it has. It
// never spends, donates or changes settings, and money is a record only.
// Nothing scrolls: one column per kid (four a page), fixed-height rows.

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowRight, Check, ChevronLeft, ChevronRight, Coins, Heart, Loader2, Lock, ShoppingBag, Sprout, Undo2, X } from "lucide-react";
import {
  BUCKETS, NO_SPLIT, dollars, dollarsExact, fillRest, giveComingLine, giveDoneLine, investNote, leftToSplit, matchOf, openDate, opensAfter,
  splitTotal, stepAmount, stepSplit, type MoneyBucket, type Split,
} from "@/lib/moneySplit";
import { KioskAvatar } from "./KioskAvatar";
import { KIOSK_TAP, KIOSK_TEXT } from "./kioskSizes";
import { kioskSheetRoot, useCloseAfter } from "./kioskSheet";
import { PinStep } from "./GiveStars";
import { useSize } from "./kioskLayout";
import { FitBlock, FitText } from "./KioskFitText";

export interface KioskMoneyKid {
  memberId: string;
  name: string;
  color: string;
  toSplit: number;
  spend: number;
  give: number;
  invest: { invested: number; unlocked: number; askable: number; nextUnlock: { at: string; cents: number } | null };
  askedCents: number;
  /** Give money just put in here and the match coming once its Undo has passed (shown at once). */
  giveComing?: { put: number; match: number } | null;
}
export interface KioskMoneyData {
  available: boolean; canMove?: boolean;
  /** A parent's limit on moves out of Spend here: a daily cap per kid, or the exit PIN above the amount. */
  moveRule?: "none" | "cap" | "pin"; moveLimit?: number | null;
  /** Invest's interest in percent a day (0.75), compounding daily. */
  matchPct?: number; dailyPct?: number; lockDays?: number; kids: KioskMoneyKid[] }

const PER_PAGE = 4;
/** A kid's column at its narrowest, and at its widest (one kid on a wide screen stays readable). */
const COLUMN_MIN = 300;
const COLUMN_MAX = 480;
/** Gaps between columns and rows, and the card's padding (p-3 on each side). */
const GAP = 12;
const PAD = 24;
/** A money row: 76 px at most, 60 keeps the notes under Invest and Give, 48 is a finger's tap. */
const ROW_MAX = 76;
const ROW_NOTES = 60;
const PAGER = 8 + 56;

/**
 * A column's height besides its four money rows: padding (24), the header
 * (48), the four gaps under it (4 × 8), then, below the rows, the Ask
 * button (8 + 56) and the "Asked for…" line (8 + 24) when any kid has them.
 */
function columnFixed(askButton: boolean, askedLine: boolean): number {
  return 24 + 48 + 4 * 8 + (askButton ? 64 : 0) + (askedLine ? 32 : 0);
}

export interface MoneyLayout {
  cols: number;
  gridRows: number;
  perPage: number;
  pages: number;
  rowHeight: number;
  /** Too short for the Ask button under the rows: it goes in the header, and "Asked for…" under Invest. */
  inline: boolean;
  /** Too short for Back/Next under the columns as well: they go at the sides. */
  sidePager: boolean;
  /** The card's width: columns no wider than COLUMN_MAX, so a lone kid doesn't stretch across a monitor. */
  width: number;
  /** A full column's height (its tallest: Ask and "Asked for…" when any kid has them), so every page is as tall as the first. */
  columnHeight: number;
}

/** Back/Next at the sides: a 48 px arrow and a gap on each side. */
const SIDE_PAGER = 2 * (KIOSK_TAP + GAP);

/**
 * How the kids' columns fit `width` × `height`: as many columns as fit at
 * COLUMN_MIN (at most four), a second row of them when both rows still keep
 * their notes (portrait), more kids page. On a short screen the Ask button
 * moves into the header before rows go under a finger's height, and if Back
 * and Next would still squeeze the rows they move to the sides.
 */
export function moneyLayout(width: number, height: number, kids: KioskMoneyKid[]): MoneyLayout {
  const askButton = kids.some(kid => kid.invest.askable > 0 || kid.askedCents > 0);
  const askedLine = kids.some(kid => kid.askedCents > 0 && kid.invest.askable > 0);
  const plan = (gridRows: number, sidePager: boolean) => {
    const across = width - PAD - (sidePager ? SIDE_PAGER : 0);
    const fit = Math.max(1, Math.min(PER_PAGE, Math.floor((across + GAP) / (COLUMN_MIN + GAP)) || PER_PAGE));
    const cols = Math.min(fit, Math.max(1, kids.length));
    const perPage = cols * gridRows;
    const pages = Math.max(1, Math.ceil(kids.length / perPage));
    const column = (height - PAD - (pages > 1 && !sidePager ? PAGER : 0) - (gridRows - 1) * GAP) / gridRows;
    const full = Math.floor((column - columnFixed(askButton, askedLine)) / 4);
    const inline = full < KIOSK_TAP;
    const room = inline ? Math.floor((column - columnFixed(false, false)) / 4) : full;
    const rowHeight = height <= 0 ? ROW_MAX : Math.max(KIOSK_TAP, Math.min(ROW_MAX, room));
    const shownCols = Math.min(cols, kids.length);
    const columnHeight = (inline ? columnFixed(false, false) : columnFixed(askButton, askedLine)) + 4 * rowHeight;
    return { cols, gridRows, perPage, pages, rowHeight, inline, sidePager: sidePager && pages > 1, full, room, fit, columnHeight,
      width: Math.min(width, shownCols * COLUMN_MAX + (shownCols - 1) * GAP + PAD + (sidePager && pages > 1 ? SIDE_PAGER : 0)) };
  };
  const one = plan(1, false);
  const two = plan(2, false);
  const chosen = kids.length > one.fit && !two.inline && two.full >= ROW_NOTES ? two
    : one.pages > 1 && one.room < KIOSK_TAP ? plan(1, true) : one;
  const { full: _full, room: _room, fit: _fit, ...layout } = chosen;
  return layout;
}

const SHEET_CLOSE_MS = 120_000;
/** How long Undo shows after a split (the server allows a little longer, for a slow network). */
const UNDO_SHOW_MS = 10_000;
const REFRESH_MS = 60_000;
/** While a Give match is on its way (about 20 s), the screen looks again this often. */
const MATCH_REFRESH_MS = 5_000;

const LOOK: Record<MoneyBucket, { label: string; Icon: typeof ShoppingBag; tile: string; text: string }> = {
  spend: { label: "Spend", Icon: ShoppingBag, tile: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300", text: "text-emerald-800 dark:text-emerald-200" },
  invest: { label: "Invest", Icon: Sprout, tile: "bg-sky-500/15 text-sky-700 dark:text-sky-300", text: "text-sky-800 dark:text-sky-200" },
  give: { label: "Give", Icon: Heart, tile: "bg-rose-500/15 text-rose-700 dark:text-rose-300", text: "text-rose-800 dark:text-rose-200" },
};

function useKioskMoney() {
  const [data, setData] = useState<KioskMoneyData | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/kiosk/money", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setData(await response.json() as KioskMoneyData);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);
  // A match coming: look again soon, so Give shows the real match once it lands.
  const coming = !!data?.kids.some(kid => kid.giveComing);
  useEffect(() => {
    if (!coming) return;
    const timer = window.setTimeout(() => void load(), MATCH_REFRESH_MS);
    return () => window.clearTimeout(timer);
  }, [coming, data, load]);
  return { data, failed, load };
}

export function MoneySection({ glass }: { glass: string }) {
  const { data, failed, load } = useKioskMoney();
  const [page, setPage] = useState(0);
  const [splitting, setSplitting] = useState<{ kid: KioskMoneyKid; from: "split" | "spend" } | null>(null);
  const [asking, setAsking] = useState<KioskMoneyKid | null>(null);
  // The space the tab gives (measured); the card itself is only as big as its columns.
  const [ref, size] = useSize<HTMLDivElement>();
  const kids = data?.kids ?? [];
  const layout = moneyLayout(size.width, size.height, kids);
  const { cols, gridRows, perPage, pages, rowHeight, inline } = layout;
  const shown = Math.min(page, pages - 1);
  const onPage = kids.slice(shown * perPage, shown * perPage + perPage);
  const ready = !!data && data.available && kids.length > 0;
  // With pages, a short last page keeps the other pages' column width (centred, not two kids stretched across a
  // monitor) and their height, so Back and Next stay where the finger is.
  const across = Math.max(1, Math.min(cols, onPage.length));
  const columns = across < cols
    ? `repeat(${across}, calc((100% - ${(cols - 1) * GAP}px) / ${cols}))`
    : `repeat(${cols}, minmax(0, 1fr))`;
  const rows = pages > 1 ? `repeat(${gridRows}, minmax(${layout.columnHeight}px, auto))` : `repeat(${gridRows}, auto)`;
  const grid = (
    <div className="grid min-h-0 justify-center gap-3" style={{ gridTemplateColumns: columns, gridTemplateRows: rows }}>
      {onPage.map(kid => (
        <KidMoney key={kid.memberId} kid={kid} rowHeight={rowHeight} inline={inline} dailyPct={data?.dailyPct ?? 0} matchPct={data?.matchPct ?? 100} onSplit={() => setSplitting({ kid, from: "split" })}
          onMove={data?.canMove ? () => setSplitting({ kid, from: "spend" }) : null} onAsk={() => setAsking(kid)} />
      ))}
    </div>
  );
  const line = !data ? (failed ? "Money didn't load. It'll try again in a minute." : "Loading…") : "No wallets yet.";

  return (
    <div ref={ref} className="flex h-full min-h-0 w-full items-start justify-center">
      <section className={`flex max-h-full min-h-0 flex-col rounded-[1.75rem] p-3 ${glass}`} style={{ width: ready ? layout.width : "100%" }} aria-label="Money">
      {!ready || !data ? (
        <p className={`px-3 py-4 text-muted-foreground ${KIOSK_TEXT.body}`}>{line}</p>
      ) : (<>
      {layout.sidePager ? (
        <div className="flex min-h-0 items-center gap-3">
          <button type="button" onClick={() => setPage(Math.max(0, shown - 1))} disabled={shown === 0} aria-label="Back"
            className="flex h-24 w-12 shrink-0 items-center justify-center rounded-full bg-muted disabled:opacity-40"><ChevronLeft className="h-6 w-6" /></button>
          <div className="min-w-0 flex-1">
            {grid}
          </div>
          <button type="button" onClick={() => setPage(Math.min(pages - 1, shown + 1))} disabled={shown >= pages - 1} aria-label={`Next (${shown + 1} of ${pages})`}
            className="flex h-24 w-12 shrink-0 items-center justify-center rounded-full bg-muted disabled:opacity-40"><ChevronRight className="h-6 w-6" /></button>
        </div>
      ) : grid}
      {pages > 1 && !layout.sidePager && (
        <div className="mt-2 flex h-14 shrink-0 items-center justify-center gap-4">
          <button type="button" onClick={() => setPage(Math.max(0, shown - 1))} disabled={shown === 0} aria-label="Back"
            className="flex h-12 items-center gap-1 rounded-full bg-muted px-5 text-base font-semibold disabled:opacity-40"><ChevronLeft className="h-5 w-5" /> Back</button>
          <span className={`text-muted-foreground ${KIOSK_TEXT.meta}`}>{shown + 1} of {pages}</span>
          <button type="button" onClick={() => setPage(Math.min(pages - 1, shown + 1))} disabled={shown >= pages - 1} aria-label="Next"
            className="flex h-12 items-center gap-1 rounded-full bg-muted px-5 text-base font-semibold disabled:opacity-40">Next <ChevronRight className="h-5 w-5" /></button>
        </div>
      )}
      {splitting && (
        <SplitSheet key={`${splitting.kid.memberId}:${splitting.from}`} kid={splitting.kid} from={splitting.from} matchPct={data.matchPct ?? 100} lockDays={data.lockDays ?? 30}
          pinAbove={data.moveRule === "pin" && typeof data.moveLimit === "number" ? data.moveLimit : null}
          onClose={() => setSplitting(null)} onDone={() => { setSplitting(null); void load(); }} onRefresh={() => void load()} />
      )}
      {asking && (
        <AskSheet kid={asking} onClose={() => setAsking(null)} onDone={() => { void load(); }} />
      )}
      </>)}
      </section>
    </div>
  );
}

/**
 * One kid's column: To split (with Split), then Spend, Invest and Give, then
 * Ask when Invest money is unlocked. `inline` (a short screen): Ask sits in
 * the header and "Asked for…" under Invest, so the rows keep a finger's height.
 */
/**
 * A note under a money row's label, in the height that's left: it wraps and
 * gets smaller (FitBlock), and if even then it won't fit (or only below
 * NOTE_READABLE), says the shorter version. Never "…".
 */
const NOTE_READABLE = 12;

/**
 * Words that read as one stay on one line: a narrow note breaks before a
 * date, "Mom & Dad" or "match 50%", never inside them ("opens Sat, Jan" /
 * "16", "from Mom" / "& Dad"). Non-breaking spaces, so FitBlock still
 * wraps between the other words and shrinks as before.
 */
export function keepTogether(text: string): string {
  return text
    .replace(/\b(Sun|Mon|Tue|Wed|Thu|Fri|Sat), (?=(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d)/g, "$1,\u00a0")
    .replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})\b/g, "$1\u00a0$2")
    .replace(/Mom & Dad/g, "Mom\u00a0&\u00a0Dad")
    .replace(/\bmatch (\d+%)/g, "match\u00a0$1");
}

function FitNote({ full: fullText, short: shortText, height }: { full: string; short: string; height: number }) {
  const full = keepTogether(fullText);
  const short = keepTogether(shortText);
  const key = `${full}|${height}|${typeof window === "undefined" ? "" : `${window.innerWidth}x${window.innerHeight}`}`;
  const [shortFor, setShortFor] = useState<string | null>(null);
  const useShort = shortFor === key && short !== full;
  // The short version also when the whole note would be smaller than easy reading (12 px).
  const onFit = useCallback((fits: boolean, px: number) => { if (!fits || px < NOTE_READABLE) setShortFor(current => (current === key ? current : key)); }, [key]);
  return (
    <FitBlock className="h-full min-w-0 flex-1 font-medium tabular-nums" max={16} min={10} lineHeight={1.2}
      contentKey={useShort ? short : full} onFit={useShort ? undefined : onFit}>{useShort ? short : full}</FitBlock>
  );
}

function KidMoney({ kid, rowHeight, inline, dailyPct, matchPct, onSplit, onMove, onAsk }: {
  kid: KioskMoneyKid; rowHeight: number; inline: boolean; dailyPct: number; matchPct: number; onSplit: () => void;
  /** Move Spend money into Invest or Give (null until the server has migration 0132). */
  onMove: (() => void) | null; onAsk: () => void;
}) {
  const row = { height: rowHeight };
  // Under 60 px a row has room for one short line under its label: Give's
  // standing match note goes, but Invest's opening and a match on its way stay.
  const tight = rowHeight < ROW_NOTES;
  const canAsk = kid.invest.askable > 0;
  const asked = kid.askedCents > 0 ? `Asked for ${dollars(kid.askedCents)} · waiting for a parent` : null;
  const invest = investNote(kid.invest, dailyPct);
  const coming = giveComingLine(kid.giveComing);
  return (
    <article className="flex min-h-0 min-w-0 flex-col gap-2 rounded-3xl bg-background/50 p-3 dark:bg-white/5" aria-label={`${kid.name}'s money`}>
      <header className="flex h-12 shrink-0 items-center gap-3">
        <KioskAvatar memberId={kid.memberId} name={kid.name} initials={null} color={kid.color} className="h-11 w-11 shrink-0 text-base font-semibold" />
        <h3 className="min-w-0 flex-1 text-xl font-semibold"><FitText min={0.7}>{kid.name}</FitText></h3>
        {inline && canAsk && (
          <button type="button" onClick={onAsk} aria-label="Ask to move Invest money to Spend"
            className="flex h-12 shrink-0 items-center gap-1.5 rounded-full bg-sky-600 px-4 text-base font-semibold text-white active:scale-[0.98] dark:bg-sky-500 dark:text-sky-950">
            <Sprout className="h-5 w-5" aria-hidden="true" /> Ask
          </button>
        )}
      </header>

      {/* To split: the money a kid still gets to decide about. */}
      {kid.toSplit > 0 ? (
        <button type="button" onClick={onSplit}
          style={row} className={`flex shrink-0 items-center gap-3 rounded-2xl bg-amber-400/25 px-3 text-left active:scale-[0.98] dark:bg-amber-400/15`}>
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-400/40 text-amber-900 dark:text-amber-100"><Coins className="h-6 w-6" aria-hidden="true" /></span>
          <span className="min-w-0 flex-1">
            <span className={`block text-amber-900 dark:text-amber-100 ${KIOSK_TEXT.label}`}>To split</span>
            <FitText className={`font-semibold tabular-nums ${tight ? "text-xl leading-6" : "text-2xl"}`} min={0.6}>{dollarsExact(kid.toSplit)}</FitText>
          </span>
          <span className="flex h-12 shrink-0 items-center gap-1 rounded-full bg-primary px-4 text-base font-semibold text-primary-foreground">Split <ArrowRight className="h-5 w-5" aria-hidden="true" /></span>
        </button>
      ) : (
        <div style={row} className="flex shrink-0 items-center gap-3 rounded-2xl px-3 text-muted-foreground">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-muted"><Coins className="h-6 w-6" aria-hidden="true" /></span>
          <FitText className={`min-w-0 flex-1 ${KIOSK_TEXT.body}`} min={0.7}>Nothing to split</FitText>
        </div>
      )}

      {BUCKETS.map(bucket => {
        const { label, Icon, tile } = LOOK[bucket];
        // Give shows a match on its way at once: doubled, not 20 s later.
        const cents = bucket === "invest" ? kid.invest.invested : bucket === "give" ? kid.give + (kid.giveComing?.match ?? 0) : kid[bucket];
        // On a short screen a waiting ask takes Invest's note (it has nowhere else to go).
        const askedNote = bucket === "invest" && inline && asked;
        // Spend with money in it is a button: tap to move some into Invest or Give.
        const movable = bucket === "spend" && onMove !== null && kid.spend > 0;
        const Row = movable ? "button" : "div";
        const note = askedNote ? `Asked for ${dollars(kid.askedCents)}`
          : bucket === "invest" ? invest.full
            : bucket === "give" && coming ? coming
              : bucket === "give" && !tight && matchPct > 0 ? matchLine(matchPct) : null;
        // What it says when the whole note won't fit even small: the opening without its weekday, or "Match 100%".
        const shortNote = askedNote ? note : bucket === "invest" ? invest.short
          : coming ? `+${dollars(kid.giveComing?.match ?? 0)} from Mom & Dad` : `Match ${matchPct}%`;
        // The note under the label gets the rest of the row's height: it wraps and gets smaller to fit, never "…".
        // A tight row's label takes one 24 px line, so a one-line note still fits under it.
        const oneLineLabel = !!askedNote || (tight && !!note);
        const noteHeight = Math.max(20, rowHeight - (oneLineLabel ? 24 : 28) - 4);
        return (
          <Row key={bucket} style={row} {...(movable ? { type: "button" as const, onClick: onMove!, "aria-label": `Move ${kid.name}'s Spend money to Invest or Give` } : {})}
            className={`flex shrink-0 items-center gap-3 rounded-2xl px-3 text-left ${movable ? "bg-emerald-500/10 active:scale-[0.98]" : ""}`}>
            <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${tile}`}><Icon className="h-6 w-6" aria-hidden="true" /></span>
            <span className="min-w-0 flex-1">
              <FitText className={`text-lg font-semibold ${oneLineLabel ? "leading-6" : ""}`} min={0.75}>{label}</FitText>
              {note && (
                <span className={`flex items-start gap-1 ${bucket === "give" && coming ? "font-semibold text-rose-800 dark:text-rose-200" : "text-muted-foreground"}`} style={{ height: noteHeight }}>
                  {!askedNote && bucket === "invest" && kid.invest.nextUnlock && <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                  <FitNote full={note} short={shortNote ?? note} height={noteHeight} />
                </span>
              )}
            </span>
            <FitText className="max-w-[55%] shrink-0 text-xl font-semibold tabular-nums" min={0.6}>{dollarsExact(cents)}</FitText>
            {movable && <ArrowRight className="-ml-1 h-5 w-5 shrink-0 text-emerald-700 dark:text-emerald-300" aria-hidden="true" />}
          </Row>
        );
      })}

      {!inline && asked && canAsk && (
        <FitBlock className="mt-auto h-6 shrink-0 text-center font-medium text-muted-foreground" max={16} min={10} lineHeight={1.2}>{asked}</FitBlock>
      )}
      {!inline && (canAsk || asked) && (
        <div className={`${asked && canAsk ? "" : "mt-auto "}flex h-14 shrink-0 items-center`}>
          {canAsk ? (
            <button type="button" onClick={onAsk}
              className="flex h-12 w-full min-w-0 items-center justify-center gap-2 rounded-full bg-sky-600 px-4 text-base font-semibold text-white active:scale-[0.98] dark:bg-sky-500 dark:text-sky-950">
              <Sprout className="h-5 w-5 shrink-0" aria-hidden="true" /> <FitText className="min-w-0" min={0.7}>Ask to move to Spend</FitText>
            </button>
          ) : (
            <FitBlock className="h-12 w-full text-center font-medium text-muted-foreground" max={16} min={10} lineHeight={1.2}>{asked}</FitBlock>
          )}
        </div>
      )}
    </article>
  );
}

/** "Mom & Dad double it" at 100%, else "Mom & Dad match 50%": the household's Give match (nothing is shown at 0%). */
export function matchLine(matchPct: number): string {
  return matchPct === 100 ? "Mom & Dad double it" : `Mom & Dad match ${matchPct}%`;
}

async function post(url: string, body: object): Promise<{ ok: true; match?: number; splitId?: string | null; undoMs?: number; matchInMs?: number } | { ok: false; error: string; needsPin?: boolean; pinLocked?: boolean }> {
  try {
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const found = await response.json().catch(() => null) as { error?: string; needsPin?: boolean; match?: number; splitId?: string | null; undoMs?: number; matchInMs?: number } | null;
    if (!response.ok) {
      return {
        ok: false, error: found?.error ?? "That didn't work. Try again.", needsPin: found?.needsPin === true,
        pinLocked: response.status === 429 && /PIN/.test(found?.error ?? ""),
      };
    }
    return { ok: true, match: found?.match, splitId: found?.splitId, undoMs: found?.undoMs, matchInMs: found?.matchInMs };
  } catch {
    return { ok: false, error: "That didn't work. Try again." };
  }
}

function Sheet({ label, onClose, children }: { label: string; onClose: () => void; children: React.ReactNode }) {
  useCloseAfter(onClose, SHEET_CLOSE_MS);
  return createPortal(
    <div data-kiosk-overlay className="fixed inset-0 z-40 flex items-center justify-center bg-black/35 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={label} onClick={onClose}>
      <div onClick={event => event.stopPropagation()} className="flex max-h-full w-[min(64rem,100%)] flex-col gap-4 overflow-hidden rounded-[2rem] border border-border/60 bg-background/95 p-6 text-foreground shadow-2xl">
        {children}
      </div>
    </div>,
    kioskSheetRoot(),
  );
}

function SheetHeader({ kid, title, onClose }: { kid: KioskMoneyKid; title: string; onClose: () => void }) {
  return (
    <div className="flex shrink-0 items-center gap-3">
      <KioskAvatar memberId={kid.memberId} name={kid.name} initials={null} color={kid.color} className="h-12 w-12 text-lg font-semibold" />
      <h2 className="min-w-0 flex-1 text-2xl font-semibold"><FitText min={0.7}>{title}</FitText></h2>
      <button type="button" onClick={onClose} aria-label="Close" style={{ minHeight: KIOSK_TAP, minWidth: KIOSK_TAP }}
        className={`flex shrink-0 items-center justify-center gap-1 rounded-2xl border-2 border-border bg-muted px-4 ${KIOSK_TEXT.button}`}>
        <X className="h-5 w-5" /> Close
      </button>
    </div>
  );
}

const STEP_BUTTON = "flex h-14 min-w-0 flex-1 items-center justify-center rounded-2xl bg-muted text-xl font-semibold tabular-nums active:scale-95 active:bg-muted/70 disabled:opacity-35";

/** Big −/+ by $1 and 25¢. */
function Stepper({ onStep, canDown, canUp, label }: { onStep: (delta: number) => void; canDown: boolean; canUp: boolean; label: string }) {
  return (
    <div className="grid w-full grid-cols-2 gap-2">
      <button type="button" className={STEP_BUTTON} disabled={!canDown} onClick={() => onStep(-100)} aria-label={`${label} minus one dollar`}>−$1</button>
      <button type="button" className={STEP_BUTTON} disabled={!canUp} onClick={() => onStep(100)} aria-label={`${label} plus one dollar`}>+$1</button>
      <button type="button" className={STEP_BUTTON} disabled={!canDown} onClick={() => onStep(-25)} aria-label={`${label} minus 25 cents`}>−25¢</button>
      <button type="button" className={STEP_BUTTON} disabled={!canUp} onClick={() => onStep(25)} aria-label={`${label} plus 25 cents`}>+25¢</button>
    </div>
  );
}

/**
 * Putting money in buckets: To split into Spend, Invest and Give, or (from
 * "spend") money already in Spend into Invest and Give. Same −/+ steps, the
 * same 10 s Undo after, and Give's match comes once that has passed.
 */
function SplitSheet({ kid, from, matchPct, lockDays, pinAbove, onClose, onDone, onRefresh }: {
  kid: KioskMoneyKid; from: "split" | "spend"; matchPct: number; lockDays: number;
  /**
   * The exit PIN once a kid's moves out of Spend in 24 hours pass this many
   * cents (a parent's choice in the app). A move that alone is over it asks
   * at once; for the running total the server answers needsPin.
   */
  pinAbove: number | null;
  onClose: () => void; onDone: () => void;
  /** Reloads the columns behind the sheet (Give doubled, the new lock). */
  onRefresh: () => void;
}) {
  const fromSpend = from === "spend";
  // The PIN step: the keypad replaces the sheet's body, and the PIN goes with the move.
  const [askPin, setAskPin] = useState<{ message: string | null } | null>(null);
  const buckets = fromSpend ? BUCKETS.filter(bucket => bucket !== "spend") : BUCKETS;
  const [split, setSplit] = useState<Split>(NO_SPLIT);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ match: number; give: number; invest: number; splitId: string | null } | null>(null);
  const [undo, setUndo] = useState<"can" | "working" | "done" | "gone">("gone");
  const [undoError, setUndoError] = useState<string | null>(null);
  const available = fromSpend ? kid.spend : kid.toSplit;
  const left = leftToSplit(split, available);
  const match = matchOf(split.give, matchPct);

  const finish = (result: { match?: number; splitId?: string | null; undoMs?: number }) => {
    const splitId = result.splitId ?? null;
    setDone({ match: result.match ?? 0, give: split.give, invest: split.invest, splitId });
    setUndo(splitId && (result.undoMs ?? 0) > 0 ? "can" : "gone");
    // The columns behind the sheet show Give doubled at once.
    doneRef.current.refresh?.();
  };

  const send = (pin?: string) => post(`/api/kiosk/money/${encodeURIComponent(kid.memberId)}/${fromSpend ? "move" : "split"}`,
    fromSpend ? { invest: split.invest, give: split.give, ...(pin ? { pin } : {}) } : split);

  const save = async () => {
    if (saving || splitTotal(split) <= 0) return;
    if (fromSpend && pinAbove !== null && splitTotal(split) > pinAbove) {
      setAskPin({ message: null });
      return;
    }
    setSaving(true);
    setError(null);
    const result = await send();
    setSaving(false);
    if (!result.ok) {
      // The parent's choice changed since the screen last looked: ask for the PIN.
      if (result.needsPin) setAskPin({ message: null });
      else setError(result.error);
      return;
    }
    finish(result);
  };

  /** The keypad's check: the move itself, with the PIN. Null when it went through. */
  const moveWithPin = async (pin: string): Promise<string | null> => {
    const result = await send(pin);
    if (result.ok) { finish(result); return null; }
    if (result.needsPin || result.pinLocked) return result.error;
    // Anything else (not enough in Spend, no PIN set…) goes back to the sheet.
    setAskPin(null);
    setError(result.error);
    return null;
  };

  // The "Nice!" sheet stays while Undo shows, then closes by itself. (A ref,
  // so the page's polling re-render doesn't restart the timers.)
  const doneRef = useRef<{ (): void; refresh?: () => void }>(onDone);
  doneRef.current = Object.assign(() => onDone(), { refresh: onRefresh });
  useEffect(() => {
    if (!done) return;
    if (undo === "can") {
      const timer = window.setTimeout(() => setUndo("gone"), UNDO_SHOW_MS);
      return () => window.clearTimeout(timer);
    }
    if (undo === "working") return;
    const timer = window.setTimeout(() => doneRef.current(), undo === "done" ? 2_500 : 3_000);
    return () => window.clearTimeout(timer);
  }, [done, undo]);

  const takeBack = async () => {
    if (!done?.splitId || undo !== "can") return;
    setUndo("working");
    setUndoError(null);
    const result = await post(`/api/kiosk/money/splits/${encodeURIComponent(done.splitId)}/undo`, {});
    if (result.ok) {
      setUndo("done");
      doneRef.current.refresh?.();
    } else {
      setUndoError(result.error);
      setUndo("gone");
    }
  };

  if (done) {
    // Give looks doubled at once; Invest says when it opens.
    const opens = done.invest > 0 ? `Your Invest ${dollars(done.invest)} opens ${openDate(opensAfter(lockDays))}.` : "";
    const message = undo === "done"
      ? `Undone. The money is back in ${fromSpend ? "Spend" : "To split"}.`
      : undoError ?? [giveDoneLine(done.give, done.match, matchPct), opens].filter(Boolean).join(" ");
    return (
      <Sheet label="Money split" onClose={onDone}>
        <div className="flex flex-col items-center gap-3 py-10 text-center">
          <span className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-700 dark:text-emerald-300">
            {undo === "done" ? <Undo2 className="h-9 w-9" /> : <Check className="h-9 w-9" />}
          </span>
          <FitText className="text-3xl font-semibold" min={0.6}>{undo === "done" ? "Okay!" : `Nice, ${kid.name}!`}</FitText>
          {/* Fixed heights: the line and the Undo button keep their space, so nothing moves when they change. */}
          <FitBlock className="h-14 w-full text-center text-muted-foreground" max={18} min={13} lineHeight={1.3}>{keepTogether(message)}</FitBlock>
          <div className="flex h-14 items-center justify-center">
            {(undo === "can" || undo === "working") && (
              <button type="button" onClick={() => void takeBack()} disabled={undo === "working"} style={{ minHeight: KIOSK_TAP }}
                className={`flex h-14 items-center gap-2 rounded-2xl border-2 border-border bg-muted px-6 disabled:opacity-60 ${KIOSK_TEXT.button}`}>
                {undo === "working" ? <Loader2 className="h-5 w-5 animate-spin" /> : <Undo2 className="h-5 w-5" />} Undo
              </button>
            )}
          </div>
        </div>
      </Sheet>
    );
  }

  if (askPin) {
    return (
      <Sheet label="A parent's PIN" onClose={onClose}>
        <SheetHeader kid={kid} title={`A parent's PIN for ${dollars(splitTotal(split))}`} onClose={onClose} />
        <MoneyPinPad message={askPin.message} onCheck={moveWithPin} onBack={() => setAskPin(null)} />
      </Sheet>
    );
  }

  return (
    <Sheet label={fromSpend ? `Move ${kid.name}'s Spend money` : `Split ${kid.name}'s money`} onClose={onClose}>
      <SheetHeader kid={kid} title={fromSpend ? `Move from Spend (${dollarsExact(available)})` : `Split ${dollarsExact(available)}`} onClose={onClose} />
      <p className={`shrink-0 ${KIOSK_TEXT.body}`}>
        {fromSpend ? "Stays in Spend" : "Left to split"}: <span className="font-semibold tabular-nums">{dollarsExact(left)}</span>
      </p>
      <div className={`grid min-h-0 gap-3 ${fromSpend ? "grid-cols-2" : "grid-cols-3"}`}>
        {buckets.map(bucket => {
          const { label, Icon, tile, text } = LOOK[bucket];
          const step = (delta: number) => setSplit(current => stepSplit(current, bucket, delta, available));
          const note = bucket === "invest"
            ? `Grows daily · opens ${openDate(opensAfter(lockDays))}`
            : bucket === "give"
              ? (matchPct > 0 ? `${matchLine(matchPct)}${match > 0 ? `: +${dollars(match)}` : ""}` : fromSpend ? "Only for giving away" : "For giving away")
              : "Yours to use";
          return (
            <div key={bucket} className="flex min-w-0 flex-col items-center gap-2 rounded-3xl border-2 border-border bg-background p-3">
              <span className="flex h-12 max-w-full items-center gap-2">
                <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${tile}`}><Icon className="h-7 w-7" aria-hidden="true" /></span>
                <FitText className={`min-w-0 text-xl font-semibold ${text}`} min={0.7}>{label}</FitText>
              </span>
              <span className="flex h-11 w-full items-center justify-center">
                <FitText className="text-[clamp(1.5rem,3.6vw,2.25rem)] font-semibold leading-[2.75rem] tabular-nums" min={0.6}>{dollarsExact(split[bucket])}</FitText>
              </span>
              <FitBlock className="h-6 w-full text-center font-medium tabular-nums text-muted-foreground max-[700px]:h-12" max={16} min={10} lineHeight={1.2}>{keepTogether(note)}</FitBlock>
              <Stepper label={label} onStep={step} canDown={split[bucket] > 0} canUp={left > 0} />
              <button type="button" disabled={left <= 0} onClick={() => setSplit(current => fillRest(current, bucket, available))}
                className="flex h-12 w-full items-center justify-center rounded-2xl border-2 border-border text-base font-semibold active:bg-muted disabled:opacity-35">
                All the rest
              </button>
            </div>
          );
        })}
      </div>
      {error && <div role="alert" className="shrink-0"><FitBlock className="max-h-14 font-semibold text-destructive" max={18} min={13}>{error}</FitBlock></div>}
      <div className="flex shrink-0 items-center gap-3">
        <button type="button" onClick={() => setSplit(NO_SPLIT)} disabled={splitTotal(split) === 0}
          className={`flex h-14 shrink-0 items-center rounded-full bg-muted px-6 disabled:opacity-40 ${KIOSK_TEXT.button}`}>Start over</button>
        <button type="button" onClick={() => void save()} disabled={saving || splitTotal(split) === 0}
          className="flex h-14 min-w-0 flex-1 items-center justify-center gap-3 rounded-full bg-primary px-6 text-xl font-semibold text-primary-foreground disabled:opacity-50">
          {saving ? <Loader2 className="h-6 w-6 animate-spin" /> : <Check className="h-6 w-6" />}
          <FitText className="min-w-0" min={0.7}>{fromSpend ? "Move it" : left > 0 && splitTotal(split) > 0 ? `Put it in (${dollars(left)} waits)` : "Put it in"}</FitText>
        </button>
      </div>
    </Sheet>
  );
}

/**
 * The exit PIN's keypad (GiveStars' PinStep, so the wake listener pauses),
 * in a box of a fixed height so the sheet doesn't jump. Compact (side by
 * side) on short screens.
 */
function MoneyPinPad({ message, onCheck, onBack }: { message: string | null; onCheck: (pin: string) => Promise<string | null>; onBack: () => void }) {
  const compact = typeof window !== "undefined" && window.innerHeight < 760;
  return (
    <div className="flex shrink-0 flex-col items-center gap-3">
      <FitBlock className="h-7 w-full shrink-0 text-center text-muted-foreground" max={18} min={12}>That's more than kids move here in a day.</FitBlock>
      <div className={`flex items-center justify-center ${compact ? "h-[16rem]" : "h-[25rem]"}`}>
        <PinStep compact={compact} message={message} check={onCheck} onUnlocked={() => {}} />
      </div>
      <button type="button" onClick={onBack} style={{ minHeight: KIOSK_TAP }}
        className={`flex h-14 shrink-0 items-center gap-2 rounded-full bg-muted px-6 ${KIOSK_TEXT.button}`}>
        <ChevronLeft className="h-5 w-5" /> Back
      </button>
    </div>
  );
}

function AskSheet({ kid, onClose, onDone }: { kid: KioskMoneyKid; onClose: () => void; onDone: () => void }) {
  const max = kid.invest.askable;
  const [amount, setAmount] = useState(max);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);

  const save = async () => {
    if (saving || amount <= 0) return;
    setSaving(true);
    setError(null);
    const result = await post(`/api/kiosk/money/${encodeURIComponent(kid.memberId)}/ask`, { amountCents: amount });
    setSaving(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setAsked(true);
    onDone();
    window.setTimeout(onClose, 3_000);
  };

  if (asked) {
    return (
      <Sheet label="Asked a parent" onClose={onClose}>
        <div className="flex flex-col items-center gap-3 py-10 text-center">
          <span className="flex h-16 w-16 items-center justify-center rounded-full bg-sky-500/20 text-sky-700 dark:text-sky-300"><Check className="h-9 w-9" /></span>
          <p className="text-3xl font-semibold">Asked!</p>
          <p className={`text-muted-foreground ${KIOSK_TEXT.body}`}>A parent will say yes or no in the HomeHub app.</p>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet label={`Ask to move ${kid.name}'s Invest money`} onClose={onClose}>
      <SheetHeader kid={kid} title="Move Invest money to Spend" onClose={onClose} />
      <p className={`shrink-0 text-muted-foreground ${KIOSK_TEXT.body}`}>
        {dollarsExact(max)} is unlocked. Money you leave in Invest keeps growing.
      </p>
      <div className="mx-auto flex w-[min(26rem,100%)] flex-col items-center gap-3">
        <FitText className="text-5xl font-semibold tabular-nums" min={0.6}>{dollarsExact(amount)}</FitText>
        <Stepper label="Amount" onStep={delta => setAmount(current => stepAmount(current, delta, max))} canDown={amount > 0} canUp={amount < max} />
      </div>
      {error && <div role="alert" className="shrink-0"><FitBlock className="max-h-14 font-semibold text-destructive" max={18} min={13}>{error}</FitBlock></div>}
      <button type="button" onClick={() => void save()} disabled={saving || amount <= 0}
        className="flex h-14 shrink-0 items-center justify-center gap-3 rounded-full bg-primary px-6 text-xl font-semibold text-primary-foreground disabled:opacity-50">
        {saving ? <Loader2 className="h-6 w-6 animate-spin" /> : <Check className="h-6 w-6" />} Ask a parent
      </button>
    </Sheet>
  );
}

import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetWalletsQueryKey } from "@workspace/api-client-react";
import { AlertTriangle, Check, Coins, Heart, Landmark, Lock, Monitor, Plus, Settings2, ShoppingBag, Sprout, TrendingUp, X } from "lucide-react";
import { PersonAvatar } from "@/components/PersonAvatar";
import { getResolvedTimeZone } from "@/lib/dateOnly";
import {
  BUCKETS, dailyRate, dollarsExact, matchOf, moveAmountAfterSwitch, moveIntro, openDate, opensAfter, shortDate, taxPreview, thirtyDayPercent,
  type MoneyBucket, type OpenLot,
} from "@/lib/moneySplit";

// Kids → Wallet with Spend, Invest and Give (server: routes/walletBuckets.ts,
// lib/walletBuckets.ts). Money that comes in waits in To split until a kid
// (here or at the wall screen) or a parent splits it. Invest is locked for
// a while after each deposit and earns interest every day (compounding);
// each locked deposit is listed with the day it opens. Give is matched by
// the parents (a match still on its way from the wall screen shows at once)
// and only leaves as a donation a parent records. Invest calls out what it
// has earned (green, with its daily rate). From migration 0146: moving
// opened Invest money to Spend pays a tax on its growth (shown before the
// move and on a kid's ask), moving it to Give is tax-free, and from 2027 a
// yearly tax on chore and star money (less the kid's own donations) is
// billed from Spend each Dec 31; each card shows this year's so far and how
// it's worked out. Money is a record only: nothing pays anyone. Before
// migration 0131 the server says it isn't available and the old wallet
// list (`fallback`) shows instead.

/** A history line; a week of daily interest is one line, `from` its first day. */
interface History { id: string; at: string; cents: number; bucket: "split" | MoneyBucket; text: string; from?: string }
interface Kid {
  memberId: string; name: string; color: string;
  total: number; toSplit: number; spend: number; give: number;
  invest: {
    invested: number; unlocked: number; askable: number; nextUnlock: { at: string; cents: number } | null;
    /** Each locked deposit (interest included), soonest first. */
    locked?: Array<{ at: string; cents: number }>; lockedCount?: number;
    /** What Invest has earned and still holds. */
    growth?: number;
    /** The opened money a move would take next, oldest first (to show a move's tax first). */
    open?: OpenLot[];
  };
  askedCents: number;
  /** This year's yearly tax so far, and how it's worked out (null before 2027 or migration 0146). */
  taxesSoFar?: { year: number; earned: number; donated: number; taxable: number; ratePct: number; cents: number } | null;
  /** Give money put in at the wall screen and its match, still waiting out the Undo there. */
  giveComing?: { put: number; match: number } | null;
  history: History[];
}
/** Invest's interest is a rate a day (0.75 = 0.75% a day), compounding daily. */
interface Settings {
  investDailyPct: number; investLockDays: number; giveMatchPct: number; starsEvery: number | null;
  /** Percent of the growth in Invest money moved to Spend, and of a year's chore and star money (0 = off). */
  investTaxPct?: number; incomeTaxPct?: number;
}
interface Ask {
  id: string; memberId: string; memberName: string; amountCents: number; source: string; createdAt: string;
  /** What approving it now would take as tax on its growth (worked out again on approval). */
  taxCents?: number; growthCents?: number;
}
/** The wall screen's limit on moves out of Spend (the app is never limited). */
interface WallMoves { rule: "none" | "cap" | "pin"; limitCents: number | null; hasExitPin: boolean }
interface Data {
  available: boolean; canManage?: boolean; canMoveFromSpend?: boolean; wallMoves?: WallMoves; settings?: Settings;
  /** Daily interest is switched on (migration 0137): until then the rate can't be changed. */
  dailyInterest?: boolean;
  /** Taxes and moving Invest money to Give (migration 0146). */
  taxes?: boolean;
  centsPerPoint?: number | null; kids: Kid[]; asks: Ask[];
}

/** "Jan 5", or "Jan 5 – 11" / "Jan 29 – Feb 4" for a week of interest folded into one line. */
function historyDate(line: History): string {
  const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  if (!line.from || day(line.from) === day(line.at)) return day(line.at);
  const from = new Date(line.from);
  const to = new Date(line.at);
  const sameMonth = from.getMonth() === to.getMonth() && from.getFullYear() === to.getFullYear();
  return `${day(line.from)} – ${sameMonth ? to.getDate() : day(line.at)}`;
}

/** How many locked deposits a card lists before "Show all". */
const LOCKED_SHOWN = 4;

const inputClass = "w-full bg-background border-2 border-border rounded-xl px-3 py-2 min-h-11 text-sm font-medium focus:outline-none focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all";
const primaryButton = "inline-flex items-center justify-center gap-2 min-h-11 px-4 rounded-xl bg-primary text-primary-foreground font-bold text-sm shadow-sm hover:bg-primary/90 transition-colors disabled:opacity-50";
const quietButton = "inline-flex items-center justify-center gap-2 min-h-11 px-3 rounded-xl bg-muted text-foreground font-bold text-sm hover:bg-foreground hover:text-background transition-colors disabled:opacity-50";
const label = "text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2 block";
/** A bucket tile's button: a label too long for a narrow tile wraps to two even, centred lines. */
const tileButton = "mt-1.5 w-full py-1.5 leading-tight text-balance";

const LOOK: Record<MoneyBucket | "split", { name: string; Icon: typeof Coins; tile: string }> = {
  split: { name: "To split", Icon: Coins, tile: "bg-amber-400/25 text-amber-800 dark:text-amber-200" },
  spend: { name: "Spend", Icon: ShoppingBag, tile: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" },
  invest: { name: "Invest", Icon: Sprout, tile: "bg-sky-500/15 text-sky-700 dark:text-sky-300" },
  give: { name: "Give", Icon: Heart, tile: "bg-rose-500/15 text-rose-700 dark:text-rose-300" },
};

/** "12.50" → 1250; anything else null. */
function toCents(text: string): number | null {
  if (!/^\d{0,6}(\.\d{0,2})?$/.test(text.trim()) || text.trim() === "" || text.trim() === ".") return null;
  const cents = Math.round(Number(text) * 100);
  return Number.isFinite(cents) ? cents : null;
}

async function send(method: string, url: string, body: object): Promise<string | null> {
  const result = await sendFor(method, url, body);
  return result.ok ? null : result.error;
}

/** Like `send`, with the answer's numbers (a move's tax). */
async function sendFor(method: string, url: string, body: object): Promise<{ ok: true; found: Record<string, unknown> } | { ok: false; error: string }> {
  try {
    const response = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const found = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (response.ok) return { ok: true, found: found ?? {} };
    return { ok: false, error: typeof found?.error === "string" ? found.error : "Couldn't save. Please try again." };
  } catch {
    return { ok: false, error: "Couldn't save. Please try again." };
  }
}

/** "$10.30 landed in Spend after $0.10 tax on growth", from a move's or approval's answer; null with no tax. */
function taxedLine(found: Record<string, unknown>): string | null {
  const tax = typeof found.taxCents === "number" ? found.taxCents : 0;
  const landed = typeof found.landedCents === "number" ? found.landedCents : null;
  if (tax <= 0 || landed === null) return null;
  return `${dollarsExact(landed)} landed in Spend after ${dollarsExact(tax)} tax on growth.`;
}

/** "25% of $48.00 earned, less $6.00 donated": how a year's tax so far is worked out. */
function yearTaxWorking(tax: NonNullable<Kid["taxesSoFar"]>): string {
  const less = tax.donated > 0 ? `, less ${dollarsExact(tax.donated)} donated` : "";
  return `${tax.ratePct}% of ${dollarsExact(tax.earned)} earned from chores and stars${less}`;
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-foreground/20 backdrop-blur-sm animate-in fade-in duration-200" role="dialog" aria-modal="true" aria-label={title}>
      <div className="bg-card w-full max-w-md max-h-full overflow-y-auto rounded-[2rem] shadow-2xl border-2 border-border animate-in zoom-in-95 duration-300">
        <div className="px-6 py-4 border-b border-border/50 flex items-center justify-between gap-3 bg-muted/30">
          <h2 className="font-serif text-xl font-bold text-foreground min-w-0 break-words">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="w-11 h-11 shrink-0 rounded-full flex items-center justify-center hover:bg-muted text-muted-foreground transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-6">{children}</div>
      </div>
    </div>
  );
}

function MoneyInput({ value, onChange, autoFocus = false, id }: { value: string; onChange: (value: string) => void; autoFocus?: boolean; id?: string }) {
  return (
    <div className="relative">
      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground font-bold">$</span>
      <input id={id} autoFocus={autoFocus} inputMode="decimal" value={value} onChange={e => onChange(e.target.value)} className={`${inputClass} pl-7 tabular-nums`} placeholder="0.00" />
    </div>
  );
}

export function KidsMoney({ isParent, activeMemberId, fallback }: { isParent: boolean; activeMemberId: string | null; fallback: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  const [modal, setModal] = useState<{ kind: "split" | "move" | "fromSpend" | "donate" | "manual"; kid: Kid } | { kind: "settings" } | { kind: "wallMoves" } | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  // What an approval took as tax (it can differ from the estimate: interest, or other moves, in between).
  const [askNote, setAskNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      // The page's own clock folds daily interest into weeks.
      const response = await fetch(`/api/wallet-buckets?timezone=${encodeURIComponent(getResolvedTimeZone())}`, { cache: "no-store" });
      if (!response.ok) throw new Error();
      setData(await response.json() as Data);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const done = () => {
    setModal(null);
    void load();
    void queryClient.invalidateQueries({ queryKey: getGetWalletsQueryKey() });
  };

  if (failed && !data) {
    return (
      <div className="rounded-3xl border-2 border-destructive/20 bg-destructive/5 p-4 flex items-center gap-3">
        <AlertTriangle className="text-destructive w-5 h-5 shrink-0" />
        <p className="text-sm font-medium text-destructive flex-1">Failed to load wallets.</p>
        <button onClick={() => void load()} className="text-xs min-h-11 px-3 font-bold border border-destructive/30 rounded-lg hover:bg-destructive/10">Retry</button>
      </div>
    );
  }
  if (!data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (!data.available) return <>{fallback}</>;

  const manage = isParent && !!data.canManage;
  const kids = isParent ? data.kids : data.kids.filter(kid => kid.memberId === activeMemberId);
  const settings = data.settings!;
  const taxes = !!data.taxes;
  const decide = async (ask: Ask, approve: boolean) => {
    const result = await sendFor("POST", `/api/invest-requests/${encodeURIComponent(ask.id)}/${approve ? "approve" : "decline"}`, {});
    setAskError(result.ok ? null : result.error);
    setAskNote(result.ok && approve ? taxedLine(result.found) : null);
    done();
  };

  return (
    <div className="space-y-4">
      {manage && data.asks.length > 0 && (
        <section className="rounded-3xl border-2 border-sky-500/30 bg-sky-500/5 p-4" aria-label="Asks to move Invest money">
          <h3 className="font-bold text-foreground mb-2">Waiting for you</h3>
          <ul className="divide-y divide-border">
            {data.asks.map(ask => (
              <li key={ask.id} className="flex flex-wrap items-center gap-3 py-2">
                {/* At least 16rem wide, so on phones the buttons wrap below rather than squeeze the words. */}
                <p className="min-w-0 flex-1 basis-64 text-sm">
                  <span className="font-bold">{ask.memberName}</span> asked to move {dollarsExact(ask.amountCents)} from Invest to Spend
                  {ask.taxCents && ask.taxCents > 0 ? (
                    <span className="block text-xs text-muted-foreground">
                      About {dollarsExact(ask.taxCents)} tax on the {dollarsExact(ask.growthCents ?? 0)} it earned, so {dollarsExact(ask.amountCents - ask.taxCents)} lands in Spend.
                      {" "}Worked out again when you approve.
                    </span>
                  ) : null}
                </p>
                {/* The two buttons wrap together. */}
                <div className="flex shrink-0 gap-3">
                  <button className={primaryButton} onClick={() => void decide(ask, true)}><Check className="h-4 w-4" /> Approve</button>
                  <button className={quietButton} onClick={() => void decide(ask, false)}>Decline</button>
                </div>
              </li>
            ))}
          </ul>
          {askError && <p role="alert" className="mt-2 text-sm font-semibold text-destructive">{askError}</p>}
        </section>
      )}
      {manage && askNote && (
        <p role="status" className="rounded-2xl bg-muted/50 px-4 py-2 text-sm font-semibold text-foreground">{askNote}</p>
      )}

      {kids.length === 0 ? (
        <p className="text-muted-foreground">No wallets yet.</p>
      ) : (
        // One card a row until 1024 px: beside the sidebar, two would cut off bucket names and amounts.
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2 xl:grid-cols-3 lg:gap-4 items-start">
          {kids.map(kid => (
            <KidCard key={kid.memberId} kid={kid} manage={manage} canSplit={manage || kid.memberId === activeMemberId} isParent={isParent}
              canMoveFromSpend={manage && !!data.canMoveFromSpend} dailyPct={settings.investDailyPct} canGiveFromInvest={taxes}
              onOpen={kind => setModal({ kind, kid })} />
          ))}
        </div>
      )}

      {manage && (
        <section className="rounded-3xl border-2 border-border bg-card p-4 flex flex-wrap items-center gap-3">
          <Settings2 className="h-5 w-5 text-muted-foreground shrink-0" aria-hidden="true" />
          <p className="min-w-0 flex-1 basis-64 text-sm text-muted-foreground">
            Invest earns <span className="font-bold text-foreground">{dailyRate(settings.investDailyPct)}</span>
            {thirtyDayPercent(settings.investDailyPct) ? <> (about {thirtyDayPercent(settings.investDailyPct)}% every 30 days)</> : null}, added every day.
            {" "}Locked for {settings.investLockDays} {settings.investLockDays === 1 ? "day" : "days"} after it goes in.
            {" "}Give is matched <span className="font-bold text-foreground">{settings.giveMatchPct}%</span>.
            {" "}{settings.starsEvery && data.centsPerPoint
              ? <>Every <span className="font-bold text-foreground">{settings.starsEvery} stars</span> become {dollarsExact(settings.starsEvery * data.centsPerPoint)}.</>
              : "Stars don't turn into money by themselves."}
            {taxes && <>{" "}{taxSummary(settings)}</>}
          </p>
          <button className={quietButton} onClick={() => setModal({ kind: "settings" })}>Change</button>
        </section>
      )}

      {manage && data.canMoveFromSpend && data.wallMoves && (
        <section className="rounded-3xl border-2 border-border bg-card p-4 flex flex-wrap items-center gap-3">
          <Monitor className="h-5 w-5 text-muted-foreground shrink-0" aria-hidden="true" />
          <p className="min-w-0 flex-1 basis-64 text-sm text-muted-foreground">
            Moving Spend money at the wall screen: <span className="font-bold text-foreground">{wallMovesText(data.wallMoves)}</span>.
          </p>
          <button className={quietButton} onClick={() => setModal({ kind: "wallMoves" })}>Change</button>
        </section>
      )}

      {modal?.kind === "split" && <SplitModal kid={modal.kid} matchPct={settings.giveMatchPct} lockDays={settings.investLockDays} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === "fromSpend" && <FromSpendModal kid={modal.kid} matchPct={settings.giveMatchPct} lockDays={settings.investLockDays} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === "move" && <MoveModal kid={modal.kid} canGive={taxes} taxPct={settings.investTaxPct ?? 0} matchPct={settings.giveMatchPct} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === "donate" && <DonateModal kid={modal.kid} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === "manual" && <ManualModal kid={modal.kid} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === "wallMoves" && data.wallMoves && <WallMovesModal current={data.wallMoves} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === "settings" && <SettingsModal settings={settings} dailyReady={data.dailyInterest !== false} taxReady={taxes} centsPerPoint={data.centsPerPoint ?? null} onClose={() => setModal(null)} onDone={done} />}
    </div>
  );
}

/** "Moving Invest money to Spend pays 25% tax on what it earned (Give is tax-free). Yearly tax: …" */
function taxSummary(settings: Settings): string {
  const growth = settings.investTaxPct ?? 0;
  const year = settings.incomeTaxPct ?? 0;
  const first = growth > 0 ? `Moving Invest money to Spend pays ${growth}% tax on what it earned (Give is tax-free).` : "No tax on Invest growth.";
  const second = year > 0 ? `Yearly tax: ${year}% of chore and star money, less donations, billed from Spend each Dec 31 (from 2027).` : "No yearly tax.";
  return `${first} ${second}`;
}

function KidCard({ kid, manage, canSplit, isParent, canMoveFromSpend, dailyPct, canGiveFromInvest, onOpen }: {
  kid: Kid; manage: boolean; canSplit: boolean; isParent: boolean; canMoveFromSpend: boolean;
  /** Invest's daily rate, called out with what it has earned. */
  dailyPct: number;
  /** Opened Invest money can also go to Give (migration 0146). */
  canGiveFromInvest: boolean;
  onOpen: (kind: "split" | "move" | "fromSpend" | "donate" | "manual") => void;
}) {
  const [allLocked, setAllLocked] = useState(false);
  // What's ready now; each locked deposit is listed under the buckets with the day it opens.
  const investLine = kid.invest.unlocked > 0 ? `${dollarsExact(kid.invest.unlocked)} ready now`
    : kid.invest.nextUnlock ? `Opens ${shortDate(kid.invest.nextUnlock.at)}` : kid.invest.invested > 0 ? "Ready now" : "Nothing invested yet";
  const locked = kid.invest.locked ?? (kid.invest.nextUnlock ? [kid.invest.nextUnlock] : []);
  const lockedCount = kid.invest.lockedCount ?? locked.length;
  const shownLocked = allLocked ? locked : locked.slice(0, LOCKED_SHOWN);
  const coming = kid.giveComing && kid.giveComing.match > 0 ? kid.giveComing : null;
  const growth = kid.invest.growth ?? 0;
  // Only once there's something to keep for it ("Owes" below Spend covers a bill already taken).
  const taxes = kid.taxesSoFar && kid.taxesSoFar.ratePct > 0 && kid.taxesSoFar.cents > 0 ? kid.taxesSoFar : null;
  return (
    <section className="@container bg-card border-2 border-border p-3 lg:p-4 rounded-3xl shadow-sm min-w-0" aria-label={`${kid.name}'s wallet`}>
      <div className="flex items-center gap-2.5">
        <PersonAvatar memberId={kid.memberId} name={kid.name} color={kid.color} label={kid.name.charAt(0)} className="w-10 h-10 shrink-0 font-bold text-base shadow-sm" decorative />
        <h3 className="min-w-0 flex-1 font-bold text-foreground truncate">{isParent ? kid.name : "My wallet"}</h3>
        <span className={`shrink-0 font-serif text-2xl font-bold tabular-nums ${kid.total < 0 ? "text-destructive" : "text-foreground"}`}>{dollarsExact(kid.total)}</span>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2">
        {(["split", ...BUCKETS] as const).map(bucket => {
          const { name, Icon, tile } = LOOK[bucket];
          // A match on its way from the wall screen shows in Give at once.
          const cents = bucket === "split" ? kid.toSplit : bucket === "invest" ? kid.invest.invested : bucket === "give" ? kid.give + (coming?.match ?? 0) : kid[bucket];
          return (
            <div key={bucket} className={`min-w-0 rounded-2xl p-2.5 ${bucket === "split" && kid.toSplit > 0 ? "bg-amber-400/15" : "bg-muted/40"}`}>
              <div className="flex items-center gap-2">
                <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${tile}`}><Icon className="h-4 w-4" aria-hidden="true" /></span>
                <span className="min-w-0 truncate text-sm font-bold">{name}</span>
              </div>
              {/* A step smaller in a narrow card (three across at 1280 px), so six-figure amounts aren't cut off. */}
              <p className={`mt-1 truncate font-serif text-lg @[18rem]:text-xl font-bold tabular-nums ${cents < 0 ? "text-destructive" : ""}`}>{dollarsExact(cents)}</p>
              {bucket === "spend" && kid.spend < 0 && (
                <p className="text-xs font-semibold text-destructive break-words">Owes {dollarsExact(-kid.spend)} in taxes</p>
              )}
              {bucket === "invest" && (growth > 0 || (kid.invest.invested > 0 && dailyPct > 0)) && (
                // Two lines, and "0.75% a day" never breaks in the middle (three cards across leave a narrow tile).
                <p className="flex items-start gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                  <TrendingUp className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 break-words">
                    {growth > 0 && <><span className="block">{dollarsExact(growth)} earned</span>{" "}</>}
                    <span className="block">Growing <span className="whitespace-nowrap">{dailyRate(dailyPct)}</span></span>
                  </span>
                </p>
              )}
              {bucket === "invest" && (
                <p className="flex items-center gap-1 text-xs text-muted-foreground">
                  {kid.invest.unlocked <= 0 && kid.invest.nextUnlock && <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />}<span className="min-w-0 break-words">{investLine}</span>
                </p>
              )}
              {bucket === "give" && coming && (
                <p className="text-xs font-semibold text-rose-700 dark:text-rose-300 break-words">{dollarsExact(coming.put)} + {dollarsExact(coming.match)} from Mom &amp; Dad</p>
              )}
              {bucket === "invest" && kid.askedCents > 0 && <p className="text-xs font-semibold text-sky-700 dark:text-sky-300">Asked to move {dollarsExact(kid.askedCents)}</p>}
              {bucket === "split" && kid.toSplit > 0 && canSplit && (
                <button className={`${primaryButton} ${tileButton}`} onClick={() => onOpen("split")}>Split</button>
              )}
              {bucket === "spend" && canMoveFromSpend && kid.spend > 0 && (
                <button className={`${quietButton} ${tileButton}`} onClick={() => onOpen("fromSpend")}>Move from Spend</button>
              )}
              {bucket === "invest" && manage && kid.invest.unlocked > 0 && (
                <button className={`${quietButton} ${tileButton}`} onClick={() => onOpen("move")}>{canGiveFromInvest ? "Move to Spend or Give" : "Move to Spend"}</button>
              )}
              {bucket === "give" && manage && kid.give > 0 && (
                <button className={`${quietButton} ${tileButton}`} onClick={() => onOpen("donate")}>Record a donation</button>
              )}
            </div>
          );
        })}
      </div>

      {locked.length > 0 && (
        <div className="mt-3 rounded-2xl bg-sky-500/5 p-2.5" aria-label={`${kid.name}'s locked Invest money`}>
          <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
            <Lock className="h-3 w-3 shrink-0" aria-hidden="true" /> Locked in Invest
          </p>
          <ul className="mt-1 space-y-0.5">
            {shownLocked.map((lot, index) => (
              <li key={`${lot.at}:${index}`} className="flex items-baseline justify-between gap-3 text-sm">
                <span className="font-bold tabular-nums">{dollarsExact(lot.cents)}</span>
                <span className="min-w-0 text-right text-muted-foreground">opens {openDate(lot.at)}</span>
              </li>
            ))}
          </ul>
          {!allLocked && locked.length > LOCKED_SHOWN && (
            <button className="mt-1 min-h-11 text-sm font-bold text-primary" onClick={() => setAllLocked(true)}>Show all {lockedCount}</button>
          )}
          {allLocked && lockedCount > locked.length && (
            <p className="mt-1 text-xs text-muted-foreground">and {lockedCount - locked.length} more opening later</p>
          )}
        </div>
      )}

      {taxes && (
        <div className="mt-3 rounded-2xl bg-muted/40 p-2.5" aria-label={`${kid.name}'s taxes so far`}>
          <p className="flex items-center gap-1.5 text-sm">
            <Landmark className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 font-bold break-words">Taxes so far: {dollarsExact(taxes.cents)} · keep it in Spend</span>
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground break-words">
            {yearTaxWorking(taxes)}{taxes.taxable !== taxes.earned ? ` (${dollarsExact(taxes.taxable)} taxed)` : ""}. Paid from Spend after Dec 31, {taxes.year}.
          </p>
        </div>
      )}

      {manage && (
        <button className={`${quietButton} mt-2 w-full`} onClick={() => onOpen("manual")} aria-label={`Add or take money for ${kid.name}`}>
          <Plus className="h-4 w-4" /> Add or take money
        </button>
      )}

      {kid.history.length > 0 ? (
        <ul className="mt-3 divide-y divide-border border-t border-border">
          {kid.history.slice(0, 5).map(line => (
            <li key={line.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 py-2">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-foreground break-words">{line.text}</p>
                <p className="text-xs text-muted-foreground">{LOOK[line.bucket].name} · {historyDate(line)}</p>
              </div>
              <span className={`shrink-0 text-sm font-bold tabular-nums ${line.cents < 0 ? "text-destructive" : "text-green-600 dark:text-green-500"}`}>
                {line.cents < 0 ? "" : "+"}{dollarsExact(line.cents)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 border-t border-border pt-2.5 text-sm text-muted-foreground">No activity yet.</p>
      )}
    </section>
  );
}

function SplitModal({ kid, matchPct, lockDays, onClose, onDone }: { kid: Kid; matchPct: number; lockDays: number; onClose: () => void; onDone: () => void }) {
  const [values, setValues] = useState<Record<MoneyBucket, string>>({ spend: "", invest: "", give: "" });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const cents = Object.fromEntries(BUCKETS.map(bucket => [bucket, values[bucket].trim() === "" ? 0 : toCents(values[bucket])])) as Record<MoneyBucket, number | null>;
  const valid = BUCKETS.every(bucket => cents[bucket] !== null);
  const total = valid ? BUCKETS.reduce((sum, bucket) => sum + (cents[bucket] ?? 0), 0) : 0;
  const left = kid.toSplit - total;
  const match = matchOf(cents.give ?? 0, matchPct);
  return (
    <Modal title={`Split ${kid.name}'s ${dollarsExact(kid.toSplit)}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={async e => {
        e.preventDefault();
        if (!valid || total <= 0 || left < 0) return;
        setSaving(true);
        const failed = await send("POST", `/api/wallet-buckets/${encodeURIComponent(kid.memberId)}/split`, { spend: cents.spend, invest: cents.invest, give: cents.give });
        setSaving(false);
        if (failed) setError(failed); else onDone();
      }}>
        {BUCKETS.map((bucket, index) => (
          <div key={bucket}>
            <label className={label} htmlFor={`split-${bucket}`}>{LOOK[bucket].name}</label>
            <MoneyInput id={`split-${bucket}`} autoFocus={index === 0} value={values[bucket]} onChange={value => setValues(current => ({ ...current, [bucket]: value }))} />
            {bucket === "invest" && <p className="mt-1 text-xs text-muted-foreground">Locked for {lockDays} {lockDays === 1 ? "day" : "days"} after it goes in (opens {openDate(opensAfter(lockDays))}). It grows every day.</p>}
            {bucket === "give" && match > 0 && <p className="mt-1 text-xs font-semibold text-rose-700 dark:text-rose-300">+{dollarsExact(match)} matched by Mom &amp; Dad</p>}
          </div>
        ))}
        <p className={`text-sm font-semibold ${left < 0 ? "text-destructive" : "text-muted-foreground"}`}>
          {left < 0 ? `That's ${dollarsExact(-left)} more than there is.` : `${dollarsExact(left)} stays in To split.`}
        </p>
        {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
        <button type="submit" disabled={!valid || total <= 0 || left < 0 || saving} className={`${primaryButton} w-full`}>{saving ? "Saving…" : "Split it"}</button>
      </form>
    </Modal>
  );
}

/** A parent moves some of a kid's Spend into Invest (a new locked deposit) and/or Give (matched). */
function FromSpendModal({ kid, matchPct, lockDays, onClose, onDone }: { kid: Kid; matchPct: number; lockDays: number; onClose: () => void; onDone: () => void }) {
  const [values, setValues] = useState<{ invest: string; give: string }>({ invest: "", give: "" });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const read = (text: string) => text.trim() === "" ? 0 : toCents(text);
  const invest = read(values.invest);
  const give = read(values.give);
  const valid = invest !== null && give !== null;
  const total = valid ? invest + give : 0;
  const left = kid.spend - total;
  const match = matchOf(give ?? 0, matchPct);
  return (
    <Modal title={`Move from ${kid.name}'s Spend (${dollarsExact(kid.spend)})`} onClose={onClose}>
      <form className="space-y-4" onSubmit={async e => {
        e.preventDefault();
        if (!valid || total <= 0 || left < 0) return;
        setSaving(true);
        const failed = await send("POST", `/api/wallet-buckets/${encodeURIComponent(kid.memberId)}/move-from-spend`, { invest, give });
        setSaving(false);
        if (failed) setError(failed); else onDone();
      }}>
        <div>
          <label className={label} htmlFor="from-spend-invest">Into Invest</label>
          <MoneyInput id="from-spend-invest" autoFocus value={values.invest} onChange={value => setValues(current => ({ ...current, invest: value }))} />
          <p className="mt-1 text-xs text-muted-foreground">A new deposit, locked for {lockDays} {lockDays === 1 ? "day" : "days"} after it goes in (opens {openDate(opensAfter(lockDays))}).</p>
        </div>
        <div>
          <label className={label} htmlFor="from-spend-give">Into Give</label>
          <MoneyInput id="from-spend-give" value={values.give} onChange={value => setValues(current => ({ ...current, give: value }))} />
          <p className="mt-1 text-xs text-muted-foreground">
            {match > 0 ? <span className="font-semibold text-rose-700 dark:text-rose-300">+{dollarsExact(match)} matched by Mom &amp; Dad. </span> : null}
            Give money only leaves as a donation.
          </p>
        </div>
        <p className={`text-sm font-semibold ${left < 0 ? "text-destructive" : "text-muted-foreground"}`}>
          {left < 0 ? `That's ${dollarsExact(-left)} more than is in Spend.` : `${dollarsExact(left)} stays in Spend.`}
        </p>
        {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
        <button type="submit" disabled={!valid || total <= 0 || left < 0 || saving} className={`${primaryButton} w-full`}>{saving ? "Saving…" : "Move it"}</button>
      </form>
    </Modal>
  );
}

/**
 * A parent moves a kid's opened Invest money to Spend (paying the tax on
 * its growth, shown first) or, from migration 0146, to Give (tax-free,
 * matched). Give takes only money no ask is waiting on.
 */
/**
 * Both choices' words in one spot with only the chosen one visible, so a
 * dialog keeps the taller one's height and its toggle doesn't move when
 * switching.
 */
function Steady<T extends string>({ shown, options, children }: { shown: T; options: readonly T[]; children: (option: T) => React.ReactNode }) {
  return (
    <div className="grid">
      {options.map(option => (
        <div key={option} className={`col-start-1 row-start-1 min-w-0 ${option === shown ? "" : "invisible"}`} aria-hidden={option === shown ? undefined : true}>
          {children(option)}
        </div>
      ))}
    </div>
  );
}

function MoveModal({ kid, canGive, taxPct, matchPct, onClose, onDone }: {
  kid: Kid; canGive: boolean; taxPct: number; matchPct: number; onClose: () => void; onDone: () => void;
}) {
  type Where = "spend" | "give";
  const options: readonly Where[] = canGive ? ["spend", "give"] : ["spend"];
  const maxFor = (option: Where) => option === "give" ? kid.invest.askable : kid.invest.unlocked;
  const [to, setTo] = useState<Where>("spend");
  const [value, setValue] = useState(() => moveAmountAfterSwitch(null, kid.invest.unlocked) ?? "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const cents = toCents(value);
  const valid = cents !== null && cents > 0 && cents <= maxFor(to);
  // What a choice would move: what's typed, or for the other choice what switching would fill in.
  const amountFor = (option: Where): number | null => {
    if (option === to) return cents;
    const fill = moveAmountAfterSwitch(cents, maxFor(option));
    return fill === null ? cents : toCents(fill);
  };
  const noteFor = (option: Where): React.ReactNode => {
    const amount = amountFor(option);
    const max = maxFor(option);
    if (amount === null || amount <= 0) return null;
    if (amount > max) return max > 0 ? <>That's more than the {dollarsExact(max)} free to move.</> : null;
    if (option === "give") {
      const match = matchOf(amount, matchPct);
      return <>No tax on giving.{match > 0 ? <span className="font-semibold text-rose-700 dark:text-rose-300"> +{dollarsExact(match)} matched by Mom &amp; Dad.</span> : null}</>;
    }
    if (taxPct <= 0) return null;
    const preview = taxPreview(kid.invest.open ?? [], amount, taxPct);
    return (
      <>
        {preview.growth > 0
          ? <>{taxPct}% tax on the {dollarsExact(preview.growth)} it earned: <span className="font-bold text-foreground">{dollarsExact(preview.tax)}</span>, so {dollarsExact(amount - preview.tax)} lands in Spend.</>
          : <>No tax: this money hasn't grown yet.</>}
        {canGive ? " Give is tax-free." : ""}
      </>
    );
  };
  const hasNote = options.some(option => noteFor(option) !== null);
  const toggle = "flex-1 min-h-11 py-2 text-sm font-bold rounded-lg transition-all";
  if (result) {
    return (
      <Modal title="Moved" onClose={onDone}>
        <p className="text-sm text-foreground">{result}</p>
        <button className={`${primaryButton} mt-4 w-full`} onClick={onDone}>Done</button>
      </Modal>
    );
  }
  return (
    <Modal title={`Move ${kid.name}'s Invest money`} onClose={onClose}>
      <form className="space-y-4" onSubmit={async e => {
        e.preventDefault();
        if (!valid) return;
        setSaving(true);
        const answer = await sendFor("POST", `/api/wallet-buckets/${encodeURIComponent(kid.memberId)}/invest-to-${to}`, { amountCents: cents });
        setSaving(false);
        if (!answer.ok) { setError(answer.error); return; }
        // Spend: what the tax came to (it's worked out at the move); nothing to say without one.
        const taxed = to === "spend" ? taxedLine(answer.found) : null;
        if (taxed) setResult(taxed); else onDone();
      }}>
        {canGive && (
          <div className="flex p-1 bg-muted rounded-xl gap-1 border border-border/50" role="radiogroup" aria-label="Move it to">
            {options.map(option => (
              <button key={option} type="button" role="radio" aria-checked={to === option} onClick={() => {
                // Never leave an amount that can't move where it's going now.
                const fill = moveAmountAfterSwitch(cents, maxFor(option));
                if (fill !== null) setValue(fill);
                setTo(option);
                setError("");
              }}
                className={`${toggle} ${to === option ? "bg-card text-foreground shadow-sm" : "text-muted-foreground"}`}>
                To {LOOK[option].name}
              </button>
            ))}
          </div>
        )}
        <Steady shown={to} options={options}>
          {option => <p className="text-sm text-muted-foreground break-words">{moveIntro(option, kid.invest, kid.name)}</p>}
        </Steady>
        <MoneyInput autoFocus value={value} onChange={setValue} />
        {hasNote && (
          <Steady shown={to} options={options}>
            {option => <p className="text-xs text-muted-foreground break-words">{noteFor(option)}</p>}
          </Steady>
        )}
        {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
        <button type="submit" disabled={!valid || saving} className={`${primaryButton} w-full`}>{saving ? "Moving…" : `Move to ${LOOK[to].name}`}</button>
      </form>
    </Modal>
  );
}

function DonateModal({ kid, onClose, onDone }: { kid: Kid; onClose: () => void; onDone: () => void }) {
  const [value, setValue] = useState("");
  const [to, setTo] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const cents = toCents(value);
  const valid = cents !== null && cents > 0 && cents <= kid.give && to.trim().length > 0;
  return (
    <Modal title={`Record ${kid.name}'s donation`} onClose={onClose}>
      <form className="space-y-4" onSubmit={async e => {
        e.preventDefault();
        if (!valid) return;
        setSaving(true);
        const failed = await send("POST", `/api/wallet-buckets/${encodeURIComponent(kid.memberId)}/donate`, { amountCents: cents, to: to.trim() });
        setSaving(false);
        if (failed) setError(failed); else onDone();
      }}>
        <p className="text-sm text-muted-foreground">Give has {dollarsExact(kid.give)}. Money in Give only ever leaves as a donation.</p>
        <div>
          <label className={label}>Amount</label>
          <MoneyInput autoFocus value={value} onChange={setValue} />
        </div>
        <div>
          <label className={label} htmlFor="donate-to">Who it went to</label>
          <input id="donate-to" maxLength={60} value={to} onChange={e => setTo(e.target.value)} className={inputClass} placeholder="e.g. Food shelf" />
        </div>
        {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
        <button type="submit" disabled={!valid || saving} className={`${primaryButton} w-full`}>{saving ? "Saving…" : "Record donation"}</button>
      </form>
    </Modal>
  );
}

function ManualModal({ kid, onClose, onDone }: { kid: Kid; onClose: () => void; onDone: () => void }) {
  const [add, setAdd] = useState(true);
  const [bucket, setBucket] = useState<"split" | "spend">("split");
  const [value, setValue] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const cents = toCents(value);
  const valid = cents !== null && cents > 0 && description.trim().length > 0;
  const choose = (nextAdd: boolean) => { setAdd(nextAdd); setBucket(nextAdd ? "split" : "spend"); };
  const toggle = "flex-1 min-h-11 py-2 text-sm font-bold rounded-lg transition-all";
  return (
    <Modal title={`${add ? "Add money for" : "Take money from"} ${kid.name}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={async e => {
        e.preventDefault();
        if (!valid || cents === null) return;
        setSaving(true);
        const failed = await send("POST", `/api/wallets/${encodeURIComponent(kid.memberId)}/transactions`, {
          amountCents: add ? cents : -cents, type: add ? "manual_credit" : "manual_debit", description: description.trim(), bucket,
        });
        setSaving(false);
        if (failed) setError(failed); else onDone();
      }}>
        <div className="flex p-1 bg-muted rounded-xl gap-1 border border-border/50">
          <button type="button" onClick={() => choose(true)} className={`${toggle} ${add ? "bg-card text-foreground shadow-sm" : "text-muted-foreground"}`}>Add</button>
          <button type="button" onClick={() => choose(false)} className={`${toggle} ${!add ? "bg-card text-foreground shadow-sm" : "text-muted-foreground"}`}>Take (spent)</button>
        </div>
        <div>
          <label className={label}>Amount</label>
          <MoneyInput autoFocus value={value} onChange={setValue} />
        </div>
        <div>
          <span className={label}>{add ? "Put it in" : "Take it from"}</span>
          <div className="flex p-1 bg-muted rounded-xl gap-1 border border-border/50">
            {(["split", "spend"] as const).map(option => (
              <button key={option} type="button" onClick={() => setBucket(option)} className={`${toggle} ${bucket === option ? "bg-card text-foreground shadow-sm" : "text-muted-foreground"}`}>
                {LOOK[option].name} ({dollarsExact(option === "split" ? kid.toSplit : kid.spend)})
              </button>
            ))}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">Invest and Give can't be taken from here.</p>
        </div>
        <div>
          <label className={label} htmlFor="manual-reason">Reason</label>
          <input id="manual-reason" value={description} onChange={e => setDescription(e.target.value)} className={inputClass} placeholder={add ? "e.g. Birthday money" : "e.g. Bought a toy"} />
        </div>
        {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
        <button type="submit" disabled={!valid || saving} className={`${primaryButton} w-full`}>{saving ? "Saving…" : "Save"}</button>
      </form>
    </Modal>
  );
}

function SettingsModal({ settings, dailyReady, taxReady, centsPerPoint, onClose, onDone }: {
  settings: Settings; dailyReady: boolean;
  /** Migration 0146: until then the two taxes can't be set (none is taken). */
  taxReady: boolean;
  centsPerPoint: number | null; onClose: () => void; onDone: () => void;
}) {
  const [rate, setRate] = useState(String(settings.investDailyPct));
  // What the daily rate typed comes to over 30 days, compounding.
  const rateNumber = rate.trim() === "" ? Number.NaN : Number(rate);
  const rateOk = Number.isFinite(rateNumber) && rateNumber >= 0 && rateNumber <= 2 && /^\d*(\.\d{0,2})?$/.test(rate.trim());
  const thirty = rateOk ? thirtyDayPercent(rateNumber) : null;
  const [lock, setLock] = useState(String(settings.investLockDays));
  const [match, setMatch] = useState(String(settings.giveMatchPct));
  const [every, setEvery] = useState(settings.starsEvery ? String(settings.starsEvery) : "");
  const [growthTax, setGrowthTax] = useState(String(settings.investTaxPct ?? 25));
  const [yearTax, setYearTax] = useState(String(settings.incomeTaxPct ?? 25));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const field = (id: string, text: string, value: string, set: (value: string) => void, hint: string) => (
    <div>
      <label className={label} htmlFor={id}>{text}</label>
      <input id={id} inputMode="numeric" value={value} onChange={e => set(e.target.value)} className={inputClass} />
      <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
    </div>
  );
  return (
    <Modal title="Spend, Invest and Give" onClose={onClose}>
      <form className="space-y-4" onSubmit={async e => {
        e.preventDefault();
        if (!rateOk) { setError("Interest must be from 0 to 2 (% a day), with at most two decimals."); return; }
        // An emptied tax field would read as 0 (off): say so instead.
        if (taxReady && ![growthTax, yearTax].every(value => /^\d{1,3}$/.test(value.trim()) && Number(value) <= 100)) {
          setError("Each tax is a whole number from 0 to 100 (0 = off).");
          return;
        }
        setSaving(true);
        const failed = await send("PUT", "/api/wallet-buckets/settings", {
          ...(dailyReady ? { investDailyPct: rate.trim() } : {}),
          investLockDays: Number(lock), giveMatchPct: Number(match), starsEvery: every.trim() === "" ? null : Number(every),
          ...(taxReady ? { investTaxPct: Number(growthTax), incomeTaxPct: Number(yearTax) } : {}),
        });
        setSaving(false);
        if (failed) setError(failed); else onDone();
      }}>
        <div>
          <label className={label} htmlFor="rate">Invest interest (% a day)</label>
          <input id="rate" type="number" inputMode="decimal" step="0.01" min="0" max="2" value={rate} disabled={!dailyReady}
            onChange={e => setRate(e.target.value)} className={`${inputClass} tabular-nums disabled:opacity-60`} aria-describedby="rate-hint" />
          <p id="rate-hint" className={`mt-1 text-xs ${rateOk ? "text-muted-foreground" : "text-destructive"}`}>
            {!dailyReady ? "Daily interest isn't switched on yet."
              : rateOk ? <>About <span className="font-bold text-foreground">{thirty}%</span> every 30 days. 0 to 2, added every day on what's in Invest, interest included.</>
                : "0 to 2, with at most two decimals (like 0.75)."}
          </p>
        </div>
        {field("lock", "Locked for how many days after it goes in", lock, setLock, "1 to 365. Each deposit opens that many days after it goes in; then a kid can ask to move it to Spend.")}
        {field("match", "Give match (%)", match, setMatch, "100 means you add a dollar for every dollar a kid puts in Give.")}
        {field("every", "Turn stars into money every … stars", every, setEvery,
          centsPerPoint ? `Empty = never by itself. At ${centsPerPoint}¢ a star; stars held by waiting reward asks are left alone.` : "Give stars a dollar value first (Stars → Stars to allowance).")}
        {taxReady ? (<>
          {field("growth-tax", "Tax on Invest growth (%)", growthTax, setGrowthTax,
            "0 to 100, 0 = off. When opened Invest money moves to Spend, this much of what it earned goes as tax. Moving it to Give is tax-free.")}
          {field("year-tax", "Yearly tax on earnings (%)", yearTax, setYearTax,
            "0 to 100, 0 = off. From 2027: chore and star money earned in a year, less the kid's own donations, taxed from Spend after Dec 31. Spend can go below zero.")}
        </>) : (
          <p className="text-xs text-muted-foreground">Taxes aren't switched on yet.</p>
        )}
        {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
        <button type="submit" disabled={saving} className={`${primaryButton} w-full`}>{saving ? "Saving…" : "Save"}</button>
      </form>
    </Modal>
  );
}

function wallMovesText(moves: WallMoves): string {
  if (moves.rule === "cap" && moves.limitCents !== null) return `up to ${dollarsExact(moves.limitCents)} a kid in any 24 hours`;
  if (moves.rule === "pin" && moves.limitCents !== null) return `exit PIN for more than ${dollarsExact(moves.limitCents)} in a day`;
  return "no limit";
}

/** A parent's choice for moves out of Spend at the wall screen. Splits of To split and the app are never limited. */
function WallMovesModal({ current, onClose, onDone }: { current: WallMoves; onClose: () => void; onDone: () => void }) {
  const [rule, setRule] = useState<WallMoves["rule"]>(current.rule);
  const [amount, setAmount] = useState(current.limitCents !== null ? (current.limitCents / 100).toFixed(2) : "20.00");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const cents = toCents(amount);
  const amountOk = cents !== null && cents >= 100 && cents <= 100_000;
  const choices: Array<{ id: WallMoves["rule"]; title: string; hint: string; disabled?: boolean }> = [
    { id: "none", title: "No limit", hint: "Kids move their own Spend money whenever they like." },
    { id: "cap", title: "A daily limit per kid", hint: "Counted over the last 24 hours. Over it, the wall screen says to ask a parent." },
    {
      id: "pin", title: "Exit PIN for bigger moves", disabled: !current.hasExitPin && current.rule !== "pin",
      hint: current.hasExitPin ? "Once a kid moves more than the amount in a day (24 hours), the wall screen asks for its exit PIN." : "Set the wall screen's exit PIN first (Settings → Wall screen).",
    },
  ];
  return (
    <Modal title="Moving Spend money at the wall screen" onClose={onClose}>
      <form className="space-y-4" onSubmit={async e => {
        e.preventDefault();
        if (rule !== "none" && !amountOk) return;
        setSaving(true);
        const failed = await send("PUT", "/api/wallet-buckets/wall-moves", rule === "none" ? { rule } : { rule, limitCents: cents });
        setSaving(false);
        if (failed) setError(failed); else onDone();
      }}>
        <fieldset className="space-y-2">
          <legend className={label}>When a kid moves Spend money into Invest or Give</legend>
          {choices.map(choice => (
            <label key={choice.id} className={`flex items-start gap-3 rounded-2xl border-2 p-3 ${rule === choice.id ? "border-primary bg-primary/5" : "border-border"} ${choice.disabled ? "opacity-50" : "cursor-pointer"}`}>
              <input type="radio" name="wall-move-rule" className="mt-1 h-4 w-4 accent-primary" checked={rule === choice.id} disabled={choice.disabled}
                onChange={() => { setRule(choice.id); setError(""); }} />
              <span className="min-w-0">
                <span className="block text-sm font-bold text-foreground">{choice.title}</span>
                <span className="block text-xs text-muted-foreground">{choice.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {rule !== "none" && (
          <div>
            <label className={label} htmlFor="wall-move-amount">{rule === "cap" ? "Most a kid can move in 24 hours" : "PIN once a kid moves more than this in 24 hours"}</label>
            <MoneyInput id="wall-move-amount" value={amount} onChange={setAmount} />
            <p className={`mt-1 text-xs ${amountOk ? "text-muted-foreground" : "text-destructive"}`}>$1 to $1,000. The app is never limited, and splitting To split money isn't either.</p>
          </div>
        )}
        {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
        <button type="submit" disabled={saving || (rule !== "none" && !amountOk)} className={`${primaryButton} w-full`}>{saving ? "Saving…" : "Save"}</button>
      </form>
    </Modal>
  );
}

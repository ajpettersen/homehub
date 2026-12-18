import { FitBlock, FitText } from "./KioskFitText";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { starsChipName } from "@/lib/kioskCelebrate";
import { KioskAvatar } from "./KioskAvatar";
import { GiveStarsButton } from "./GiveStars";
import { Check, ChevronLeft, ChevronRight, Gift, Loader2, Star, X } from "lucide-react";
import { KidPicture } from "./KidPicture";
import { routineIcon } from "./routineIcons";

// Chore points on the wall screen: each kid's balance, and asking for a
// reward. Asking spends nothing: a parent approves or declines it in the
// signed-in app. The screen never grants, adjusts or spends points, and the
// server re-checks everything (who, which reward, enough points).

export interface KioskPointsKid {
  memberId: string; name: string; color: string; initials: string | null;
  balance: number;
  /** Balance less what this kid has already asked for. */
  available: number;
  /** Has a request waiting for a parent. */
  waiting: boolean;
  /** The reward this kid is saving for (set in the app), or null. */
  goal?: { rewardId: string; title: string; cost: number } | null;
}
/** `icon`: its picture (a routine icon key), missing from older servers. */
export interface KioskReward { id: string; title: string; cost: number; icon?: string }
export interface KioskPoints { kids: KioskPointsKid[]; rewards: KioskReward[] }

export const POINTS_BAR_HEIGHT = 64;
/** A reward tile (big picture, name, cost, Ask) and the gap under it; the sheet's height is counted in these. */
const TILE = 204;
const TILE_GAP = 12;
const ROW = TILE + TILE_GAP;
/** A tile's narrowest: four across on the landscape tablet's sheet. */
const TILE_MIN = 220;
const PAGER = 72;
/** The sheet's padding, title row and "to spend" line around the rewards, plus room for an error line. */
const PICK_CHROME = { compact: 148 + 40, normal: 172 + 40 };
const CONFIRM_MS = 4_000;
/** The "Saving for" card at the top of a kid's rewards. */
const GOAL_CARD = 104;
const DONE_CLOSE_MS = 5_000;

function pts(n: number) {
  return `${n.toLocaleString()} ${n === 1 ? "star" : "stars"}`;
}

function KidDot({ kid, size = "h-10 w-10 text-sm" }: { kid: KioskPointsKid; size?: string }) {
  // Two letters when another kid shares the initial (components/kiosk/personDots.ts).
  return <KioskAvatar memberId={kid.memberId} name={kid.name} initials={kid.initials} color={kid.color} className={`font-semibold ${size}`} />;
}

// ── Room on the points line ────────────────────────────────────────────────
// On a wide screen the kids' request buttons share the points line
// (KidRequestsBar inline). They read `need`, the width every kid's stars and
// the Rewards gift take, to drop their words when sharing would hide a kid.
// It doesn't change with the buttons' words, so the two never chase each other.

export interface PointsLineRoom {
  /** Width for every kid's stars plus the Rewards gift (without its word or "+N"). */
  need: number;
}
const NO_POINTS_LINE: PointsLineRoom = { need: 0 };
let pointsLineRoom = NO_POINTS_LINE;
const roomListeners = new Set<() => void>();
function setPointsLineRoom(next: PointsLineRoom) {
  if (next.need === pointsLineRoom.need) return;
  pointsLineRoom = next;
  roomListeners.forEach(listener => listener());
}
export function usePointsLineRoom(): PointsLineRoom {
  return useSyncExternalStore(
    listener => { roomListeners.add(listener); return () => { roomListeners.delete(listener); }; },
    () => pointsLineRoom,
  );
}

const KID_GAP = 16;
const BUTTON_GAP = 12;
/** What the word "Rewards" adds to its button, until it's been measured. */
const REWARDS_WORD_GUESS = 100;

/** One line above the Kids tab's chores list: each kid's stars and a Rewards button. */
/** A kid's progress toward their goal: 0 to 1 (balance less what's already asked for). */
function goalProgress(kid: KioskPointsKid): number {
  return kid.goal ? Math.max(0, Math.min(1, kid.available / kid.goal.cost)) : 0;
}

function GoalBar({ kid, className }: { kid: KioskPointsKid; className: string }) {
  const progress = goalProgress(kid);
  return (
    <span className={`block overflow-hidden rounded-full bg-black/10 dark:bg-white/15 ${className}`} aria-hidden="true">
      <span className={`block h-full rounded-full ${progress >= 1 ? "bg-emerald-500" : "bg-amber-400"}`} style={{ width: `${Math.round(progress * 100)}%` }} />
    </span>
  );
}

/** `onOpen(kid)`: a kid's stars were tapped (their rewards and goal); no kid = the Rewards button. */
/** `give`: show the "Give stars" button (a parent, behind the exit PIN: GiveStars.tsx). */
export interface PointsBarGive { pinSet: boolean; compact: boolean; onGiven: () => void }
/** What the Give stars button takes on the line. */
const GIVE_WIDTH = 64;

/** The picture of the reward a kid is saving for (the gift when the reward isn't in the list). */
function goalIcon(kid: KioskPointsKid, rewards: KioskReward[]): string {
  return rewards.find(reward => reward.id === kid.goal?.rewardId)?.icon ?? "gift";
}

export function PointsBar({ points, onOpen, give }: { points: KioskPoints; onOpen: (memberId?: string) => void; give?: PointsBarGive }) {
  // Kids that don't fit wrap onto a hidden second line (never one cut in
  // half), and a "+N" button says so and opens the sheet that lists everyone.
  // Without it a kid just vanished from the screen. The word "Rewards" goes
  // first, and shows only when every kid's stars fit with room to spare.
  const rowRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const rewardsRef = useRef<HTMLButtonElement | null>(null);
  const wordWidth = useRef(REWARDS_WORD_GUESS);
  const [hidden, setHidden] = useState(0);
  const [rewardsWord, setRewardsWord] = useState(false);
  const kidsKey = points.kids.map(kid => `${kid.memberId}:${kid.balance}:${kid.goal?.rewardId ?? ""}`).join();

  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const measure = () => {
      const items = [...row.children] as HTMLElement[];
      const top = items[0]?.offsetTop ?? 0;
      const wrapped = items.filter(item => item.offsetTop > top).length;
      const kidsWidth = items.reduce((sum, item) => sum + item.offsetWidth, 0) + Math.max(0, items.length - 1) * KID_GAP;
      const more = moreRef.current;
      const rewards = rewardsRef.current;
      const wordShown = !!rewards?.dataset.word;
      if (rewards && wordShown) wordWidth.current = rewards.offsetWidth - 48;
      // The row's width without "+N" and without the word: what the kids can have.
      const base = row.clientWidth + (more ? more.offsetWidth + BUTTON_GAP : 0) + (wordShown ? wordWidth.current : 0);
      const spare = Math.floor(base - kidsWidth);
      // Everyone fits once "+N" itself is gone: a kid it pushed off isn't hidden.
      const nextHidden = spare >= 0 ? 0 : wrapped;
      setHidden(current => (current === nextHidden ? current : nextHidden));
      setRewardsWord(current => {
        const next = current ? spare >= wordWidth.current - 4 : spare >= wordWidth.current + 4;
        return current === next ? current : next;
      });
      setPointsLineRoom({ need: kidsWidth + (rewards ? 48 + BUTTON_GAP : 0) + (give ? GIVE_WIDTH + BUTTON_GAP : 0) });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => { observer.disconnect(); setPointsLineRoom(NO_POINTS_LINE); };
  }, [kidsKey, hidden, rewardsWord, !!give]);

  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-border/60" style={{ height: POINTS_BAR_HEIGHT }}>
      <div ref={rowRef} className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 overflow-hidden" style={{ height: POINTS_BAR_HEIGHT }}>
        {points.kids.map(kid => (
          <button key={kid.memberId} type="button" onClick={() => onOpen(kid.memberId)}
            data-kid-stars={kid.memberId} data-kid-stars-name={starsChipName(kid.name)}
            className="flex shrink-0 items-center gap-1.5 rounded-full text-lg font-semibold tabular-nums active:bg-muted/60" style={{ height: POINTS_BAR_HEIGHT }}
            aria-label={`${kid.name}: ${pts(kid.balance)}${kid.goal ? `, saving for ${kid.goal.title}: ${Math.min(kid.available, kid.goal.cost)} of ${kid.goal.cost}` : ""}`}>
            <KidDot kid={kid} size="h-9 w-9 text-sm" />
            <Star className="h-5 w-5 fill-amber-400 text-amber-500" aria-hidden="true" />
            {kid.balance.toLocaleString()}
            {kid.goal && (() => {
              // The goal on the line (family survey, 2026-12-15): its picture and how far along, green once it's reached.
              const GoalIcon = routineIcon(goalIcon(kid, points.rewards));
              return (
                <span className="ml-1 flex items-center gap-1.5">
                  <GoalIcon className={`h-5 w-5 ${goalProgress(kid) >= 1 ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-300"}`} aria-hidden="true" />
                  <GoalBar kid={kid} className="h-2.5 w-16" />
                </span>
              );
            })()}
          </button>
        ))}
      </div>
      {hidden > 0 && (
        <button ref={moreRef} type="button" onClick={() => onOpen()} aria-label={`${hidden} more ${hidden === 1 ? "kid" : "kids"}' stars`}
          className="flex min-h-12 min-w-12 shrink-0 items-center justify-center rounded-full bg-muted px-3 text-base font-semibold tabular-nums active:bg-muted/70">
          +{hidden}
        </button>
      )}
      {give && <GiveStarsButton kids={points.kids} pinSet={give.pinSet} compact={give.compact} onGiven={give.onGiven} />}
      {points.rewards.length > 0 && (
        <button ref={rewardsRef} type="button" onClick={() => onOpen()} aria-label="Rewards" data-word={rewardsWord ? "1" : undefined}
          className={`flex min-h-12 min-w-12 shrink-0 items-center justify-center gap-2 rounded-full bg-amber-100 text-base font-semibold text-amber-900 active:bg-amber-200 dark:bg-amber-500/20 dark:text-amber-200 ${rewardsWord ? "px-5" : "px-3"}`}>
          <Gift className="h-6 w-6 shrink-0" aria-hidden="true" />{rewardsWord && <span className="whitespace-nowrap">Rewards</span>}
        </button>
      )}
    </div>
  );
}

function useSize<T extends HTMLElement>(): [React.RefObject<T | null>, { width: number; height: number }] {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => setSize(current => current.width === element.clientWidth && current.height === element.clientHeight
      ? current
      : { width: element.clientWidth, height: element.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, size];
}

type Step =
  | { kind: "who" }
  | { kind: "pick"; kid: KioskPointsKid }
  | { kind: "done"; kid: KioskPointsKid; title: string; already: boolean };

/**
 * "Who's asking?", then the rewards that kid can ask for, a page at a time.
 * Tap a reward, tap again to confirm. Nothing scrolls.
 */
export function RewardsSheet({ points, compact, onClose, onRequested, kidId }: {
  points: KioskPoints; compact: boolean; onClose: () => void; onRequested: () => void;
  /** Open straight on this kid's rewards (their stars were tapped). */
  kidId?: string | null;
}) {
  const [step, setStep] = useState<Step>(() => {
    const kid = points.kids.find(entry => entry.memberId === kidId) ?? (points.kids.length === 1 ? points.kids[0] : null);
    return kid ? { kind: "pick", kid } : { kind: "who" };
  });
  // Rows the rewards need at the sheet's width: the sheet grows to show them
  // all when the screen has room (the portrait tablet fits a dozen), and ends
  // with the list rather than leaving a tall empty card.
  const [pickRows, setPickRows] = useState(0);

  useEffect(() => {
    if (step.kind !== "done") return;
    const timer = window.setTimeout(onClose, DONE_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [step, onClose]);

  const title = step.kind === "pick" ? `${step.kid.name}'s rewards` : step.kind === "done" ? "Asked!" : "Who's asking?";
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-label={title}
        onClick={event => event.stopPropagation()}
        className={`flex w-full max-w-5xl flex-col rounded-[2.25rem] bg-card shadow-2xl ${step.kind === "pick" ? "h-full" : "max-h-full"} ${compact ? "p-5" : "p-7"}`}
        style={step.kind === "pick" ? { maxHeight: pickRows > 0 ? pickRows * ROW + PICK_CHROME[compact ? "compact" : "normal"] + (step.kid.goal ? GOAL_CARD : 0) : "56rem" } : undefined}
      >
        <div className={`flex shrink-0 items-center gap-3 ${compact ? "mb-3" : "mb-5"}`}>
          {step.kind === "pick" && points.kids.length > 1 && (
            <button type="button" onClick={() => setStep({ kind: "who" })} className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full active:bg-muted" aria-label="Back to who's asking">
              <ChevronLeft className="h-6 w-6" />
            </button>
          )}
          <h2 className={`flex min-w-0 flex-1 items-center gap-3 font-serif font-semibold ${compact ? "text-2xl" : "text-3xl"}`}>
            <Gift className="h-9 w-9 shrink-0 text-amber-500" /> <FitText className="min-w-0 flex-1">{title}</FitText>
          </h2>
          <button type="button" onClick={onClose} className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full active:bg-muted" aria-label="Close">
            <X className="h-6 w-6" />
          </button>
        </div>

        {step.kind === "who" && <WhoStep kids={points.kids} onPick={kid => setStep({ kind: "pick", kid })} />}
        {step.kind === "pick" && (
          <PickStep
            kid={step.kid}
            rewards={points.rewards}
            onRows={setPickRows}
            onAsked={(title, already) => { setStep({ kind: "done", kid: step.kid, title, already }); onRequested(); }}
          />
        )}
        {step.kind === "done" && (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 text-center">
            <span className="flex h-24 w-24 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300"><Check className="h-14 w-14" /></span>
            <p className="max-w-2xl break-words text-xl">{step.title}</p>
            <p className="max-w-2xl text-xl text-muted-foreground">
              {step.already ? "Already asked. " : ""}A parent will say yes or no in the HomeHub app. No stars are spent until then.
            </p>
            <button type="button" onClick={onClose} className="mt-2 min-h-14 rounded-full bg-primary px-10 text-lg font-semibold text-primary-foreground">OK</button>
          </div>
        )}
      </div>
    </div>
  );
}

function WhoStep({ kids, onPick }: { kids: KioskPointsKid[]; onPick: (kid: KioskPointsKid) => void }) {
  const shown = kids.slice(0, 9);
  // One row for up to three kids, then rows of two or three: tiles sized to
  // their content (shrinking on a short window), never stretched into empty glass.
  const cols = shown.length === 4 ? 2 : Math.max(1, Math.min(shown.length, 3));
  // A kid without a goal keeps the bar's space, so names and stars line up across tiles.
  const anyGoal = shown.some(kid => kid.goal);
  return (
    <div className="grid min-h-0 gap-3 overflow-hidden" style={{ gridTemplateColumns: `repeat(${cols},minmax(0,1fr))`, gridAutoRows: "minmax(0,12rem)" }}>
      {shown.map(kid => (
        <button key={kid.memberId} type="button" onClick={() => onPick(kid)} className="flex min-h-0 min-w-0 flex-col items-center justify-center gap-2 rounded-3xl border-2 border-border bg-background p-3 active:border-primary active:bg-primary/10">
          <KidDot kid={kid} size="h-14 w-14 text-xl" />
          <span className="w-full text-center"><FitText className="mx-auto text-xl font-semibold" min={0.7}>{kid.name}</FitText></span>
          <span className="flex items-center gap-1.5 text-xl font-semibold tabular-nums text-muted-foreground">
            <Star className="h-5 w-5 fill-amber-400 text-amber-500" aria-hidden="true" /> {pts(kid.balance)}
          </span>
          {kid.goal ? <GoalBar kid={kid} className="h-2.5 w-3/4 shrink-0" /> : anyGoal && <span className="block h-2.5 w-3/4 shrink-0" aria-hidden="true" />}
        </button>
      ))}
    </div>
  );
}

function PickStep({ kid, rewards, onRows, onAsked }: {
  kid: KioskPointsKid; rewards: KioskReward[]; onRows: (rows: number) => void; onAsked: (title: string, already: boolean) => void;
}) {
  const [ref, { width, height }] = useSize<HTMLDivElement>();
  const [page, setPage] = useState(0);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!confirming) return;
    const timer = window.setTimeout(() => setConfirming(null), CONFIRM_MS);
    return () => window.clearTimeout(timer);
  }, [confirming]);

  const cols = Math.max(1, Math.min(4, Math.floor((width + TILE_GAP) / (TILE_MIN + TILE_GAP))));
  const rowsNeeded = Math.max(1, Math.ceil(rewards.length / cols));
  useEffect(() => { if (width > 0) onRows(rowsNeeded); }, [width, rowsNeeded, onRows]);
  const fitsAll = height === 0 || Math.ceil(rewards.length / cols) * ROW - TILE_GAP <= height;
  const perPage = fitsAll ? Math.max(1, rewards.length) : Math.max(1, Math.floor((height - PAGER) / ROW)) * cols;
  const pages = Math.max(1, Math.ceil(rewards.length / perPage));
  const shown = Math.min(page, pages - 1);
  const visible = rewards.slice(shown * perPage, shown * perPage + perPage);

  const ask = async (reward: KioskReward) => {
    if (confirming !== reward.id) { setError(null); setConfirming(reward.id); return; }
    setSaving(true);
    try {
      const response = await fetch(`/api/kiosk/rewards/${encodeURIComponent(reward.id)}/request`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberId: kid.memberId }),
      });
      const body = await response.json().catch(() => null) as { error?: string; already?: boolean; title?: string } | null;
      if (!response.ok) { setError(body?.error ?? "Couldn't ask. Try again."); setConfirming(null); return; }
      onAsked(body?.title ?? reward.title, body?.already === true);
    } catch {
      setError("No connection. Try again in a moment.");
      setConfirming(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <p className="mb-3 flex shrink-0 flex-wrap items-center gap-x-2 text-xl text-muted-foreground">
        <Star className="h-5 w-5 fill-amber-400 text-amber-500" aria-hidden="true" />
        <span className="font-medium tabular-nums text-foreground">{pts(kid.available)}</span> to spend
        {kid.waiting ? <span>· some already asked for</span> : null}
      </p>
      {kid.goal && (() => {
        const goal = kid.goal;
        const reward = rewards.find(entry => entry.id === goal.rewardId) ?? { id: goal.rewardId, title: goal.title, cost: goal.cost };
        const ready = kid.available >= goal.cost;
        const isConfirming = confirming === reward.id;
        return (
          <div className="mb-3 flex shrink-0 items-center gap-4 rounded-3xl bg-amber-50 px-5 dark:bg-amber-500/10" style={{ height: GOAL_CARD - 12 }}>
            <KidPicture icon={reward.icon ?? "gift"} tone="amber" size="lg" />
            <div className="min-w-0 flex-1">
              <FitText className="text-xl" min={0.75}><span className="text-muted-foreground">Saving for </span><span className="font-semibold">{goal.title}</span></FitText>
              <div className="mt-1.5 flex items-center gap-3">
                <GoalBar kid={kid} className="h-3 min-w-0 flex-1" />
                <span className="shrink-0 text-lg tabular-nums text-muted-foreground">{Math.min(kid.available, goal.cost).toLocaleString()} of {goal.cost.toLocaleString()}</span>
              </div>
            </div>
            {ready && (
              <button type="button" disabled={saving} onClick={() => void ask(reward)}
                aria-label={isConfirming ? `Confirm asking for ${goal.title}` : `Ask for ${goal.title}`}
                className={`flex min-h-14 shrink-0 items-center gap-2 rounded-full px-5 text-base font-semibold ${isConfirming ? "bg-amber-500 text-white shadow-md shadow-amber-500/30" : "bg-emerald-600 text-white"}`}>
                {saving && isConfirming ? <Loader2 className="h-6 w-6 animate-spin" /> : <Gift className="h-6 w-6" />}
                {isConfirming ? "Tap to ask" : "Ask for it"}
              </button>
            )}
          </div>
        );
      })()}
      {error && <p role="alert" className="mb-2 shrink-0 text-lg font-semibold text-destructive">{error}</p>}
      <div ref={ref} className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <ul className="grid min-h-0 flex-1 content-start overflow-hidden" style={{ gridTemplateColumns: `repeat(${cols},minmax(0,1fr))`, gridAutoRows: TILE, gap: TILE_GAP }}>
          {visible.map(reward => {
            const short = reward.cost - kid.available;
            const canAsk = short <= 0;
            const isConfirming = confirming === reward.id;
            // A tile a kid who can't read yet can still pick: the picture big, what it costs in stars beside the button.
            return (
              <li key={reward.id} className={`flex min-w-0 flex-col items-center gap-2 rounded-3xl border-2 px-3 py-3 ${canAsk ? "border-amber-400/60 bg-amber-50/70 dark:bg-amber-500/10" : "border-border/60 bg-background/50"}`}>
                <KidPicture icon={reward.icon ?? "gift"} tone="amber" size="xl" />
                {/* Every title keeps the same room, so the tiles stay one height: a long one wraps and gets smaller
                    until it's whole (16px down to 13px), never "…". */}
                <FitBlock className="h-12 w-full shrink-0 text-center font-semibold" max={16} min={13}>{reward.title}</FitBlock>
                <div className="flex w-full min-w-0 items-center gap-2">
                  <span className="flex shrink-0 items-center gap-1 text-lg font-semibold tabular-nums" aria-label={pts(reward.cost)}>
                    <Star className="h-5 w-5 fill-amber-400 text-amber-500" aria-hidden="true" />{reward.cost.toLocaleString()}
                  </span>
                  {canAsk ? (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void ask(reward)}
                      aria-label={isConfirming ? `Confirm asking for ${reward.title}` : `Ask for ${reward.title}`}
                      className={`flex h-12 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-full px-3 text-base font-semibold transition-colors ${isConfirming
                        ? "bg-amber-500 text-white shadow-md shadow-amber-500/30"
                        : "border-2 border-amber-500/50 text-amber-800 active:bg-amber-500/10 dark:text-amber-300"}`}
                    >
                      {saving && isConfirming ? <Loader2 className="h-5 w-5 shrink-0 animate-spin" /> : <Gift className="h-5 w-5 shrink-0" />}
                      <FitText min={0.8}>{isConfirming ? "Tap to ask" : "Ask"}</FitText>
                    </button>
                  ) : (
                    <span className="flex h-12 min-w-0 flex-1 items-center justify-center rounded-full bg-muted px-3 text-base font-semibold tabular-nums text-muted-foreground" aria-label={`${pts(short)} to go`}>
                      <FitText min={0.8}>{short.toLocaleString()} to go</FitText>
                    </span>
                  )}
                </div>
              </li>
            );
          })}
          {rewards.length === 0 && <li className="col-span-full py-6 text-xl text-muted-foreground">No rewards yet. A parent can add some in the app.</li>}
        </ul>
        {pages > 1 && (
          <div style={{ height: PAGER }} className="flex shrink-0 items-center gap-3 pt-2">
            <button type="button" disabled={shown === 0} onClick={() => { setPage(shown - 1); setConfirming(null); }} className="flex h-14 flex-1 items-center justify-center gap-2 rounded-2xl bg-muted/70 text-lg font-semibold active:bg-muted disabled:opacity-35">
              <ChevronLeft className="h-6 w-6" /> Back
            </button>
            <span className="w-24 text-center text-lg font-semibold tabular-nums text-muted-foreground">{shown + 1} of {pages}</span>
            <button type="button" disabled={shown >= pages - 1} onClick={() => { setPage(shown + 1); setConfirming(null); }} className="flex h-14 flex-1 items-center justify-center gap-2 rounded-2xl bg-primary text-lg font-semibold text-primary-foreground active:bg-primary/90 disabled:opacity-35">
              Next <ChevronRight className="h-6 w-6" />
            </button>
          </div>
        )}
      </div>
    </>
  );
}

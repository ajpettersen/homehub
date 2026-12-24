// A chore's row and its Done / Undo button, shared by Home's Today card and the Chores tab.
// ChoreActionsContext is provided by pages/Kiosk.tsx (it calls the server).

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { AlarmClock, Check, Loader2, Undo2 } from "lucide-react";
import { KIOSK_ROW, KIOSK_TEXT } from "@/components/kiosk/kioskSizes";
import { KidPicture } from "@/components/kiosk/KidPicture";
import type { KioskChore } from "./kioskTypes";
import type { KioskKid } from "./KidRequests";
import { WhoDidItSheet } from "./KioskWhoDidIt";
import { Avatar } from "./kioskLayout";
import { StarBadge } from "./StarBadge";

/**
 * Lets a chore row check itself off, and undo that for a few seconds
 * (api-server lib/kioskChoreUndo.ts); null where the screen can't (it never is today).
 * `recent`: chores checked off here moments ago, still shown, with Undo.
 */
export interface ChoreActions {
  /** `memberId`: who did a kids' home job any kid may do (picked in "Who did it?"). */
  complete: (chore: KioskChore, memberId?: string) => Promise<string | null>;
  undo: (id: string) => Promise<string | null>;
  recent: ReadonlySet<string>;
  /** The household's kids, for "Who did it?". Missing: an any-kid job's Done says to ask a parent. */
  kids?: KioskKid[];
}
export const ChoreActionsContext = createContext<ChoreActions | null>(null);
const CONFIRM_MS = 4_000;
/** How long Undo shows after Done (the server allows a little longer, for a slow network). */
export const UNDO_SHOW_MS = 10_000;

/**
 * Done (tap, then tap again to confirm), then Undo for a few seconds.
 * `tile`: the Kids tab's narrow columns, where it's a round button with just
 * the check (words only once it's confirming or undoing).
 */
export function DoneButton({ chore, tile = false }: { chore: KioskChore; tile?: boolean | "narrow" }) {
  const actions = useContext(ChoreActionsContext);
  const [step, setStep] = useState<"idle" | "confirm" | "saving">("idle");
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);
  const justDone = !!actions?.recent.has(chore.id);
  // A kids' home job any kid may do: Done asks who did it (the pick is the confirmation).
  const askWho = !!chore.kidJob && !chore.assigneeName;

  useEffect(() => {
    if (step !== "confirm") return;
    const timer = window.setTimeout(() => setStep("idle"), CONFIRM_MS);
    return () => window.clearTimeout(timer);
  }, [step]);
  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(() => setError(null), 6_000);
    return () => window.clearTimeout(timer);
  }, [error]);

  if (!actions || chore.awaitingApproval) return null;
  const onTap = async () => {
    if (justDone) {
      if (step === "saving") return;
      setStep("saving");
      const problem = await actions.undo(chore.id);
      setStep("idle");
      if (problem) setError(problem);
      return;
    }
    if (askWho && step === "idle") {
      setError(null);
      if (actions.kids?.length) setAsking(true);
      else setError("Ask a parent to mark it in the app.");
      return;
    }
    if (step === "idle") { setError(null); setStep("confirm"); return; }
    if (step !== "confirm") return;
    setStep("saving");
    const problem = await actions.complete(chore);
    setStep("idle");
    if (problem) setError(problem);
  };
  const errorLine = error && <p role="alert" className={`${tile ? "max-w-[8rem] text-center text-xs" : "max-w-[7.25rem] text-sm"} font-semibold leading-tight text-destructive`}>{error}</p>;
  // Every state keeps the button's size, so the chore's name never re-wraps under a finger (rows grow with their
  // names now: owner, 2026-12-17). Tiles: a round button, words small inside it; rows: one width for every label.
  const tileSize = tile === "narrow" ? "w-12" : "w-14 min-h-14";
  if (justDone) {
    return (
      <div className="flex shrink-0 flex-col items-center gap-1">
        <button
          type="button"
          onClick={() => void onTap()}
          disabled={step === "saving"}
          aria-label={`Undo: ${chore.title} isn't done`}
          className={`flex min-h-12 items-center justify-center rounded-full border-2 border-amber-500/60 bg-amber-50 font-semibold text-amber-900 active:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-200 ${tile ? `${tileSize} flex-col gap-0 text-xs` : "w-[7.25rem] gap-2 text-base"}`}
        >
          {step === "saving" ? <Loader2 className={tile ? "h-5 w-5 animate-spin" : "h-6 w-6 animate-spin"} /> : <Undo2 className={tile ? "h-5 w-5" : "h-6 w-6"} />}
          Undo
        </button>
        {errorLine}
      </div>
    );
  }
  const label = step === "idle" ? "Done" : step === "confirm" ? "Sure?" : "Saving";
  return (
    <div className="flex shrink-0 flex-col items-center gap-1">
      {asking && actions.kids && (
        <WhoDidItSheet anchor={button.current} title={chore.title} stars={chore.points} kids={actions.kids}
          onPick={kid => actions.complete(chore, kid.id)} onClose={() => setAsking(false)} />
      )}
      <button
        ref={button}
        type="button"
        onClick={() => void onTap()}
        disabled={step === "saving"}
        aria-label={step === "confirm" ? `Confirm ${chore.title} is done` : `Mark ${chore.title} done`}
        className={`flex min-h-12 items-center justify-center rounded-full font-semibold transition-colors ${tile ? `${tileSize} ${step === "confirm" ? "text-sm" : ""}` : "w-[7.25rem] gap-2 text-base"} ${step === "idle"
          ? "border-2 border-emerald-500/40 text-emerald-700 active:bg-emerald-500/10 dark:text-emerald-400"
          : "bg-emerald-600 text-white shadow-md shadow-emerald-600/30"}`}
      >
        {step === "saving" ? <Loader2 className="h-6 w-6 animate-spin" />
          : tile && step === "confirm" ? null
          : <Check className={tile ? (tile === "narrow" ? "h-7 w-7" : "h-8 w-8") : "h-6 w-6"} />}
        {(!tile || step === "confirm") && label}
      </button>
      {errorLine}
    </div>
  );
}

/**
 * Overdue, as one small red clock on the row (owner, 2026-12-17: overdue took
 * too much space): no word, no second line, the same fixed height. Today's
 * chores come first (`todayChoresFirst`), so these are what "+N more" holds.
 */
export function OverdueMark({ small = false }: { small?: boolean }) {
  return (
    <span role="img" aria-label="Overdue" title="Overdue"
      className={`flex shrink-0 items-center justify-center rounded-full ${small ? "h-6 w-6 bg-red-600 text-white ring-2 ring-card" : "h-8 w-8 bg-destructive/10 text-destructive dark:bg-destructive/25 dark:text-red-200"}`}>
      <AlarmClock className={small ? "h-3.5 w-3.5" : "h-[1.1rem] w-[1.1rem]"} aria-hidden />
    </span>
  );
}

/** A Home chore row's least height; one whose name wraps grows (owner, 2026-12-17: nothing cut off). */
export const CHORE_ROW = KIOSK_ROW.normal;
/**
 * A chore on Home's Today card: whose, its picture, its whole name (wrapping, at `type`, a ROW_TYPE step the
 * card picks by measuring), its stars and Done. `still`: the measurer's copy, with a stand-in for Done.
 * `narrow` (a half-width card on a small landscape screen, where the name had about 130 px): the small stars and
 * the round Done of Kids → Chores' narrow columns, and tighter gaps, so the name keeps the width to read whole.
 */
export function ChoreRow({ chore, showPerson = true, type = KIOSK_TEXT.row, still = false, narrow = false }: { chore: KioskChore; showPerson?: boolean; type?: string; still?: boolean; narrow?: boolean }) {
  const justDone = !!useContext(ChoreActionsContext)?.recent.has(chore.id);
  return (
    <div className={`flex w-full items-center ${narrow ? "gap-2" : "gap-3"} border-b border-border/60 py-1 last:border-0`} style={{ minHeight: CHORE_ROW }}>
      {showPerson && <Avatar name={chore.assigneeName} initials={chore.assigneeInitials} color={chore.assigneeColor} />}
      <KidPicture icon={chore.icon} size="sm" done={justDone} />
      <span data-fit-text className={`min-w-0 flex-1 break-words ${type} ${justDone ? "text-muted-foreground line-through" : ""}`}>{chore.title}</span>
      {chore.awaitingApproval && <span className="shrink-0 rounded-full bg-amber-100 px-3 py-1 text-sm font-medium text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">Check pending</span>}
      {chore.isOverdue && <OverdueMark />}
      <StarBadge stars={chore.points} size={narrow ? "sm" : "md"} />
      {still
        ? (!chore.awaitingApproval && <span className={`block h-12 shrink-0 ${narrow ? "w-12" : "w-[7.25rem]"}`} />)
        : <DoneButton chore={chore} tile={narrow ? "narrow" : false} />}
    </div>
  );
}

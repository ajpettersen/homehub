// The gym screen's workouts: a tab per kind (components/kiosk/KioskGymScreen.tsx:
// Workout, Run), and on it every workout of that kind dated today for the
// screen's people, side by side, each whole (AJ, 2026-12-24: "for workout tab
// it should show all 4 each day, not each kid seperately otherwise they will
// be clicking a bunch"; "display the entire workout at one time with out
// clicking"). A card is whose it is, its title, when and how long, then its
// exercises in order: name, sets × reps, weight, time and the exercise's notes.
// Nothing is timed or counted here (AJ, 2026-12-23: "just the exercises
// themselves"); the only action is checking a planned workout off, and
// undoing that.
//
// Like the kitchen's Kids → Chores: nothing scrolls and nothing is cut off.
// Each card's header and exercises are measured, unseen, at a ladder of
// column widths (columnLadder), and the tab wears the largest type
// (GYM_ROW_TYPE, 20 px down to 11 px) at which every card fits whole side by
// side (planCards): each as narrow as it can be, then every column gets the
// same share of the width left over, so a long workout is wider than a short
// one. A lone workout spreads over the screen. The type is found in at most
// five tries (nextTypeStep) and remembered, so going back to a tab is quick.
// Only a card too long even at 11 px pages, inside itself; more cards than
// fit across (cardsAcross: five at 853 and 962 px) page as a group.
//
// The kids' workouts (Kids → Routines → Shows on: Gym screen; lib/gymKids.ts)
// are cards of their own on Workout, after the parents', oldest first: the
// kid's letter and first name, their sets, then the exercises with their
// pictures (components/kiosk/KioskGymKidParts.tsx), measured and laid out
// with the rest. They count narrower than a parent's card for how many go
// across (cardGroupSizes), so two parents and four kids fit the tablet
// without a pager. The kids' cards are open while the parents' are locked:
// then the parents' give way to one compact locked card that opens the
// keypad (KioskGymScreen.tsx draws it over the screen). With no kid's
// workout today, the keypad stands for the locked workouts as before.

import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronLeft, ChevronRight, Dumbbell, Loader2, Lock, Undo2 } from "lucide-react";
import {
  cardsGeometry, columnLadder, defaultKind, exerciseColumns, exerciseLine, exerciseParts, nextTypeStep, peopleText, planCards, workoutsOfKind,
  workoutTimeText,
  type GymPerson, type GymToday, type GymWorkout, type GymWorkoutKind,
} from "@/lib/gymScreen";
import { STACK_ROW_GAP_PX, SCORE_ROW_PX, cardGroupSizes, kidsRowAt, scoreChipText, scoreRowMinPx, type GymKidWorkout } from "@/lib/gymKids";
import { FitBlock } from "./KioskFitText";
import { KidCardHeader, KidExerciseRow, KidNoExercises, type OnKidSet } from "./KioskGymKidParts";
import { KioskAvatar } from "./KioskAvatar";
import { WeightChip } from "./KioskGymWeights";
import { GLASS } from "./kioskLayout";
import { KIOSK_TEXT } from "./kioskSizes";
import { GYM_ROW_TYPE, GYM_ROW_TYPE_SMALLEST } from "./kioskTextFit";
import { MEASURER, useBoxSize, useFontsReady, useMeasuredLists, useMeasuredOverflow } from "./useTextFit";

/** "Sure?" waits this long for the second tap. */
const CONFIRM_MS = 4_000;
/** What else in an exercise's row steps down with its type (GYM_ROW_TYPE): the space around it, and its number. */
// Kept tight (AJ, 2026-12-24: "condense the margins"), so the room goes to bigger type instead.
const ROW_SPACE = ["gap-2.5 py-1.5", "gap-2.5 py-1.5", "gap-2 py-1", "gap-2 py-1", "gap-2 py-1", "gap-1.5 py-0.5", "gap-1.5 py-0.5", "gap-1.5 py-0.5", "gap-1.5 py-0.5"] as const;
const ROW_NUMBER = [
  "h-7 w-7 text-sm", "h-7 w-7 text-sm", "h-6 w-6 text-[13px]", "h-6 w-6 text-[13px]", "h-5 w-5 text-[12px]", "h-5 w-5 text-[11px]",
  "h-5 w-5 text-[11px]", "h-5 w-5 text-[11px]", "h-5 w-5 text-[11px]",
] as const;
/**
 * A card's quiet words (notes; when, how long and whose). They go down to 11 px, so they're stronger than the muted
 * colour, which drops to about 4.1:1 at the foot of a light card over a dark background.
 */
const QUIET = "text-foreground/75";
/** A note this long or shorter shares a line with sets × reps ("2 × 8 · 8 each side"); a longer one gets its own. */
const SHORT_NOTE_CHARS = 24;
/** A card's own pager (the last resort), under its columns: a row of 48 px buttons and a little air. */
const CARD_PAGER_ROW_PX = 56;
/** The pager beside a group of cards (more cards than fit across): its column and the gap before it. */
const GROUP_PAGER_PX = 64;
/**
 * A card's height that isn't its header or exercises: its glass border (1 px top and bottom), the list starting 4 px
 * under the header (pt-1), and 4 px kept clear at the foot.
 */
const LIST_CHROME_PX = 10;
/** A card's pager needs this much width for its count and both buttons; narrower, one button goes round the pages. */
const PAGER_BOTH_PX = 150;
/** The header shapes a card beside others is measured in; it wears whichever is shorter at its width. */
const SIDE_SHAPES = ["round", "stacked"] as const;
/**
 * The type step each set of cards settled on lately (by what's measured) and whether they were whole there, so
 * going back to a tab draws it in one try rather than finding it again. It's checked again when drawn: if it no
 * longer holds, the search goes on from there.
 */
const FOUND_STEPS = new Map<string, { step: number; fits: boolean }>();
const FOUND_STEPS_KEPT = 24;
function searchFrom(content: string): { content: string; tried: Record<number, boolean>; step: number } {
  const found = FOUND_STEPS.get(content);
  return found === undefined ? { content, tried: {}, step: 0 } : { content, tried: { [found.step]: found.fits }, step: found.step };
}
function keepFound(content: string, step: number, fits: boolean) {
  FOUND_STEPS.delete(content);
  FOUND_STEPS.set(content, { step, fits });
  if (FOUND_STEPS.size > FOUND_STEPS_KEPT) FOUND_STEPS.delete(FOUND_STEPS.keys().next().value as string);
}

type OnToggle = (workout: GymWorkout, done: boolean) => Promise<string | null>;
type HeaderShape = "wide" | "round" | "stacked";

/**
 * A card on the Workout or Run tab: one workout, one person's or a shared one, or a kid's workout (Workout only),
 * each with its own header and rows below.
 */
type GymCard = { type: "workout"; workout: GymWorkout } | { type: "kid"; workout: GymKidWorkout };

const cardKey = (card: GymCard) => `${card.type}:${card.workout.id}`;
/** A card's name for buttons read aloud: the workout's title, or the kid's name and workout. */
const cardTitle = (card: GymCard) => (card.type === "kid" ? `${card.workout.kidName}: ${card.workout.name}` : card.workout.title);
/**
 * What's measured on a card: a change starts the type again from the largest. A kid's sets done aren't in it: the
 * card is as tall whatever's done, so a tap never changes the type.
 */
const cardContent = (card: GymCard) => (card.type === "kid"
  ? [card.workout.id, card.workout.kidName, card.workout.name, card.workout.sets, card.workout.points,
    card.workout.exercises.map(exercise => [exercise.id, exercise.text, exercise.icon, exercise.score ? scoreChipText(exercise.score) : ""])]
  : [card.workout.id, card.workout.title, metaText(card.workout), card.workout.planned, card.workout.participants.map(person => person.id),
    card.workout.exercises.map(exercise => [exercise.id, exercise.name, exercise.notes, exerciseParts(exercise).join(), JSON.stringify(exercise.weights ?? null)])]);
/** Its rows: one per exercise, or the one line saying there are none. */
const rowCount = (card: GymCard) => Math.max(1, card.workout.exercises.length);

export function KioskGymWorkouts({ today, kids, kind, compact, onToggle, onKidSet, onOpenLock }: {
  /** Today's workouts for the screen's people (Settings → Wall screen → Screens), in the server's order; null while locked. */
  today: GymToday | null;
  /** The kids' workouts today, oldest first (open while locked). */
  kids: GymKidWorkout[];
  /** The tab on screen; null: the one the workouts open to. */
  kind: GymWorkoutKind | null;
  compact: boolean;
  /** Checks a planned workout off (true) or undoes it (false); resolves to what went wrong, else null. */
  onToggle: OnToggle;
  /** Marks a kid's set done or not; resolves to the server's answer. */
  onKidSet: OnKidSet;
  /** While the parents' workouts are locked: opens the keypad. */
  onOpenLock?: () => void;
}) {
  const shown = kind ?? (today ? defaultKind(today.workouts) : null) ?? "workout";
  const kidCards: GymCard[] = shown === "workout" ? kids.map(workout => ({ type: "kid" as const, workout })) : [];
  if (!today) {
    // Locked: the parents' cards as one that opens the keypad, then the kids'.
    return (
      <div className="flex h-full min-h-0 min-w-0 gap-2">
        <LockedCard onOpen={onOpenLock} />
        {kidCards.length > 0 && (
          <div className="min-h-0 min-w-0 flex-1"><CardGroups key={shown} cards={kidCards} compact={compact} onToggle={onToggle} onKidSet={onKidSet} /></div>
        )}
      </div>
    );
  }
  const cards: GymCard[] = [
    ...(today.people.length > 0 ? workoutsOfKind(today.workouts, shown).map(workout => ({ type: "workout" as const, workout })) : []),
    ...kidCards,
  ];
  if (cards.length === 0 && today.people.length === 0) {
    return <Notice title="Whose workouts?" text="Pick whose workouts this screen shows in HomeHub: Settings → Wall screen → Screens." />;
  }
  if (cards.length === 0) {
    return <Notice title="Rest day" text={`Nothing is planned today for ${peopleText(today.people)}.`} />;
  }
  return <CardGroups key={shown} cards={cards} compact={compact} onToggle={onToggle} onKidSet={onKidSet} />;
}

/**
 * The parents' workouts while locked, beside the kids' cards: one narrow card that opens the keypad. It says nothing
 * about the workouts (the server sends none until the PIN is right).
 */
function LockedCard({ onOpen }: { onOpen?: () => void }) {
  return (
    <button type="button" onClick={onOpen} aria-label="Parents' workouts are locked. Tap to type the PIN"
      className={`flex h-full w-[8.5rem] shrink-0 flex-col items-center justify-center gap-3 rounded-3xl px-3 text-center active:bg-muted/40 ${GLASS}`}
      data-testid="gym-locked-card">
      <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/12 text-primary"><Lock className="h-7 w-7" aria-hidden /></span>
      <span className="break-words text-lg font-semibold leading-tight">Parents' workouts</span>
      <span className={`break-words ${QUIET} ${KIOSK_TEXT.meta}`}>Locked. Tap to unlock.</span>
    </button>
  );
}

function Notice({ title, text }: { title: string; text: string }) {
  return (
    <div className="flex h-full min-h-0 items-center justify-center">
      <section className={`flex max-w-xl flex-col items-center gap-3 rounded-[2rem] px-10 py-8 text-center ${GLASS}`}>
        <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-primary/12 text-primary"><Dumbbell className="h-8 w-8" aria-hidden /></span>
        <h2 className="text-3xl font-semibold leading-tight">{title}</h2>
        <p className={`text-muted-foreground ${KIOSK_TEXT.body}`}>{text}</p>
      </section>
    </div>
  );
}

/**
 * "6:00 AM · 50 min · AJ": when, how long and whose, what's known of it. In a narrow card it wraps after a dot,
 * never before one, and never inside a time or a length.
 */
function metaText(workout: GymWorkout): string {
  const people = workout.participants.length > 1 ? peopleText(workout.participants, "&") : workout.participants[0]?.name ?? null;
  return [workoutTimeText(workout.scheduledTime)?.replace(" ", "\u00a0"), workout.durationMinutes ? `${workout.durationMinutes}\u00a0min` : null, people].filter(Boolean).join("\u00a0· ");
}

/**
 * The tab's cards, a group at a time when there are more than fit across (a pager beside them); a kid's card counts
 * narrower than a parent's (cardGroupSizes). On a tall screen the kids' cards go in a row under the parents' instead,
 * when each row fits across (kidsRowAt).
 */
function CardGroups({ cards, compact, onToggle, onKidSet }: { cards: GymCard[]; compact: boolean; onToggle: OnToggle; onKidSet: OnKidSet }) {
  const [areaRef, area] = useBoxSize<HTMLDivElement>();
  const [group, setGroup] = useState(0);
  const kid = cards.map(card => card.type === "kid");
  const kidsAt = area.width > 0 ? kidsRowAt(kid, area.width, area.height) : null;
  if (kidsAt !== null) {
    const rowHeight = Math.floor((area.height - STACK_ROW_GAP_PX) / 2);
    return (
      <div ref={areaRef} className="flex h-full min-h-0 min-w-0 flex-col" style={{ gap: STACK_ROW_GAP_PX }}>
        {[cards.slice(0, kidsAt), cards.slice(kidsAt)].map(row => (
          <div key={row[0].type} className="flex min-h-0 min-w-0" style={{ height: rowHeight }}>
            <CardRow key={row.map(cardKey).join()} cards={row} width={area.width} height={rowHeight} compact={compact} onToggle={onToggle} onKidSet={onKidSet} />
          </div>
        ))}
      </div>
    );
  }
  const sizes = area.width > 0 ? cardGroupSizes(kid, area.width, GROUP_PAGER_PX) : [cards.length];
  const grouped = sizes.length > 1;
  const width = Math.max(0, area.width - (grouped ? GROUP_PAGER_PX : 0));
  const groups: GymCard[][] = [];
  for (let at = 0, index = 0; index < sizes.length; at += sizes[index], index += 1) groups.push(cards.slice(at, at + sizes[index]));
  const current = Math.min(group, groups.length - 1);
  return (
    <div ref={areaRef} className="flex h-full min-h-0 min-w-0 gap-3">
      {area.width > 0 && area.height > 0 && (
        <CardRow key={`${current}:${groups[current].map(cardKey).join()}`} cards={groups[current]} width={width} height={area.height} compact={compact} onToggle={onToggle} onKidSet={onKidSet} />
      )}
      {grouped && (
        // On glass, like the cards: its count is unreadable straight on a photo.
        <div className={`flex w-[3.25rem] shrink-0 flex-col items-center gap-2 self-center rounded-[1.125rem] py-px ${GLASS}`} aria-label="More workouts">
          <button type="button" disabled={current === 0} onClick={() => setGroup(current - 1)} aria-label="Earlier workouts"
            className="flex h-12 w-12 items-center justify-center rounded-2xl bg-muted/70 active:bg-muted disabled:opacity-35"><ChevronLeft className="h-6 w-6" /></button>
          <span className={`tabular-nums text-foreground ${KIOSK_TEXT.meta}`}>{current + 1}/{groups.length}</span>
          <button type="button" disabled={current >= groups.length - 1} onClick={() => setGroup(current + 1)} aria-label={`More workouts (${current + 1} of ${groups.length})`}
            className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground active:bg-primary/90 disabled:opacity-35"><ChevronRight className="h-6 w-6" /></button>
        </div>
      )}
    </div>
  );
}

/** The last step of the type (13 px) at which a kid's rows that keep score are always a finger tall. */
const SCORE_ROW_LAST_STEP = 6;

/** Whether a parent's exercise takes a weight: its row opens the number pad. */
const takesWeight = (card: GymCard, index: number) => card.type === "workout" && (card.workout.exercises[index]?.weights?.length ?? 0) > 0;
const takesAnyWeight = (card: GymCard, from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i).some(index => takesWeight(card, index));

/** Cards shown together: measured at every ladder width, then drawn as planCards lays them out (see the top). */
function CardRow({ cards, width, height, compact, onToggle, onKidSet }: {
  cards: GymCard[]; width: number; height: number; compact: boolean; onToggle: OnToggle; onKidSet: OnKidSet;
}) {
  const fonts = useFontsReady();
  const n = cards.length;
  const g = cardsGeometry(n);
  const ladder = columnLadder(width, n);
  const content = JSON.stringify([cards.map(cardContent), width, height, fonts, compact]);
  // The largest type at which every card is whole (nextTypeStep), found again whenever what's shown changes, unless
  // these cards were laid out lately (FOUND_STEPS).
  const [search, setSearch] = useState(() => searchFrom(content));
  const current = search.content === content ? search : searchFrom(content);
  const { tried, step } = current;
  // Every card's rows at this step, unseen, at each ladder width (ids: card × 100 + width's place), and its header:
  // a lone card's across the screen, else in both shapes at each width (+ 10000 for the stacked one).
  const shapes: readonly HeaderShape[] = n === 1 ? ["wide"] : SIDE_SHAPES;
  const heads = useRef<Record<number, HTMLElement | null>>({});
  const lists = useRef<Record<number, HTMLElement | null>>({});
  const ids = cards.flatMap((_, card) => ladder.map((__, at) => card * 100 + at));
  const headIds = shapes.flatMap((_, shape) => ids.map(id => shape * 10000 + id));
  const measuredHeads = useMeasuredLists(heads, headIds, `${content}|${step}`);
  const measuredRows = useMeasuredLists(lists, ids, `${content}|${step}`);
  // Where a card's longest word doesn't fit a width, that width is skipped: a kid can't read "Pla nk".
  const headsOver = useMeasuredOverflow(heads, headIds, `${content}|${step}`);
  const rowsOver = useMeasuredOverflow(lists, ids, `${content}|${step}`);
  const headHeight = (card: number, at: number, shape: number) => measuredHeads?.[shape * 10000 + card * 100 + at]?.[0] ?? 0;
  // Beside others, the shorter shape at that width (round on a tie) of those whose words fit: drawn at that width or
  // wider, it's no taller.
  const headWhole = (card: number, at: number, shape: number) => !headsOver?.[shape * 10000 + card * 100 + at];
  const shapeAt = (card: number, at: number): HeaderShape => {
    if (n === 1) return "wide";
    if (headWhole(card, at, 0) !== headWhole(card, at, 1)) return headWhole(card, at, 1) ? "stacked" : "round";
    const stacked = headHeight(card, at, 1), round = headHeight(card, at, 0);
    // A kid's tie is "stacked": both copies can have the stars beside a set that wrapped, and drawn a little wider the
    // sets fit one row without them; "round" would then put them beside the name and break it ("Dap hne").
    return stacked < round || (stacked === round && cards[card].type === "kid") ? "stacked" : "round";
  };
  const plan = measuredHeads && measuredRows && headsOver && rowsOver
    ? planCards({
      step, smallest: GYM_ROW_TYPE_SMALLEST, width, height, chrome: LIST_CHROME_PX, pagerRow: CARD_PAGER_ROW_PX,
      measures: {
        widths: ladder,
        rows: cards.map((_, card) => ladder.map((__, at) => measuredRows[card * 100 + at] ?? [])),
        heads: cards.map((_, card) => ladder.map((__, at) => headHeight(card, at, shapes.indexOf(shapeAt(card, at))))),
        words: cards.map((_, card) => ladder.map((__, at) => !rowsOver?.[card * 100 + at] && !headsOver?.[shapes.indexOf(shapeAt(card, at)) * 10000 + card * 100 + at])),
      },
    })
    : null;
  useLayoutEffect(() => {
    if (!plan) return;
    const fits = plan.kind === "fits";
    if (tried[step] === fits) return;
    // A step not tried yet, or a remembered one that no longer holds: note it and draw the next to try.
    const now = { ...tried, [step]: fits };
    const next = nextTypeStep(now, GYM_ROW_TYPE_SMALLEST);
    if (now[next] !== undefined) keepFound(content, next, now[next]);
    setSearch({ content, tried: now, step: next });
  });
  const [pageOf, setPageOf] = useState<Record<string, number>>({});
  const laidOut = plan && plan.kind !== "smaller" && plan.cards.length === n ? plan : null;
  const type = GYM_ROW_TYPE[step];

  const row = (card: GymCard, index: number, still: boolean, squeezeRoom = 0, scoreRow: number | null = null) => {
    if (card.type === "kid") {
      const move = card.workout.exercises[index];
      // A finger's height for one that keeps score, measured in while the type is 13 px or more; smaller, only from
      // the height that's left (scoreRow), so it never adds a pager.
      const least = !move?.score ? undefined : step <= SCORE_ROW_LAST_STEP ? SCORE_ROW_PX : scoreRow ?? undefined;
      return move ? <KidExerciseRow key={move.id} workout={card.workout} exercise={move} type={type} step={step} still={still} minHeight={least} /> : <KidNoExercises key="none" type={type} still={still} />;
    }
    const exercise = card.workout.exercises[index];
    if (!exercise) {
      return <li key="none" className={`text-muted-foreground ${type.detail} ${ROW_SPACE[step]}`} aria-hidden={still || undefined}>No exercises listed for this one.</li>;
    }
    const parts = exerciseParts(exercise);
    // A short note ("8 each side", "Plyo") joins sets × reps; a longer one is a line or two of its own, under them.
    const shortNote = !!exercise.notes && exercise.notes.length <= SHORT_NOTE_CHARS;
    const note = exercise.notes && !squeezeRoom && shortNote ? <span className={`inline-block max-w-full break-words ${QUIET}`}>{exercise.notes}</span> : null;
    const detail = parts.length > 0 || note ? (
      <>
        {parts.length > 0 && <span className="font-medium tabular-nums text-foreground/90">{exerciseLine(parts)}</span>}
        {parts.length > 0 && note && <span className={QUIET}>{"\u00a0· "}</span>}
        {note}
      </>
    ) : null;
    // Taller than a whole column even at the smallest type (very long notes): a page to itself, its notes smaller still.
    const squeeze = squeezeRoom > 0;
    // One that takes a weight shares the height its column has left with the others that do (`list` below): as even as
    // their words allow, up to a finger's each.
    const shares = !still && !squeeze && takesWeight(card, index);
    return (
      <li key={exercise.id} className={`relative flex border-b border-border/50 last:border-b-0 ${shares ? "flex-[1_1_0px] items-center" : "items-start"} ${ROW_SPACE[step]}`} style={squeeze ? { height: squeezeRoom } : undefined} aria-hidden={still || undefined}>
        <span className={`mt-0.5 flex shrink-0 items-center justify-center rounded-full bg-primary/12 font-semibold tabular-nums text-primary ${ROW_NUMBER[step]}`}>{index + 1}</span>
        <div className={`min-w-0 flex-1 ${squeeze ? "flex h-full flex-col" : ""}`}>
          {/* The whole name, wrapping between words: never "…". */}
          {/* The name, then sets × reps and a short note ("2 × 8 · 8 each side"): on the name's line when they fit,
              else on the next line whole (inline blocks), a short note that doesn't fit the rest of that line starting
              another, the dot staying behind. Never broken inside a word or a number. */}
          <p className={`flow-root break-words ${type.name}`}>
            <span data-fit-text className="font-semibold">{exercise.name}</span>
            {detail && <>{"\u2002"}<span className={`inline-block max-w-full break-words ${type.detail}`}>{detail}</span></>}
            {exercise.weights && exercise.weights.length > 0 && <>{" "}<WeightChip workout={card.workout} exercise={exercise} still={still} /></>}
          </p>
          {exercise.notes && !squeeze && !shortNote && <p className={`break-words ${QUIET} ${type.detail}`}>{exercise.notes}</p>}
          {exercise.notes && squeeze && <FitBlock className={`min-h-0 flex-1 ${QUIET}`} max={11} min={10} lineHeight={1.375}>{exercise.notes}</FitBlock>}
        </div>
      </li>
    );
  };
  const rowsOf = (card: GymCard, still: boolean) => Array.from({ length: rowCount(card) }, (_, index) => row(card, index, still));
  // Until measured, the cards share the width evenly, one column each.
  const cardWidths = laidOut ? laidOut.cards.map(card => card.width) : cards.map(() => Math.floor((width - (n - 1) * g.cardGap) / n));

  return (
    <div className="relative min-h-0 min-w-0 flex-1" data-testid="gym-cards" data-step={step} data-fit={plan?.kind ?? "measuring"} data-height={height}>
      <CardMeasurers measured={`${content}|${step}`} cards={cards} ladder={ladder} shapes={shapes} headWidth={n === 1 ? width - 2 * g.pad : null}
        step={step} compact={compact} heads={heads} lists={lists} rowsOf={rowsOf} />
      <div className="grid h-full min-h-0" style={{ gridTemplateColumns: n === 1 ? "minmax(0,1fr)" : `${cardWidths.slice(0, -1).map(px => `${px}px`).join(" ")} minmax(0,1fr)`, columnGap: g.cardGap }}>
        {cards.map((card, index) => {
          const placed = laidOut?.cards[index] ?? null;
          const rows = placed && measuredRows ? measuredRows[index * 100 + placed.at] ?? null : null;
          const columns = placed?.columns ?? 1;
          const pages = rows && placed ? exerciseColumns(rows, placed.room, columns) : [[[0, rowCount(card)] as [number, number]]];
          const key = cardKey(card);
          const page = Math.min(pageOf[key] ?? 0, pages.length - 1);
          const drawn = placed && !placed.pages ? Math.max(1, pages[0].length) : columns;
          // The last resort: an exercise taller than a whole column even at the smallest type gets a page to itself.
          const squeezeAt = (at: number) => (card.type === "workout" && placed?.pages && rows && rows[at] > placed.room && card.workout.exercises[at]?.notes ? placed.room : 0);
          const inside = cardWidths[index] - 2 * g.pad;
          // Until measured, the shape for a column of this card's width.
          const shape = placed ? shapeAt(index, placed.headAt) : n === 1 ? "wide" : "stacked";
          const next = page >= pages.length - 1 ? 0 : page + 1;
          return (
            <section key={key} aria-label={cardTitle(card)}
              // Done: the ring is drawn inside the card, since the screen's <main> clips anything above its top edge.
              // px-4 / px-2 and GLASS's 1 px border are cardsGeometry's pad (17 / 9).
              className={`flex h-full min-h-0 min-w-0 flex-col overflow-hidden ${n === 1 ? "rounded-[1.75rem] px-4" : "rounded-3xl px-2"} ${GLASS} ${(card.type === "kid" ? card.workout.finished : card.workout.done) ? "ring-2 ring-inset ring-emerald-500/50" : ""}`}
              data-testid={card.type === "kid" ? "gym-kid-workout" : "gym-workout"}>
              <CardHeader card={card} shape={shape} step={step} compact={compact} onToggle={onToggle} onKidSet={onKidSet} width={placed ? inside : null} minHeight={laidOut?.header ?? undefined} />
              <div className="min-h-0 flex-1 pt-1">
                <div className="grid items-start" style={{ gridTemplateColumns: `repeat(${drawn},minmax(0,1fr))`, columnGap: g.columnGap }}
                  data-testid="gym-exercises" data-step={step} data-columns={drawn} data-pages={pages.length}>
                  {pages[page].map(([from, to]) => {
                    // The column's spare height goes to the rows that take a tap, up to a finger's each: a kid's that keep
                    // score, and a parent's that take a weight.
                    const scoreRow = card.type === "kid" && rows && placed
                      ? scoreRowMinPx(rows.slice(from, to), card.workout.exercises.slice(from, to).map(exercise => !!exercise.score), placed.room) : null;
                    const list = card.type === "workout" && rows && placed && !placed.pages
                      ? Math.min(placed.room, rows.slice(from, to).reduce((sum, height, i) => sum + (takesWeight(card, from + i) ? Math.max(height, SCORE_ROW_PX) : height), 0)) : null;
                    return (
                      <ol key={from} className="flex min-w-0 flex-col" style={list !== null && takesAnyWeight(card, from, to) ? { height: list } : undefined}>
                        {Array.from({ length: to - from }, (_, offset) => row(card, from + offset, false, squeezeAt(from + offset), scoreRow))}
                      </ol>
                    );
                  })}
                </div>
              </div>
              {pages.length > 1 && (inside >= PAGER_BOTH_PX ? (
                <div className="flex h-14 shrink-0 items-center justify-end gap-2 pb-1">
                  <span className={`tabular-nums text-muted-foreground ${KIOSK_TEXT.meta}`}>{page + 1}/{pages.length}</span>
                  <button type="button" disabled={page === 0} onClick={() => setPageOf(old => ({ ...old, [key]: page - 1 }))} aria-label={`${cardTitle(card)}: earlier exercises`}
                    className="flex h-12 w-12 items-center justify-center rounded-2xl bg-muted/70 active:bg-muted disabled:opacity-35"><ChevronLeft className="h-6 w-6" /></button>
                  <button type="button" disabled={page >= pages.length - 1} onClick={() => setPageOf(old => ({ ...old, [key]: page + 1 }))}
                    aria-label={`${cardTitle(card)}: more exercises (page ${page + 1} of ${pages.length})`}
                    className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground active:bg-primary/90 disabled:opacity-35"><ChevronRight className="h-6 w-6" /></button>
                </div>
              ) : (
                // A narrow card: its count and one button that goes round the pages.
                <div className="flex h-14 shrink-0 items-center justify-end gap-2 pb-1">
                  <span className={`tabular-nums text-muted-foreground ${KIOSK_TEXT.meta}`}>{page + 1}/{pages.length}</span>
                  <button type="button" onClick={() => setPageOf(old => ({ ...old, [key]: next }))}
                    aria-label={next === 0 ? `${cardTitle(card)}: back to the first exercises` : `${cardTitle(card)}: more exercises (page ${page + 1} of ${pages.length})`}
                    className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground active:bg-primary/90"><ChevronRight className="h-6 w-6" /></button>
                </div>
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The unseen copies CardRow measures: each card's header in its shapes and its rows, at every ladder width. Drawn
 * again only when what's measured changes (`measured`), not on every minute's reload.
 */
const CardMeasurers = memo(function CardMeasurers({ cards, ladder, shapes, headWidth, step, compact, heads, lists, rowsOf }: {
  measured: string; cards: GymCard[]; ladder: number[]; shapes: readonly HeaderShape[];
  /** A lone card's header is as wide as the screen; else as wide as each ladder width. */
  headWidth: number | null;
  step: number; compact: boolean;
  heads: React.RefObject<Record<number, HTMLElement | null>>; lists: React.RefObject<Record<number, HTMLElement | null>>;
  rowsOf: (card: GymCard, still: boolean) => ReactNode[];
}) {
  return cards.map((card, index) => ladder.map((x, at) => (
    <div key={`${cardKey(card)}:${at}`}>
      {shapes.map((shape, shapeIndex) => (
        <div key={shape} className={MEASURER} aria-hidden="true" style={{ right: "auto", width: headWidth ?? x }}>
          <div ref={element => { heads.current[shapeIndex * 10000 + index * 100 + at] = element; }}>
            <CardHeader card={card} shape={shape} step={step} compact={compact} onToggle={stillToggle} onKidSet={stillKidSet} width={headWidth ?? x} still />
          </div>
        </div>
      ))}
      <div className={MEASURER} aria-hidden="true" style={{ right: "auto", width: x }}>
        <ol ref={element => { lists.current[index * 100 + at] = element; }} className="flex flex-col">{rowsOf(card, true)}</ol>
      </div>
    </div>
  )));
}, (before, after) => before.measured === after.measured);
/** A measuring copy's Done never saves anything, nor its sets. */
const stillToggle: OnToggle = async () => null;
const stillKidSet: OnKidSet = async () => ({ ok: false, problem: "", reload: false });

/**
 * A card's header: whose it is, the title (whole, wrapping between words) and when, how long and whose, then Done.
 * A lone card's has Done in words beside the title ("wide"); beside others, Done is a round button, with the title
 * beside the photo ("round") or under the photo and Done ("stacked"), whichever is shorter at the card's width.
 */
function CardHeader({ card, shape, step, compact, onToggle, onKidSet, width = null, minHeight, still = false }: {
  card: GymCard; shape: HeaderShape; step: number; compact: boolean; onToggle: OnToggle; onKidSet: OnKidSet;
  /** Its width inside the card, px, when known (a kid's puts what it's worth after the sets when there's room). */
  width?: number | null;
  /** The tallest header among the cards, so their lists start level. */
  minHeight?: number;
  /** A measuring copy. */
  still?: boolean;
}) {
  const type = GYM_ROW_TYPE[step];
  // A kid's: their letter and first name, their workout and its worth, their sets.
  // "round" (and a lone card's "wide"): its stars beside the name; "stacked": after the workout's name.
  if (card.type === "kid") return <KidCardHeader workout={card.workout} type={type} shape={shape === "stacked" ? "after" : "beside"} width={width} minHeight={minHeight} onSet={onKidSet} still={still} />;
  const { workout } = card;
  const meta = metaText(workout);
  const words = (
    <>
      <h2 className={`break-words font-semibold ${type.title}`}>{workout.title}</h2>
      {meta && <p className={`break-words font-medium tabular-nums ${QUIET} ${type.detail}`}>{meta}</p>}
    </>
  );
  const done = <WorkoutDone workout={workout} compact={compact} round={shape !== "wide"} onToggle={onToggle} still={still} />;
  if (shape === "stacked") {
    // gap-1: a photo (36 px) and Done (48 px) still sit side by side in the narrowest card (90 px).
    return (
      <header className="relative flex shrink-0 flex-col gap-1 border-b border-border/60 py-1.5" style={minHeight ? { minHeight } : undefined}>
        <div className="flex flex-wrap items-center justify-between gap-1"><Who people={workout.participants} small />{done}</div>
        <div className="min-w-0">{words}</div>
      </header>
    );
  }
  return (
    <header className={`relative flex shrink-0 items-center border-b border-border/60 ${shape === "wide" ? "gap-3" : "gap-2"} ${compact ? "py-1.5" : "py-2"}`} style={minHeight ? { minHeight } : undefined}>
      <Who people={workout.participants} small={shape !== "wide"} />
      <div className="min-w-0 flex-1">{words}</div>
      {done}
    </header>
  );
}

/** Whose workout: one photo, or two overlapping. */
function Who({ people, small = false }: { people: GymPerson[]; small?: boolean }) {
  if (people.length === 0) return null;
  const shown = people.slice(0, 2);
  return (
    <span className="flex shrink-0 items-center" aria-label={peopleText(people, "and")} role="img">
      {shown.map((person, index) => (
        <KioskAvatar key={person.id} memberId={person.id} name={person.name} initials={null} color={person.color}
          className={`${small ? "h-9 w-9 text-sm" : "h-11 w-11 text-base"} font-semibold ring-2 ring-background ${index > 0 ? "-ml-3" : ""}`} />
      ))}
    </span>
  );
}

/**
 * Done for a planned workout: tap, then "Sure?" (like the kitchen's chores), then it's checked off; a done one
 * offers Undo. One size in every state, so the title never re-wraps under a finger: words on a lone card, else a
 * round button. A logged workout (already done in the app) just says so.
 */
function WorkoutDone({ workout, compact, round, onToggle, still }: { workout: GymWorkout; compact: boolean; round: boolean; onToggle: OnToggle; still: boolean }) {
  const [step, setStep] = useState<"idle" | "confirm" | "saving">("idle");
  const [error, setError] = useState<string | null>(null);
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

  const size = round ? "h-12 w-12" : `w-[7.25rem] ${compact ? "h-12" : "h-14"}`;
  if (!workout.planned) {
    return round
      ? <span role="img" aria-label="Logged" className={`flex shrink-0 items-center justify-center rounded-full bg-emerald-600/15 text-emerald-800 dark:text-emerald-300 ${size}`}><Check className="h-6 w-6" /></span>
      : <span className={`flex shrink-0 items-center justify-center gap-2 rounded-full bg-emerald-600/15 text-base font-semibold text-emerald-800 dark:text-emerald-300 ${size}`}><Check className="h-5 w-5" /> Logged</span>;
  }
  const save = async (done: boolean) => {
    setStep("saving");
    const problem = await onToggle(workout, done);
    setStep("idle");
    if (problem) setError(problem);
  };
  const onTap = () => {
    if (still || step === "saving") return;
    if (workout.done) { void save(false); return; }
    if (step === "idle") { setError(null); setStep("confirm"); return; }
    void save(true);
  };
  const label = workout.done ? "Undo" : step === "confirm" ? "Sure?" : step === "saving" ? "Saving" : "Done";
  const look = workout.done
    ? "border-2 border-amber-500/60 bg-amber-50 text-amber-900 active:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-200"
    : step === "idle"
      ? "border-2 border-emerald-500/40 text-emerald-700 active:bg-emerald-500/10 dark:text-emerald-400"
      : "bg-emerald-600 text-white shadow-md shadow-emerald-600/30";
  const icon = step === "saving" ? <Loader2 className="h-6 w-6 animate-spin" /> : workout.done ? <Undo2 className="h-6 w-6" /> : <Check className="h-6 w-6" />;
  return (
    <div className="flex shrink-0 flex-col items-center">
      <button type="button" onClick={onTap} disabled={step === "saving"} tabIndex={still ? -1 : undefined}
        aria-label={workout.done ? `Undo: ${workout.title} isn't done` : step === "confirm" ? `Confirm ${workout.title} is done` : `Mark ${workout.title} done`}
        className={`flex items-center justify-center gap-2 rounded-full font-semibold transition-colors ${round ? "text-xs" : "text-base"} ${size} ${look}`}>
        {/* Round: the icon, and "Sure?" in words while it waits for the second tap. */}
        {round ? (step === "confirm" && !workout.done ? label : icon) : <>{icon}{label}</>}
      </button>
      {/* Under the button, over the list's first line for a moment: the header keeps its height. Inside the
          narrowest card (one 110 px column) when Done is round. */}
      {/* Under the header (its containing block), so in a narrow card it's never wider than the card. */}
      {error && <p role="alert" className={`absolute top-full z-10 mt-1 rounded-xl bg-destructive px-2 py-1 text-center text-sm font-semibold leading-tight text-destructive-foreground shadow-lg ${round ? "inset-x-0" : "right-0 w-40"}`}>{error}</p>}
    </div>
  );
}

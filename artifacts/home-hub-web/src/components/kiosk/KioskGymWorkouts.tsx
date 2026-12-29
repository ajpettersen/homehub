// The gym screen's workouts: a tab per kind (components/kiosk/KioskGymScreen.tsx:
// Workout, Run). The parents' workout is one part at a time, big
// (KioskGymSections.tsx), with the kids in a slim rail beside it, or under it
// on an upright screen (KioskGymKidRail.tsx): everyone on one tab, nobody
// switching for a kid (AJ, 2026-12-24 and 2026-12-29). With the parents done,
// locked or without a workout, the kids' cards take the space: side by side,
// each whole ("display the entire workout at one time with out clicking").
// A kid's name in the rail opens their one card.
//
// The kids' cards: nothing scrolls and nothing is cut off. Each card's header
// and exercises are measured, unseen, at a ladder of column widths
// (columnLadder), and they wear the largest type (GYM_ROW_TYPE, 20 px down to
// 11 px) at which every card fits whole side by side (planCards): each as
// narrow as it can be, then every column gets the same share of the width left
// over. The type is found in at most five tries (nextTypeStep) and remembered.
// Only a card too long even at 11 px pages, inside itself; more cards than fit
// across (cardGroupSizes) page as a group. They're open while the parents' are
// locked: then one compact locked card opens the keypad (KioskGymScreen.tsx).

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Check, ChevronLeft, ChevronRight, Dumbbell, Lock } from "lucide-react";
import {
  cardsGeometry, columnLadder, defaultKind, exerciseColumns, nextTypeStep, peopleText, planCards, workoutsOfKind, type GymToday, type GymWorkoutKind,
} from "@/lib/gymScreen";
import { sectioned, unsectioned } from "@/lib/gymChecks";
import type { GymSection } from "@/lib/gymSections";
import { SCORE_ROW_PX, atEndGame, cardGroupSizes, cardWorkout, scoreChipText, scoreRowMinPx, type GymKidWorkout } from "@/lib/gymKids";
import { KioskGymKidRail } from "./KioskGymKidRail";
import { KidCardHeader, KidExerciseRow, KidGameLine, KidNoExercises, type OnKidSet } from "./KioskGymKidParts";
import { KioskGymSections, type OnCheck } from "./KioskGymSections";
import { GLASS } from "./kioskLayout";
import { KIOSK_TEXT } from "./kioskSizes";
import { GYM_ROW_TYPE, GYM_ROW_TYPE_SMALLEST } from "./kioskTextFit";
import { MEASURER, useBoxSize, useFontsReady, useMeasuredLists, useMeasuredOverflow } from "./useTextFit";

/** A card's quiet words: stronger than the muted colour, which is too faint at the foot of a light card over a dark background. */
const QUIET = "text-foreground/75";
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

type HeaderShape = "wide" | "round" | "stacked";

const cardKey = (workout: GymKidWorkout) => workout.id;
/** A card's name for buttons read aloud. */
const cardTitle = (workout: GymKidWorkout) => `${workout.kidName}: ${workout.name}`;
/**
 * What's measured on a card: a change starts the type again from the largest. A kid's sets done aren't in it: the
 * card is as tall whatever's done, so a tap never changes the type (only the game at the end, when it's its turn).
 */
const cardContent = (workout: GymKidWorkout) => [workout.id, workout.kidName, workout.name, workout.sets, workout.points, atEndGame(workout),
  workout.exercises.map(exercise => [exercise.id, exercise.text, exercise.icon, exercise.score ? scoreChipText(exercise.score) : ""])];
/** Its rows: one per exercise, or the one line saying there are none (and the line over the game at the end). */
const rowCount = (card: GymKidWorkout) => Math.max(1, card.exercises.length + (atEndGame(card) ? 1 : 0));

export function KioskGymWorkouts({ today, kids, kind, compact, onCheck, checkLine = null, onKidSet, onOpenLock }: {
  /** Today's workouts for the screen's people (Settings → Wall screen → Screens), in the server's order; null while locked. */
  today: GymToday | null;
  /** The kids' workouts today, oldest first (open while locked). */
  kids: GymKidWorkout[];
  /** The tab on screen; null: the one the workouts open to. */
  kind: GymWorkoutKind | null;
  compact: boolean;
  /** Checks a part of a parents' workout off, or takes it back. */
  onCheck: OnCheck;
  /** What to say about saving the checks, if anything. */
  checkLine?: string | null;
  /** Marks a kid's set done or not; resolves to the server's answer. */
  onKidSet: OnKidSet;
  /** While the parents' workouts are locked: opens the keypad. */
  onOpenLock?: () => void;
}) {
  const [areaRef, area] = useBoxSize<HTMLDivElement>();
  // What someone picked: a workout (when there are several) and a part of it. Nothing: the next to do.
  const [picked, setPicked] = useState<{ workoutId: string; section: GymSection | null } | null>(null);
  // The kid whose whole card is open, from the rail.
  const [openKid, setOpenKid] = useState<string | null>(null);
  const shown = kind ?? (today ? defaultKind(today.workouts) : null) ?? "workout";
  const shownKids = shown === "workout" ? kids : [];
  const parents = useMemo(() => (today && today.people.length > 0 ? workoutsOfKind(today.workouts, shown).map(shown === "run" ? unsectioned : sectioned) : []), [today, shown]);
  const cards = (list: GymKidWorkout[]) => <CardGroups cards={list} compact={compact} onKidSet={onKidSet} />;
  const open = shownKids.find(workout => workout.id === openKid);
  // Finished on their open card (the last set, the game, its score): back to everyone, with their stars over it.
  const openAs = useRef<{ id: string; finished: boolean } | null>(null);
  useEffect(() => {
    if (open?.finished && openAs.current?.id === open.id && !openAs.current.finished) setOpenKid(null);
    openAs.current = open ? { id: open.id, finished: open.finished } : null;
  }, [open]);

  if (!today) {
    // Locked: the parents' workout as one card that opens the keypad, then the kids'.
    return (
      <div className="flex h-full min-h-0 min-w-0 gap-2">
        <SideCard onOpen={onOpenLock} label="Parents' workouts are locked. Tap to type the PIN" testId="gym-locked-card"
          icon={<Lock className="h-7 w-7" aria-hidden />} title="Parents' workouts" text="Locked. Tap to unlock." />
        {shownKids.length > 0 && <div className="min-h-0 min-w-0 flex-1">{cards(shownKids)}</div>}
      </div>
    );
  }
  if (parents.length === 0 && shownKids.length === 0) {
    return today.people.length === 0
      ? <Notice title="Whose workouts?" text="Pick whose workouts this screen shows in HomeHub: Settings → Wall screen → Screens." />
      : <Notice title="Rest day" text={`Nothing is planned today for ${peopleText(today.people)}.`} />;
  }
  if (open) {
    return (
      <div className="flex h-full min-h-0 min-w-0 gap-2">
        <button type="button" onClick={() => setOpenKid(null)} aria-label="Back to everyone's workouts" data-testid="gym-kid-back"
          className={`flex h-full w-16 shrink-0 flex-col items-center justify-center gap-1 rounded-3xl text-base font-semibold active:bg-muted/40 ${GLASS}`}>
          <ArrowLeft className="h-7 w-7" aria-hidden />Back
        </button>
        <div className="min-h-0 min-w-0 flex-1">
          {cards([open])}
        </div>
      </div>
    );
  }
  if (parents.length === 0) return cards(shownKids);
  const allDone = parents.every(workout => workout.done);
  if (allDone && shownKids.length > 0 && !picked) {
    const last = parents[parents.length - 1];
    return (
      <div className="flex h-full min-h-0 min-w-0 gap-2">
        <SideCard onOpen={() => setPicked({ workoutId: last.id, section: null })} label="Parents' workout is done. Tap to see it" testId="gym-parents-done"
          icon={<Check className="h-8 w-8" strokeWidth={3} aria-hidden />} done title="Workout done" text="Tap to see it." />
        <div className="min-h-0 min-w-0 flex-1">{cards(shownKids)}</div>
      </div>
    );
  }
  const current = parents.find(workout => workout.id === picked?.workoutId) ?? parents.find(workout => !workout.done) ?? parents[parents.length - 1];
  const upright = area.height > area.width;
  return (
    <div ref={areaRef} className={`flex h-full min-h-0 min-w-0 gap-2 ${upright ? "flex-col" : ""}`}>
      <KioskGymSections workout={current} others={parents} picked={picked?.workoutId === current.id ? picked.section : null} line={checkLine} onCheck={onCheck}
        onPick={section => setPicked(section ? { workoutId: current.id, section } : null)} onPickWorkout={workoutId => setPicked({ workoutId, section: null })} />
      {shownKids.length > 0 && area.width > 0 && (
        <div className="shrink-0" style={upright ? { height: Math.min(shownKids.length * RAIL_ROW_PX, Math.round(area.height * 0.42)) } : { width: Math.round(Math.min(320, Math.max(224, area.width * 0.27))) }}>
          <KioskGymKidRail kids={shownKids} onKidSet={onKidSet} onOpen={setOpenKid} />
        </div>
      )}
    </div>
  );
}

/** A kid's row under the parents' workout on an upright screen, px. */
const RAIL_ROW_PX = 104;

/** The parents' workouts as one narrow card beside the kids': locked (it says nothing about them), or done. */
function SideCard({ onOpen, label, testId, icon, title, text, done = false }: {
  onOpen?: () => void; label: string; testId: string; icon: ReactNode; title: string; text: string; done?: boolean;
}) {
  return (
    <button type="button" onClick={onOpen} aria-label={label} data-testid={testId}
      className={`flex h-full w-[8.5rem] shrink-0 flex-col items-center justify-center gap-3 rounded-3xl px-3 text-center active:bg-muted/40 ${GLASS}`}>
      <span className={`flex h-14 w-14 items-center justify-center rounded-2xl ${done ? "bg-emerald-600 text-white" : "bg-primary/12 text-primary"}`}>{icon}</span>
      <span className="break-words text-lg font-semibold leading-tight">{title}</span>
      <span className={`break-words ${QUIET} ${KIOSK_TEXT.meta}`}>{text}</span>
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

/** The kids' cards, a group at a time when there are more than fit across (a pager beside them). */
function CardGroups({ cards: workouts, compact, onKidSet }: { cards: GymKidWorkout[]; compact: boolean; onKidSet: OnKidSet }) {
  const [areaRef, area] = useBoxSize<HTMLDivElement>();
  const [group, setGroup] = useState(0);
  const cards = workouts.map(cardWorkout);
  const sizes = area.width > 0 ? cardGroupSizes(cards.map(() => true), area.width, GROUP_PAGER_PX) : [cards.length];
  const grouped = sizes.length > 1;
  const width = Math.max(0, area.width - (grouped ? GROUP_PAGER_PX : 0));
  const groups: GymKidWorkout[][] = [];
  for (let at = 0, index = 0; index < sizes.length; at += sizes[index], index += 1) groups.push(cards.slice(at, at + sizes[index]));
  const current = Math.min(group, groups.length - 1);
  return (
    <div ref={areaRef} className="flex h-full min-h-0 min-w-0 gap-3">
      {area.width > 0 && area.height > 0 && (
        <CardRow key={`${current}:${groups[current].map(cardKey).join()}`} cards={groups[current]} width={width} height={area.height} compact={compact} onKidSet={onKidSet} />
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

/** Cards shown together: measured at every ladder width, then drawn as planCards lays them out (see the top). */
function CardRow({ cards, width, height, compact, onKidSet }: {
  cards: GymKidWorkout[]; width: number; height: number; compact: boolean; onKidSet: OnKidSet;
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
    return stacked < round || stacked === round ? "stacked" : "round";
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

  const row = (card: GymKidWorkout, index: number, still: boolean, scoreRow: number | null = null) => {
    const game = atEndGame(card);
    if (game && index === 0) return <KidGameLine key="game" type={type} still={still} />;
    const move = card.exercises[game ? index - 1 : index];
    // A finger's height for one that keeps score, measured in while the type is 13 px or more; smaller, only from
    // the height that's left (scoreRow), so it never adds a pager.
    const least = !move?.score ? undefined : step <= SCORE_ROW_LAST_STEP ? SCORE_ROW_PX : scoreRow ?? undefined;
    return move ? <KidExerciseRow key={move.id} workout={card} exercise={move} type={type} step={step} still={still} minHeight={least} /> : <KidNoExercises key="none" type={type} still={still} />;
  };
  const rowsOf = (card: GymKidWorkout, still: boolean) => Array.from({ length: rowCount(card) }, (_, index) => row(card, index, still));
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
          const columns = atEndGame(card) ? 1 : placed?.columns ?? 1;
          const pages = rows && placed ? exerciseColumns(rows, placed.room, columns) : [[[0, rowCount(card)] as [number, number]]];
          const key = cardKey(card);
          const page = Math.min(pageOf[key] ?? 0, pages.length - 1);
          const drawn = placed && !placed.pages ? Math.max(1, pages[0].length) : columns;
          const inside = cardWidths[index] - 2 * g.pad;
          // Until measured, the shape for a column of this card's width.
          const shape = placed ? shapeAt(index, placed.headAt) : n === 1 ? "wide" : "stacked";
          const next = page >= pages.length - 1 ? 0 : page + 1;
          return (
            <section key={key} aria-label={cardTitle(card)}
              // Done: the ring is drawn inside the card, since the screen's <main> clips anything above its top edge.
              // px-4 / px-2 and GLASS's 1 px border are cardsGeometry's pad (17 / 9).
              className={`flex h-full min-h-0 min-w-0 flex-col overflow-hidden ${n === 1 ? "rounded-[1.75rem] px-4" : "rounded-3xl px-2"} ${GLASS} ${card.finished ? "ring-2 ring-inset ring-emerald-500/50" : ""}`}
              data-testid="gym-kid-workout">
              <KidCardHeader workout={card} type={type} shape={shape === "stacked" ? "after" : "beside"} onSet={onKidSet} width={placed ? inside : null} minHeight={laidOut?.header ?? undefined} />
              <div className="min-h-0 flex-1 pt-1">
                <div className="grid items-start" style={{ gridTemplateColumns: `repeat(${drawn},minmax(0,1fr))`, columnGap: g.columnGap }}
                  data-testid="gym-exercises" data-step={step} data-columns={drawn} data-pages={pages.length}>
                  {pages[page].map(([from, to]) => {
                    // The column's spare height goes to the rows that keep score (they take a tap), up to a finger's each.
                    const scored = Array.from({ length: to - from }, (_, i) => !!card.exercises[from + i - (atEndGame(card) ? 1 : 0)]?.score);
                    const scoreRow = rows && placed ? scoreRowMinPx(rows.slice(from, to), scored, placed.room) : null;
                    return (
                      <ol key={from} className="flex min-w-0 flex-col">
                        {Array.from({ length: to - from }, (_, offset) => row(card, from + offset, false, scoreRow))}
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
  measured: string; cards: GymKidWorkout[]; ladder: number[]; shapes: readonly HeaderShape[];
  /** A lone card's header is as wide as the screen; else as wide as each ladder width. */
  headWidth: number | null;
  step: number; compact: boolean;
  heads: React.RefObject<Record<number, HTMLElement | null>>; lists: React.RefObject<Record<number, HTMLElement | null>>;
  rowsOf: (card: GymKidWorkout, still: boolean) => ReactNode[];
}) {
  return cards.map((card, index) => ladder.map((x, at) => (
    <div key={`${cardKey(card)}:${at}`}>
      {shapes.map((shape, shapeIndex) => (
        <div key={shape} className={MEASURER} aria-hidden="true" style={{ right: "auto", width: headWidth ?? x }}>
          <div ref={element => { heads.current[shapeIndex * 10000 + index * 100 + at] = element; }}>
            <KidCardHeader workout={card} type={GYM_ROW_TYPE[step]} shape={shape === "stacked" ? "after" : "beside"} onSet={stillKidSet} width={headWidth ?? x} still />
          </div>
        </div>
      ))}
      <div className={MEASURER} aria-hidden="true" style={{ right: "auto", width: x }}>
        <ol ref={element => { lists.current[index * 100 + at] = element; }} className="flex flex-col">{rowsOf(card, true)}</ol>
      </div>
    </div>
  )));
}, (before, after) => before.measured === after.measured);
/** A measuring copy's sets never save anything. */
const stillKidSet: OnKidSet = async () => ({ ok: false, problem: "", reload: false });

// Everyone's workout on the gym screen at once, as equal cards (owner,
// 2026-12-29: "I dont want the kids to get squeezed out, there needs to be a
// way to get all the workouts on the page with similar looking font"): the
// parents' part of the moment (KioskGymSections.tsx) and each kid's whole
// workout, one exercise a line. One type size for every exercise on the page:
// the largest at which every card is whole, with the cards side by side or in
// rows, whichever lets the words be larger (useFitType.ts). Only what's too
// long even at the smallest type pages, inside its card. A set tap draws one
// card again and fits nothing.

import { Children, memo, useLayoutEffect, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { atEndGame, cardWorkout, scoreChipText, type GymKidWorkout } from "@/lib/gymKids";
import type { SectionedGymWorkout } from "@/lib/gymChecks";
import type { GymSection } from "@/lib/gymSections";
import type { GymWorkout } from "@/lib/gymScreen";
import { KidCardHeader, KidExerciseRow, KidGameLine, KidNoExercises, type OnKidSet } from "./KioskGymKidParts";
import { KioskGymSections, sectionShown, type OnCheck } from "./KioskGymSections";
import { GLASS } from "./kioskLayout";
import { useFitType, type Arrangement } from "./useFitType";

/** Exercises' type, px: the largest beside others, alone on the screen, and the smallest before a list pages. */
const TYPE_MAX = 26;
const TYPE_MAX_ALONE = 56;
const TYPE_MIN = 12;
/** A card is never narrower or shorter than this, px. */
const CARD_MIN_WIDTH = 160;
const CARD_MIN_HEIGHT = 170;
/** One line an exercise is worth this much smaller type; a list in two columns has to earn it. */
const ONE_LINE = 1.15;
/** Side by side on a wide screen unless rows make the words this much larger, so cards seldom move under a finger. */
const SIDE_BY_SIDE = 1.25;
const TWO_COLUMNS = 0.8;
/** Lists longer than this may go in two columns, in a card with room for them. */
const LONG_LIST = 6;
const TWO_COLUMNS_MIN_WIDTH = 330;
/** The least an exercise takes, em: one line (leading-snug) and its padding. */
const ROW_EM = 1.93;

/** The ways `cards` cards may share the page: every number of columns, spare places going to the first card, and the first a bit bigger. */
function cardLayouts(cards: number, parents: boolean, longest: number) {
  return (width: number, height: number): Arrangement[] => {
    const ways: Arrangement[] = [];
    for (let columns = cards; columns >= 1; columns--) {
      const rows = Math.ceil(cards / columns);
      const spare = rows * columns - cards;
      if (spare >= columns || (columns > 1 && width / columns < CARD_MIN_WIDTH) || (rows > 1 && height / rows < CARD_MIN_HEIGHT)) continue;
      for (const first of parents && cards > 1 ? [1, 1.25, 1.5] : [1]) {
        const tallest = height * (rows > 1 ? first / (first + rows - 1) : 1);
        // Two columns only where the widest card has room for them: elsewhere it's the same layout, looked at twice.
        const widest = width * (rows === 1 ? first / (first + columns - 1) : (spare + 1) / columns);
        for (const lines of longest > LONG_LIST && widest >= TWO_COLUMNS_MIN_WIDTH ? [1, 2] : [1]) {
          for (const oneLine of [false, true]) {
            ways.push({
              most: Math.floor(tallest / (Math.ceil(longest / lines) * ROW_EM)),
              weight: (oneLine ? ONE_LINE : 1) * (lines > 1 ? TWO_COLUMNS : 1) * (rows === 1 && width > height ? SIDE_BY_SIDE : 1),
              apply: box => {
                const share = (count: number, grows: boolean) => Array.from({ length: count }, (_, i) => `minmax(0,${grows && i === 0 ? first : 1}fr)`).join(" ");
                box.style.gridTemplateColumns = share(columns, rows === 1);
                box.style.gridTemplateRows = share(rows, rows > 1);
                (box.firstElementChild as HTMLElement).style.gridColumn = `span ${spare + 1}`;
                box.style.setProperty("--gym-wrap", oneLine ? "nowrap" : "normal");
                // Every width read before anything is written: reading one after a write lays the whole page out again.
                const lists = [...box.querySelectorAll<HTMLElement>("[data-testid=gym-exercises]")];
                const across2 = lists.map(list => lines > 1 && list.childElementCount > LONG_LIST && list.clientWidth >= TWO_COLUMNS_MIN_WIDTH);
                for (const [i, list] of lists.entries()) {
                  const across = across2[i] ? 2 : 1;
                  list.style.gridTemplateColumns = `repeat(${across},minmax(0,1fr))`;
                  list.style.gridTemplateRows = `repeat(${Math.max(1, Math.ceil(list.childElementCount / across))},minmax(min-content,3.2em))`;
                }
              },
            });
          }
        }
      }
    }
    return ways;
  };
}

/** What's fitted on a kid's card. The sets done aren't in it: a tap never changes the type (only the game, when it's its turn). */
const kidContent = (workout: GymKidWorkout) => [workout.kidName, workout.name, workout.sets, workout.points, atEndGame(workout),
  cardWorkout(workout).exercises.map(exercise => [exercise.text, exercise.score ? scoreChipText(exercise.score) : ""])];

export function KioskGymCards({ parents, kids, onKidSet }: {
  /** The parents' workout on screen, if theirs is. */
  parents: {
    workout: SectionedGymWorkout; others: GymWorkout[]; picked: GymSection | null; line: string | null;
    onPick: (workoutId: string | null, section: GymSection | null) => void;
    onMoveOn: (workoutId: string, section: GymSection | null, last: boolean) => void; onCheck: OnCheck;
  } | null;
  kids: GymKidWorkout[];
  onKidSet: OnKidSet;
}) {
  const listed = parents ? sectionShown(parents.workout, parents.picked).exercises : [];
  const longest = Math.max(1, listed.length, ...kids.map(kid => cardWorkout(kid).exercises.length));
  const cards = kids.length + (parents ? 1 : 0);
  const alone = cards === 1;
  const content = JSON.stringify([
    parents && [parents.workout.id, parents.workout.title, parents.workout.sections.length, parents.others.length, parents.line, listed.map(exercise => [exercise.name, exercise.sets, exercise.reps, exercise.durationSeconds, exercise.perSide])],
    kids.map(kidContent),
  ]);
  // Exercises a card shows at a time: all of them, and fewer only when they don't fit even at the smallest type.
  const [paged, setPaged] = useState<{ content: string; per: number } | null>(null);
  const per = paged?.content === content ? paged.per : longest;
  const [ref, fits] = useFitType<HTMLDivElement>(`${content}|${per}`, alone ? TYPE_MAX_ALONE : TYPE_MAX, TYPE_MIN, cardLayouts(cards, !!parents, Math.min(longest, per)));
  useLayoutEffect(() => {
    if (!fits && per > 1) setPaged({ content, per: Math.min(per - 1, Math.ceil(per * 0.7)) });
  }, [fits, per, content]);
  return (
    <div ref={ref} className="grid h-full min-h-0 min-w-0 flex-1 gap-2" data-testid="gym-cards">
      {parents && <KioskGymSections {...parents} per={per} big={alone} />}
      {kids.map(workout => <KidCard key={workout.id} workout={workout} per={per} onKidSet={onKidSet} />)}
    </div>
  );
}

/** Drawn again only when this kid's workout changes: not for a sibling's set, nor every minute's reload. */
const KidCard = memo(function KidCard({ workout, per, onKidSet }: { workout: GymKidWorkout; per: number; onKidSet: OnKidSet }) {
  const card = cardWorkout(workout);
  const title = `${workout.kidName}: ${workout.name}`;
  return (
    <section aria-label={title} data-testid="gym-kid-workout"
      // Done: the ring is drawn inside the card, since the screen's <main> clips anything above its top edge.
      className={`flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-3xl px-2.5 pb-1.5 ${GLASS} ${workout.finished ? "ring-2 ring-inset ring-emerald-500/50" : ""}`}>
      <KidCardHeader workout={card} onSet={onKidSet} />
      {atEndGame(card) && <KidGameLine />}
      <GymList per={per} title={title}>
        {card.exercises.length === 0 ? <KidNoExercises /> : card.exercises.map(exercise => <KidExerciseRow key={exercise.id} workout={card} exercise={exercise} />)}
      </GymList>
    </section>
  );
}, (before, after) => before.per === after.per && before.onKidSet === after.onKidSet && JSON.stringify(before.workout) === JSON.stringify(after.workout));

/** A card's exercises, `per` at a time, with one button that goes round the pages when there are more. */
export function GymList({ per, title, children }: { per: number; title: string; children: ReactNode }) {
  const [page, setPage] = useState(0);
  const rows = Children.toArray(children);
  const pages = Math.max(1, Math.ceil(rows.length / per));
  const at = Math.min(page, pages - 1);
  const last = at >= pages - 1;
  const Icon = last ? ChevronLeft : ChevronRight;
  return (
    <>
      <ol className="grid min-h-0 min-w-0 flex-1 grid-flow-col content-start gap-x-4 overflow-hidden" data-fit-box data-testid="gym-exercises" data-pages={pages}>
        {rows.slice(at * per, (at + 1) * per)}
      </ol>
      {pages > 1 && (
        <div className="flex h-[3.25rem] shrink-0 items-center justify-end gap-2 pb-1">
          <span className="text-base font-medium tabular-nums text-foreground/75">{at + 1}/{pages}</span>
          <button type="button" onClick={() => setPage(last ? 0 : at + 1)} aria-label={last ? `${title}: back to the first exercises` : `${title}: more exercises (page ${at + 1} of ${pages})`}
            className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground active:bg-primary/90"><Icon className="h-6 w-6" /></button>
        </div>
      )}
    </>
  );
}

// Everyone's workout on the gym screen at once, as equal cards (owner,
// 2026-12-29: "I dont want the kids to get squeezed out, there needs to be a
// way to get all the workouts on the page with similar looking font"): the
// parents' part of the moment (KioskGymSections.tsx) and each kid's whole
// workout, one exercise a line. One type size for every exercise on the page:
// the largest at which every card is whole, with the cards side by side or in
// rows, whichever lets the words be larger (useFitType.ts). Only what's too
// long even at the smallest type pages, inside its card. A set tap draws one
// card again and fits nothing.

import { Children, memo, useLayoutEffect, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { atEndGame, cardWorkout, scoreChipText, shortKidText, type GymKidWorkout } from "@/lib/gymKids";
import type { SectionedGymWorkout } from "@/lib/gymChecks";
import { shortExerciseName, type GymSection } from "@/lib/gymSections";
import type { GymWorkout } from "@/lib/gymScreen";
import { KidCardHeader, KidExerciseRow, KidGameLine, KidNoExercises, type OnKidSet } from "./KioskGymKidParts";
import { KioskGymSections, sectionShown, type OnCheck } from "./KioskGymSections";
import { GLASS } from "./kioskLayout";
import { useFitType, type Arrangement } from "./useFitType";
import { textWidth } from "./useTextFit";

/** Exercises' type, px: the largest beside others, alone on the screen, and the smallest before a list pages. */
const TYPE_MAX = 48;
const TYPE_MAX_ALONE = 96;
const TYPE_MIN = 12;
/** A card is never narrower or shorter than this, px. */
const CARD_MIN_WIDTH = 160;
/** The parents' card's own width beside the kids', tried against equal ones, which win unless it's worth a size. */
const UNEQUAL = 0.98;
const FIRST = [1, 0.9, 1.12, 1.25, 1.5];
const CARD_MIN_HEIGHT = 170;
/** One line an exercise, or no more than two, is worth this much smaller type: three-line names take longer to read than they gain (owner, 2026-12-29); a list in two columns has to earn it. */
const ONE_LINE = 1.25;
const TWO_LINES = 1.1;
/** Side by side on a wide screen unless rows make the words this much larger, so cards seldom move under a finger. */
const SIDE_BY_SIDE = 1.4;
const TWO_COLUMNS = 0.8;
/** Lists longer than this may go in two columns, in a card with room for them. */
const LONG_LIST = 6;
const TWO_COLUMNS_MIN_WIDTH = 330;
/** The least an exercise takes, em: one line (leading-[1.15]) and its padding. */
const ROW_PAD = 0.3;
/** The big card's: its names are on one line, so less room tells them apart. */
const ROW_PAD_BIG = 0.2;
const rowEm = (big: boolean) => 1.15 + 2 * (big ? ROW_PAD_BIG : ROW_PAD);
/** A row that takes a tap is a finger's height, while the lists are short enough for it. */
const ROW_TAP = 44;
const ROW_TAP_ROWS = 8;

/** What of a card's height and width its exercises surely don't have, px: a little less than its header, and than its sides. */
const HEADER_LEAST = 90;
const HEADER_LEAST_OTHER = 50;
const SIDES_LEAST = 16;
/** The room beside a card's exercises, its share of the gaps between cards included, px. */
const SIDES = 28;

/** How wide each of a card's exercises is on one line, em: a little less than drawn (no picture, amounts or chips). */
const emWidths = (texts: string[]) => texts.map(text => Math.max(0, textWidth(text, 100, 600) / 100 - 0.01 * text.length) * 0.98);

/** Below this the size matters more than a hole beside a picture, px. */
const LEAD_FROM = 24;

/** The widest start of a kid's row, em: the first words that stay together ("10 jumping") and the picture on their line. */
const leadWidth = (texts: string[]) => Math.max(0, ...texts.map(text => textWidth(text.split(" ")[0], 100, 700) / 100 + 1.25));

/**
 * The largest type a card could hold its exercises in, worked out from their widths: words never take fewer lines than
 * this says, so nothing larger needs looking at. Laying the page out to see costs a slow tablet far more.
 */
export function mostType(ems: number[], width: number, height: number, lines: number, columns: number, pad: number, max: number): number {
  const wide = width / columns;
  for (let px = max; px > 1; px--) {
    let tall = 0;
    for (const em of ems) {
      const takes = Math.max(1, Math.ceil(em * px / wide));
      if (takes > lines) { tall = Infinity; break; }
      tall += (takes * 1.15 + 2 * pad) * px;
    }
    if (tall <= height * columns + 1) return px;
  }
  return 1;
}

/** The ways `cards` cards may share the page: every number of columns, spare places going to the first card, and the first a bit bigger. */
function cardLayouts(lists: string[][], parents: boolean, longest: number, big: boolean, header: number, pages: boolean) {
  const cards = lists.length;
  return (width: number, height: number): Arrangement[] => {
    // Paged lists don't show it all: only their length says anything.
    const ems = pages ? null : lists.map(emWidths);
    // Any larger and a first word would drop under its picture, leaving a hole beside it. Short lists get there.
    const leads = lists.map((list, i) => (parents && i === 0 ? 0 : leadWidth(list)));
    const ways: Arrangement[] = [];
    for (let columns = cards; columns >= 1; columns--) {
      const rows = Math.ceil(cards / columns);
      const spare = rows * columns - cards;
      if (spare >= columns || (columns > 1 && width / columns < CARD_MIN_WIDTH) || (rows > 1 && height / rows < CARD_MIN_HEIGHT)) continue;
      for (const first of parents && cards > 1 ? FIRST : [1]) {
        const tallest = height * (rows > 1 ? first / (first + rows - 1) : 1);
        // Two columns only where the widest card has room for them: elsewhere it's the same layout, looked at twice.
        const widest = width * (rows === 1 ? first / (first + columns - 1) : (spare + 1) / columns);
        for (const lines of longest > LONG_LIST && widest >= TWO_COLUMNS_MIN_WIDTH ? [1, 2] : [1]) {
          for (const most of [2, 1, Infinity]) {
            ways.push({
              most: Math.min(Math.floor(tallest / (Math.ceil(longest / lines) * rowEm(big))), ...(ems ?? []).map((list, i) => {
                const wide = rows === 1 ? (i === 0 ? first : 1) / (first + columns - 1) : (i === 0 ? spare + 1 : 1) / columns;
                const tall = rows > 1 ? (i + spare < columns ? first : 1) / (first + rows - 1) : 1;
                return mostType(list, width * wide - SIDES_LEAST, height * tall - header, most, lines, big ? ROW_PAD_BIG : ROW_PAD, big ? TYPE_MAX_ALONE : TYPE_MAX);
              }), ...leads.map((lead, i) => lead ? Math.max(LEAD_FROM, Math.floor((width * (rows === 1 ? (i === 0 ? first : 1) / (first + columns - 1) : (i === 0 ? spare + 1 : 1) / columns) - SIDES) / lead)) : Infinity)),
              lines: most,
              weight: (first === 1 ? 1 : UNEQUAL) * (most === 1 ? ONE_LINE : most === 2 ? TWO_LINES : 1) * (lines > 1 ? TWO_COLUMNS : 1) * (rows === 1 && width > height ? SIDE_BY_SIDE : 1),
              apply: box => {
                const share = (count: number, grows: boolean) => Array.from({ length: count }, (_, i) => `minmax(0,${grows && i === 0 ? first : 1}fr)`).join(" ");
                box.style.gridTemplateColumns = share(columns, rows === 1);
                box.style.gridTemplateRows = share(rows, rows > 1);
                (box.firstElementChild as HTMLElement).style.gridColumn = `span ${spare + 1}`;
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
const kidContent = (workout: GymKidWorkout) => [workout.kidName, workout.sets, workout.points, atEndGame(workout),
  cardWorkout(workout).exercises.map(exercise => [exercise.text, exercise.score ? scoreChipText(exercise.score) : ""])];

export function KioskGymCards({ parents, kids, onKidSet, onOpen, big = false, footer = null }: {
  /** The parents' workout on screen, if theirs is. */
  parents: {
    workout: SectionedGymWorkout; others: GymWorkout[]; picked: GymSection | null; line: string | null;
    onPick: (workoutId: string | null, section: GymSection | null) => void;
    onMoveOn: (workoutId: string, section: GymSection | null, last: boolean) => void; onCheck: OnCheck;
  } | null;
  kids: GymKidWorkout[];
  onKidSet: OnKidSet;
  /** One card to fill the screen (the parents' is "parents"), or, there, back to everyone's. */
  onOpen?: (card: string) => void;
  /** One card, filling the screen. */
  big?: boolean;
  /** Music and Lock, under the first card: the others are as tall as the screen. */
  footer?: ReactNode;
}) {
  const listed = parents ? sectionShown(parents.workout, parents.picked).exercises : [];
  const longest = Math.max(1, listed.length, ...kids.map(kid => cardWorkout(kid).exercises.length));
  const cards = kids.length + (parents ? 1 : 0);
  const alone = cards === 1;
  const content = JSON.stringify([
    parents && [parents.workout.id, parents.workout.sections.length, parents.others.length, parents.line, listed.map(exercise => [exercise.name, exercise.sets, exercise.reps, exercise.durationSeconds, exercise.perSide])],
    kids.map(kidContent), big, !!footer,
  ]);
  const lists = [...(parents ? [listed.map(exercise => shortExerciseName(exercise.name))] : []), ...kids.map(kid => cardWorkout(kid).exercises.map(exercise => shortKidText(exercise.text)))];
  // Exercises a card shows at a time: all of them, and fewer only when they don't fit even at the smallest type.
  const [paged, setPaged] = useState<{ content: string; per: number } | null>(null);
  const per = paged?.content === content ? paged.per : longest;
  const [ref, fits] = useFitType<HTMLDivElement>(`${content}|${per}`, alone ? TYPE_MAX_ALONE : TYPE_MAX, TYPE_MIN, cardLayouts(lists, !!parents, Math.min(longest, per), alone, alone || (parents && parents.workout.sections.length <= 1) ? HEADER_LEAST_OTHER : HEADER_LEAST, per < longest));
  useLayoutEffect(() => {
    if (!fits && per > 1) setPaged({ content, per: Math.min(per - 1, Math.ceil(per * 0.7)) });
  }, [fits, per, content]);
  return (
    <div ref={ref} className="grid h-full min-h-0 min-w-0 flex-1 gap-1.5" data-testid="gym-cards"
      style={{ "--gym-row": longest <= ROW_TAP_ROWS ? `${ROW_TAP}px` : "0px", "--gym-pad": `${alone ? ROW_PAD_BIG : ROW_PAD}em` } as CSSProperties}>
      {parents && (
        <div className="flex min-h-0 min-w-0 flex-col gap-1.5">
          <KioskGymSections {...parents} per={per} big={big} alone={alone} onOpen={onOpen} />
          {footer}
        </div>
      )}
      {kids.map((workout, i) => <KidCard key={workout.id} workout={workout} label={kidLabel(kids, i)} per={per} onKidSet={onKidSet} onOpen={onOpen} big={big} />)}
    </div>
  );
}

/** Whose card it is. The workout's name is never said (owner, 2026-12-29); a kid with two today has a 1 and a 2. */
function kidLabel(kids: GymKidWorkout[], at: number): string {
  const { kidName } = kids[at];
  const same = kids.filter(kid => kid.kidName === kidName);
  return same.length > 1 ? `${kidName} ${same.indexOf(kids[at]) + 1}` : kidName;
}

/** Drawn again only when this kid's workout changes: not for a sibling's set, nor every minute's reload. */
const KidCard = memo(function KidCard({ workout, label, per, onKidSet, onOpen, big }: {
  workout: GymKidWorkout; label: string; per: number; onKidSet: OnKidSet; onOpen?: (card: string) => void; big: boolean;
}) {
  const card = cardWorkout(workout);
  return (
    <section aria-label={label} data-testid="gym-kid-workout"
      // Done: the ring is drawn inside the card, since the screen's <main> clips anything above its top edge.
      className={`relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl px-2 ${GLASS} ${workout.finished ? "ring-2 ring-inset ring-emerald-500/50" : ""}`}>
      <KidCardHeader workout={card} label={label} onSet={onKidSet} onOpen={onOpen} big={big} />
      {atEndGame(card) && <KidGameLine big={big} />}
      <GymList per={per} title={label}>
        {card.exercises.length === 0 ? <KidNoExercises /> : card.exercises.map(exercise => <KidExerciseRow key={exercise.id} workout={card} exercise={exercise} />)}
      </GymList>
    </section>
  );
}, (before, after) => before.per === after.per && before.label === after.label && before.onKidSet === after.onKidSet && before.onOpen === after.onOpen && before.big === after.big && JSON.stringify(before.workout) === JSON.stringify(after.workout));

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
      <ol className="grid min-h-0 min-w-0 flex-1 grid-flow-col content-start gap-x-4 overflow-hidden tracking-[-0.01em]" data-fit-box data-testid="gym-exercises" data-pages={pages}>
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

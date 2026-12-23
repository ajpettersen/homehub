// The Kids tab's Chores section: one column per kid, chores as tiles with Done.

import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, ListChecks, PartyPopper } from "lucide-react";
import { KIOSK_TEXT } from "@/components/kiosk/kioskSizes";
import { PointsBar, RewardsSheet } from "@/components/kiosk/KioskPoints";
import { KidRequestSheet, KidRequestsBar, type KioskKid } from "@/components/kiosk/KidRequests";
import { UpForGrabsSheet } from "@/components/kiosk/UpForGrabs";
import { DropGrabSheet } from "@/components/kiosk/DropGrab";
import { KidPicture } from "@/components/kiosk/KidPicture";
import { choreColumns, choreDueLater, columnGrid, dueLaterLabel } from "@/components/kiosk/kidChoreColumns";
import { nextStep, pagesByHeight, ROW_TYPE } from "./kioskTextFit";
import { type Measured, MEASURER, useBoxSize, useMeasured, useSharedStep, useStepNeed } from "./useTextFit";
import type { KioskChore, KioskSummary } from "./kioskTypes";
import { GLASS, Card, Empty, type ScreenShape, Avatar, useSize } from "./kioskLayout";
import { ChoreActionsContext, DoneButton, OverdueMark } from "./KioskChoreRow";
import { StarBadge } from "./StarBadge";

export function ChoresTab({ summary, shape, onRefresh, focusKid = null }: { summary: KioskSummary; shape: ScreenShape; onRefresh: () => void; focusKid?: string | null }) {
  // false = closed; otherwise which kid's stars were tapped (null = the Rewards button).
  const [rewardsOpen, setRewardsOpen] = useState<false | string | null>(false);
  const [kidSheet, setKidSheet] = useState<"reminder" | "grocery" | "grab" | null>(null);
  // A kid's own up-for-grabs copy they asked to drop (DropGrab.tsx).
  const [dropping, setDropping] = useState<{ chore: KioskChore; memberId: string } | null>(null);
  const postings = summary.upForGrabs ?? [];
  const points = summary.points?.kids.length ? summary.points : null;
  const kids = summary.kids ?? [];
  const anyChores = summary.chores.length > 0;
  const sheet = dropping ? (
    <DropGrabSheet chore={dropping.chore} memberId={dropping.memberId} compact={shape.compact} onClose={() => setDropping(null)} onChanged={onRefresh} />
  ) : rewardsOpen !== false && points ? (
    <RewardsSheet points={points} kidId={rewardsOpen} compact={shape.compact} onClose={() => setRewardsOpen(false)} onRequested={onRefresh} />
  ) : kidSheet === "grab" && kids.length && postings.length ? (
    <UpForGrabsSheet postings={postings} kids={kids} compact={shape.compact} onClose={() => setKidSheet(null)} onDone={onRefresh} />
  ) : (kidSheet === "reminder" || kidSheet === "grocery") && kids.length ? (
    <KidRequestSheet mode={kidSheet} kids={kids} waiting={summary.groceryRequests ?? []} compact={shape.compact} onClose={() => setKidSheet(null)} onDone={onRefresh} />
  ) : null;
  if (!anyChores && !points && !kids.length) return <Card title="Chores" Icon={ListChecks} tone="green"><Empty>Nothing due. Nice work, everyone. 🎉</Empty></Card>;
  // The sheet sits outside the glass: its backdrop blur would otherwise hold a
  // fixed overlay inside the card instead of over the whole screen.
  return (
    <>
      {/* With nothing due, the card ends after its one line and the photo shows below. */}
      <section className={`flex flex-col rounded-[1.75rem] px-6 pb-4 pt-2 ${anyChores ? "h-full" : ""} ${GLASS}`}>
        {/* Wide screens have room across: points and the kids' buttons share one line, leaving the height to chores. */}
        {points && kids.length > 0 && shape.wide ? (
          <div className="flex shrink-0 items-center gap-4 border-b border-border/60">
            <div className="min-w-0 flex-1 [&>div]:border-b-0"><PointsBar points={points} onOpen={kidId => setRewardsOpen(kidId ?? null)} give={{ pinSet: !!summary.exitPinSet, compact: shape.compact, onGiven: onRefresh }} /></div>
            <KidRequestsBar inline toolbar grocery={false} waiting={summary.groceryRequests?.length ?? 0} onOpen={setKidSheet} grabs={postings.length} onGrab={() => setKidSheet("grab")} />
          </div>
        ) : (
          <>
            {points && <PointsBar points={points} onOpen={kidId => setRewardsOpen(kidId ?? null)} give={{ pinSet: !!summary.exitPinSet, compact: shape.compact, onGiven: onRefresh }} />}
            {kids.length > 0 && <KidRequestsBar toolbar grocery={false} waiting={summary.groceryRequests?.length ?? 0} onOpen={setKidSheet} grabs={postings.length} onGrab={() => setKidSheet("grab")} />}
          </>
        )}
        {!anyChores
          ? <div className={`flex h-20 shrink-0 items-center text-muted-foreground ${KIOSK_TEXT.body}`}>Nothing due. Nice work, everyone. 🎉</div>
          : <KidChoreColumns chores={summary.chores} kids={kids} today={summary.today} compact={shape.compact} focusKid={focusKid}
            onDrop={(chore, memberId) => setDropping({ chore, memberId })} />}
      </section>
      {sheet}
    </>
  );
}

/**
 * A chore in a kid's column: its picture, its whole name (it wraps, never "…") and Done. Rows are at least
 * `tile` tall and grow with their name; each column measures its rows and the columns step their type down
 * together (ROW_TYPE) before a column pages. `tile` is also what columnGrid plans the grid with.
 */
const COLUMN_SIZES = {
  normal: { minWidth: 220, gap: 12, head: 56, tile: 84, pad: 4 },
  compact: { minWidth: 220, gap: 12, head: 48, tile: 72, pad: 4 },
} as const;
/** Columns narrower than this get the smaller picture, with the stars above Done, leaving the chore's name room to read. */
const COLUMN_NARROW = 400;
/** Columns narrower than this also tuck a smaller picture into the name's first lines. */
const COLUMN_TIGHT = 280;
/** A grabbed copy's quiet Drop, under its name: a full tap target (KIOSK_TAP), quiet type. */
const DROP_BUTTON = "clear-left mt-1 inline-flex h-12 items-center rounded-full border border-border/70 bg-background/70 px-4 text-sm font-semibold text-muted-foreground active:bg-muted";
/** How long a column opened from Home's "+N more" stays ringed. */
const FOCUS_MS = 4000;

/**
 * Kids → Chores: one column per kid, oldest first (kidChoreColumns.ts), so
 * every kid sees theirs on the first screen without paging (family survey,
 * 2026-12-15). A kid with nothing left keeps their column ("All done!"). A
 * column with more than fits pages itself with arrows in its heading, so
 * every slot below holds a chore (a short laptop window may only fit one).
 */
function KidChoreColumns({ chores, kids, today, compact, focusKid, onDrop }: {
  chores: KioskChore[]; kids: KioskKid[]; today: string; compact: boolean; focusKid: string | null; onDrop: (chore: KioskChore, memberId: string) => void;
}) {
  // Home's "+N more" names whose chores didn't fit there: that kid's column is ringed for a few seconds.
  const [marked, setMarked] = useState(focusKid);
  useEffect(() => {
    setMarked(focusKid);
    if (!focusKid) return;
    const timer = window.setTimeout(() => setMarked(null), FOCUS_MS);
    return () => window.clearTimeout(timer);
  }, [focusKid]);
  const [ref, size] = useSize<HTMLDivElement>();
  const columns = useMemo(() => choreColumns(chores, kids), [chores, kids]);
  // The smaller sizes on a short screen, or when the usual ones would leave a kid one chore at a time.
  const normal = columnGrid(columns.length, size.width, size.height, COLUMN_SIZES.normal);
  const small = compact || normal.fits < 2;
  const sizes = COLUMN_SIZES[small ? "compact" : "normal"];
  const { cols, rows } = small ? columnGrid(columns.length, size.width, size.height, sizes) : normal;
  const cellHeight = rows > 0 ? Math.floor((size.height - (rows - 1) * sizes.gap) / rows) : 0;
  const columnWidth = (size.width - (cols - 1) * sizes.gap) / cols;
  const narrow = columnWidth < COLUMN_NARROW;
  const tight = columnWidth < COLUMN_TIGHT;
  // Every column wears the same type: the smallest any of them needed to show all its chores.
  const [level, onNeed] = useSharedStep(small ? 1 : 0, columns.map(column => column.person ?? ""));
  return (
    // The gap above sits outside the measured box: clientHeight counts padding, so padding here cut the columns' bottoms off.
    <div className="flex min-h-0 flex-1 flex-col pt-3">
      <div ref={ref} className="min-h-0 flex-1 overflow-hidden">
        {size.width > 0 && (
          <div className="grid h-full" style={{ gridTemplateColumns: `repeat(${cols},minmax(0,1fr))`, gridAutoRows: cellHeight, gap: sizes.gap }}>
            {columns.map(column => (
              <KidChoreColumn key={column.person ?? "anyone"} person={column.person} chores={column.chores} today={today} kid={kids.find(kid => kid.name === column.person) ?? null}
                room={cellHeight - sizes.head - sizes.pad} head={sizes.head} tile={sizes.tile} small={small} narrow={narrow} tight={tight} marked={!!marked && column.person === marked}
                level={level} onNeed={onNeed} onDrop={onDrop} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The type step a column needs because one row is taller than the whole column (a long name plus a grabbed
 * chore's Drop, in a short cell): paging can't help a row that doesn't fit alone, so the type steps down even
 * when the column would page anyway (useStepNeed keeps its size then). Kept while the content stays the same.
 */
function useTallRowNeed(content: string, level: number, measured: Measured | null, room: number): number {
  const [asked, setAsked] = useState<{ content: string; need: number }>({ content, need: 0 });
  const current = asked.content === content ? asked.need : 0;
  useLayoutEffect(() => {
    if (!measured || room <= 0 || !measured.heights.length) return;
    const fits = Math.max(...measured.heights) <= room || !measured.wraps;
    const need = nextStep(current, level, fits);
    if (need !== current || asked.content !== content) setAsked({ content, need });
  });
  return current;
}

function KidChoreColumn({ person, chores, today, kid, room, head, tile, small, narrow, tight, marked, level, onNeed, onDrop }: {
  person: string | null; chores: KioskChore[]; today: string; kid: KioskKid | null; room: number; head: number; tile: number; small: boolean; narrow: boolean; tight: boolean; marked: boolean;
  level: number; onNeed: (id: string, need: number) => void; onDrop: (chore: KioskChore, memberId: string) => void;
}) {
  const [page, setPage] = useState(0);
  const recent = useContext(ChoreActionsContext)?.recent;
  const measurer = useRef<HTMLDivElement>(null);
  const [listRef, listSize] = useBoxSize<HTMLDivElement>();
  // What's measured: the chores, the column's width and room. Its own step starts again when any changes.
  const content = JSON.stringify([chores.map(chore => [chore.id, chore.title, chore.awaitingApproval, chore.points, !!chore.grab]), listSize.width, room, narrow, tight, small]);
  const measured = useMeasured(measurer, `${content}|${level}`);
  const need = useStepNeed(content, level, measured, room);
  const tallNeed = useTallRowNeed(content, level, measured, room);
  const heights = measured?.heights ?? null;
  const id = person ?? "";
  useEffect(() => { onNeed(id, Math.max(need, tallNeed)); }, [id, need, tallNeed, onNeed]);
  const pages = heights ? pagesByHeight(heights, room) : [[0, chores.length] as [number, number]];
  const current = Math.min(page, pages.length - 1);
  const [from, to] = pages[current];
  const shown = chores.slice(from, to);
  const first = chores[0];
  const color = kid?.color ?? first?.assigneeColor ?? null;
  const initials = kid?.initials ?? first?.assigneeInitials ?? null;
  // The count is today's: a chore due later this week is listed (to do early) but isn't "left".
  const left = chores.filter(chore => !recent?.has(chore.id) && !choreDueLater(chore, today)).length;
  const name = person ?? "Anyone";
  const tileRow = (chore: KioskChore) => (
    <li key={chore.id} style={{ minHeight: tile }} className="flex items-center py-1.5">
      <ChoreTile chore={chore} today={today} small={small} narrow={narrow} tight={tight} level={level}
        onDrop={kid ? () => onDrop(chore, kid.id) : undefined} />
    </li>
  );
  return (
    <section className={`flex min-h-0 min-w-0 flex-col overflow-hidden rounded-3xl border bg-background/45 px-3 transition-shadow duration-500 ${marked ? "border-primary ring-4 ring-primary/40" : "border-border/60"}`} aria-label={name}>
      <h2 className="flex shrink-0 items-center gap-2 border-b border-border/60 text-lg font-semibold" style={{ height: head }}>
        <Avatar name={person} initials={initials} color={color} size={small ? "h-9 w-9 text-sm" : "h-10 w-10 text-sm"} />
        {/* A long name wraps to a second, smaller line rather than losing its end. */}
        <span className="min-w-0 flex-1 break-words leading-tight" style={{ fontSize: name.length > 14 ? "0.95rem" : undefined }}>{name}</span>
        {pages.length > 1 ? (
          <span className="flex shrink-0 items-center gap-1">
            {/* Back only once there's somewhere to go back to: on the first page the kid's name gets that room. */}
            {current > 0 && <button type="button" onClick={() => setPage(current - 1)} aria-label={`${name}: earlier chores`}
              className="flex h-12 w-11 items-center justify-center rounded-2xl bg-muted/70 active:bg-muted"><ChevronLeft className="h-6 w-6" /></button>}
            <button type="button" disabled={current >= pages.length - 1} onClick={() => setPage(current + 1)} aria-label={`${name}: more chores (page ${current + 1} of ${pages.length})`}
              className="flex h-12 w-11 items-center justify-center rounded-2xl bg-primary text-primary-foreground active:bg-primary/90 disabled:opacity-35"><ChevronRight className="h-6 w-6" /></button>
          </span>
        ) : left > 0 && <span className="shrink-0 rounded-full bg-muted px-2.5 py-0.5 text-base font-medium tabular-nums">{left}</span>}
      </h2>
      {chores.length === 0 ? (
        <p className={`flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-center text-emerald-700 dark:text-emerald-400 ${KIOSK_TEXT.body}`}>
          <PartyPopper className="h-10 w-10" aria-hidden="true" /> All done!
        </p>
      ) : (
        <div ref={listRef} className="relative min-h-0 flex-1 pt-1">
          {/* Every chore at this step, unseen, to measure. */}
          <div className={MEASURER} aria-hidden="true">
            <div ref={measurer} className="flex flex-col">
              {chores.map(chore => (
                <div key={chore.id} style={{ minHeight: tile }} className="flex items-center py-1.5">
                  <ChoreTile chore={chore} today={today} small={small} narrow={narrow} tight={tight} level={level} still dropRoom={!!kid} />
                </div>
              ))}
            </div>
          </div>
          <ul className="flex flex-col">{shown.map(tileRow)}</ul>
        </div>
      )}
    </section>
  );
}

function ChoreTile({ chore, today, small, narrow, tight = false, level, still = false, onDrop, dropRoom = false }: {
  chore: KioskChore; today: string; small: boolean; narrow: boolean; tight?: boolean; level: number; still?: boolean;
  /** On a kid's own up-for-grabs copy: opens "Drop it?" (DropGrab.tsx). */
  onDrop?: () => void;
  /** The measurer's copy: keep Drop's room, with no working button. */
  dropRoom?: boolean;
}) {
  const justDone = !!useContext(ChoreActionsContext)?.recent.has(chore.id);
  // Drop: a kid's own grabbed copy, still to do. The measurer keeps the same room so the page plan holds, and
  // so does a copy just checked off (Undo showing): its room stays, unseen, so the row doesn't shrink and move
  // Undo out from under the finger.
  const dropSlot = !!chore.grab && !chore.awaitingApproval && (still ? dropRoom : !!onDrop);
  const canDrop = dropSlot && !justDone && !still;
  // Due later (a weekly chore due Friday, listed all week): a quiet "Due Fri" on the picture, no extra line.
  const later = dueLaterLabel(chore.dueDate, today);
  const stars = <StarBadge stars={chore.points} size={narrow || small ? "sm" : "md"} />;
  // The measurer's copy has no working button, only one the same size.
  const done = still ? <span className={`block shrink-0 ${narrow ? "h-12 w-12" : "h-14 w-14"}`} /> : <DoneButton chore={chore} tile={narrow ? "narrow" : true} />;
  // Overdue is a small clock on the picture's corner, not a line under the name or a badge beside it, so the
  // name keeps its width (narrow portrait columns).
  const picture = (
    <span className={`relative shrink-0 ${tight ? "float-left mb-1 mr-2" : ""}`}>
      <KidPicture icon={chore.icon} size={tight ? "sm" : small || narrow ? "md" : "lg"} done={justDone} />
      {chore.isOverdue && !chore.awaitingApproval && <span className="absolute -right-1.5 -top-1.5"><OverdueMark small /></span>}
      {later && !chore.awaitingApproval && (
        <span className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-card px-1.5 text-xs font-semibold leading-4 text-muted-foreground ring-1 ring-border">
          {later}
        </span>
      )}
    </span>
  );
  return (
    <div className={`flex w-full min-w-0 items-center ${narrow ? "gap-2" : "gap-3"}`}>
      {!tight && picture}
      <div className={`min-w-0 flex-1 ${tight ? "flow-root" : ""}`}>
        {/* Tight (four kids on a laptop): the picture sits in the name's first lines and the words run on under
            it, so a long word ("dishwasher") never has to break. */}
        {tight && picture}
        {/* The whole name, wrapping between words: never "…" (owner, 2026-12-17). */}
        {/* Tight: no breaking inside a word (a word too long for the line beside the picture moves under it). */}
          <p data-fit-text className={`${tight ? "" : "break-words"} ${ROW_TYPE[level]} ${justDone ? "text-muted-foreground line-through" : ""}`}>{chore.title}</p>
        {chore.awaitingApproval && <p className="clear-left text-sm font-medium text-amber-700 dark:text-amber-300">Check pending</p>}
        {dropSlot && (canDrop
          ? <button type="button" onClick={onDrop} className={DROP_BUTTON} aria-label={`Drop ${chore.title}`}>Drop</button>
          : <span className={`${DROP_BUTTON} ${still ? "" : "invisible"}`} aria-hidden="true">Drop</span>)}
      </div>
      {narrow ? (
        // Narrow: the stars sit above Done, so the name keeps the width.
        <span className="flex shrink-0 flex-col items-center gap-1">{stars}{done}</span>
      ) : <>{stars}{done}</>}
    </div>
  );
}

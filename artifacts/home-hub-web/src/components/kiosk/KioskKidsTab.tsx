// The Kids tab: Chores, Routines, Teams, Grocery and Coloring, switched by a row of buttons.

import { FitText } from "./KioskFitText";
import { useMemo, useState } from "react";
import { ShoppingCart } from "lucide-react";
import { KIOSK_TEXT } from "@/components/kiosk/kioskSizes";
import { FantasyTab, type KioskFantasy } from "@/components/kiosk/KioskFantasy";
import { GroceryAskLine, KID_BAR_HEIGHT, KidRequestSheet, useGroceryOnTheWay, type KioskGroceryRequest } from "@/components/kiosk/KidRequests";
import { KidsSectionSwitch, type KidsSection } from "@/components/kiosk/KioskKids";
import { ColoringSection } from "@/components/kiosk/KioskColoring";
import { MoneySection } from "@/components/kiosk/KioskMoney";
import { RoutinesSection, openRoutinesLeft, type KioskRoutines } from "@/components/kiosk/KioskRoutines";
import type { KioskSummary } from "./kioskTypes";
import { GLASS, type ScreenShape, type PagedRow, PagedList, pagerFor } from "./kioskLayout";
import { ChoresTab } from "./KioskChoresTab";

const GROCERY_ROW = 64;

/** The Kids tab: Chores, Teams and Grocery, switched by a row of big buttons (none when Chores is all there is). */
export function KidsTab({ sections, section, onSection, summary, shape, onRefresh, fantasy, routines, now, focusKid = null }: {
  sections: KidsSection[]; section: KidsSection; onSection: (section: KidsSection) => void;
  summary: KioskSummary; shape: ScreenShape; onRefresh: () => void; fantasy: KioskFantasy;
  routines: KioskRoutines; now: Date;
  /** Home's "+N more" opened Chores for this kid (first name): their column is marked for a moment. */
  focusKid?: string | null;
}) {
  const onTheWay = useGroceryOnTheWay();
  const live = fantasy.teams.some(entry => (entry.matchup?.playingNow ?? 0) > 0);
  const waiting = (summary.groceryRequests?.length ?? 0) + onTheWay.length;
  const body = section === "routines"
    ? <RoutinesSection data={routines} now={now} glass={GLASS} compact={shape.compact} wide={shape.wide} />
    : section === "money"
    ? <MoneySection glass={GLASS} />
    : section === "coloring"
    ? <ColoringSection glass={GLASS} compact={shape.compact} wide={shape.wide} />
    : section === "teams"
    ? <FantasyTab fantasy={fantasy} kit={{ GLASS, PagedList }} />
    : section === "grocery"
      ? <GrocerySection summary={summary} shape={shape} onRefresh={onRefresh} onTheWay={onTheWay} />
      : <ChoresTab summary={summary} shape={shape} onRefresh={onRefresh} focusKid={focusKid} />;
  if (sections.length < 2) return body;
  // A short, wide window has width to spare and no height: the switch becomes a
  // column on the left, so Teams' starters and the lists keep the whole height.
  const rail = shape.short && shape.wide;
  return (
    <div className={`flex h-full min-h-0 gap-3 ${rail ? "flex-row" : "flex-col"}`}>
      <KidsSectionSwitch sections={sections} current={section} onSelect={onSection} glass={GLASS} live={live} waiting={waiting} routinesLeft={openRoutinesLeft(routines.routines, now, routines.day)} compact={shape.compact} vertical={rail} />
      <div className="min-h-0 min-w-0 flex-1">{body}</div>
    </div>
  );
}

/** Grocery asks waiting for a parent, and the button that asks for one more (the same sheet as Home's Grocery ask tile). */
function GrocerySection({ summary, shape, onRefresh, onTheWay }: {
  summary: KioskSummary; shape: ScreenShape; onRefresh: () => void; onTheWay: KioskGroceryRequest[];
}) {
  const [asking, setAsking] = useState(false);
  const kids = summary.kids ?? [];
  const saved = summary.groceryRequests ?? [];
  const rows = useMemo<PagedRow[]>(() => [...saved, ...onTheWay].map(request => ({
    key: request.id,
    height: GROCERY_ROW,
    node: (
      <div className="flex w-full items-center gap-3">
        <ShoppingCart className="h-6 w-6 shrink-0 text-emerald-700 dark:text-emerald-300" aria-hidden="true" />
        <FitText className={`min-w-0 flex-1 ${shape.compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row}`} min={0.75}>{request.text}</FitText>
        {request.personName && <FitText className="max-w-[40%] shrink-0 text-base text-muted-foreground" min={0.75}>{request.personName}</FitText>}
      </div>
    ),
  })), [saved, onTheWay]);
  // Never taller than its rows need, so a couple of asks don't sit in a screen-high
  // card (padding and border, the ask line, the heading, the rows).
  const maxHeight = rows.length ? 26 + KID_BAR_HEIGHT + 8 + 48 + rows.length * GROCERY_ROW : undefined;
  return (
    <>
      <section className={`flex flex-col rounded-[1.75rem] px-6 pb-4 pt-2 ${rows.length === 0 ? "" : "h-full"} ${GLASS}`} style={{ maxHeight }}>
        <GroceryAskLine onAsk={() => setAsking(true)} />
        {rows.length === 0
          ? <div className={`flex h-20 shrink-0 items-center text-muted-foreground ${KIOSK_TEXT.body}`}>Nothing waiting for a parent.</div>
          : <>
              <h2 className={`flex h-12 shrink-0 items-center text-muted-foreground ${KIOSK_TEXT.label}`}>Waiting for a parent · {rows.length}</h2>
              <PagedList rows={rows} pager={pagerFor(shape)} />
            </>}
      </section>
      {asking && kids.length > 0 && (
        <KidRequestSheet mode="grocery" kids={kids} waiting={saved} compact={shape.compact} onClose={() => setAsking(false)} onDone={onRefresh} />
      )}
    </>
  );
}

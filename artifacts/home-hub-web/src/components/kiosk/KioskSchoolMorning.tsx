import { FitText } from "./KioskFitText";
import { Backpack } from "lucide-react";
import { personStyle } from "@/lib/personColors";
import { KIOSK_TEXT } from "./kioskSizes";
import { recessText, rotationDayText, type RecessWeather, type SchoolMorning } from "./schoolMorning";

// Home's school morning card (schoolMorning.ts decides what's on it): each
// kid's recess weather, while the kids get dressed.
// Fixed-height rows: a long name or recess line gets smaller rather than ending in "…", so it never grows past its height.

const CHROME = { normal: 24 + 40, compact: 16 + 40 };
const ROW = { normal: 48, compact: 42 };

export function schoolMorningHeight(morning: SchoolMorning | null, compact: boolean): number {
  if (!morning || morning.rows.length === 0) return 0;
  const size = compact ? "compact" : "normal";
  return CHROME[size] + morning.rows.length * ROW[size];
}

export function SchoolMorningCard({ morning, glass, compact, height, rotationDay }: {
  morning: SchoolMorning; glass: string; compact: boolean; height: number;
  /** Today's school rotation day (1–6): "Day 3" beside the card's title. */
  rotationDay?: number | null;
}) {
  const rotation = rotationDayText(rotationDay);
  const size = compact ? "compact" : "normal";
  const text = compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row;
  return (
    <section aria-label="School morning"
      className={`flex w-full shrink-0 flex-col overflow-hidden rounded-[1.75rem] text-left ${compact ? "px-4 py-2" : "px-5 py-3"} ${glass}`} style={{ height }}>
      <h2 className="flex h-10 shrink-0 items-center gap-3 text-muted-foreground">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-orange-500/15 text-orange-700 dark:text-orange-300"><Backpack className="h-[1.1rem] w-[1.1rem]" /></span>
        <span className={`shrink-0 ${KIOSK_TEXT.label}`}>School today</span>
        {rotation && <span className={`shrink-0 rounded-lg bg-primary/12 px-2 font-semibold text-primary ${KIOSK_TEXT.label}`}>{rotation}</span>}
      </h2>
      <ul className="flex min-h-0 flex-1 flex-col justify-center">
        {morning.rows.map(row => (
          <li key={row.key} className="flex min-w-0 items-center gap-3" style={{ height: ROW[size] }}>
            <span className="flex w-28 shrink-0 items-center gap-2">
              <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: personStyle(row.color).backgroundColor }} aria-hidden />
              <FitText className="text-base font-medium" min={0.7}>{row.name}</FitText>
            </span>
            {row.recess.length > 0 && <RecessLine recess={row.recess} text={text} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * "Recess 11:30 · 30°, feels like 24° · 1:30 · 33°" on one line (h-7: text-lg and text-xl both have a 1.75rem
 * line). A later recess that doesn't fit wraps onto the hidden second line whole, rather than being cut
 * mid-time ("· 1:3…"); the first one gets smaller to fit rather than being cut.
 */
function RecessLine({ recess, text }: { recess: RecessWeather[]; text: string }) {
  const first = recessText(recess.slice(0, 1));
  const rest = recessText(recess).slice(first.length);
  return (
    <span className={`flex h-7 min-w-0 flex-wrap overflow-hidden tabular-nums ${text} flex-1`}>
      <FitText min={0.7}>{first}</FitText>
      {rest && <span className="shrink-0 whitespace-pre">{rest}</span>}
    </span>
  );
}

import { Backpack, Sandwich, Shirt } from "lucide-react";
import { personStyle } from "@/lib/personColors";
import { KIOSK_TEXT } from "./kioskSizes";
import { recessText, type SchoolMorning } from "./schoolMorning";

// Home's school morning card (schoolMorning.ts decides what's on it): lunch
// and each kid's recess weather, plus what to wear, while the kids get dressed.
// Fixed-height rows that truncate, so it never grows past its height.

const CHROME = { normal: 24 + 40, compact: 16 + 40 };
const ROW = { normal: 48, compact: 42 };

export function schoolMorningHeight(morning: SchoolMorning | null, compact: boolean): number {
  if (!morning || morning.rows.length === 0) return 0;
  const size = compact ? "compact" : "normal";
  return CHROME[size] + morning.rows.length * ROW[size];
}

const or = (names: string[]) => names.length <= 1 ? names[0] ?? "" : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;

export function SchoolMorningCard({ morning, glass, compact, height }: { morning: SchoolMorning; glass: string; compact: boolean; height: number }) {
  const size = compact ? "compact" : "normal";
  const text = compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row;
  return (
    <section className={`flex shrink-0 flex-col overflow-hidden rounded-[1.75rem] ${compact ? "px-4 py-2" : "px-5 py-3"} ${glass}`} style={{ height }} aria-label="School morning">
      <h2 className="flex h-10 shrink-0 items-center gap-3 text-muted-foreground">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-orange-500/15 text-orange-700 dark:text-orange-300"><Backpack className="h-[1.1rem] w-[1.1rem]" /></span>
        <span className={`shrink-0 ${KIOSK_TEXT.label}`}>School today</span>
        {morning.wear && (
          <span className="ml-auto flex min-w-0 items-center gap-2 text-base font-medium text-sky-700 dark:text-sky-300">
            <Shirt className="h-4 w-4 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">{morning.wear}</span>
          </span>
        )}
      </h2>
      <ul className="flex min-h-0 flex-1 flex-col justify-center">
        {morning.rows.map(row => (
          <li key={row.key} className="flex min-w-0 items-center gap-3" style={{ height: ROW[size] }}>
            {row.kind === "lunch" ? (
              <>
                <span className="flex w-28 shrink-0 items-center gap-2 truncate text-base font-medium text-orange-700 dark:text-orange-300">
                  <Sandwich className="h-4 w-4 shrink-0" aria-hidden />
                  <span className="min-w-0 truncate">{row.label ?? "Lunch"}</span>
                </span>
                <span className={`min-w-0 flex-1 truncate ${text}`}>{or(row.entrees)}</span>
              </>
            ) : (
              <>
                <span className="flex w-28 shrink-0 items-center gap-2">
                  <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: personStyle(row.color).backgroundColor }} aria-hidden />
                  <span className="min-w-0 truncate text-base font-medium">{row.name}</span>
                </span>
                {row.entrees && (
                  <span className={`min-w-0 flex-1 truncate ${text}`}>
                    <span className="text-orange-700 dark:text-orange-300">Lunch </span>{or(row.entrees)}
                  </span>
                )}
                {row.recess.length > 0 && (
                  <span className={`truncate tabular-nums ${text} ${row.entrees ? "ml-auto max-w-[70%] shrink-0 text-right" : "min-w-0 flex-1"}`}>{recessText(row.recess)}</span>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

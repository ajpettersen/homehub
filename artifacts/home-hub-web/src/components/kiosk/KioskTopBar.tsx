// The slim clock and date at the top of every tab but Home (Home draws its own, HomeHero).

import { FitText } from "./KioskFitText";
import { ON_PHOTO } from "./kioskLayout";
import { HoldToExit } from "./KioskHoldToExit";

/**
 * Clock, date and weather straight on the photo. Big on Home, smaller
 * elsewhere, and one slim line on a short window so it never crowds the content.
 */
export function TopBar({ now, size, trailing }: {
  now: Date; size: "big" | "normal" | "compact";
  /** At the right end (the gym screen's "Kiosk mode" label, which would sit over a long date at the top centre). */
  trailing?: React.ReactNode;
}) {
  const [time, meridiem] = now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }).split(" ");
  const big = size === "big";
  const compact = size === "compact";
  return (
    <header className={`flex shrink-0 justify-between gap-4 px-7 ${compact ? "items-center pb-2 pt-1.5" : big ? "items-start pb-4 pt-4" : "items-start pb-3 pt-3"} ${ON_PHOTO}`}>
      <HoldToExit className={compact ? "flex min-w-0 flex-wrap items-baseline gap-x-4" : ""}>
        <p className={`kiosk-clock leading-[0.9] ${big ? "text-[5rem]" : compact ? "text-4xl" : "text-5xl"}`}>
          {time}<span className={`ml-2 font-normal tracking-normal text-white/80 ${big ? "text-3xl" : "text-xl"}`}>{meridiem}</span>
        </p>
        <FitText className={`font-medium text-white/90 ${big ? "mt-2 text-xl" : compact ? "text-lg" : "mt-1 text-lg"}`} min={0.8}>
          {now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}
        </FitText>
      </HoldToExit>
      {/* Weather lives on Home only. */}
      {trailing}
    </header>
  );
}

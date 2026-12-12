// Shared sizes for the wall screen: readable across a kitchen, not huge.
// Every wall-screen tab (Kiosk.tsx and components/kiosk/*) should use these
// instead of picking its own, so the tabs feel like one screen. Weights:
// regular for list text, medium for times and counts, semibold only for
// real headings and buttons.

/** Smallest tap target, in px. Nothing a finger has to hit is smaller. */
export const KIOSK_TAP = 48;

export const KIOSK_TEXT = {
  /** A row's main text: an event, chore, reminder, song. */
  row: "text-xl font-normal",
  /** The same on a short window. */
  rowCompact: "text-lg font-normal",
  /** Times, counts and other short facts next to a row. */
  meta: "text-base font-medium tabular-nums",
  /** Card and section titles: small capitals. */
  label: "text-xs font-semibold uppercase tracking-[0.14em]",
  /** Plain sentences ("Nothing else today."). */
  body: "text-lg font-normal",
  /** A value on a tile (tonight's dinner). */
  value: "text-lg font-normal",
  /** Buttons with words. */
  button: "text-base font-semibold",
} as const;

/** Row heights that keep a 48px button inside them. */
export const KIOSK_ROW = { normal: 56, compact: 48 } as const;

/** The tab bar's buttons and icons. */
export const KIOSK_NAV = {
  button: { normal: "min-h-[3.75rem] flex-col gap-0.5", compact: "min-h-12 flex-col gap-0.5 min-[900px]:flex-row min-[900px]:gap-2" },
  icon: { normal: "h-6 w-6", compact: "h-5 w-5" },
  label: "text-[clamp(0.8rem,1.5vw,1rem)] font-medium",
} as const;

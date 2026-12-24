// The wall screen's tab bar along the bottom: frosted glass, one button per
// tab (icon over a one-word label), the open one filled with the theme's
// colour. The gym screen draws it with its two tabs; it matches the kitchen's
// bar in pages/Kiosk.tsx, which can switch to it (one agent edits Kiosk.tsx
// at a time).

import { Children } from "react";
import type { LucideIcon } from "lucide-react";
import { GLASS } from "./kioskLayout";
import { KIOSK_NAV } from "./kioskSizes";

export interface KioskTabItem<T extends string> { id: T; label: string; Icon: LucideIcon }

/** One tab's button look: filled while open. Also for a trailing button that acts like a tab (the gym's Lock). */
export function tabButtonClass(active: boolean, compact: boolean): string {
  return `flex items-center justify-center rounded-[1.5rem] transition-colors ${KIOSK_NAV.button[compact ? "compact" : "normal"]} ${active ? "bg-primary text-primary-foreground shadow-md shadow-primary/30" : "text-muted-foreground active:bg-muted"}`;
}

export function KioskTabBar<T extends string>({ tabs, active, onPick, compact, trailing, label = "Screens" }: {
  tabs: Array<KioskTabItem<T>>;
  /** The open tab; null while none is (a resting screen). */
  active: T | null;
  onPick: (id: T) => void;
  /** A short window: slimmer buttons, icon beside the word from 900 px wide. */
  compact: boolean;
  /**
   * More buttons after the tabs, each in a column of its own on the same row: one alone in a slightly wider one (the
   * kitchen's Talk, the gym's Lock), two as wide as the tabs (the gym's Lock and Exit). An array, not a fragment
   * (which counts as one).
   */
  trailing?: React.ReactNode;
  label?: string;
}) {
  const extras = Children.toArray(trailing);
  const columns = extras.length === 1 ? `repeat(${tabs.length},minmax(0,1fr)) minmax(0,1.35fr)` : `repeat(${tabs.length + extras.length},minmax(0,1fr))`;
  return (
    <nav
      className={`mx-4 ${compact ? "mb-[max(0.75rem,env(safe-area-inset-bottom))]" : "mb-[max(1rem,env(safe-area-inset-bottom))]"} grid shrink-0 gap-1.5 rounded-[2rem] p-2 ${GLASS}`}
      style={{ gridTemplateColumns: columns }}
      aria-label={label}
    >
      {tabs.map(({ id, label: name, Icon }) => (
        <button
          key={id}
          type="button"
          onClick={() => onPick(id)}
          aria-label={name}
          aria-current={active === id ? "page" : undefined}
          className={tabButtonClass(active === id, compact)}
        >
          <Icon className={KIOSK_NAV.icon[compact ? "compact" : "normal"]} />
          {/* Fixed one-word labels that fit their button: never cut. */}
          <span className={`max-w-full whitespace-nowrap px-0.5 ${KIOSK_NAV.label}`}>{name}</span>
        </button>
      ))}
      {extras}
    </nav>
  );
}

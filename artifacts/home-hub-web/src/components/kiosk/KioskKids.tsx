import { ListChecks, ListTodo, Palette, PiggyBank, ShoppingCart, Trophy, type LucideIcon } from "lucide-react";

// The wall screen's Kids tab gathers the kids' things: chores, their fantasy
// teams and grocery asks. Nothing scrolls, so a row of big buttons at the top
// switches between them (styled like the Teams section's "Whose team" row).
// Chores is the default; Routines shows when a kid has one today, Teams only
// when a parent set up fantasy teams, Grocery only when the household has
// kids to ask, Coloring only when a parent turned coloring pages on.

// Money only when the household uses wallets (Spend, Invest and Give, KioskMoney.tsx).
export type KidsSection = "chores" | "routines" | "money" | "teams" | "grocery" | "coloring";

const SECTIONS: Record<KidsSection, { label: string; Icon: LucideIcon }> = {
  chores: { label: "Chores", Icon: ListChecks },
  routines: { label: "Routines", Icon: ListTodo },
  money: { label: "Money", Icon: PiggyBank },
  teams: { label: "Teams", Icon: Trophy },
  grocery: { label: "Grocery", Icon: ShoppingCart },
  coloring: { label: "Coloring", Icon: Palette },
};

export function KidsSectionSwitch({ sections, current, onSelect, glass, live = false, waiting = 0, routinesLeft = 0, compact = false, vertical = false }: {
  sections: KidsSection[];
  current: KidsSection;
  onSelect: (section: KidsSection) => void;
  /** The wall screen's frosted-glass panel classes. */
  glass: string;
  /** A team is playing now: the same pulsing dot as the team chips. */
  live?: boolean;
  /** Grocery asks waiting for a parent. */
  waiting?: number;
  /** Routines open now and not finished. */
  routinesLeft?: number;
  /** A short window: a slimmer row. */
  compact?: boolean;
  /** A short, wide window: a column at the left instead of a row on top, leaving the height to the section. */
  vertical?: boolean;
}) {
  return (
    <div className={`flex shrink-0 gap-2 rounded-[1.75rem] p-2 ${vertical ? "w-52 flex-col self-start" : ""} ${glass}`} role="tablist" aria-label="Kids" aria-orientation={vertical ? "vertical" : "horizontal"}>
      {sections.map(id => {
        const { label, Icon } = SECTIONS[id];
        const chosen = id === current;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={chosen}
            aria-label={id === "grocery" && waiting > 0 ? `${label}, ${waiting} waiting` : id === "routines" && routinesLeft > 0 ? `${label}, ${routinesLeft} to do` : id === "teams" && live ? `${label}, playing now` : label}
            onClick={() => onSelect(id)}
            className={`flex min-w-0 items-center gap-2 rounded-[1.25rem] px-3 font-semibold ${vertical ? "justify-start" : "flex-1 justify-center"} ${compact ? "min-h-12 text-lg" : "min-h-14 text-xl"} ${chosen ? "bg-primary text-primary-foreground" : "active:bg-muted"}`}
          >
            <span className="relative shrink-0">
              <Icon className={compact ? "h-5 w-5" : "h-6 w-6"} aria-hidden="true" />
              {id === "teams" && live && <span className="absolute -right-1.5 -top-1.5 h-2.5 w-2.5 animate-pulse rounded-full bg-emerald-500 ring-2 ring-white dark:ring-black/60" aria-hidden="true" />}
            </span>
            <span className={`truncate ${vertical ? "flex-1 text-left" : ""}`}>{label}</span>
            {((id === "grocery" && waiting > 0) || (id === "routines" && routinesLeft > 0)) && (
              <span className={`shrink-0 rounded-full px-2.5 text-base tabular-nums ${chosen ? "bg-primary-foreground/20" : "bg-muted"}`}>{id === "grocery" ? waiting : routinesLeft}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** Which part of the one shopping list is showing: everything, one store, or things with no store. */
export type StoreTab = "all" | "any" | string;

export const ANY_STORE = "Any store";

export interface StoreTabInfo { id: StoreTab; label: string; count: number }

/**
 * The row of store tabs above the shopping list. One list, many stores: a tab
 * only narrows what's shown. Scrolls sideways when there are many stores.
 */
export function StoreTabs({ tabs, value, onChange }: { tabs: StoreTabInfo[]; value: StoreTab; onChange: (tab: StoreTab) => void }) {
  return (
    <div role="tablist" aria-label="Stores" className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {tabs.map(tab => {
        const selected = tab.id === value;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onChange(tab.id)}
            className={`flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-4 text-sm font-bold transition-colors ${selected ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-foreground hover:bg-muted"}`}
          >
            {tab.label}
            {tab.count > 0 && (
              <span className={`rounded-full px-1.5 text-xs ${selected ? "bg-primary-foreground/20" : "bg-muted text-muted-foreground"}`}>{tab.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

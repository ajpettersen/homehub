import { HOME_NOW_ROW, type HomeNowItem } from "@/lib/kioskHomeNow";

// Home's "now" strip (how to add a line: lib/kioskHomeNow.ts).

export function HomeNowStrip({ items, glass, defaultTone }: { items: HomeNowItem[]; glass: string; defaultTone: string }) {
  if (items.length === 0) return null;
  return (
    <ul className="flex shrink-0 flex-col gap-2" aria-label="Now">
      {items.map(item => {
        const body = (
          <>
            <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${item.tone ?? defaultTone}`}><item.Icon className="h-5 w-5" aria-hidden="true" /></span>
            <span className="min-w-0 flex-1 truncate text-left text-xl font-semibold">
              {item.text}
              {item.detail && <span className="ml-3 text-base font-medium text-muted-foreground">{item.detail}</span>}
            </span>
          </>
        );
        return (
          <li key={item.key} style={{ height: HOME_NOW_ROW }} className="flex">
            {item.onTap ? (
              <button type="button" onClick={item.onTap} className={`flex min-w-0 flex-1 items-center gap-3 rounded-[1.25rem] px-4 active:brightness-95 ${glass}`}>{body}</button>
            ) : (
              <div className={`flex min-w-0 flex-1 items-center gap-3 rounded-[1.25rem] px-4 ${glass}`}>{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

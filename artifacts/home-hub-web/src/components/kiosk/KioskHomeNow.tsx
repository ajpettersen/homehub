import { HOME_NOW_ROW, type HomeNowItem } from "@/lib/kioskHomeNow";

// Home's "now" strip (how to add a line: lib/kioskHomeNow.ts).

export function HomeNowStrip({ items, glass, defaultTone }: { items: HomeNowItem[]; glass: string; defaultTone: string }) {
  if (items.length === 0) return null;
  return (
    <ul className="flex shrink-0 flex-col gap-2" aria-label="Now">
      {items.map(item => {
        const body = (
          <>
            <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${item.tone ?? defaultTone}`}><item.Icon className="h-7 w-7" aria-hidden="true" /></span>
            {/* One line: the text is cut short if it must be; the detail is dropped whole
                (it wraps onto a second line that's clipped), never shown as a stub.
                `truncate` here is only overflow-hidden for a flex box (no ellipsis), and tells the
                layout check (kiosk-ui-reviewer) that this clip is meant. */}
            <span className="flex h-10 min-w-0 flex-1 flex-wrap items-baseline gap-x-4 truncate text-left">
              <span className="max-w-full truncate text-3xl font-semibold leading-10">{item.text}</span>
              {item.detail && <span className="shrink-0 whitespace-nowrap text-xl font-medium text-muted-foreground">{item.detail}</span>}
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

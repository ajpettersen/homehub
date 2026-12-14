import { useEffect } from "react";
import { createPortal } from "react-dom";
import { Sandwich, X } from "lucide-react";
import { KIOSK_TAP, KIOSK_TEXT } from "./kioskSizes";

// The whole school menu, over the screen, when a lunch line was too short for
// it (Home's School today card, the Meals tab's School lunch line). One card
// that fits the screen: up to three menus side by side, every main dish on its
// own line (two lines at most), then the sides. Nothing scrolls. A tap
// anywhere closes it, and it closes itself after a minute.

export interface FullMenu { label: string; entrees: string[]; sides: string[] }

const CLOSE_AFTER_MS = 60_000;

export function SchoolMenuSheet({ title, menus, onClose }: { title: string; menus: FullMenu[]; onClose: () => void }) {
  useEffect(() => {
    const timer = window.setTimeout(onClose, CLOSE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [onClose]);
  const shown = menus.slice(0, 3);
  // The wall screen's own element holds .dark; this sheet sits on <body>, so it reads it from there.
  const dark = !!document.querySelector("[data-kiosk-root].dark");
  return createPortal(
    <div className={`fixed inset-0 z-[55] flex items-center justify-center bg-black/35 p-6 backdrop-blur-sm ${dark ? "dark" : ""}`}
      role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="flex max-h-full w-[min(64rem,100%)] flex-col overflow-hidden rounded-[2rem] border border-border/60 bg-background/95 p-6 text-foreground shadow-2xl">
        <div className="flex shrink-0 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-orange-500/15 text-orange-700 dark:text-orange-300"><Sandwich className="h-5 w-5" /></span>
          <h2 className="min-w-0 flex-1 truncate text-2xl font-semibold">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" style={{ minHeight: KIOSK_TAP, minWidth: KIOSK_TAP }}
            className={`flex shrink-0 items-center justify-center gap-1 rounded-2xl border-2 border-border bg-muted px-4 ${KIOSK_TEXT.button}`}>
            <X className="h-5 w-5" /> Close
          </button>
        </div>
        <div className="mt-4 grid min-h-0 gap-6 overflow-hidden" style={{ gridTemplateColumns: `repeat(${shown.length}, minmax(0, 1fr))` }}>
          {shown.map(menu => (
            <section key={menu.label} className="flex min-h-0 min-w-0 flex-col gap-2 overflow-hidden">
              {shown.length > 1 && <h3 className={`truncate text-orange-700 dark:text-orange-300 ${KIOSK_TEXT.label}`}>{menu.label}</h3>}
              <ul className="flex flex-col gap-2">
                {menu.entrees.map(entree => <li key={entree} className="line-clamp-2 text-2xl leading-snug">{entree}</li>)}
              </ul>
              {menu.sides.length > 0 && (
                <p className={`mt-2 line-clamp-3 text-muted-foreground ${KIOSK_TEXT.body}`}>With {menu.sides.join(", ")}</p>
              )}
            </section>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}

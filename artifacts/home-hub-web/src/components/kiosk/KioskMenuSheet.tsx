import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Sandwich, X } from "lucide-react";
import { KIOSK_TAP, KIOSK_TEXT } from "./kioskSizes";

// The whole school menu, over the screen, when a lunch line was too short for
// it (Home's School today card, the Meals tab's School lunch line). One card
// that fits the screen: menus side by side (one under another on a narrow or
// portrait screen), every main dish, then the sides. Nothing scrolls: long
// menus get smaller text instead. A tap anywhere, Close or Escape closes it,
// and it closes itself after a minute.
//
// It is drawn into the wall screen's own element (not <body>), at the
// ordinary sheet layer (z-40), so a ringing timer, the PIN pad and the bus
// countdown still come up over it. (Inside a frosted card it couldn't be
// fixed to the screen: backdrop-filter traps fixed children.)

export interface FullMenu { label: string; entrees: string[]; sides: string[] }

const CLOSE_AFTER_MS = 60_000;
/** Text sizes tried, largest first, until everything fits. */
const STEPS = [
  { dish: "text-2xl leading-snug", side: "text-lg leading-snug" },
  { dish: "text-xl leading-snug", side: "text-base leading-snug" },
  { dish: "text-lg leading-snug", side: "text-sm leading-snug" },
  { dish: "text-base leading-snug", side: "text-sm leading-snug" },
  { dish: "text-sm leading-snug", side: "text-xs leading-snug" },
];

/** Where wall-screen sheets go: the wall screen's own element, else <body>. */
export function kioskSheetRoot(): HTMLElement {
  return document.querySelector<HTMLElement>("[data-kiosk-root]") ?? document.body;
}

/** Calls `onClose` after `ms`, counted from when the sheet opened (a parent redrawing doesn't restart it). */
export function useCloseAfter(onClose: () => void, ms: number) {
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    const timer = window.setTimeout(() => latest.current(), ms);
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") latest.current(); };
    window.addEventListener("keydown", onKey);
    return () => { window.clearTimeout(timer); window.removeEventListener("keydown", onKey); };
  }, [ms]);
}

export function SchoolMenuSheet({ title, menus, onClose }: { title: string; menus: FullMenu[]; onClose: () => void }) {
  useCloseAfter(onClose, CLOSE_AFTER_MS);
  const shown = menus.slice(0, 3);
  // Narrow (portrait): one menu under another, so each dish gets the full width.
  const stacked = window.innerWidth < 1000 && shown.length > 1;
  const [step, setStep] = useState(0);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body || step >= STEPS.length - 1) return;
    const over = [body, ...Array.from(body.children)].some(element => element.scrollHeight > body.clientHeight + 1);
    if (over) setStep(step + 1);
  });
  const size = STEPS[step];
  return createPortal(
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/35 p-6 backdrop-blur-sm"
      role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className={`flex max-h-full w-[min(64rem,100%)] flex-col overflow-hidden rounded-[2rem] border border-border/60 bg-background/95 p-6 text-foreground shadow-2xl`}>
        <div className="flex shrink-0 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-orange-500/15 text-orange-700 dark:text-orange-300"><Sandwich className="h-5 w-5" /></span>
          <h2 className="min-w-0 flex-1 truncate text-2xl font-semibold">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" style={{ minHeight: KIOSK_TAP, minWidth: KIOSK_TAP }}
            className={`flex shrink-0 items-center justify-center gap-1 rounded-2xl border-2 border-border bg-muted px-4 ${KIOSK_TEXT.button}`}>
            <X className="h-5 w-5" /> Close
          </button>
        </div>
        <div ref={bodyRef} className={`mt-4 grid min-h-0 flex-1 content-start overflow-hidden ${stacked ? "gap-4" : "gap-6"}`}
          style={{ gridTemplateColumns: stacked ? "minmax(0, 1fr)" : `repeat(${shown.length}, minmax(0, 1fr))` }}>
          {shown.map(menu => (
            <section key={menu.label} className="flex min-w-0 flex-col gap-2">
              {shown.length > 1 && <h3 className={`shrink-0 truncate text-orange-700 dark:text-orange-300 ${KIOSK_TEXT.label}`}>{menu.label}</h3>}
              <ul className="flex flex-col gap-1.5">
                {menu.entrees.map(entree => <li key={entree} className={size.dish}>{entree}</li>)}
              </ul>
              {menu.sides.length > 0 && <p className={`mt-1 text-muted-foreground ${size.side}`}>With {menu.sides.join(", ")}</p>}
            </section>
          ))}
        </div>
      </div>
    </div>,
    kioskSheetRoot(),
  );
}

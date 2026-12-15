// Leaving the wall screen: holding the clock for about a second (exit PIN or the app's sign-in;
// pages/Kiosk.tsx provides what happens through ExitContext).

import { createContext, useContext, useEffect, useRef } from "react";

/**
 * The way back to the app: hold the clock for a moment. With an exit PIN set
 * it always asks for it; with none, it only works on a browser that's also
 * signed in to HomeHub, so the kids' tablet never gets a way to a sign-in
 * page. (It used to be a small icon in a strip across the top; the family
 * wanted the strip gone.)
 */
export const ExitContext = createContext<(() => void) | undefined>(undefined);
const HOLD_TO_EXIT_MS = 900;

export function HoldToExit({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  const onExit = useContext(ExitContext);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  if (!onExit) return <div className={className}>{children}</div>;
  const cancel = () => window.clearTimeout(timer.current);
  return (
    <div
      className={`touch-none ${className}`}
      data-testid="kiosk-exit"
      role="button"
      tabIndex={0}
      aria-label="Exit the wall screen (hold the clock)"
      onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onExit(); } }}
      onPointerDown={() => { cancel(); timer.current = window.setTimeout(onExit, HOLD_TO_EXIT_MS); }}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onContextMenu={event => event.preventDefault()}
    >
      {children}
    </div>
  );
}

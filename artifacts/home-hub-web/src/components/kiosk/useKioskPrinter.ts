import { useEffect, useState } from "react";

/**
 * Whether a 3D print just finished (GET /api/kiosk/printer), for the wall
 * screen's one pop-up about it (printerPopups in lib/kioskPopups.ts). The
 * answer is an opaque id per print and nothing else: no name, no progress.
 * Asked once a minute, only while `enabled` (paired, outside the night
 * clock's hours) and the page is visible. Call once, in Kiosk.
 */
const POLL_MS = 60_000;

export interface FinishedPrint { id: string }

/** The finished print, null for none, undefined for an answer that isn't one. Exported for tests. */
export function readPrinterAnswer(answer: unknown): FinishedPrint | null | undefined {
  if (!answer || typeof answer !== "object" || !("finished" in answer)) return undefined;
  const finished = (answer as { finished: unknown }).finished;
  if (finished === null) return null;
  const id = (finished as { id?: unknown } | undefined)?.id;
  return typeof id === "string" && /^[A-Za-z0-9_-]{16}$/.test(id) ? { id } : undefined;
}

export function useKioskPrinter(enabled: boolean): FinishedPrint | null {
  const [finished, setFinished] = useState<FinishedPrint | null>(null);
  useEffect(() => {
    if (!enabled) { setFinished(null); return; }
    let stopped = false;
    const ask = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const response = await fetch("/api/kiosk/printer", { cache: "no-store", signal: AbortSignal.timeout(10_000) });
        const next = response.ok ? readPrinterAnswer(await response.json()) : undefined;
        // The same print keeps the same object, so the pop-ups aren't worked out again every minute.
        if (!stopped && next !== undefined) setFinished(now => (now?.id === next?.id ? now : next));
      } catch {
        // Offline: the next ask.
      }
    };
    void ask();
    const timer = window.setInterval(() => void ask(), POLL_MS);
    document.addEventListener("visibilitychange", ask);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [enabled]);
  return finished;
}

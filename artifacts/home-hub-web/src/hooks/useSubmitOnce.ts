import { useCallback, useRef, useState } from "react";

/**
 * Runs a save at most once at a time. A double-click fires two submit events
 * before React re-renders with `isPending`, so a `disabled={isPending}` button
 * alone lets both through; the ref is set synchronously on the first one.
 * `busy` is for disabling the button once React catches up.
 */
export function useSubmitOnce() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (save: () => unknown): Promise<void> => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await save();
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);
  return { run, busy };
}

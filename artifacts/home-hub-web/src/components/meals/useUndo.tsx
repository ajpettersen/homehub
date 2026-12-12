import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Undo2 } from "lucide-react";

const UNDO_MS = 6000;

type Pending = { id: number; label: string; commit: () => Promise<unknown> | void; revert?: () => void };

/**
 * "Deleted X · Undo" without the server needing an undo: the change is shown
 * at once (the caller hides the row), but the real call waits UNDO_MS. Undo
 * cancels it; leaving the page or starting another undoable change sends it
 * right away. Closing the tab before then simply keeps the item, the safe way
 * round.
 */
export function useUndo(onError?: (message: string) => void) {
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const timer = useRef<number | null>(null);
  const nextId = useRef(1);
  const errorRef = useRef(onError);
  errorRef.current = onError;

  const run = useCallback((item: Pending) => {
    Promise.resolve()
      .then(item.commit)
      .catch(err => {
        item.revert?.();
        errorRef.current?.(err instanceof Error && err.message ? err.message : "That didn't work. Please try again.");
      });
  }, []);

  const flush = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    const item = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    if (item) run(item);
  }, [run]);

  const offer = useCallback((label: string, commit: Pending["commit"], revert?: () => void) => {
    flush();
    const item = { id: nextId.current++, label, commit, revert };
    pendingRef.current = item;
    setPending(item);
    timer.current = window.setTimeout(flush, UNDO_MS);
  }, [flush]);

  const undo = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    const item = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    item?.revert?.();
  }, []);

  // Leaving Meals sends whatever is waiting.
  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
    const item = pendingRef.current;
    pendingRef.current = null;
    if (item) run(item);
  }, [run]);

  const bar: ReactNode = pending ? (
    <div
      key={pending.id}
      role="status"
      className="fixed inset-x-3 z-50 mx-auto flex max-w-md items-center gap-3 rounded-2xl bg-foreground px-4 py-2 text-background shadow-xl animate-in fade-in slide-in-from-bottom-2 bottom-[calc(max(env(safe-area-inset-bottom),0.75rem)+4.75rem)] md:bottom-6"
      data-testid="undo-bar"
    >
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{pending.label}</span>
      <button type="button" onClick={undo} className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl px-3 text-sm font-bold text-primary-foreground bg-primary">
        <Undo2 className="h-4 w-4" /> Undo
      </button>
    </div>
  ) : null;

  return { offer, undo, flush, bar, pendingLabel: pending?.label ?? null };
}

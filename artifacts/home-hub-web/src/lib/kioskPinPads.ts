// Which PIN pads are open on the wall screen (the exit PIN, Give stars, a
// thermostat change, and any added later). While one is, the wake listener
// hears nothing: no wake name, no "stop" for a ringing timer, and the worker
// is told to pause, so digit taps (and a parent saying the PIN aloud) can't
// set it off. Every pad registers through `useKioskPinPad`
// (components/kiosk/useKioskPinPad.ts); KioskWake asks `kioskPinPadOpen()` at
// the moment a sound or a "heard it" arrives, and the page subscribes so the
// Talk dot shows paused. Nothing about what's typed is kept here.

const open = new Set<symbol>();
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of [...listeners]) listener();
}

/** A pad opened. Returns its release, safe to call more than once. */
export function openPinPad(): () => void {
  const id = Symbol("pin-pad");
  open.add(id);
  if (open.size === 1) changed();
  return () => {
    if (!open.delete(id)) return;
    if (open.size === 0) changed();
  };
}

/** Whether any PIN pad is open right now. */
export function kioskPinPadOpen(): boolean {
  return open.size > 0;
}

/** Called when the answer of `kioskPinPadOpen()` changes (for useSyncExternalStore). */
export function subscribePinPads(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Tests only. */
export function resetPinPads(): void {
  const had = open.size > 0;
  open.clear();
  if (had) changed();
}

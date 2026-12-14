// Whether the wall tablet's battery is warm, for anything optional that makes
// it work harder (the falling snow behind Home). Set by
// components/kiosk/useTabletBatteryReport.ts from the wall screen app's own
// reading; false in a plain browser, where there is no reading.

/** "Warm" starts this far below the household's heat warning (Settings → Wall screen → Tablet heat). */
export const WARM_MARGIN_F = 9;

let warm = false;
const listeners = new Set<(warm: boolean) => void>();

export function tabletWarm(): boolean {
  return warm;
}

/** Warm at or above the warning less the margin. */
export function isWarm(temperatureF: number, warnF: number): boolean {
  return Number.isFinite(temperatureF) && temperatureF >= warnF - WARM_MARGIN_F;
}

export function setTabletWarm(next: boolean): void {
  if (next === warm) return;
  warm = next;
  for (const listener of listeners) listener(warm);
}

/** Calls `listener` on each change; returns the unsubscribe. */
export function onTabletWarmChange(listener: (warm: boolean) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

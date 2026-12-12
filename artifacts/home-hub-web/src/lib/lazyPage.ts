import { lazy, type ComponentType } from "react";

// After a deploy, an open tab still asks for the old build's chunk names,
// which are gone (the server answers 404). Reloading picks up the new build.
// Only once a minute, so a chunk that's really missing (or a dropped
// connection) shows ChunkErrorScreen in App.tsx instead of reloading forever.

const RELOAD_KEY = "homehub-chunk-reload";
const RELOAD_GAP_MS = 60_000;

/** Reloads the page unless it already reloaded for this in the last minute (`force` always reloads). True if it reloads. */
export function reloadForNewBuild(force = false): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
    if (!force && Date.now() - last < RELOAD_GAP_MS) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    // Without sessionStorage a reload can't be limited: only reload when asked.
    if (!force) return false;
  }
  window.location.reload();
  return true;
}

/** React.lazy that reloads once when the chunk can't be loaded, instead of a white screen. */
export function lazyPage<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(() => load().catch((error: unknown) => {
    if (reloadForNewBuild()) return new Promise<never>(() => undefined);
    throw error;
  }));
}

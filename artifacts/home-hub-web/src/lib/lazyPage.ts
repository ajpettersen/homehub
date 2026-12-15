import { createElement, lazy, useState, type ComponentProps, type ComponentType } from "react";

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

let quietPreloads = 0;
/** True while a background preload runs: a chunk failing then must not reload the page (main.tsx's vite:preloadError). */
export function preloadingQuietly(): boolean {
  return quietPreloads > 0;
}

/**
 * lazyPage plus `preload()`. A page whose code is already here (preloaded, or
 * shown before) draws at once instead of suspending for a moment, so opening
 * a tab that was prefetched never flashes the loading spinner. A failed
 * preload is ignored: the page loads (and reloads once if it must) when shown.
 */
export function preloadablePage<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  let loaded: T | null = null;
  let loading: Promise<{ default: T }> | null = null;
  const loadOnce = () => {
    loading ??= load().then(module => { loaded = module.default; return module; }, error => { loading = null; throw error; });
    return loading;
  };
  const Lazy = lazyPage(loadOnce);
  function Page(props: ComponentProps<T>) {
    // Chosen once per mount: switching from Lazy to the loaded page later would remount it.
    const [Component] = useState<ComponentType<any>>(() => loaded ?? Lazy);
    return createElement(Component, props);
  }
  // A failed preload never reloads the page: the page itself, when opened, still loads through
  // lazyPage, which reloads once if its chunk really is gone.
  Page.preload = () => {
    quietPreloads += 1;
    void loadOnce().catch(() => undefined).finally(() => { quietPreloads -= 1; });
  };
  return Page;
}

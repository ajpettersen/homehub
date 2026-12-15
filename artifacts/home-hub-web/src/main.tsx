import { createRoot } from 'react-dom/client';

import App from './App';

import './index.css';
import { applyTheme, cachedThemeId } from './lib/themes';
import { preloadingQuietly, reloadForNewBuild } from './lib/lazyPage';
import { startWallAppBridge } from './lib/wallAppBridge';
import { startWallAppCorner } from './lib/wallAppCorner';
import { startWallAppNight } from './lib/wallAppNight';

// Before anything else: the wall screen app offers its message channel once, when the page has loaded,
// which is usually before the wall screen's own (lazily loaded) code arrives (lib/wallAppBridge.ts).
startWallAppBridge();
// And where the app's own Update button may sit without covering anything (lib/wallAppCorner.ts).
startWallAppCorner();
// And when the night clock is up, so the app can dim the backlight (lib/wallAppNight.ts).
startWallAppNight();

// Start in the theme this browser showed last; the household's choice loads after sign-in.
applyTheme(cachedThemeId());

const CACHE_BUSTER_PARAM = "homehub_logout";

// This script is executing only after the redirect document has been fetched.
// Remove the one-use URL cache buster without triggering another navigation.
const startupUrl = new URL(window.location.href);
if (startupUrl.searchParams.has(CACHE_BUSTER_PARAM)) {
  startupUrl.searchParams.delete(CACHE_BUSTER_PARAM);
  window.history.replaceState(null, "", `${startupUrl.pathname}${startupUrl.search}${startupUrl.hash}`);
}

// A chunk's own imports failed to preload (an old tab after a deploy): reload
// once instead of failing (lib/lazyPage.ts); a second failure shows a Reload button.
// Not for the signed-in app's background prefetch of other pages (SignedInApp.tsx): that just tries again when opened.
window.addEventListener("vite:preloadError", event => {
  if (preloadingQuietly()) return;
  if (reloadForNewBuild()) event.preventDefault();
});

createRoot(document.getElementById('root')!).render(<App />);

// Ask the browser not to clear this app's saved data (including the saved
// sign-in) when the phone is low on space or the app has been idle.
if (navigator.storage?.persist) {
  void navigator.storage.persist().catch(() => undefined);
}

if ("serviceWorker" in navigator) {
  const updateServiceWorker = async () => {
    try {
      const registration = await navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, {
        scope: import.meta.env.BASE_URL,
        updateViaCache: "none",
      });
      await registration.update();
    } catch {
      // Offline/unsupported browsers still need to be able to use the app.
    }
  };

  window.addEventListener("load", () => void updateServiceWorker());
  document.addEventListener("visibilitychange", () => {
    const isInstalled = window.matchMedia("(display-mode: standalone)").matches
      || ("standalone" in navigator && (navigator as Navigator & { standalone?: boolean }).standalone === true);
    if (document.visibilityState === "visible" && isInstalled) {
      void updateServiceWorker();
    }
  });
}

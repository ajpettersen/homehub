/**
 * Something read in the app (seen on Home, checked off, opened from the
 * Archive) closes its push on this device: public/sw.js closes the
 * notifications with these tags. When it comes back, a fresh push shows.
 * Best effort and quiet: no service worker, nothing happens. Some browsers
 * can't close a shown notification (see the PR notes on iPhone).
 */
export function closePushes(tags: ReadonlyArray<string | null | undefined>): void {
  const wanted = [...new Set(tags.filter((tag): tag is string => typeof tag === "string" && tag.length > 0))];
  if (wanted.length === 0 || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  void navigator.serviceWorker.ready
    .then(registration => registration.active?.postMessage({ type: "CLOSE_NOTIFICATIONS", tags: wanted }))
    .catch(() => undefined);
}

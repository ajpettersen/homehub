/**
 * Something read in the app (seen on Home, checked off, opened from the
 * Archive) closes its push on this device: public/sw.js closes the
 * notifications with these tags. When it comes back, a fresh push shows.
 * Best effort and quiet: no service worker, nothing happens. Some browsers
 * can't close a shown notification (see the PR notes on iPhone).
 */
/** Every tag in these (an item's can name two, space-separated: its own push and the morning's grouped one). */
export function pushTagList(tags: ReadonlyArray<string | null | undefined>): string[] {
  return [...new Set(tags.flatMap(tag => (typeof tag === "string" ? tag.split(/\s+/) : [])).filter(tag => tag.length > 0))];
}

export function closePushes(tags: ReadonlyArray<string | null | undefined>): void {
  const wanted = pushTagList(tags);
  if (wanted.length === 0 || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  void navigator.serviceWorker.ready
    .then(registration => registration.active?.postMessage({ type: "CLOSE_NOTIFICATIONS", tags: wanted }))
    .catch(() => undefined);
}

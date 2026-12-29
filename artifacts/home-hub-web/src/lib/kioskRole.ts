// What this browser's screen was last time (Settings → Wall screen → Screens): the kitchen's wall screen or a gym's
// workout screen. The server decides (GET /api/kiosk/screen, pages/KioskEntry.tsx); this copy only lets a reload start
// with the right page, so a small gym tablet never downloads and runs the kitchen's code (App.tsx).

export type KioskRole = "home" | "workout";
const ROLE_KEY = "homehub:kiosk-role";

/** Null: never told, or no longer paired. */
export function cachedKioskRole(): KioskRole | null {
  try {
    const value = window.localStorage.getItem(ROLE_KEY);
    return value === "home" || value === "workout" ? value : null;
  } catch {
    return null;
  }
}

export function rememberKioskRole(role: KioskRole | null): void {
  try {
    if (role) window.localStorage.setItem(ROLE_KEY, role);
    else window.localStorage.removeItem(ROLE_KEY);
  } catch { /* fine */ }
}

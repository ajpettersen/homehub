/**
 * Pairs this browser as a wall screen with the HomeHub sign-in (no screen
 * key needed), then opens /kiosk. Returns a message if it couldn't.
 *
 * `signOutAfter` is for the wall tablet itself: it signs this browser out of
 * HomeHub once paired, so a kid at the screen can't reach the parent's app.
 * The wall screen's own cookie is separate and stays.
 */
export async function openWallScreen({ signOutAfter = false }: { signOutAfter?: boolean } = {}): Promise<string | null> {
  try {
    const response = await fetch("/api/household/kiosk-pair", { method: "POST" });
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: string } | null;
      // Signed out (or not yet approved): the sign-in check answers before the route does.
      if (response.status === 401 || body?.error === "Household access required") {
        return "Sign in to HomeHub on this device first, or use the screen key.";
      }
      return body?.error ?? "Couldn't open the wall screen. Try again.";
    }
    if (signOutAfter) {
      await fetch("/api/auth/sign-out", { method: "POST", credentials: "include" }).catch(() => undefined);
    }
    window.location.assign("/kiosk");
    return null;
  } catch {
    return "Couldn't reach HomeHub. Check the connection and try again.";
  }
}

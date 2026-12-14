/**
 * Set when the wall screen sends someone to sign in so it can pair with their
 * HomeHub sign-in; read (once) by the wall screen when they come back. Kept in
 * sessionStorage: this tab only, gone when it closes.
 */
const PAIR_AFTER_SIGN_IN = "homehub:kiosk-pair-after-sign-in";
const PAIR_AFTER_SIGN_IN_MS = 15 * 60_000;

interface OpenWallScreenOptions {
  /**
   * For the wall tablet itself: sign this browser out of HomeHub afterwards,
   * so a kid at the screen can't reach the parent's app. The wall screen's own
   * cookie is separate and stays.
   */
  signOutAfter?: boolean;
  /**
   * From the wall screen's pairing screen: when this browser isn't signed in
   * (the wall screen app has its own storage), go to HomeHub's sign-in and
   * come back to the wall screen, which then finishes pairing by itself.
   */
  signInIfNeeded?: boolean;
}

/**
 * Pairs this browser as a wall screen with the HomeHub sign-in (no screen
 * key needed), then opens /kiosk. Returns a message if it couldn't.
 */
export async function openWallScreen({ signOutAfter = false, signInIfNeeded = false }: OpenWallScreenOptions = {}): Promise<string | null> {
  try {
    // Already paired (any screen): just open it, so each click isn't a new
    // screen in Settings → Wall screen → Screens.
    if (!signOutAfter && await alreadyPaired()) {
      window.location.assign(wallScreenPath());
      return null;
    }
    const response = await fetch("/api/household/kiosk-pair", { method: "POST" });
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: string } | null;
      // Signed out: the sign-in check answers before the route does.
      if (response.status === 401 && signInIfNeeded) {
        goSignInThenPair();
        return null;
      }
      // Paired from the wall tablet but refused (say, not an admin): don't leave a parent signed in there.
      if (signOutAfter) await signOut();
      if (response.status === 401 || body?.error === "Household access required") {
        return "Sign in to HomeHub on this device first, or use the screen key.";
      }
      return body?.error ?? "Couldn't open the wall screen. Try again.";
    }
    if (signOutAfter) await signOut();
    window.location.assign(wallScreenPath());
    return null;
  } catch {
    // A blip right after signing in: still don't leave a parent signed in on the wall tablet.
    if (signOutAfter) await signOut();
    return "Couldn't reach HomeHub. Check the connection and try again.";
  }
}

async function alreadyPaired(): Promise<boolean> {
  try {
    const response = await fetch("/api/kiosk/screen", { credentials: "include", cache: "no-store" });
    return response.ok;
  } catch {
    return false;
  }
}

/** True inside the wall screen app (Android), which opens /kiosk?app=wall: that's always the wall tablet. */
export function isWallScreenApp(): boolean {
  return new URLSearchParams(window.location.search).get("app") === "wall";
}

/** Whether this browser is signed in to HomeHub right now (null when that couldn't be checked). */
export async function signedInToApp(): Promise<boolean | null> {
  try {
    const response = await fetch("/api/auth/session", { credentials: "include", cache: "no-store" });
    if (!response.ok) return null;
    return ((await response.json()) as { signedIn?: boolean }).signedIn === true;
  } catch {
    return null;
  }
}

/**
 * True once, right after someone came back from signing in to pair this wall
 * screen; the caller then pairs (and signs out). Clears the flag either way.
 */
export function takePairAfterSignIn(): boolean {
  try {
    const raw = window.sessionStorage.getItem(PAIR_AFTER_SIGN_IN);
    window.sessionStorage.removeItem(PAIR_AFTER_SIGN_IN);
    const at = Number(raw);
    return Number.isFinite(at) && at > 0 && Date.now() - at < PAIR_AFTER_SIGN_IN_MS;
  } catch {
    return false;
  }
}

function goSignInThenPair(): void {
  try {
    window.sessionStorage.setItem(PAIR_AFTER_SIGN_IN, String(Date.now()));
  } catch {
    // No storage: they come back to the pairing screen and tap the button again, now signed in.
  }
  // The way back is always this app's own wall screen, never an address from anywhere else.
  const base = import.meta.env.BASE_URL.replace(/\/$/, "");
  window.location.assign(`${base}/sign-in?redirect_url=${encodeURIComponent(`${base}${wallScreenPath()}`)}`);
}

/** /kiosk, keeping only the wall screen app's own marker (?app=wall). */
function wallScreenPath(): string {
  return isWallScreenApp() ? "/kiosk?app=wall" : "/kiosk";
}

export async function signOut(): Promise<void> {
  await fetch("/api/auth/sign-out", { method: "POST", credentials: "include" }).catch(() => undefined);
}

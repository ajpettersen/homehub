// The key screen a wall screen shows until it is paired (KIOSK_PAIRING_KEY or a parent's sign-in).

import { useCallback, useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { isWallScreenApp, openWallScreen, signedInToApp as checkSignedInToApp, takePairAfterSignIn } from "@/lib/wallScreen";

export function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div data-kiosk-lettering className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background px-10 text-center">
      <h1 className="font-serif text-4xl font-semibold">{title}</h1>
      <div className="max-w-xl space-y-3 text-xl text-muted-foreground">{children}</div>
    </div>
  );
}

export function PairingScreen({ initialMessage, onPaired, linkKey }: {
  initialMessage?: string; onPaired: () => void;
  /** A key from a #key=… link (Kiosk takes it out of the address bar); a new object each time one arrives. */
  linkKey: { key: string } | null;
}) {
  const [key, setKey] = useState("");
  const [message, setMessage] = useState(initialMessage ?? "");
  const [busy, setBusy] = useState(false);

  const pair = useCallback(async (candidate: string) => {
    if (!candidate.trim()) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/kiosk/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: candidate.trim() }),
      });
      if (response.ok) { onPaired(); return; }
      const body = await response.json().catch(() => null) as { error?: string } | null;
      setMessage(body?.error ?? "Couldn't pair this screen. Try again.");
    } catch {
      setMessage("Couldn't reach HomeHub. Check the internet connection and try again.");
    } finally {
      setBusy(false);
    }
  }, [onPaired]);

  // A link ending in #key=… pairs without typing (useKeyFromLink). Each key is tried once.
  const triedLink = useRef<{ key: string } | null>(null);
  useEffect(() => {
    if (!linkKey || triedLink.current === linkKey) return;
    triedLink.current = linkKey;
    void pair(linkKey.key);
  }, [linkKey, pair]);

  // Back from signing in for "Use my HomeHub sign-in": finish pairing, then sign out here.
  const pairWithSignIn = useCallback(async (fromSignIn: boolean) => {
    setBusy(true);
    setMessage("");
    const problem = await openWallScreen({ signOutAfter: true, signInIfNeeded: !fromSignIn });
    // On success openWallScreen reloads /kiosk, now paired (or goes to the sign-in page).
    if (problem) { setMessage(problem); setBusy(false); }
  }, []);
  // Never leave a parent signed in at the wall: back from signing in (the flag), or signed in inside the
  // wall screen app however that happened (the app was restarted mid sign-in and lost the flag, say).
  useEffect(() => {
    const fromSignIn = takePairAfterSignIn();
    if (!fromSignIn && !isWallScreenApp()) return;
    let cancelled = false;
    void checkSignedInToApp().then(signedIn => { if (!cancelled && signedIn) void pairWithSignIn(true); });
    return () => { cancelled = true; };
  }, [pairWithSignIn]);

  return (
    <div data-kiosk-lettering className="flex min-h-screen flex-col items-center justify-center gap-6 bg-background px-10 text-center">
      <h1 className="font-serif text-4xl font-bold">Pair this screen</h1>
      <p className="max-w-xl text-xl text-muted-foreground">Enter the HomeHub screen key once. This screen will remember it.</p>
      <form className="flex w-full max-w-xl flex-col gap-4" onSubmit={event => { event.preventDefault(); void pair(key); }}>
        <input
          type="password"
          value={key}
          onChange={event => setKey(event.target.value)}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-label="Screen key"
          placeholder="Screen key"
          className="rounded-2xl border-2 border-border bg-card px-6 py-5 text-center text-2xl focus:border-primary focus:outline-none"
        />
        <button type="submit" disabled={busy || !key.trim()} className="min-h-20 rounded-2xl bg-primary text-2xl font-bold text-primary-foreground disabled:opacity-50">
          {busy ? "Pairing…" : "Pair this screen"}
        </button>
      </form>
      <div className="flex w-full max-w-xl items-center gap-4 text-lg text-muted-foreground">
        <span className="h-px flex-1 bg-border" />or<span className="h-px flex-1 bg-border" />
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={() => void pairWithSignIn(false)}
        className="min-h-20 w-full max-w-xl rounded-2xl border-2 border-primary/40 text-2xl font-bold text-primary active:bg-primary/10 disabled:opacity-50"
      >
        Use my HomeHub sign-in
      </button>
      <p className="max-w-xl text-center text-lg text-muted-foreground">
        For a household admin. Sign in once, the screen pairs, and HomeHub signs you out here; the wall screen stays paired.
      </p>
      {message && <p role="alert" className="text-xl font-semibold text-destructive">{message}</p>}
    </div>
  );
}

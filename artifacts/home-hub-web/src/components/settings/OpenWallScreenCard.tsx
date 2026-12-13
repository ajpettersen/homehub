import { useState } from "react";
import { Loader2, Monitor } from "lucide-react";
import { openWallScreen } from "@/lib/wallScreen";

/** Settings → Wall screen → Open the wall screen (moved out of pages/Settings.tsx unchanged). */
export function OpenWallScreenCard() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Opens the wall screen on this device, no screen key needed. To set up the tablet, open the wall screen on it
        and tap "Use my HomeHub sign-in": it pairs for a year and signs the tablet out of HomeHub, so kids can't get
        into the full app from it.
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={async () => { setBusy(true); setError(await openWallScreen()); setBusy(false); }}
        className="flex min-h-12 items-center gap-2 rounded-xl bg-primary px-5 text-base font-bold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-60"
      >
        {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Monitor className="h-5 w-5" />}
        Open wall screen
      </button>
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}

import { useEffect, useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { CLOCK_FONTS, DEFAULT_CLOCK_FONT, clockFont, declareClockFonts, type ClockFontId } from "@/lib/kioskClockFonts";

/**
 * Settings → Wall screen → Clock font: which bundled face the wall screen's
 * clocks and countdowns use (the Home clock, the top bar, the night clock,
 * the bus countdown and timers). Each choice previews "3:38" in its own face,
 * light and dark. Household-wide; saves straight away.
 */
/**
 * The preview's size: 3rem in a wide card (wide faces a little smaller), and never
 * wider than its half of a narrow card ("3:38" runs about 1.95em per width unit).
 */
function preview(width: number): string {
  return `min(${3 / Math.max(width, 0.85)}rem, calc(20cqw / ${width}))`;
}

export function WallScreenClockFontSection() {
  const [font, setFont] = useState<ClockFontId | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  useEffect(() => {
    declareClockFonts();
    let cancelled = false;
    fetch("/api/household/kiosk-clock-font", { cache: "no-store" })
      .then(response => response.ok ? response.json() : Promise.reject())
      .then((body: { font?: unknown }) => { if (!cancelled) setFont(clockFont(body?.font ?? DEFAULT_CLOCK_FONT).id); })
      .catch(() => { if (!cancelled) setMessage({ error: true, text: "Couldn't load this setting." }); });
    return () => { cancelled = true; };
  }, []);

  const pick = async (next: ClockFontId) => {
    if (busy || next === font) return;
    const before = font;
    setFont(next);
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/household/kiosk-clock-font", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ font: next }),
      });
      const body = await response.json().catch(() => null) as { font?: unknown; error?: string } | null;
      if (!response.ok) throw new Error(body?.error ?? "Couldn't save that. Please try again.");
      setFont(clockFont(body?.font).id);
      setMessage({ error: false, text: "Saved. The wall screen picks it up within a minute." });
    } catch (err) {
      setFont(before);
      setMessage({ error: true, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  if (!font) {
    return message
      ? <p role="alert" className="text-sm font-semibold text-destructive">{message.text}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        The lettering for the wall screen's clock, the night clock, the bus countdown and timers. Everything else stays as it is.
      </p>
      <div role="radiogroup" aria-label="Clock font" className="grid gap-3 sm:grid-cols-2">
        {CLOCK_FONTS.map(face => {
          const chosen = face.id === font;
          return (
            <button
              key={face.id}
              type="button"
              role="radio"
              aria-checked={chosen}
              disabled={busy}
              onClick={() => void pick(face.id)}
              className={`flex min-w-0 flex-col gap-2 rounded-2xl border-2 p-3 text-left transition-colors disabled:opacity-60 ${chosen ? "border-primary bg-primary/5" : "border-border hover:border-primary/40"}`}
            >
              <span className="grid grid-cols-2 overflow-hidden rounded-xl" style={{ containerType: "inline-size" }} aria-hidden="true">
                {/* Light and dark, like the wall screen by day and by night. */}
                <span className="flex h-20 items-center justify-center bg-white text-neutral-900" style={{ fontFamily: `"${face.family}"`, fontSize: preview(face.width), fontVariantNumeric: "tabular-nums", fontSynthesis: "none" }}>3:38</span>
                <span className="flex h-20 items-center justify-center bg-neutral-900 text-white" style={{ fontFamily: `"${face.family}"`, fontSize: preview(face.width), fontVariantNumeric: "tabular-nums", fontSynthesis: "none" }}>3:38</span>
              </span>
              <span className="flex items-center gap-2">
                <span className="text-sm font-semibold">{face.label}{face.id === DEFAULT_CLOCK_FONT ? " (default)" : ""}</span>
                {chosen && <Check className="h-4 w-4 text-primary" aria-label="Chosen" />}
              </span>
              <span className="text-xs text-muted-foreground">{face.note}</span>
            </button>
          );
        })}
      </div>
      {message && <p role={message.error ? "alert" : "status"} className={`text-sm font-semibold ${message.error ? "text-destructive" : "text-muted-foreground"}`}>{message.text}</p>}
    </div>
  );
}

import { useEffect, useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { CLOCK_FONTS, DEFAULT_CLOCK_FONT, clockFont, clockFontStack, declareClockFonts, textFontStack, type ClockFontId } from "@/lib/kioskClockFonts";

/**
 * Settings → Wall screen → Font: which bundled family the whole wall screen
 * wears, its clock face for the clocks and countdowns and its text face for
 * everything else (lib/kioskClockFonts.ts). Each choice previews both, light
 * and dark: "3:38" in its clock face over a few words in its text face.
 * Household-wide; saves straight away. (Its id is still "clock-font".)
 */
/**
 * The preview clock's size: 2.5rem in a wide card (wide faces a little smaller), and never
 * wider than its half of a narrow card ("3:38" runs about 1.95em per width unit).
 */
function preview(width: number): string {
  return `min(${2.5 / Math.max(width, 0.85)}rem, calc(20cqw / ${width}))`;
}

/**
 * Every sample's clock sits in a row as tall as the tallest one (the narrowest face's), so the
 * words under it line up across the four choices instead of dropping under the taller clock.
 */
const CLOCK_ROW = preview(Math.min(...CLOCK_FONTS.map(face => face.width)));

/** What each half shows under the clock: ordinary words, as a chore reads on the wall screen by day and by night. */
const SAMPLE_WORDS = ["Feed the dog", "Bedtime story"] as const;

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
    <div className="@container space-y-4">
      <p className="text-sm text-muted-foreground">
        The lettering for the whole wall screen: big numbers for its clocks and countdowns, and matching letters for everything else.
      </p>
      {/* Two across only when the section itself is wide enough (not the window: beside the
          sidebar on a tablet, two across squeezed each sample to a word a line). */}
      <div role="radiogroup" aria-label="Font" className="grid gap-3 @xl:grid-cols-2">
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
              {/* The hairline keeps the day half's edge on a white card in light mode. */}
              <span className="grid grid-cols-2 overflow-hidden rounded-xl border border-border" style={{ containerType: "inline-size" }} aria-hidden="true">
                {/* Light and dark, like the wall screen by day and by night: the clock face, then the text face. */}
                {SAMPLE_WORDS.map((words, i) => (
                  <span key={words} className={`flex min-h-24 min-w-0 flex-col items-center justify-center gap-1 px-2 py-2 text-center ${i === 0 ? "bg-white text-neutral-900" : "bg-neutral-900 text-white"}`} style={{ fontSynthesis: "none" }}>
                    <span className="flex items-center leading-none" style={{ height: CLOCK_ROW, fontFamily: clockFontStack(face.id), fontSize: preview(face.width), fontVariantNumeric: "tabular-nums" }}>3:38</span>
                    <span className="break-words text-sm font-medium leading-tight" style={{ fontFamily: textFontStack(face.id) }}>{words}</span>
                  </span>
                ))}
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

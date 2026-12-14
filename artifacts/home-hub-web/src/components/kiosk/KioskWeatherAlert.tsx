import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, ChevronLeft, ChevronRight, X } from "lucide-react";
import { KIOSK_TAP, KIOSK_TEXT } from "./kioskSizes";
import { activeWeatherAlerts, alertUntil, type KioskWeatherAlert } from "./weatherAlerts";

// ── Weather alerts: a "breaking news" banner across the top of Home ─────────
//
// Only while the National Weather Service has an alert out for the home's
// weather place (the server reads api.weather.gov, lib/weatherAlerts.ts).
// Warnings red, watches orange, advisories yellow. One fixed-height line:
// the most serious alert's name and when it ends, "+N more" for the rest.
// A tap opens the full text over the screen. It goes away by itself when the
// alert ends (the screen checks each alert's own end time, so it doesn't wait
// for the next summary).
//
// The banner is one slot in Home's top band (with the "now" lines), so a
// news ticker could share that band later without moving anything else.

export const WEATHER_ALERT_HEIGHT = { normal: 76, compact: 60 } as const;

const LOOK = {
  warning: { bar: "bg-red-600 text-white", tag: "bg-white text-red-700", word: "Warning" },
  watch: { bar: "bg-orange-700 text-white", tag: "bg-white text-orange-800", word: "Watch" },
  advisory: { bar: "bg-yellow-300 text-yellow-950", tag: "bg-yellow-950 text-yellow-200", word: "Advisory" },
} as const;

export function WeatherAlertBanner({ alerts, now, compact }: { alerts: KioskWeatherAlert[]; now: Date; compact: boolean }) {
  const [open, setOpen] = useState(false);
  const active = activeWeatherAlerts(alerts, now);
  // Hooks above; nothing to show once every alert has ended.
  if (active.length === 0) return null;
  const top = active[0];
  const look = LOOK[top.level];
  const until = alertUntil(top, now);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Weather alert: ${top.event}${until ? `, ${until}` : ""}. Tap to read it.`}
        style={{ height: WEATHER_ALERT_HEIGHT[compact ? "compact" : "normal"] }}
        className={`flex w-full shrink-0 items-center gap-4 overflow-hidden rounded-[1.25rem] px-4 text-left shadow-lg active:brightness-95 ${look.bar}`}
        data-testid="kiosk-weather-alert"
      >
        <span className={`flex shrink-0 items-center gap-2 rounded-xl px-3 py-1.5 text-sm font-bold uppercase tracking-[0.14em] ${look.tag}`}>
          <AlertTriangle className="h-5 w-5" aria-hidden />
          {compact ? "Alert" : "Weather alert"}
        </span>
        <span className={`min-w-0 truncate font-bold ${compact ? "text-2xl" : "text-3xl"}`}>{top.event}</span>
        {until && <span className={`shrink-0 whitespace-nowrap font-medium opacity-90 ${compact ? "text-lg" : "text-xl"}`}>{until}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-1 text-lg font-semibold">
          {active.length > 1 && <span className="whitespace-nowrap">+{active.length - 1} more</span>}
          <ChevronRight className="h-6 w-6" aria-hidden />
        </span>
      </button>
      {open && <WeatherAlertSheet alerts={alerts} now={now} onClose={() => setOpen(false)} />}
    </>
  );
}

const CLOSE_AFTER_MS = 2 * 60_000;
/** Text steps the sheet tries, largest first, until the alert's text fits without scrolling. */
const TEXT_STEPS = ["text-2xl leading-snug", "text-xl leading-snug", "text-lg leading-snug", "text-base leading-snug", "text-sm leading-snug"];

/** The full text of each alert, one at a time (Back / Next with several), over the screen. Nothing scrolls: long text gets smaller. */
export function WeatherAlertSheet({ alerts, now, onClose }: { alerts: KioskWeatherAlert[]; now: Date; onClose: () => void }) {
  const active = activeWeatherAlerts(alerts, now);
  const [index, setIndex] = useState(0);
  // The text size that fits, for the alert it was worked out for (another alert starts again from the largest).
  const [fit, setFit] = useState({ index: 0, step: 0 });
  const step = fit.index === index ? fit.step : 0;
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(onClose, CLOSE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [onClose]);
  // The alert ended while it was open: close.
  useEffect(() => { if (active.length === 0) onClose(); }, [active.length, onClose]);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body || step >= TEXT_STEPS.length - 1) return;
    const over = [body, ...Array.from(body.children)].some(element => element.scrollHeight > (element === body ? body.clientHeight : body.clientHeight) + 1);
    if (over) setFit({ index, step: step + 1 });
  });
  if (active.length === 0) return null;
  const alert = active[Math.min(index, active.length - 1)];
  const look = LOOK[alert.level];
  const until = alertUntil(alert, now);
  const dark = !!document.querySelector("[data-kiosk-root].dark");
  // Portrait (or any narrow screen): "What to do" goes under the text rather than beside it.
  const stacked = window.innerWidth < 1000;
  return createPortal(
    <div className={`fixed inset-0 z-[55] flex items-center justify-center bg-black/45 p-6 backdrop-blur-sm ${dark ? "dark" : ""}`}
      role="dialog" aria-modal="true" aria-label={alert.event} onClick={onClose}>
      <div className={`flex h-full w-[min(78rem,100%)] ${stacked ? "" : "max-h-[52rem]"} flex-col overflow-hidden rounded-[2rem] bg-background text-foreground shadow-2xl`}
        onClick={event => event.stopPropagation()}>
        <div className={`flex shrink-0 items-center gap-4 px-6 py-4 ${look.bar}`}>
          <AlertTriangle className="h-8 w-8 shrink-0" aria-hidden />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-3xl font-bold">{alert.event}</h2>
            {until && <p className="truncate text-lg font-medium opacity-90">{until}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" style={{ minHeight: KIOSK_TAP, minWidth: KIOSK_TAP }}
            className={`flex shrink-0 items-center justify-center gap-1 rounded-2xl bg-black/15 px-4 ${KIOSK_TEXT.button}`}>
            <X className="h-5 w-5" aria-hidden /> Close
          </button>
        </div>
        <div ref={bodyRef} className={`grid min-h-0 flex-1 gap-8 overflow-hidden px-6 py-5 ${alert.instruction && !stacked ? "grid-cols-[3fr_2fr]" : "grid-cols-1 content-start"} ${TEXT_STEPS[step]}`}>
          <div className="min-w-0 space-y-3 whitespace-pre-line">
            {alert.description ? alert.description.split("\n\n").map((paragraph, i) => <p key={i}>{paragraph}</p>) : <p>{alert.headline ?? alert.event}</p>}
          </div>
          {alert.instruction && (
            <div className="min-w-0 space-y-3 rounded-2xl bg-muted/60 p-4">
              <p className={`${KIOSK_TEXT.label} text-muted-foreground`}>What to do</p>
              {alert.instruction.split("\n\n").map((paragraph, i) => <p key={i}>{paragraph}</p>)}
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-3 border-t border-border/60 px-6 py-3 text-base text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">From the National Weather Service</span>
          {active.length > 1 && (
            <>
              <button type="button" disabled={index === 0} onClick={() => setIndex(index - 1)} style={{ minHeight: KIOSK_TAP }}
                className={`flex items-center gap-1 rounded-2xl border-2 border-border bg-muted px-4 text-foreground disabled:opacity-40 ${KIOSK_TEXT.button}`}>
                <ChevronLeft className="h-5 w-5" aria-hidden /> Back
              </button>
              <span className="whitespace-nowrap">{index + 1} of {active.length}</span>
              <button type="button" disabled={index >= active.length - 1} onClick={() => setIndex(index + 1)} style={{ minHeight: KIOSK_TAP }}
                className={`flex items-center gap-1 rounded-2xl border-2 border-border bg-muted px-4 text-foreground disabled:opacity-40 ${KIOSK_TEXT.button}`}>
                Next <ChevronRight className="h-5 w-5" aria-hidden />
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

import { FitText } from "./KioskFitText";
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
//
// The full-text sheet is drawn into the wall screen's own element at the
// ordinary sheet layer (z-40), so "Timer done", the PIN pad and the bus
// countdown still come up over it.

export const WEATHER_ALERT_HEIGHT = { normal: 76, compact: 60 } as const;

const LOOK = {
  warning: { bar: "bg-red-600 text-white", tag: "bg-white text-red-700", word: "Warning" },
  // Orange with dark text, so a watch never reads as a warning's red at a glance.
  watch: { bar: "bg-orange-500 text-orange-950", tag: "bg-orange-950 text-orange-100", word: "Watch" },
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
  // Portrait (narrow): the event name gets the room; the tag is just its icon and "until …" goes under the name.
  const narrow = window.innerWidth < 1000;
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
        <span className={`flex shrink-0 items-center gap-2 rounded-xl py-1.5 text-sm font-bold uppercase tracking-[0.14em] ${narrow ? "px-2" : "px-3"} ${look.tag}`}>
          <AlertTriangle className="h-5 w-5" aria-hidden />
          {narrow ? null : compact ? "Alert" : "Weather alert"}
        </span>
        {narrow ? (
          <span className="flex min-w-0 flex-col leading-tight">
            <FitText className={`font-bold ${compact ? "text-xl" : "text-2xl"}`} min={0.7}>{top.event}</FitText>
            {until && <FitText className="text-base font-medium opacity-90" min={0.75}>{until}</FitText>}
          </span>
        ) : (
          <>
            <FitText className={`font-bold ${compact ? "text-2xl" : "text-3xl"}`} min={0.7}>{top.event}</FitText>
            {until && <span className={`shrink-0 whitespace-nowrap font-medium opacity-90 ${compact ? "text-lg" : "text-xl"}`}>{until}</span>}
          </>
        )}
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
/**
 * What the sheet tries, in order, until the alert fits without scrolling: smaller text first, then (side by side)
 * the text flowing in two columns with "What to do" under it, then smaller again.
 */
const STEPS = [
  { text: "text-2xl leading-snug", flow: false },
  { text: "text-xl leading-snug", flow: false },
  { text: "text-lg leading-snug", flow: false },
  { text: "text-lg leading-snug", flow: true },
  { text: "text-base leading-snug", flow: true },
  { text: "text-sm leading-snug", flow: true },
];

/** Calls `onClose` after `ms` counted from opening (a parent redrawing every second doesn't restart it), or on Escape. */
function useCloseAfter(onClose: () => void, ms: number) {
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    const timer = window.setTimeout(() => latest.current(), ms);
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") latest.current(); };
    window.addEventListener("keydown", onKey);
    return () => { window.clearTimeout(timer); window.removeEventListener("keydown", onKey); };
  }, [ms]);
}

/** The full text of each alert, one at a time (Back / Next with several), over the screen. Nothing scrolls: long text gets smaller. */
export function WeatherAlertSheet({ alerts, now, onClose }: { alerts: KioskWeatherAlert[]; now: Date; onClose: () => void }) {
  const active = activeWeatherAlerts(alerts, now);
  const [index, setIndex] = useState(0);
  // The text size that fits, for the alert it was worked out for (another alert starts again from the largest).
  const [fit, setFit] = useState({ index: 0, step: 0 });
  const step = fit.index === index ? fit.step : 0;
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useCloseAfter(onClose, CLOSE_AFTER_MS);
  // The alert ended while it was open: close.
  const gone = active.length === 0;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => { if (gone) closeRef.current(); }, [gone]);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body || step >= STEPS.length - 1) return;
    const over = [body, ...Array.from(body.children)].some(element => element.scrollHeight > (element === body ? body.clientHeight : body.clientHeight) + 1);
    if (over) setFit({ index, step: step + 1 });
  });
  if (active.length === 0) return null;
  const alert = active[Math.min(index, active.length - 1)];
  const look = LOOK[alert.level];
  const until = alertUntil(alert, now);
  // Portrait (or any narrow screen): "What to do" goes under the text rather than beside it.
  const narrow = window.innerWidth < 1000;
  const { text, flow } = STEPS[step];
  const stacked = narrow || flow;
  const paragraphs = alert.description
    ? alert.description.split("\n\n").map((paragraph, i) => <p key={i}>{paragraph}</p>)
    : <p>{alert.headline ?? alert.event}</p>;
  return createPortal(
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/45 p-6 backdrop-blur-sm"
      role="dialog" aria-modal="true" aria-label={alert.event} onClick={onClose}>
      <div className={`flex h-full w-[min(78rem,100%)] ${narrow ? "" : "max-h-[52rem]"} flex-col overflow-hidden rounded-[2rem] bg-background text-foreground shadow-2xl`}
        onClick={event => event.stopPropagation()}>
        <div className={`flex shrink-0 items-center gap-4 px-6 py-4 ${look.bar}`}>
          <AlertTriangle className="h-8 w-8 shrink-0" aria-hidden />
          <div className="min-w-0 flex-1">
            <h2 className="break-words text-3xl font-bold leading-tight">{alert.event}</h2>
            {until && <p className="break-words text-lg font-medium opacity-90">{until}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" style={{ minHeight: KIOSK_TAP, minWidth: KIOSK_TAP }}
            className={`flex shrink-0 items-center justify-center gap-1 rounded-2xl bg-black/15 px-4 ${KIOSK_TEXT.button}`}>
            <X className="h-5 w-5" aria-hidden /> Close
          </button>
        </div>
        <div ref={bodyRef} className={`grid min-h-0 flex-1 gap-8 overflow-hidden px-6 py-5 ${alert.instruction && !stacked ? "grid-cols-[3fr_2fr]" : "grid-cols-1 content-start"} ${text}`}>
          {flow && !narrow ? (
            // Two flowing columns: the text, then "What to do", in one run, so nothing waits below a cut.
            <div className="min-w-0 columns-2 gap-8 whitespace-pre-line [&>*]:mb-3 [&>*]:break-inside-avoid-column">
              {paragraphs}
              {alert.instruction && <p className={`${KIOSK_TEXT.label} text-muted-foreground`}>What to do</p>}
              {alert.instruction?.split("\n\n").map((paragraph, i) => <p key={`do${i}`} className="rounded-xl bg-muted/60 px-3 py-2">{paragraph}</p>)}
            </div>
          ) : (
            <>
              <div className="min-w-0 space-y-3 whitespace-pre-line">{paragraphs}</div>
              {alert.instruction && (
                <div className="min-w-0 space-y-3 rounded-2xl bg-muted/60 p-4">
                  <p className={`${KIOSK_TEXT.label} text-muted-foreground`}>What to do</p>
                  {alert.instruction.split("\n\n").map((paragraph, i) => <p key={i}>{paragraph}</p>)}
                </div>
              )}
            </>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-3 border-t border-border/60 px-6 py-3 text-base text-muted-foreground">
          <FitText className="min-w-0 flex-1" min={0.75}>From the National Weather Service</FitText>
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
    document.querySelector<HTMLElement>("[data-kiosk-root]") ?? document.body,
  );
}

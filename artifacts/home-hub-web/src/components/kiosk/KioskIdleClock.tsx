import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { kioskCameraOpen } from "@/components/kiosk/KioskCameraView";
import { WeatherPicture, weatherWord, type KioskWeather } from "@/components/kiosk/KioskWeather";
import { highLowText, idleClockDue } from "@/lib/kioskIdleClock";

// The resting clock (rules: lib/kioskIdleClock.ts). Calm on purpose (owner, 2026-12-16): the time, the date,
// the weather now and today's high and low. Nothing else: anything time-bound wakes the screen instead.

const CHECK_MS = 1_000;
/** After the waking tap the fading clock keeps catching taps this long, so that tap never presses what's underneath. */
const WAKE_GUARD_MS = 600;

/**
 * Whether the resting clock is showing. `blocked` is anything time-bound that must stay on screen (a due
 * reminder, a running or ringing timer, a pop-up, Talk, cooking, the PIN pad); it wakes the clock at once and
 * counts as activity. Any full-screen overlay (aria-modal: the bus countdown, a camera view, the routine
 * runner…) and a camera view count too, as for the picture frame.
 */
export function useIdleClock({ enabled, blocked, lastTouch, awakeMinutes, night, morning, frameIdle }: {
  /** False until the screen is paired and has its summary. */
  enabled: boolean;
  blocked: boolean;
  lastTouch: MutableRefObject<number>;
  awakeMinutes: number;
  night: boolean;
  morning: boolean;
  frameIdle: boolean;
}) {
  const [asleep, setAsleep] = useState(false);
  const lastBusy = useRef(0);

  useEffect(() => {
    if (!enabled) { setAsleep(false); return; }
    const check = () => {
      if (blocked || kioskCameraOpen() || document.querySelector('[aria-modal="true"]') || document.visibilityState !== "visible") {
        lastBusy.current = Date.now();
        setAsleep(false);
        return;
      }
      setAsleep(idleClockDue({ now: Date.now(), lastTouch: lastTouch.current, lastBusy: lastBusy.current, awakeMinutes, night, morning, frameIdle }));
    };
    check();
    const timer = window.setInterval(check, CHECK_MS);
    return () => window.clearInterval(timer);
  }, [enabled, blocked, lastTouch, awakeMinutes, night, morning, frameIdle]);

  const wake = useCallback(() => {
    lastTouch.current = Date.now();
    setAsleep(false);
  }, [lastTouch]);

  return { asleep, wake };
}

/**
 * The clock itself: a frosted layer over the wall screen's own background (photo, preset or the theme's
 * gradient), so it looks like the same screen at rest. Always mounted while enabled, fading in and out.
 */
export function KioskIdleClock({ asleep, now, weather, onWake }: {
  asleep: boolean;
  now: Date;
  weather: KioskWeather | null;
  onWake: () => void;
}) {
  const [guard, setGuard] = useState(false);
  useEffect(() => {
    if (!guard) return;
    const timer = window.setTimeout(() => setGuard(false), WAKE_GUARD_MS);
    return () => window.clearTimeout(timer);
  }, [guard]);
  const { time, date } = restingClockText(now);
  const highLow = highLowText(weather);
  return (
    <button
      type="button"
      data-kiosk-idle-clock
      aria-label={`${time}, ${date}. Tap to wake the screen`}
      aria-hidden={!asleep}
      tabIndex={asleep ? 0 : -1}
      onClick={() => { setGuard(true); onWake(); }}
      className="fixed inset-0 z-[60] flex w-full cursor-none select-none flex-col items-center justify-center gap-[3vmin] bg-background/70 text-foreground backdrop-blur-2xl"
      style={{
        opacity: asleep ? 1 : 0,
        visibility: asleep || guard ? "visible" : "hidden",
        pointerEvents: asleep || guard ? "auto" : "none",
        transition: asleep ? "opacity 1.2s ease-in-out, visibility 0s" : "opacity 0.3s ease-out, visibility 0s linear 0.3s",
      }}
    >
      <RestingClockFace now={now} />
      {weather && (
        <span className="mt-[1vmin] flex items-center gap-[2.5vmin] leading-none" style={{ fontSize: "clamp(1.5rem, 5vmin, 3.75rem)" }}>
          <WeatherPicture code={weather.code} isDay={weather.isDay} className="h-[1.6em] w-[1.6em]" />
          <span className="font-semibold tabular-nums">{Math.round(weather.temperatureF)}°</span>
          <span className="text-foreground/80">{weatherWord(weather.code, weather.isDay)}</span>
          {highLow && <span className="tabular-nums text-foreground/70">{highLow}</span>}
        </span>
      )}
    </button>
  );
}

function restingClockText(now: Date): { time: string; date: string } {
  return {
    time: now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }).replace(/\s?[AP]M$/i, ""),
    date: now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }),
  };
}

/** The resting clock's time and date, big (the kitchen's; the gym screen rests on the date and weather, KioskGymRest.tsx). */
export function RestingClockFace({ now }: { now: Date }) {
  const { time, date } = restingClockText(now);
  return (
    <>
      {/* .kiosk-clock wears the clock face of the household's font (Settings → Wall screen → Font); a wide face shrinks to fit. 28vw keeps "12:45" inside a portrait screen (about 76% of its width). */}
      <span className="kiosk-clock block leading-none" style={{ fontSize: "min(clamp(6rem, 30vmin, 24rem), calc(28vw / var(--kiosk-clock-width, 1)))" }}>{time}</span>
      <span className="block font-medium leading-tight text-foreground/85" style={{ fontSize: "clamp(1.5rem, 5.2vmin, 4rem)" }}>{date}</span>
    </>
  );
}

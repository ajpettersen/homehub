import { useEffect, useMemo, useState } from "react";
import { tabletWarm, onTabletWarmChange } from "@/lib/tabletWarm";
import { effectCount, weatherEffectFor } from "@/lib/kioskWeatherEffect";

// ── Falling snow or rain behind Home ────────────────────────────────────────
//
// Owner, 2026-12-14: "Add it, but make it very basic". Only while it is
// snowing or raining right now (the summary's current weather code), a few
// dozen soft flakes or thin streaks drift down behind the frosted cards: a
// layer under Home's content, never over text. CSS transforms only (the
// browser's compositor moves them; no script runs per frame, no library).
//
// Off when: the household switched it off (Settings → Wall screen → Snow and
// rain), the device asks for reduced motion, the page is hidden, the night
// clock or picture frame is up (the caller doesn't render it then), or the
// tablet's battery is warm (lib/tabletWarm.ts). Fewer flakes in dark mode.

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!query) return;
    const onChange = () => setReduced(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState !== "hidden");
  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return visible;
}

function useTabletWarm(): boolean {
  const [warm, setWarm] = useState(tabletWarm);
  useEffect(() => onTabletWarmChange(setWarm), []);
  return warm;
}

/** A fixed pseudo-random spread, so flakes don't jump about on every redraw. */
function spread(count: number, seed: number) {
  let state = seed;
  const next = () => { state = (state * 16807) % 2147483647; return (state - 1) / 2147483646; };
  return Array.from({ length: count }, (_, i) => ({ i, left: next() * 100, delay: next(), speed: next(), size: next(), drift: next() }));
}

const KEYFRAMES = `
@keyframes hh-snow-fall { from { transform: translate3d(0, -10vh, 0); } to { transform: translate3d(var(--hh-drift), 110vh, 0); } }
@keyframes hh-rain-fall { from { transform: translate3d(0, -15vh, 0) rotate(12deg); } to { transform: translate3d(-8vh, 110vh, 0) rotate(12deg); } }
`;

export function WeatherEffect({ code, enabled, dark }: { code: number | null | undefined; enabled: boolean; dark: boolean }) {
  const kind = weatherEffectFor(code);
  const reduced = usePrefersReducedMotion();
  const visible = usePageVisible();
  const warm = useTabletWarm();
  const count = kind ? effectCount(kind, dark) : 0;
  const pieces = useMemo(() => spread(count, kind === "snow" ? 7 : 13), [count, kind]);
  if (!kind || !enabled || reduced || !visible || warm) return null;
  return (
    <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden" aria-hidden data-testid="kiosk-weather-effect" data-kind={kind}>
      <style>{KEYFRAMES}</style>
      {pieces.map(piece => kind === "snow" ? (
        <span key={piece.i} className="absolute top-0 rounded-full bg-white"
          style={{
            left: `${piece.left}%`,
            width: 4 + piece.size * 5, height: 4 + piece.size * 5,
            opacity: dark ? 0.45 : 0.75,
            filter: "blur(0.5px)",
            ["--hh-drift" as string]: `${(piece.drift - 0.5) * 12}vw`,
            animation: `hh-snow-fall ${14 + piece.speed * 12}s linear ${-piece.delay * 26}s infinite`,
            willChange: "transform",
          }} />
      ) : (
        <span key={piece.i} className="absolute top-0 rounded-full bg-sky-100"
          style={{
            left: `${piece.left}%`,
            width: 1.5, height: 26 + piece.size * 22,
            opacity: dark ? 0.25 : 0.45,
            animation: `hh-rain-fall ${2.8 + piece.speed * 1.6}s linear ${-piece.delay * 4.4}s infinite`,
            willChange: "transform",
          }} />
      ))}
    </div>
  );
}

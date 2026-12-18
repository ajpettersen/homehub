import { FitText } from "./KioskFitText";
import { useEffect, useRef, useState } from "react";
import { Star } from "lucide-react";
import { KioskAvatar } from "./KioskAvatar";
import { tabletWarm } from "@/lib/tabletWarm";
import { playFanfare, kioskAudioLocked } from "@/lib/kioskAudio";
import { isQuietHour } from "@/lib/kioskPopups";
import {
  READY_MS, READY_SHOWN_KEY, confettiCount, overlayUp, seeded, shouldCelebrateReady,
} from "@/lib/kioskCelebrate";

// "Everyone's ready!" (lib/kioskCelebrate.ts): the first time on a school
// morning that every morning routine is done, 4–5 s of confetti and stars,
// each kid's photo (or letter) and name bouncing, and a short fanfare (never
// 10 PM–6 AM). Once a day (localStorage), a tap closes it, and it waits while
// a ringing timer, a PIN pad, a camera or the bus takeover is up. Sits under
// those (z-44), takes taps only to close itself.

export interface ReadyKid { id: string | null; name: string; color: string | null; initials: string | null }

function readShownOn(): string | null {
  try { return window.localStorage.getItem(READY_SHOWN_KEY); } catch { return null; }
}
function writeShownOn(day: string) {
  try { window.localStorage.setItem(READY_SHOWN_KEY, day); } catch { /* private mode: it may show again after a reload */ }
}
function reducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

const CONFETTI_COLOURS = ["#f59e0b", "#ec4899", "#3b82f6", "#10b981", "#a855f7", "#f43f5e", "#facc15"];

export function ReadyCelebration({ schoolMorning, allDone, today, kids }: {
  schoolMorning: boolean; allDone: boolean; today: string; kids: ReadyKid[];
}) {
  const [showing, setShowing] = useState(false);
  const wanted = shouldCelebrateReady({ schoolMorning, allDone, shownOn: showing ? today : readShownOn(), today });

  // Waits behind anything important, then shows once and remembers the day.
  useEffect(() => {
    if (!wanted) return;
    const tryShow = () => {
      // Also after a routine's own "You did it!" view (it closes by itself in a few seconds).
      // And after the stars that finished it have landed.
      if (overlayUp() || document.querySelector("[data-kiosk-routine-view], [data-kiosk-burst]")) return false;
      writeShownOn(today);
      setShowing(true);
      if (!isQuietHour(new Date()) && !kioskAudioLocked()) playFanfare();
      return true;
    };
    if (tryShow()) return;
    const timer = window.setInterval(() => { if (tryShow()) window.clearInterval(timer); }, 500);
    return () => window.clearInterval(timer);
  }, [wanted, today]);

  useEffect(() => {
    if (!showing) return;
    const timer = window.setTimeout(() => setShowing(false), READY_MS);
    // A ringing timer, a PIN pad or a camera that comes up takes over at once.
    const watch = window.setInterval(() => { if (overlayUp()) setShowing(false); }, 200);
    return () => { window.clearTimeout(timer); window.clearInterval(watch); };
  }, [showing]);

  if (!showing) return null;
  return <ReadyView kids={kids} onClose={() => setShowing(false)} />;
}

function ReadyView({ kids, onClose }: { kids: ReadyKid[]; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const calm = { reduced: reducedMotion(), warm: tabletWarm() };
  const [pieces] = useState(() => {
    const random = seeded(Date.now() & 0xffff);
    return Array.from({ length: confettiCount(calm) }, (_, index) => ({
      left: random() * 100, delay: Math.round(random() * 900), fall: 2_400 + Math.round(random() * 1_400),
      drift: Math.round((random() - 0.5) * 160), spin: Math.round((random() - 0.5) * 720),
      star: index % 5 === 0, colour: CONFETTI_COLOURS[index % CONFETTI_COLOURS.length], size: 10 + Math.round(random() * 10),
    }));
  });

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const animations: Animation[] = [];
    animations.push(element.animate([{ opacity: 0 }, { opacity: 1, offset: 0.08 }, { opacity: 1, offset: 0.9 }, { opacity: 0 }], { duration: READY_MS, fill: "forwards" }));
    if (!calm.reduced) {
      element.querySelectorAll<HTMLElement>("[data-confetti]").forEach((piece, index) => {
        const info = pieces[index];
        animations.push(piece.animate([
          { transform: "translate(0, -8vh) rotate(0deg)", opacity: 1 },
          { transform: `translate(${info.drift}px, 108vh) rotate(${info.spin}deg)`, opacity: 1 },
        ], { duration: info.fall, delay: info.delay, easing: "cubic-bezier(.25,.4,.6,1)", fill: "both" }));
      });
      element.querySelectorAll<HTMLElement>("[data-ready-kid]").forEach((kid, index) => {
        animations.push(kid.animate([
          { transform: "translateY(0) scale(1)" }, { transform: "translateY(-28px) scale(1.06)", offset: 0.3 },
          { transform: "translateY(0) scale(1)", offset: 0.55 }, { transform: "translateY(-12px)", offset: 0.75 }, { transform: "translateY(0)" },
        ], { duration: 1_100, delay: 250 + index * 160, iterations: calm.warm ? 1 : 3, easing: "ease-in-out" }));
      });
      const title = element.querySelector<HTMLElement>("[data-ready-title]");
      if (title) animations.push(title.animate([{ transform: "scale(0.7)" }, { transform: "scale(1.08)", offset: 0.6 }, { transform: "scale(1)" }], { duration: 600, easing: "ease-out" }));
    }
    return () => animations.forEach(animation => animation.cancel());
  }, [pieces, calm.reduced, calm.warm]);

  return (
    <div ref={root} className="fixed inset-0 z-[44] flex cursor-pointer flex-col items-center justify-center overflow-hidden bg-background/80 opacity-0 backdrop-blur-md"
      role="status" aria-live="polite" onClick={onClose} data-testid="kiosk-ready-celebration">
      {pieces.map((piece, index) => (
        <span key={index} data-confetti className="pointer-events-none absolute top-0" style={{ left: `${piece.left}%` }} aria-hidden="true">
          {piece.star
            ? <Star className="fill-amber-400 text-amber-500" style={{ width: piece.size * 2, height: piece.size * 2 }} />
            : <span className="block rounded-sm" style={{ width: piece.size, height: piece.size * 0.6, background: piece.colour }} />}
        </span>
      ))}
      <p data-ready-title className="relative px-8 text-center text-7xl font-bold tracking-tight text-foreground [text-shadow:0_2px_12px_hsl(var(--background))]">
        Everyone's ready!
      </p>
      {kids.length > 0 && (
        <div className="relative mt-10 flex max-w-full flex-wrap items-end justify-center gap-x-10 gap-y-6 px-8">
          {kids.map(kid => (
            <div key={kid.id ?? kid.name} data-ready-kid className="flex w-36 flex-col items-center gap-3">
              <KioskAvatar memberId={kid.id} name={kid.name} initials={kid.initials} color={kid.color} className="h-28 w-28 text-4xl font-bold shadow-lg" />
              <span className="w-full text-center"><FitText className="mx-auto text-3xl font-semibold text-foreground" min={0.6}>{kid.name.split(" ")[0]}</FitText></span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

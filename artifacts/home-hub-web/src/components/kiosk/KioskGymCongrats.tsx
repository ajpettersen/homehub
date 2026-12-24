import { useEffect, useRef, useState } from "react";
import { Star } from "lucide-react";
import { tabletWarm } from "@/lib/tabletWarm";
import { celebrateStars, confettiCount, overlayUp, seeded, starsChipName } from "@/lib/kioskCelebrate";
import { kioskPinPadOpen } from "@/lib/kioskPinPads";
import { CONGRATS_MS, CONGRATS_WAIT_MS, congratsLine, onKidBest, onKidFinished, starsLine, type KidBest, type KidFinished } from "@/lib/gymKids";
import { KioskAvatar } from "./KioskAvatar";
import { KioskStarBurst } from "./KioskStarBurst";

// The gym screen's celebrations, mounted once (components/kiosk/KioskGymScreen.tsx): when a kid finishes
// today's workout (lib/gymKids.ts onKidFinished, the one moment), a short "Great job, Holden!" covers the
// screen with their letter and the stars they earned, a few stars falling, and their stars fly from the last
// set's button into the "+1 star" (KioskStarBurst, the kitchen's). About 3.5 s; a tap closes it. Two kids
// finishing together get one each, in turn. It waits while a PIN pad or anything marked data-kiosk-overlay is
// up (and gives way to one that comes up; one kept waiting too long just sends the stars to the kid's card),
// takes no tap but its own close, moves only with transforms and opacity, and keeps still with reduced
// motion. No sound here: a spoken line can listen to the same moment.
//
// A kid's new personal best (lib/gymKids.ts onKidBest, after a score beats their best) gets the same card, saying
// "New best!" with the exercise and the score: no stars (scores never pay any) and no sound.

function reducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** Something that must not be covered: a PIN pad (the gym's keypad), or anything marked as an overlay. */
function somethingUp(): boolean {
  return overlayUp() || kioskPinPadOpen();
}

/** A finished workout (its stars fly), or a new best (nothing flies: scores pay no stars). */
type Waiting = ({ kind: "finish" } & KidFinished | { kind: "best" } & KidBest) & { id: number; askedAt: number };

export function KioskGymCelebrations() {
  const [queue, setQueue] = useState<Waiting[]>([]);
  const [showing, setShowing] = useState<Waiting | null>(null);
  const nextId = useRef(1);

  useEffect(() => onKidFinished(finish => {
    const id = nextId.current++;
    setQueue(list => [...list.slice(-3), { kind: "finish" as const, ...finish, id, askedAt: Date.now() }]);
  }), []);
  useEffect(() => onKidBest(best => {
    const id = nextId.current++;
    setQueue(list => [...list.slice(-3), { kind: "best" as const, ...best, id, askedAt: Date.now() }]);
  }), []);

  // The next one in line, once nothing important is up; a congratulations kept waiting too long is dropped.
  useEffect(() => {
    if (showing || queue.length === 0) return;
    const tryShow = () => {
      const fresh = queue.filter(entry => Date.now() - entry.askedAt < CONGRATS_WAIT_MS);
      if (fresh.length !== queue.length) {
        // Kept waiting too long: no congratulations, but the stars still fly, to the kid's card.
        for (const entry of queue) if (!fresh.includes(entry) && entry.kind === "finish") celebrateStars({ kidName: entry.name, stars: entry.stars, from: entry.from });
        setQueue(fresh);
        return true;
      }
      if (somethingUp()) return false;
      setShowing(fresh[0]);
      setQueue(fresh.slice(1));
      return true;
    };
    if (tryShow()) return;
    const timer = window.setInterval(() => { if (tryShow()) window.clearInterval(timer); }, 300);
    return () => window.clearInterval(timer);
  }, [queue, showing]);

  useEffect(() => {
    if (!showing) return;
    const timer = window.setTimeout(() => setShowing(null), CONGRATS_MS);
    // A keypad (or anything marked as an overlay) that comes up takes over at once.
    const watch = window.setInterval(() => { if (somethingUp()) setShowing(null); }, 200);
    return () => { window.clearTimeout(timer); window.clearInterval(watch); };
  }, [showing]);

  return (
    <>
      <KioskStarBurst />
      {showing && <CongratsView key={showing.id} finish={showing} onClose={() => setShowing(null)} />}
    </>
  );
}

function CongratsView({ finish, onClose }: { finish: Waiting; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const [calm] = useState(() => ({ reduced: reducedMotion(), warm: tabletWarm() }));
  // Only stars fall here (no paper confetti), about half as many as "Everyone's ready!": it's one kid's moment.
  const [pieces] = useState(() => {
    const random = seeded(Date.now() & 0xffff);
    return Array.from({ length: Math.round(confettiCount(calm) / 2) }, () => ({
      left: random() * 100, delay: Math.round(random() * 700), fall: 2_000 + Math.round(random() * 1_200),
      drift: Math.round((random() - 0.5) * 140), spin: Math.round((random() - 0.5) * 540), size: 18 + Math.round(random() * 18),
    }));
  });
  const stars = finish.kind === "finish" ? starsLine(finish.stars) : null;

  // The stars fly from the last set's button into the "+1 star" below (KioskStarBurst finds it by first name).
  useEffect(() => {
    if (finish.kind === "finish") celebrateStars({ kidName: finish.name, stars: finish.stars, from: finish.from });
  }, [finish]);

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const animations: Animation[] = [];
    animations.push(element.animate([{ opacity: 0 }, { opacity: 1, offset: 0.08 }, { opacity: 1, offset: 0.88 }, { opacity: 0 }], { duration: CONGRATS_MS, fill: "forwards" }));
    if (!calm.reduced) {
      element.querySelectorAll<HTMLElement>("[data-congrats-star]").forEach((piece, index) => {
        const info = pieces[index];
        animations.push(piece.animate([
          { transform: "translate(0, -8vh) rotate(0deg)", opacity: 1 },
          { transform: `translate(${info.drift}px, 108vh) rotate(${info.spin}deg)`, opacity: 1 },
        ], { duration: info.fall, delay: info.delay, easing: "cubic-bezier(.25,.4,.6,1)", fill: "both" }));
      });
      const kid = element.querySelector<HTMLElement>("[data-congrats-kid]");
      if (kid) {
        animations.push(kid.animate([
          { transform: "translateY(0) scale(1)" }, { transform: "translateY(-26px) scale(1.06)", offset: 0.3 },
          { transform: "translateY(0) scale(1)", offset: 0.55 }, { transform: "translateY(-10px)", offset: 0.75 }, { transform: "translateY(0)" },
        ], { duration: 1_000, delay: 200, iterations: calm.warm ? 1 : 2, easing: "ease-in-out" }));
      }
      const title = element.querySelector<HTMLElement>("[data-congrats-title]");
      if (title) animations.push(title.animate([{ transform: "scale(0.7)" }, { transform: "scale(1.08)", offset: 0.6 }, { transform: "scale(1)" }], { duration: 550, easing: "ease-out" }));
    }
    return () => animations.forEach(animation => animation.cancel());
  }, [pieces, calm.reduced, calm.warm]);

  return (
    <div ref={root} className="fixed inset-0 z-[44] flex cursor-pointer flex-col items-center justify-center gap-5 overflow-hidden bg-background/80 px-8 text-center opacity-0 backdrop-blur-md"
      role="status" aria-live="polite" onClick={onClose} data-testid="gym-congrats">
      {pieces.map((piece, index) => (
        <span key={index} data-congrats-star className="pointer-events-none absolute top-0" style={{ left: `${piece.left}%` }} aria-hidden="true">
          <Star className="fill-amber-400 text-amber-500" style={{ width: piece.size, height: piece.size }} />
        </span>
      ))}
      <span data-congrats-kid className="relative">
        <KioskAvatar memberId={null} name={finish.name} initials={null} color={finish.kidColor} className="h-28 w-28 text-5xl font-bold shadow-lg" />
      </span>
      {/* First names are short; a long one wraps between words, never "…". */}
      <p data-congrats-title className="relative max-w-full break-words text-6xl font-bold leading-tight tracking-tight text-foreground [text-shadow:0_2px_12px_hsl(var(--background))]">
        {finish.kind === "best" ? "New best!" : congratsLine(finish.name)}
      </p>
      {finish.kind === "finish" && finish.workout && <p className="relative max-w-3xl break-words text-2xl font-medium text-muted-foreground">{finish.workout} · all done</p>}
      {finish.kind === "best" && (
        <p className="relative max-w-3xl break-words text-2xl font-medium text-muted-foreground" data-testid="gym-congrats-best">
          {finish.name} · {finish.exercise} · <span className="font-bold tabular-nums text-foreground">{finish.value}</span>
        </p>
      )}
      {stars && (
        <p data-kid-stars-name={starsChipName(finish.name)}
          className="relative flex items-center gap-2 rounded-full bg-amber-100 px-6 py-2 text-3xl font-bold tabular-nums text-amber-900 shadow-md dark:bg-amber-400 dark:text-amber-950">
          <Star className="h-8 w-8 fill-amber-400 text-amber-600 dark:fill-amber-950 dark:text-amber-950" aria-hidden="true" /> {stars}
        </p>
      )}
    </div>
  );
}

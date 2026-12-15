import { useEffect, useRef, useState } from "react";
import { Star } from "lucide-react";
import { tabletWarm } from "@/lib/tabletWarm";
import {
  BURST_MS, BURST_WAIT_MS, burstPaths, burstStarCount, onStarBurst, overlayUp, starsChipName,
  type BurstRequest, type Point, type StarPath,
} from "@/lib/kioskCelebrate";

// Stars flying from where a kid earned them to their stars chip (lib/kioskCelebrate.ts).
// Mounted once at the wall screen's root. Never takes a tap (pointer-events: none),
// moves only with transforms and opacity, and waits behind (or gives way to) a
// ringing timer, a PIN pad, a camera or the bus takeover.

interface Burst { id: number; from: Point; to: Point | null; target: HTMLElement | null; stars: number; paths: StarPath[] }

function reducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** The kid's stars chip, only if it's really on screen (not wrapped out of sight or covered). */
function findChip(request: BurstRequest): HTMLElement | null {
  const selector = request.kidId
    ? `[data-kid-stars="${CSS.escape(request.kidId)}"]`
    : request.kidName ? `[data-kid-stars-name="${CSS.escape(starsChipName(request.kidName))}"]` : null;
  if (!selector) return null;
  for (const element of document.querySelectorAll<HTMLElement>(selector)) {
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) continue;
    const top = document.elementFromPoint(x, y);
    if (top && (top === element || element.contains(top))) return element;
  }
  return null;
}

export function KioskStarBurst() {
  const [bursts, setBursts] = useState<Burst[]>([]);
  const nextId = useRef(1);

  useEffect(() => {
    const timers = new Set<number>();
    const start = (request: BurstRequest & { from: Point }, askedAt: number) => {
      if (overlayUp()) {
        if (Date.now() - askedAt < BURST_WAIT_MS) {
          const timer = window.setTimeout(() => { timers.delete(timer); start(request, askedAt); }, 250);
          timers.add(timer);
        }
        return;
      }
      const target = findChip(request);
      const rect = target?.getBoundingClientRect();
      const to = rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null;
      const id = nextId.current++;
      const count = burstStarCount(request.stars, { reduced: reducedMotion(), warm: tabletWarm() });
      setBursts(list => [...list.slice(-2), { id, from: request.from, to, target, stars: request.stars, paths: burstPaths(count, request.from, to, id * 7919) }]);
      const timer = window.setTimeout(() => { timers.delete(timer); setBursts(list => list.filter(burst => burst.id !== id)); }, BURST_MS + 250);
      timers.add(timer);
    };
    const off = onStarBurst(request => start(request, Date.now()));
    // Something important came up mid-flight: the stars give way at once.
    const watch = window.setInterval(() => { if (overlayUp()) setBursts(list => (list.length ? [] : list)); }, 150);
    return () => { off(); window.clearInterval(watch); timers.forEach(window.clearTimeout); };
  }, []);

  if (!bursts.length) return null;
  return (
    <div className="pointer-events-none fixed inset-0 z-[65] overflow-hidden" aria-hidden="true" data-testid="kiosk-star-burst" data-kiosk-burst>
      {bursts.map(burst => <BurstView key={burst.id} burst={burst} />)}
    </div>
  );
}

function BurstView({ burst }: { burst: Burst }) {
  const label = useRef<HTMLSpanElement>(null);
  const stars = useRef<Array<HTMLSpanElement | null>>([]);

  useEffect(() => {
    const animations: Animation[] = [];
    const reduced = reducedMotion();
    // "+N ★" rises a little and fades where it happened (the whole show with reduced motion).
    if (label.current) {
      animations.push(label.current.animate(reduced ? [
        { opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.7 }, { opacity: 0 },
      ] : [
        { opacity: 0, transform: "translate(-50%, -50%) scale(0.6)" },
        { opacity: 1, transform: "translate(-50%, -90%) scale(1.1)", offset: 0.2 },
        { opacity: 1, transform: "translate(-50%, -110%) scale(1)", offset: 0.65 },
        { opacity: 0, transform: "translate(-50%, -140%) scale(1)" },
      ], { duration: BURST_MS, easing: "ease-out", fill: "forwards" }));
    }
    burst.paths.forEach((path, index) => {
      const element = stars.current[index];
      if (!element) return;
      const centre = `translate(-50%, -50%)`;
      animations.push(element.animate([
        { opacity: 0, transform: `${centre} translate(0px, 0px) scale(0.4) rotate(0deg)` },
        { opacity: 1, transform: `${centre} translate(${path.spread.x}px, ${path.spread.y}px) scale(1) rotate(${path.turn / 2}deg)`, offset: 0.3, easing: "ease-in" },
        { opacity: 1, transform: `${centre} translate(${path.end.x}px, ${path.end.y}px) scale(${burst.to ? 0.55 : 0.8}) rotate(${path.turn}deg)`, offset: 0.92 },
        { opacity: 0, transform: `${centre} translate(${path.end.x}px, ${path.end.y}px) scale(0.3) rotate(${path.turn}deg)` },
      ], { duration: BURST_MS - path.delay, delay: path.delay, easing: "cubic-bezier(.3,.7,.4,1)", fill: "both" }));
    });
    // The chip gives a small bump as the stars land.
    if (burst.target && burst.paths.length) {
      animations.push(burst.target.animate([
        { transform: "scale(1)" }, { transform: "scale(1)", offset: 0.75 }, { transform: "scale(1.1)", offset: 0.87 }, { transform: "scale(1)" },
      ], { duration: BURST_MS + 100, easing: "ease-out" }));
    }
    return () => animations.forEach(animation => animation.cancel());
  }, [burst]);

  return (
    <>
      <span ref={label} className="absolute whitespace-nowrap rounded-full bg-amber-100 px-4 py-1.5 text-3xl font-bold tabular-nums text-amber-900 opacity-0 shadow-lg dark:bg-amber-400 dark:text-amber-950"
        style={{ left: burst.from.x, top: burst.from.y }}>
        +{burst.stars} ★
      </span>
      {burst.paths.map((path, index) => (
        <span key={index} ref={element => { stars.current[index] = element; }} className="absolute opacity-0" style={{ left: burst.from.x, top: burst.from.y }}>
          <Star className="fill-amber-400 text-amber-500 drop-shadow" style={{ width: path.size, height: path.size }} />
        </span>
      ))}
    </>
  );
}

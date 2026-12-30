import { Component, Suspense, lazy, useEffect, useRef, useState, type ComponentProps, type ComponentType, type ReactNode } from "react";
import { Star } from "lucide-react";
import { tabletWarm } from "@/lib/tabletWarm";
import { celebrateStars, confettiCount, overlayUp, seeded, starsChipName } from "@/lib/kioskCelebrate";
import { kioskPinPadOpen } from "@/lib/kioskPinPads";
import { CONGRATS_MS, CONGRATS_WAIT_MS, SET_SETTLE_MS, congratsLine, onKidBest, onKidFinished, starsLine, type GymKidWorkout, type KidBest, type KidFinished } from "@/lib/gymKids";
import { APPEAR_MAX_MS, GYM_CHARACTERS_KEY, chooseAppearance, everyKidDone, finishKey, type Appearance } from "@/lib/gymCharacters";
import { localDate } from "@/lib/gymScreen";
import { FitText } from "./KioskFitText";
import { KioskAvatar } from "./KioskAvatar";
import type KioskGymCharacter from "./KioskGymCharacter";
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
//
// Now and then a finish also brings Penny Playbook, Big Walt or Bo Biscuit, and once a day, when every kid is done,
// all three (lib/gymCharacters.ts decides, KioskGymCharacter.tsx draws). The card then keeps to its own side, so they
// never cover the name or the stars, and the next card waits until they've gone. Their drawings are fetched only when
// one is first coming; if that fails, the congratulations are as ever.

function reducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** Something that must not be covered: a PIN pad (the gym's keypad), or anything marked as an overlay. */
function somethingUp(): boolean {
  return overlayUp() || kioskPinPadOpen();
}

/** A finished workout (its stars fly), or a new best (nothing flies: scores pay no stars). */
type Waiting = ({ kind: "finish"; appearance: Appearance | null } & KidFinished | { kind: "best" } & KidBest) & { id: number; askedAt: number };

const Nobody = ({ onGone }: ComponentProps<typeof KioskGymCharacter>): ReactNode => {
  useEffect(onGone, [onGone]);
  return null;
};
const loadCharacter = (): Promise<{ default: ComponentType<ComponentProps<typeof KioskGymCharacter>> }> => import("./KioskGymCharacter");
const Character = lazy(() => loadCharacter().catch(() => ({ default: Nobody })));

class CharacterBoundary extends Component<{ children: ReactNode; onBroken: () => void }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError() { return { broken: true }; }
  componentDidCatch() { this.props.onBroken(); }
  render() { return this.state.broken ? null : this.props.children; }
}

/** What was decided, when this browser keeps nothing (private mode): this page only. */
let keptHere: string | null = null;
function decide(finish: KidFinished, day: string, everyoneDone: boolean): Appearance | null {
  let raw = keptHere;
  try { raw = window.localStorage.getItem(GYM_CHARACTERS_KEY) ?? keptHere; } catch { /* private mode */ }
  const { appearance, memory } = chooseAppearance({ day, name: finish.name, workout: finish.workout, everyoneDone }, raw, Math.random);
  // Kept before anything shows, so a reload can't bring them back.
  keptHere = memory;
  try { window.localStorage.setItem(GYM_CHARACTERS_KEY, memory); } catch { /* private mode */ }
  return appearance;
}

export function KioskGymCelebrations({ kids }: { /** Today's kids' workouts, to know when every one is done. */ kids: GymKidWorkout[] }) {
  const [queue, setQueue] = useState<Waiting[]>([]);
  const [showing, setShowing] = useState<Waiting | null>(null);
  /** Who's here with a card; they stay a little longer than it does. */
  const [visitor, setVisitor] = useState<{ id: number; appearance: Appearance } | null>(null);
  const [visitorGone] = useState(() => () => setVisitor(null));
  const nextId = useRef(1);
  const today = useRef(kids);
  today.current = kids;
  /** Finishes heard today: the cards may show them a moment later. */
  const heard = useRef({ day: "", keys: new Set<string>() });

  useEffect(() => onKidFinished(finish => {
    const id = nextId.current++;
    const day = localDate();
    if (heard.current.day !== day) heard.current = { day, keys: new Set() };
    heard.current.keys.add(finishKey(finish.name, finish.workout));
    const appearance = decide(finish, day, everyKidDone(today.current, heard.current.keys));
    if (appearance) void loadCharacter().catch(() => undefined);
    setQueue(list => [...list.slice(-3), { kind: "finish" as const, ...finish, appearance, id, askedAt: Date.now() }]);
  }), []);
  useEffect(() => onKidBest(best => {
    const id = nextId.current++;
    setQueue(list => [...list.slice(-3), { kind: "best" as const, ...best, id, askedAt: Date.now() }]);
  }), []);

  // The next one in line, once nothing important is up; a congratulations kept waiting too long is dropped.
  useEffect(() => {
    if (showing || visitor || queue.length === 0) return;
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
      if (fresh[0].kind === "finish" && fresh[0].appearance) setVisitor({ id: fresh[0].id, appearance: fresh[0].appearance });
      setQueue(fresh.slice(1));
      return true;
    };
    if (tryShow()) return;
    const timer = window.setInterval(() => { if (tryShow()) window.clearInterval(timer); }, 300);
    return () => window.clearInterval(timer);
  }, [queue, showing, visitor]);

  useEffect(() => {
    if (!showing) return;
    const timer = window.setTimeout(() => setShowing(null), CONGRATS_MS);
    // A keypad (or anything marked as an overlay) that comes up takes over at once.
    const watch = window.setInterval(() => { if (somethingUp()) setShowing(null); }, 200);
    return () => { window.clearTimeout(timer); window.clearInterval(watch); };
  }, [showing]);

  // They give way to a keypad or an overlay too, and a download that never comes can't hold up the next card.
  useEffect(() => {
    if (!visitor) return;
    const timer = window.setTimeout(visitorGone, APPEAR_MAX_MS + 2_000);
    const watch = window.setInterval(() => { if (somethingUp()) visitorGone(); }, 200);
    return () => { window.clearTimeout(timer); window.clearInterval(watch); };
  }, [visitor, visitorGone]);

  return (
    <>
      <KioskStarBurst />
      {showing && <CongratsView key={showing.id} finish={showing} onClose={() => setShowing(null)} />}
      {/* A key of its own kind: these are siblings, and the same key as the card's would leave the card behind. */}
      {visitor && (
        <CharacterBoundary key={`visitor-${visitor.id}`} onBroken={visitorGone}>
          <Suspense fallback={null}><Character appearance={visitor.appearance} onGone={visitorGone} /></Suspense>
        </CharacterBoundary>
      )}
    </>
  );
}

/** The side of the card a visitor has (KioskGymCharacter.tsx's own width): the right on a wide screen, else the bottom. */
const roomFor = (who: Appearance["who"]) => who === "all" ? "landscape:pr-[52%] landscape:pl-4 portrait:px-8 portrait:pb-[62vh]" : "landscape:pr-[43%] landscape:pl-4 portrait:px-8 portrait:pb-[58vh]";

function CongratsView({ finish, onClose }: { finish: Waiting; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  // The second half of a double tap on the last set or the trophy lands here: it doesn't close this.
  const [shownAt] = useState(() => performance.now());
  const [calm] = useState(() => ({ reduced: reducedMotion(), warm: tabletWarm() }));
  const who = finish.kind === "finish" ? finish.appearance?.who ?? null : null;
  // Only stars fall here (no paper confetti), about half as many as "Everyone's ready!": it's one kid's moment.
  const [pieces] = useState(() => {
    const random = seeded(Date.now() & 0xffff);
    // Everyone's done: twice the stars.
    return Array.from({ length: Math.round(confettiCount(calm) / (who === "all" ? 1 : 2)) }, () => ({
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
      // Beside a visitor it rises instead: its words are measured to fit, and a scaled one would measure wrong.
      if (title) animations.push(title.animate(who ? [{ transform: "translateY(24px)" }, { transform: "translateY(-6px)", offset: 0.6 }, { transform: "none" }]
        : [{ transform: "scale(0.7)" }, { transform: "scale(1.08)", offset: 0.6 }, { transform: "scale(1)" }], { duration: 550, easing: "ease-out" }));
    }
    return () => animations.forEach(animation => animation.cancel());
  }, [pieces, calm.reduced, calm.warm, who]);

  return (
    <div ref={root} className={`fixed inset-0 z-[44] flex cursor-pointer flex-col items-center justify-center gap-5 overflow-hidden bg-background/80 text-center opacity-0 backdrop-blur-md ${who ? roomFor(who) : "px-8"}`}
      role="status" aria-live="polite" onClick={event => { if (event.timeStamp - shownAt >= SET_SETTLE_MS) onClose(); }} data-testid="gym-congrats">
      {pieces.map((piece, index) => (
        <span key={index} data-congrats-star className="pointer-events-none absolute top-0" style={{ left: `${piece.left}%` }} aria-hidden="true">
          <Star className="fill-amber-400 text-amber-500" style={{ width: piece.size, height: piece.size }} />
        </span>
      ))}
      <span data-congrats-kid className="relative">
        <KioskAvatar memberId={null} name={finish.name} initials={null} color={finish.kidColor} className="h-28 w-28 text-5xl font-bold shadow-lg" />
      </span>
      {/* First names are short; a long one wraps between words, never "…". */}
      <p data-congrats-title className={`relative max-w-full break-words font-bold leading-tight tracking-tight text-foreground [text-shadow:0_2px_12px_hsl(var(--background))] ${who ? "text-5xl" : "text-6xl"}`}>
        {finish.kind === "best" ? "New best!" : who ? <FitText min={0.8} wordMin={0.5}>{congratsLine(finish.name)}</FitText> : congratsLine(finish.name)}
      </p>
      {/* Never the workout's name (owner, 2026-12-29: this screen names none). */}
      {finish.kind === "finish" && <p className="relative text-2xl font-medium text-muted-foreground">All done</p>}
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

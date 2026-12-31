import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { APPEAR_MAX_MS, APPEAR_MS, CHARACTER_OWNER, sayAppearance, type Appearance } from "@/lib/gymCharacters";
import type { GymCharacter } from "@/lib/gymCharacterLines";
import { hypeVoiceLevel, stopSpeaking } from "@/lib/kioskAudio";
import { MOUTH_MS, STAGE_H, STAGE_NAMES, STAGE_W, mouthFor, mouthPattern, pennyProp, stageColours, type MouthShape } from "@/lib/kioskGameStage";
import { tabletWarm } from "@/lib/tabletWarm";
import { PennyArm, PennyBody, RookieArm, RookieBody, WaltArm, WaltBody } from "./kioskGameStageArt";

// Penny Playbook, Big Walt or Bo Biscuit (or all three) popping up from the
// bottom of the gym screen beside a kid's "Great job!", with their words in a
// bubble (lib/gymCharacters.ts decides who and what; KioskGymCongrats.tsx shows
// this, which is its own download, and leaves this side of its card empty). The
// drawings are the pregame show's.
//
// A tap on them or their bubble only sends them off: it never reaches what's
// under them (a set's button there would finish a kid's workout and pay its
// stars), nor does a quick second one. A tap anywhere else sends them off too
// and still does what it was for, so the next kid's set never waits. It's the
// finished click, not the finger going down, that sends them off: otherwise
// the next kid's card could come up under the finger. Transforms and
// opacity only; with reduced motion or a warm tablet they just appear, without
// the jump or the arm (mouths and blinks stay, as on the stage). Everything it
// starts ends with it: one timer for the mouth and the blink, the animations
// and the line.

/** Where each one is in the stage's 900 × 600 picture, with room for the arm. */
const BOX: Readonly<Record<GymCharacter, { x: number; w: number }>> = { host: { x: 122, w: 256 }, cohost: { x: 512, w: 326 }, rookie: { x: 308, w: 322 } };
/** The tallest one's head (Penny's hair); all three keep their sizes beside each other. */
const TOP = 88;
const TALL = STAGE_H - TOP;
/** All three side by side, overlapping a little. */
const OVERLAP = 34;
const ALL: readonly GymCharacter[] = ["host", "rookie", "cohost"];
const ALL_W = ALL.reduce((sum, who) => sum + BOX[who].w, 0) - 2 * OVERLAP;
/** The elbow each arm turns around, as on the stage. */
const ELBOW: Readonly<Record<GymCharacter, string>> = {
  host: `${(326 / STAGE_W) * 100}% ${(530 / STAGE_H) * 100}%`, cohost: `${(796 / STAGE_W) * 100}% ${(540 / STAGE_H) * 100}%`, rookie: `${(576 / STAGE_W) * 100}% ${(555 / STAGE_H) * 100}%`,
};
const LEAVE_MS = 220;
/** After a tap on them they still catch taps this long, unseen: a kid's second poke isn't for the button behind. */
const POKED_MS = 500;
const BLINK_EVERY_MS = 1_900;
const BLINK_MS = 160;

const colours = stageColours("");
const BODY: Readonly<Record<GymCharacter, ReactNode>> = { host: <PennyBody />, cohost: <WaltBody c={colours} />, rookie: <RookieBody c={colours} sport="other" /> };
const ARM: Readonly<Record<Exclude<GymCharacter, "host">, ReactNode>> = { cohost: <WaltArm />, rookie: <RookieArm c={colours} /> };

/** `--u`: how big one unit of the picture is. */
const u = (units: number) => `calc(var(--u) * ${units})`;

function setMouth(face: Element, shape: MouthShape): void {
  for (const part of face.querySelectorAll<SVGElement>("[data-mouth]")) part.style.opacity = part.dataset.mouth === String(shape) ? "1" : "0";
}

export default function KioskGymCharacter({ appearance, onGone }: { appearance: Appearance; onGone: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const [calm] = useState(() => tabletWarm() || !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  const [prop] = useState(() => pennyProp(new Date()));
  const gone = useRef(onGone);
  gone.current = onGone;
  const trio = appearance.who === "all";
  const cast = trio ? ALL : [appearance.speaker];

  // In they come, and up and down again through a line for everybody.
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const animations: Animation[] = [];
    element.querySelectorAll<HTMLElement>("[data-gym-character]").forEach((each, i) => {
      animations.push(calm
        ? each.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, fill: "backwards" })
        : each.animate([{ transform: "translateY(105%)" }, { transform: "translateY(-4%)", offset: 0.7 }, { transform: "none" }], { duration: 480, delay: i * 130, easing: "ease-out", fill: "backwards" }));
      const jumper = each.firstElementChild;
      if (!calm && jumper) {
        animations.push(jumper.animate(
          [{ transform: "none" }, { transform: "translateY(-6%)", offset: 0.35, easing: "ease-in" }, { transform: "none", offset: 0.8 }, { transform: "none" }],
          { duration: 760, delay: 900 + i * 110, iterations: trio ? 4 : 2, easing: "ease-out" },
        ));
      }
      const arm = each.querySelector("[data-gym-arm]");
      if (!calm && arm) animations.push(arm.animate([{ transform: "rotate(7deg)" }, { transform: "rotate(-9deg)" }], { duration: 420, delay: 500, iterations: 8, direction: "alternate", easing: "ease-in-out" }));
    });
    const bubble = element.querySelector("[data-gym-bubble]");
    if (bubble) {
      animations.push(bubble.animate(calm ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "scale(0.8)" }, { opacity: 1, transform: "none" }],
        { duration: 220, delay: calm ? 0 : 280, easing: "ease-out", fill: "backwards" }));
    }
    return () => animations.forEach(animation => animation.cancel());
  }, [calm, trio]);

  // The line, the mouth and the blinks, and off again once it's said.
  useEffect(() => {
    const element = root.current;
    const speaker = element?.querySelector(`[data-gym-character="${appearance.speaker}"]`);
    if (!element || !speaker) { gone.current(); return; }
    const cameAt = performance.now();
    const lids = [...element.querySelectorAll<SVGElement>("[data-lids]")];
    let talking = false;
    let saying = false;
    let peak = 0;
    let tick = 0;
    let shown: MouthShape = 0;
    let leaving: Animation | null = null;
    const line = sayAppearance(appearance, () => { talking = true; });
    if (line) {
      saying = true;
      void line.then(() => { talking = false; saying = false; });
    }
    const step = tabletWarm() ? MOUTH_MS * 2 : MOUTH_MS;
    const timer = window.setInterval(() => {
      const here = performance.now() - cameAt;
      let shape: MouthShape = 0;
      if (talking) {
        const level = hypeVoiceLevel();
        if (level === null) shape = mouthPattern(tick);
        else ({ shape, peak } = mouthFor(level, peak));
      }
      if (shape !== shown) setMouth(speaker, shape);
      shown = shape;
      tick++;
      lids.forEach((lid, i) => { lid.style.opacity = (here + i * 640) % BLINK_EVERY_MS < BLINK_MS ? "1" : "0"; });
      if (!leaving && (here >= APPEAR_MAX_MS || (here >= APPEAR_MS && !saying))) {
        leaving = element.animate(calm ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(30%)" }], { duration: LEAVE_MS, easing: "ease-in", fill: "forwards" });
        leaving.onfinish = () => gone.current();
      }
    }, step);
    let poked = false;
    const off = (event: MouseEvent) => {
      // Anywhere else: gone at once, and the tap goes on to what was tapped.
      if (!(event.target instanceof Node) || !element.contains(event.target)) { gone.current(); return; }
      event.stopPropagation();
      if (poked) return;
      poked = true;
      if (leaving) { leaving.onfinish = null; leaving.cancel(); }
      stopSpeaking(CHARACTER_OWNER);
      leaving = element.animate([{ opacity: 1 }, { opacity: 0 }], { duration: LEAVE_MS, endDelay: POKED_MS, easing: "ease-in", fill: "forwards" });
      leaving.onfinish = () => gone.current();
    };
    window.addEventListener("click", off, true);
    return () => {
      window.removeEventListener("click", off, true);
      window.clearInterval(timer);
      if (leaving) { leaving.onfinish = null; leaving.cancel(); }
      stopSpeaking(CHARACTER_OWNER);
    };
  }, [appearance, calm]);

  // Low enough to leave the kids' set buttons in sight once the card has gone.
  // On a wide screen the right-hand side the card leaves free, else the bottom (KioskGymCongrats.tsx, `roomFor`).
  const size: CSSProperties = trio
    ? { "--u": `min(calc(40vh / ${TALL}), calc((50vw - 12px) / ${ALL_W}))` } as CSSProperties
    : { "--u": `min(calc(40vh / ${TALL}), calc(38vw / ${BOX.cohost.w}))` } as CSSProperties;
  const tall = trio ? "portrait:![--u:min(calc(34vh/512),calc((100vw-12px)/836))]" : "portrait:![--u:calc(32vh/512)]";
  return (
    <div ref={root} data-testid="gym-character" data-who={appearance.who} style={size}
      className={`pointer-events-none fixed bottom-0 right-0 z-[44] flex flex-col items-center overflow-hidden px-1.5 pt-2 portrait:w-full ${trio ? "landscape:w-1/2" : "landscape:w-[41%]"} ${tall}`}>
      <div data-gym-bubble role="status" className="pointer-events-auto relative mx-2 mb-4 max-w-md rounded-3xl bg-white px-5 py-3 text-center text-[#22103f] shadow-lg">
        <p className="text-sm font-bold text-[#6d28a8]">{STAGE_NAMES[appearance.speaker]}</p>
        <p className="break-words text-2xl font-semibold leading-snug [@media(max-height:560px)]:text-xl" data-testid="gym-character-words">{appearance.text}</p>
        <span className="absolute -bottom-2 left-1/2 h-5 w-5 -translate-x-1/2 rotate-45 bg-white" style={trio ? { left: `${TAIL[appearance.speaker]}%` } : undefined} aria-hidden="true" />
      </div>
      <div className="flex justify-center" aria-hidden="true">
        {cast.map((who, i) => (
          <div key={who} data-gym-character={who} className="pointer-events-auto relative shrink-0" style={{ width: u(BOX[who].w), height: u(TALL), marginLeft: i ? u(-OVERLAP) : undefined }}>
            <div className="pointer-events-none absolute inset-0">
              <div className="absolute" style={{ left: u(-BOX[who].x), top: u(-TOP), width: u(STAGE_W), height: u(STAGE_H) }}>
                {BODY[who]}
                <div data-gym-arm className="absolute inset-0" style={{ transformOrigin: ELBOW[who] }}>{who === "host" ? <PennyArm prop={prop} /> : ARM[who]}</div>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Where the bubble points with all three there, % across it. */
const TAIL: Readonly<Record<GymCharacter, number>> = { host: 18, rookie: 48, cohost: 78 };

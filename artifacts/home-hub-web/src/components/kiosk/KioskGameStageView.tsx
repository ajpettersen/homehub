import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Square } from "lucide-react";
import { hypeVoiceLevel } from "@/lib/kioskAudio";
import {
  MOUTH_MS, STAGE_H, STAGE_NAMES, STAGE_W, mouthFor, mouthPattern, networkName, pennyProp, stageCamera, stageColours,
  type GameStage, type MouthShape,
} from "@/lib/kioskGameStage";
import type { ShowRole } from "@/lib/kioskGameChant";
import { onTabletWarmChange, tabletWarm } from "@/lib/tabletWarm";
import { FitBlock } from "./KioskFitText";
import "./kioskGameStage.css";
import { PennyArm, PennyBody, RookieArm, RookieBody, StageDesk, StageSet, WaltArm, WaltBody } from "./kioskGameStageArt";

// The pregame show's cartoon stage, on the whole screen while a hype plays
// (lib/kioskGameStage.ts says what's happening; kioskGameStageArt.tsx is the
// drawings; KioskGameStage.tsx loads this). Above the tabs and the pop-ups,
// under the bus countdown, a ringing timer, the PIN pad and a camera, which
// all end the show. It is a `data-kiosk-overlay`, so celebrations and cheers
// hold back, and a dialog, so the resting clock and the picture frame stay
// away; calm pop-ups wait behind it, and an urgent one ends the show (KioskPopups).
//
// Light on the tablet: each character is a flat picture that is only moved
// (transforms and opacity, no filters), and a mouth changes at most twelve
// times a second. A saved show's replay (components/shows/ShowReplayView.tsx)
// draws this same stage, with its own sound to follow (`level`) and its own
// buttons under the words (`controls`) instead of Stop. Calm (prefers-reduced-motion, or a warm tablet): no camera,
// jumps, sway or waving; mouths and blinks stay.

/** Everyone's little jumps during the lineup come this often. */
const LINEUP_JUMP_MS = 1_500;
const JUMP_MS = 620;
/** One of them blinks about this often. */
const BLINK_MS = 1_300;

/** With this much wall above the picture (a screen on its end) the camera stays put: faces are big already, and a close-up would push the desk's name off the side. */
const TALL_LIFT = 150;
// A replay whose stage is narrower than the picture keeps it still too (`cropped`), so nobody is cut in half. The wall screen never does.

function useCalm(): { calm: boolean; warm: boolean } {
  const [warm, setWarm] = useState(tabletWarm);
  const [reduced, setReduced] = useState(() => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => onTabletWarmChange(setWarm), []);
  useEffect(() => {
    const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!query) return;
    const onChange = () => setReduced(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return { calm: warm || reduced, warm };
}

/** Which way an arm turns when it's raised, and around where (the elbow). */
const elbow = (x: number, y: number) => `${(x / STAGE_W) * 100}% ${(y / STAGE_H) * 100}%`;
const ARM: Readonly<Record<ShowRole, { at: string; up: string; down: string }>> = {
  host: { at: elbow(326, 530), up: "rotate(-9deg)", down: "rotate(8deg)" },
  cohost: { at: elbow(796, 540), up: "rotate(-9deg)", down: "rotate(7deg)" },
  rookie: { at: elbow(576, 555), up: "rotate(-10deg)", down: "rotate(12deg)" },
};

function Character({ who, talking, raised, calm, body, arm, rookieIn }: {
  who: ShowRole; talking: boolean; raised: boolean; calm: boolean; body: ReactNode; arm: ReactNode; rookieIn?: boolean;
}) {
  const inner = (
    <div data-stage-jumper className="absolute inset-0">
      <div data-stage-body className="absolute inset-0">
        {body}
        <div data-stage-arm className="absolute inset-0" style={{ transformOrigin: ARM[who].at, transform: calm || !talking ? "none" : raised ? ARM[who].up : ARM[who].down }}>{arm}</div>
      </div>
    </div>
  );
  return (
    <div data-stage-who={who} data-talking={talking ? "" : undefined} className="absolute inset-0">
      {rookieIn === undefined ? inner : <div data-stage-rookie data-in={rookieIn ? "" : undefined} className="absolute inset-0">{inner}</div>}
    </div>
  );
}

function setMouth(face: Element, shape: MouthShape): void {
  for (const part of face.querySelectorAll<SVGElement>("[data-mouth]")) part.style.opacity = part.dataset.mouth === String(shape) ? "1" : "0";
}

/** The picture's box in the scene: as tall as the scene, or as wide on a tall screen, always standing on the bottom edge. */
function useBox(scene: React.RefObject<HTMLDivElement | null>): { width: number; height: number; lift: number; cropped: boolean } {
  const [box, setBox] = useState({ width: 0, height: 0, lift: 0, cropped: false });
  useLayoutEffect(() => {
    const element = scene.current;
    if (!element) return;
    const measure = () => {
      const scale = Math.min(element.clientHeight / STAGE_H, element.clientWidth / 800);
      if (!(scale > 0)) return;
      const next = { width: Math.round(STAGE_W * scale), height: Math.round(STAGE_H * scale), lift: Math.max(0, Math.round(element.clientHeight / scale - STAGE_H)), cropped: STAGE_W * scale > element.clientWidth + 1 };
      setBox(old => old.width === next.width && old.height === next.height && old.lift === next.lift && old.cropped === next.cropped ? old : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [scene]);
  return box;
}

export default function KioskGameStageView({ stage, familyName, onStop, leaveMs, level = hypeVoiceLevel, controls }: {
  stage: GameStage; familyName: string | null | undefined; onStop: () => void; leaveMs: number;
  /** How loud the voice is now (null: can't tell). Keep it the same function from one drawing to the next. */
  level?: () => number | null;
  controls?: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const scene = useRef<HTMLDivElement>(null);
  const box = useBox(scene);
  const { calm, warm } = useCalm();
  const { line, talking, rookieIn, jumps, up } = stage;
  const c = stageColours(stage.teamShort);
  const network = networkName(familyName, stage.news);
  const [raised, setRaised] = useState(false);
  const prop = useMemo(() => pennyProp(new Date()), [up]); // eslint-disable-line react-hooks/exhaustive-deps
  const who = line?.who ?? null;
  const isTalking = (role: ShowRole) => talking && (who === role || who === "all");

  // The mouth follows the voice itself; when there's none to measure (the tablet's own voice), a steady pattern.
  useEffect(() => {
    if (!talking || !who || !root.current) return;
    const faces = [...root.current.querySelectorAll(who === "all" ? "[data-stage-who]" : `[data-stage-who="${who}"]`)];
    let peak = 0;
    let tick = 0;
    let shown: MouthShape | null = null;
    const timer = window.setInterval(() => {
      const loud = level();
      let shape: MouthShape;
      if (loud === null) shape = mouthPattern(tick);
      else ({ shape, peak } = mouthFor(loud, peak));
      if (shape !== shown) for (const face of faces) setMouth(face, shape);
      shown = shape;
      tick++;
      if (tick % (warm ? 6 : 11) === 0) setRaised(old => !old);
    }, warm ? MOUTH_MS * 2 : MOUTH_MS);
    return () => {
      window.clearInterval(timer);
      for (const face of faces) setMouth(face, 0);
    };
  }, [talking, who, warm, level]);

  // Blinks, one of them at a time.
  useEffect(() => {
    if (!up) return;
    const all = () => [...(root.current?.querySelectorAll<SVGElement>("[data-lids]") ?? [])];
    let open = 0;
    const timer = window.setInterval(() => {
      const lids = all();
      const lid = lids[Math.floor(Math.random() * lids.length)];
      if (!lid) return;
      lid.style.opacity = "1";
      open = window.setTimeout(() => { for (const each of all()) each.style.opacity = "0"; }, 140);
    }, warm ? BLINK_MS * 3 : BLINK_MS);
    return () => { window.clearInterval(timer); window.clearTimeout(open); };
  }, [up, warm]);

  // Everybody up: on the "Skol!" clap and the finish, and again and again through the family's lineup.
  const jumping = talking && !!line?.lineup;
  const calmNow = useRef(calm);
  calmNow.current = calm;
  useEffect(() => { if (jumps > 0 && !calmNow.current) jumpAll(root.current); }, [jumps]);
  useEffect(() => {
    if (!jumping || calm) return;
    jumpAll(root.current);
    const timer = window.setInterval(() => jumpAll(root.current), LINEUP_JUMP_MS);
    return () => window.clearInterval(timer);
  }, [jumping, calm]);

  const text = line?.text ?? "";
  return (
    <div
      ref={root}
      {...(up ? { "data-kiosk-overlay": "", "data-kiosk-stage": "", role: "dialog", "aria-modal": true } : {})}
      aria-label={`${network}: ${stage.news ? "the family news" : "the pregame show"}`}
      data-stage-calm={calm ? "" : undefined}
      data-testid="kiosk-game-stage"
      className={`fixed inset-0 z-[43] flex flex-col overflow-hidden ${controls ? "[@media(max-height:500px)]:flex-row" : ""}`}
      style={{ background: c.wall, opacity: up ? 1 : 0, transition: up ? undefined : `opacity ${leaveMs}ms ease-in` }}
    >
      <div ref={scene} className="relative min-h-0 min-w-0 flex-1 overflow-hidden" aria-hidden>
        {box.width > 0 && (
          <div data-stage-cam className="absolute bottom-0" style={{ width: box.width, height: box.height, left: `calc(50% - ${box.width / 2}px)`, transform: stageCamera(line, calm || box.lift > TALL_LIFT || (!!controls && box.cropped)) }}>
            <StageSet c={c} sport={stage.sport} lift={box.lift} news={stage.news} />
            <Character who="rookie" talking={isTalking("rookie")} raised={raised} calm={calm} rookieIn={rookieIn}
              body={<RookieBody c={c} sport={stage.sport} />} arm={<RookieArm c={c} />} />
            <Character who="host" talking={isTalking("host")} raised={raised} calm={calm} body={<PennyBody />} arm={<PennyArm prop={prop} />} />
            <Character who="cohost" talking={isTalking("cohost")} raised={raised} calm={calm} body={<WaltBody c={c} />} arm={<WaltArm />} />
            <StageDesk c={c} sport={stage.sport} news={stage.news} family={network.replace(/ (?:Sports|News) Network$/, "")} />
          </div>
        )}
      </div>
      {/* The words being said, whole (they get smaller to fit), and Stop, always in this corner. */}
      {/* A replay's buttons go under the words; on a phone held sideways both go beside the stage. */}
      <div className={controls
        ? "flex h-[clamp(15rem,34%,22rem)] shrink-0 flex-col gap-3 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 text-white sm:px-8 [@media(max-height:500px)]:h-auto [@media(max-height:500px)]:w-[48%] [@media(max-height:500px)]:pl-4 [@media(max-height:500px)]:pr-[max(1rem,env(safe-area-inset-right))]"
        : "flex h-[clamp(11rem,25%,21rem)] shrink-0 items-stretch gap-6 px-8 py-5 text-white"}
        style={{ background: c.deep }}>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
          <p className="kiosk-clock w-fit max-w-full shrink-0 break-words rounded-lg px-4 py-1.5 text-xl leading-tight" style={{ background: c.accent, color: c.ink }} data-testid="kiosk-game-stage-name">
            {who ? STAGE_NAMES[who] : stage.news ? "The family news" : `${stage.teamShort} pregame show`}
          </p>
          <FitBlock className="min-h-0 flex-1 font-semibold" max={who === "all" ? 64 : controls ? 30 : 36} min={controls ? 14 : 16} lineHeight={1.25} contentKey={text}>
            <span data-testid="kiosk-game-stage-words">{text}</span>
          </FitBlock>
        </div>
        {controls ?? (
          <button type="button" onClick={onStop} aria-label="Stop the show"
            className="flex min-h-16 min-w-36 shrink-0 items-center justify-center gap-3 self-end rounded-full bg-white px-8 text-2xl font-semibold text-black active:opacity-80">
            <Square className="h-6 w-6 fill-current" aria-hidden /> Stop
          </button>
        )}
      </div>
    </div>
  );
}

function jumpAll(root: HTMLElement | null): void {
  root?.querySelectorAll<HTMLElement>("[data-stage-jumper]").forEach((each, i) => each.animate(
    [
      { transform: "translateY(0)" }, { transform: "translateY(-9%)", offset: 0.38, easing: "ease-in" }, { transform: "translateY(0)", offset: 0.8 },
      { transform: "translateY(-1.5%)", offset: 0.9 }, { transform: "translateY(0)" },
    ],
    { duration: JUMP_MS, delay: i * 60, easing: "ease-out" },
  ));
}

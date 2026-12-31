import { memo, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ChantSport } from "@/lib/kioskGameChant";
import { STAGE_FLOORS, STAGE_H, STAGE_W, type PennyProp, type StageColours } from "@/lib/kioskGameStage";
import { useFontsReady } from "./useTextFit";

// The pregame show's drawings (lib/kioskGameStage.ts): a face, a jacket or a
// colour is changed here and nowhere else. Every picture is drawn in the same
// 900 × 600 box and laid over the others, back to front: the set, the rookie,
// Penny, Walt, the desk. How they move is KioskGameStageView.tsx's: it finds
// the parts by `data-mouth` (0 closed, 1 a little, 2 wide), `data-lids` (a
// blink) and the Arm drawings. All original: no real person's likeness and no
// team's logo; a team's colours come in as `c`.

/** One layer of the picture. It may draw outside its box (the walls and the floor do, for any screen's shape). */
function Layer({ children }: { children: ReactNode }) {
  return <svg viewBox={`0 0 ${STAGE_W} ${STAGE_H}`} className="absolute inset-0 h-full w-full overflow-visible" aria-hidden>{children}</svg>;
}

const INK = "#22103f";
const PENNY_SKIN = "#eba67c";

function Eyes({ x, y, gap, r = 17, skin }: { x: number; y: number; gap: number; r?: number; skin: string }) {
  const lid = Math.max(r, 18);
  return (
    <>
      {[-gap, gap].map(d => (
        <g key={d}>
          <ellipse cx={x + d} cy={y} rx={r} ry={r * 1.25} fill="#fff" />
          <circle cx={x + d * 0.86} cy={y + 3} r={r * 0.5} fill={INK} />
          <circle cx={x + d * 0.86 + 3} cy={y - 1} r={r * 0.17} fill="#fff" />
        </g>
      ))}
      <g data-lids style={{ opacity: 0 }}>
        {[-gap, gap].map(d => (
          <g key={d}>
            <ellipse cx={x + d} cy={y} rx={lid + 1} ry={lid * 1.3} fill={skin} />
            <path d={`M${x + d - lid} ${y + 5}q${lid} 10 ${2 * lid} 0`} stroke={INK} strokeWidth="4" fill="none" />
          </g>
        ))}
      </g>
    </>
  );
}

function Mouth({ x, y, w }: { x: number; y: number; w: number }) {
  return (
    <>
      <path data-mouth="0" d={`M${x - w} ${y}q${w} ${w * 0.8} ${2 * w} 0`} stroke="#5b1220" strokeWidth="7" strokeLinecap="round" fill="none" />
      <g data-mouth="1" style={{ opacity: 0 }}>
        <ellipse cx={x} cy={y + 6} rx={w * 0.7} ry={w * 0.38} fill="#5b1220" />
        <rect x={x - w * 0.45} y={y - 6} width={w * 0.9} height="8" rx="3" fill="#fff" />
      </g>
      <g data-mouth="2" style={{ opacity: 0 }}>
        <path d={`M${x - w} ${y - 6}h${2 * w}q-3 ${w * 1.7} ${-w} ${w * 1.7}t${-w} ${-w * 1.7}`} fill="#5b1220" />
        <rect x={x - w * 0.75} y={y - 6} width={w * 1.5} height="10" rx="3" fill="#fff" />
        <ellipse cx={x} cy={y + w * 1.12} rx={w * 0.5} ry={w * 0.28} fill="#ff7d8c" />
      </g>
    </>
  );
}

// ── Penny Playbook, the host: teal jacket, red hair, a headset ──────────────

export const PennyBody = memo(function PennyBody() {
  return (
    <Layer>
      <path d="M130 640v-80q-6-170 92-176h36q98 6 92 176v80z" fill="#17a398" />
      <path d="M262 384q92 8 88 176v110h-46v-80q8-110-42-176z" fill="#0e7c74" />
      <path d="M205 384l35 62 35-62z" fill="#fff" />
      <path d="M240 398l12 14-6 52h-12l-6-52z" fill="#ffc62f" />
      <path d="M132 250q-22-150 108-156 132 4 110 156 26 70-6 112-40 14-60-20h-90q-20 34-62 18-28-42 0-110z" fill="#e2562b" />
      <rect x="216" y="340" width="48" height="58" rx="20" fill="#c98058" />
      <ellipse cx="240" cy="260" rx="84" ry="96" fill="#eba67c" />
      <path d="M302 200q30 60-6 122-26 32-60 34 88 0 88-96 0-36-22-60z" fill="#d68c62" />
      <path d="M150 246q4-94 96-104 82 4 84 96-52-6-78-44-28 46-102 52z" fill="#f26a3a" />
      <Eyes x={240} y={262} gap={33} skin="#eba67c" />
      <path d="M190 232q16-13 34-5M256 227q18-8 34 5" stroke="#a83a18" strokeWidth="7" strokeLinecap="round" fill="none" />
      <path d="M236 284q-8 14 6 16" stroke="#b9714b" strokeWidth="5" fill="none" strokeLinecap="round" />
      <circle cx="184" cy="296" r="12" fill="#f28a7a" opacity=".7" />
      <circle cx="296" cy="296" r="12" fill="#f28a7a" opacity=".7" />
      <Mouth x={240} y={316} w={24} />
      <path d="M150 250a92 100 0 0 1 180 0" stroke={INK} strokeWidth="12" fill="none" />
      <rect x="138" y="238" width="26" height="54" rx="12" fill={INK} />
      <path d="M150 288q10 50 48 48" stroke={INK} strokeWidth="6" fill="none" />
      <circle cx="200" cy="336" r="9" fill={INK} />
    </Layer>
  );
});
/** What Penny's holding, around the hand at (350, 430). Behind her fingers, so it's in her grip. */
const PENNY_PROPS: Readonly<Record<Exclude<PennyProp, "wave">, ReactNode>> = {
  microphone: (
    <g transform="rotate(14 350 430)">
      <path d="M341 392h18l-4 74h-10z" fill={INK} />
      <rect x="337" y="384" width="26" height="12" rx="4" fill="#ffc62f" />
      <circle cx="350" cy="364" r="25" fill="#8d93a6" />
      <path d="M327 356h46M325 367h50M330 378h40M340 341v46M350 339v48M360 341v46" stroke="#5d6377" strokeWidth="3" />
    </g>
  ),
  mug: (
    <>
      <path d="M368 402q30 0 26 26-4 22-30 18" stroke="#ffc62f" strokeWidth="10" fill="none" />
      <path d="M318 388h56l-4 62q-1 8-10 8h-28q-9 0-10-8z" fill="#ffc62f" />
      <ellipse cx="346" cy="388" rx="28" ry="8" fill="#5a2a0c" />
      <path d="M336 372q-8-10 0-20t0-18M354 372q-8-10 0-20t0-18" stroke="#fff" strokeWidth="5" strokeLinecap="round" fill="none" opacity=".75" />
    </>
  ),
  clipboard: (
    <g transform="rotate(8 350 420)">
      <rect x="312" y="342" width="76" height="98" rx="7" fill="#9a6238" />
      <rect x="319" y="354" width="62" height="80" fill="#fff" />
      <rect x="333" y="335" width="34" height="16" rx="5" fill="#8d93a6" />
      <path d="M328 368l8 8M336 368l-8 8M362 408l8 8M370 408l-8 8" stroke="#c8213f" strokeWidth="4" strokeLinecap="round" />
      <circle cx="334" cy="404" r="6" stroke="#0e7c74" strokeWidth="4" fill="none" />
      <path d="M342 372q26 0 22 26M343 400q8-10 14-10" stroke={INK} strokeWidth="3.5" strokeLinecap="round" fill="none" />
    </g>
  ),
  notes: (
    <g transform="rotate(-6 350 420)">
      <path d="M318 354l66 8-8 78-66-8z" fill="#cfd6e4" />
      <path d="M314 346h66v88h-66z" fill="#fff" />
      <path d="M322 360h50" stroke="#22262e" strokeWidth="7" />
      <path d="M322 374h50M322 385h44M322 396h50" stroke="#8a93a6" strokeWidth="3.5" />
    </g>
  ),
};

/**
 * Her raised hand: an open wave, or a fist around a prop. Never one finger on
 * its own (the owner, 2026-12-31: it looked like a rude gesture, and it did):
 * test/kiosk-game-stage.test.mjs keeps it to five fingers or a grip.
 */
export const PennyArm = memo(function PennyArm({ prop }: { prop: PennyProp }) {
  return (
    <Layer>
      <path d="M322 540q30-40 28-90" stroke="#17a398" strokeWidth="38" strokeLinecap="round" fill="none" />
      {prop === "wave" ? (
        <g data-penny-hand="open">
          <path data-finger d="M336 422L320 384" stroke={PENNY_SKIN} strokeWidth="13" strokeLinecap="round" />
          <path data-finger d="M346 416L341 371" stroke={PENNY_SKIN} strokeWidth="13" strokeLinecap="round" />
          <path data-finger d="M357 416L363 373" stroke={PENNY_SKIN} strokeWidth="13" strokeLinecap="round" />
          <path data-finger d="M366 422L383 388" stroke={PENNY_SKIN} strokeWidth="13" strokeLinecap="round" />
          <path data-finger d="M334 436L308 420" stroke={PENNY_SKIN} strokeWidth="14" strokeLinecap="round" />
          <rect x="327" y="406" width="47" height="46" rx="19" fill={PENNY_SKIN} />
          <path d="M340 432q12 10 24 0" stroke="#c98058" strokeWidth="4" strokeLinecap="round" fill="none" />
        </g>
      ) : (
        <g data-penny-hand="grip">
          {PENNY_PROPS[prop]}
          <rect x="326" y="412" width="48" height="42" rx="18" fill={PENNY_SKIN} />
          <path d="M338 420v18M350 419v20M362 420v18" stroke="#c98058" strokeWidth="4" strokeLinecap="round" />
        </g>
      )}
    </Layer>
  );
});

// ── Big Walt, the co-host: white hair and mustache, red jacket, a big ring ──

export const WaltBody = memo(function WaltBody({ c }: { c: StageColours }) {
  return (
    <Layer>
      <path d="M518 640v-70q-4-184 112-192h70q116 8 112 192v70z" fill="#c23b4a" />
      <path d="M706 378q110 10 106 192v70h-54v-70q8-126-52-192z" fill="#982a38" />
      <path d="M618 380l46 74 46-74z" fill="#fff" />
      <path d="M664 404l14 14-8 60h-12l-8-60z" fill={c.wall} />
      <rect x="622" y="330" width="86" height="66" rx="28" fill="#5f3a26" />
      <path d="M566 210q-4-92 98-94 104 2 98 94l-4 74q-8 82-94 84-86-2-94-84z" fill="#7d4e34" />
      <path d="M732 160q34 30 28 100-2 104-96 108 56-22 62-104 6-60 6-104z" fill="#67402a" />
      <path d="M566 214q-8-104 98-108 108 2 98 108-24-46-98-46t-98 46z" fill="#e9e4ee" />
      <circle cx="564" cy="258" r="18" fill="#7d4e34" />
      <circle cx="764" cy="258" r="18" fill="#67402a" />
      <Eyes x={664} y={240} gap={36} skin="#7d4e34" />
      <path d="M606 208q20-14 42-2M680 206q24-12 42 2" stroke="#e9e4ee" strokeWidth="13" strokeLinecap="round" fill="none" />
      <path d="M650 262q14 24 32 2" stroke="#4d2e1d" strokeWidth="7" strokeLinecap="round" fill="none" />
      <Mouth x={664} y={316} w={30} />
      <path d="M664 288q-24-14-60 14 30 16 60 0 30 16 60 0-36-28-60-14z" fill="#e9e4ee" />
    </Layer>
  );
});
export const WaltArm = memo(function WaltArm() {
  return (
    <Layer>
      <path d="M792 550q26-44 14-100" stroke="#982a38" strokeWidth="46" strokeLinecap="round" fill="none" />
      <circle cx="804" cy="432" r="30" fill="#7d4e34" />
      <circle cx="804" cy="428" r="13" fill="#ffc62f" />
      <circle cx="804" cy="428" r="6" fill="#fff3c4" />
    </Layer>
  );
});

// ── Bo Biscuit, the rookie, number zero: a big jersey, freckles, a cookie ───

export const RookieBody = memo(function RookieBody({ c, sport }: { c: StageColours; sport: ChantSport }) {
  const helmet = sport === "football";
  return (
    <Layer>
      <path d="M318 640v-50q-14-140 52-168 32-16 80-16t80 16q66 28 52 168v50z" fill={c.jersey} />
      <path d="M520 418q74 20 62 172v50h-40v-50q10-110-22-172z" fill={c.jerseyDeep} />
      <path d="M322 474l54-24M578 474l-54-24" stroke={c.accent} strokeWidth="13" />
      <ellipse cx="450" cy="466" rx="19" ry="25" stroke={c.accent} strokeWidth="14" fill="none" />
      {helmet ? (
        <>
          <path d="M336 300q0-128 114-128t114 128q0 84-34 108H370q-34-24-34-108z" fill={c.jersey} />
          <path d="M500 184q64 30 64 116 0 84-34 108h-32q40-90 2-224z" fill={c.jerseyDeep} />
          <path d="M438 172h24v70h-24z" fill={c.accent} />
        </>
      ) : (
        // No helmet in other sports: a mop of hair, ears and a sweatband.
        <>
          <rect x="426" y="380" width="48" height="46" rx="18" fill="#e9b283" />
          <circle cx="370" cy="312" r="15" fill="#f2bd8e" />
          <circle cx="530" cy="312" r="15" fill="#f2bd8e" />
          <path d="M364 300q-22-60 18-88 10-30 44-26 26-22 54 0 36-8 44 26 34 30 14 88z" fill="#d9a53a" />
        </>
      )}
      <path d="M372 306q0-66 78-66t78 66q0 92-78 98-78-6-78-98z" fill="#ffd2a6" />
      {helmet
        ? <path d="M400 252q20 22 44 4 20 20 46-4-40-22-90 0z" fill="#d9a53a" />
        : <path d="M368 262q82-44 164 0l-2-26q-80-42-160 0z" fill={c.accent} />}
      <Eyes x={450} y={306} gap={30} r={20} skin="#ffd2a6" />
      <path d="M400 270q14-14 30-8M474 266q18-6 30 8" stroke="#a87820" strokeWidth="7" strokeLinecap="round" fill="none" />
      <circle cx="450" cy="334" r="10" fill="#f2a679" />
      <g fill="#d98f5e">
        <circle cx="402" cy="342" r="3" /><circle cx="412" cy="350" r="3" /><circle cx="488" cy="350" r="3" /><circle cx="498" cy="342" r="3" />
      </g>
      <Mouth x={450} y={364} w={22} />
      {helmet && (
        <>
          <path d="M346 352q26 62 104 62t104-62" stroke="#dcd5ea" strokeWidth="10" fill="none" />
          <path d="M352 384q30 48 98 48t98-48" stroke="#dcd5ea" strokeWidth="10" fill="none" />
        </>
      )}
    </Layer>
  );
});
export const RookieArm = memo(function RookieArm({ c }: { c: StageColours }) {
  return (
    <Layer>
      <path d="M572 560q34-30 30-86" stroke={c.jerseyDeep} strokeWidth="36" strokeLinecap="round" fill="none" />
      <circle cx="602" cy="458" r="23" fill="#ffd2a6" />
      <path d="M584 442q20-34 42 0l-8 22h-26z" fill="#e3a24c" />
      <circle cx="600" cy="436" r="3" fill="#8a5517" /><circle cx="612" cy="442" r="3" fill="#8a5517" />
    </Layer>
  );
});

// ── The set ─────────────────────────────────────────────────────────────────

/** Lettering in the wall screen's own font, on one line, made smaller until it's no wider than `max`. Never cut off. */
function SignText({ x, y, size, max, fill, children, onSize }: {
  x: number; y: number; size: number; max: number; fill: string; children: string; onSize?: (size: number) => void;
}) {
  const ref = useRef<SVGTextElement>(null);
  const fonts = useFontsReady();
  const [fit, setFit] = useState(size);
  useLayoutEffect(() => {
    const text = ref.current;
    if (!text) return;
    text.style.fontSize = `${size}px`;
    const wide = text.getComputedTextLength();
    const next = wide > max ? Math.floor((size * max * 10) / wide) / 10 : size;
    text.style.fontSize = `${next}px`;
    setFit(next);
    onSize?.(next);
  }, [children, size, max, fonts]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <text ref={ref} x={x} y={y} textAnchor="middle" dominantBaseline="central" fill={fill}
      style={{ fontFamily: "var(--kiosk-clock-font, var(--font-sans))", fontSize: `${fit}px` }}>{children}</text>
  );
}

/** How far the wall and the floor go past the box on each side, and above it (a tall screen shows more wall). */
const PAST = 560;
const ABOVE = 1_200;
const WIDE = STAGE_W + 2 * PAST;

/** What's behind the family news's desk in the crowd's place: a town at breakfast, some of its windows lit. */
function Town({ c }: { c: StageColours }) {
  const house = 105;
  return (
    <>
      <rect x={-PAST} y="176" width={WIDE} height="140" fill="#f6b26b" />
      <rect x={-PAST} y="176" width={WIDE} height="46" fill="#f9cf8f" />
      <circle cx="450" cy="262" r="62" fill="#fff1c4" />
      {Array.from({ length: Math.ceil(WIDE / house) }, (_, i) => {
        const x = i * house - PAST;
        const y = 250 - ((i * 5) % 4) * 14;
        return (
          <g key={i}>
            <path d={`M${x} ${y}l${house / 2} -34l${house / 2} 34v110h${-house}z`} fill={i % 2 ? c.wall : c.beam} />
            {[24, 60].map((dx, w) => <rect key={dx} x={x + dx} y={y + 14} width="20" height="22" rx="3" fill={(i + w) % 3 ? "#ffe9a8" : c.deep} />)}
          </g>
        );
      })}
    </>
  );
}

/** `lift`: how much wall a tall screen shows above the box, in the box's own units; the sign and the lights go up into it. */
export const StageSet = memo(function StageSet({ c, sport, lift, news = false }: { c: StageColours; sport: ChantSport; lift: number; news?: boolean }) {
  const floor = STAGE_FLOORS[sport];
  const crowd = [c.beam, c.jersey, c.jerseyDeep, c.accent, c.beam];
  const bigger = 1 + Math.min(0.55, lift / 700);
  const up = lift * 0.42;
  return (
    <Layer>
      <rect x={-PAST} y={-ABOVE} width={WIDE} height={ABOVE + 330} fill={c.wall} />
      <path d={`M60 ${-lift}L-160 330H330z`} fill={c.beam} />
      <path d={`M840 ${-lift}L570 330h490z`} fill={c.beam} />
      {[-1, 1].map(side => (
        <g key={side} transform={`translate(${450 + side * 325 * Math.min(bigger, 1.12)} ${44 - up + (lift > 150 ? 130 * bigger : 0)}) scale(${bigger})`}>
          <rect x="-48" y="-26" width="96" height="52" rx="6" fill={c.deep} />
          {[0, 1, 2, 3, 4, 5].map(i => <circle key={i} cx={-30 + (i % 3) * 30} cy={i > 2 ? 12 : -12} r="9" fill="#fff6d0" />)}
        </g>
      ))}
      <g transform={`translate(450 ${64 - up}) scale(${bigger})`}>
        <rect x="-210" y="-45" width="420" height="90" rx="10" fill={c.deep} stroke={c.accent} strokeWidth="6" />
        <SignText x={0} y={2} size={42} max={370} fill={c.accent}>{news ? "FAMILY NEWS" : "PREGAME SHOW"}</SignText>
      </g>
      {news ? <Town c={c} /> : <rect x={-PAST} y="176" width={WIDE} height="140" fill={c.deep} />}
      {!news && [0, 1, 2].map(row => Array.from({ length: Math.ceil(WIDE / 37) }, (_, i) => (
        <circle key={`${row}-${i}`} cx={i * 37 + (row % 2) * 18 - PAST} cy={206 + row * 34} r={15 + row * 2} fill={crowd[(i * 7 + row * 3) % 5]} />
      )))}
      <rect x={-PAST} y="306" width={WIDE} height="400" fill={floor.base} />
      {Array.from({ length: 11 }, (_, i) => -690 + i * 210).map(x => <path key={x} d={`M${x} 306h100l-50 400h-160z`} fill={floor.stripe} />)}
    </Layer>
  );
});

function Ball({ sport }: { sport: ChantSport }) {
  if (sport === "football") {
    return (
      <>
        <path d="M828 470q34-34 66 6-30 42-66-6z" fill="#8a4a22" />
        <path d="M848 470h26M854 464v12M861 464v12M868 464v12" stroke="#fff" strokeWidth="3" />
      </>
    );
  }
  if (sport === "hockey") {
    return <><path d="M826 478v16a34 13 0 0 0 68 0v-16z" fill="#15171c" /><ellipse cx="860" cy="478" rx="34" ry="13" fill="#343842" /></>;
  }
  if (sport === "basketball") {
    return (
      <>
        <circle cx="860" cy="474" r="31" fill="#e0762c" />
        <path d="M829 474h62M860 443v62M839 452q18 22 0 45M881 452q-18 22 0 45" stroke="#5a2a0c" strokeWidth="3.5" fill="none" />
      </>
    );
  }
  if (sport === "baseball") {
    return <><circle cx="860" cy="482" r="23" fill="#fff" /><path d="M847 463q14 19 0 38M873 463q-14 19 0 38" stroke="#c8213f" strokeWidth="3" strokeDasharray="4 3" fill="none" /></>;
  }
  return <><circle cx="860" cy="476" r="29" fill="#fff" /><path d="M860 463l13 9-5 15h-16l-5-15zM860 447v16M873 472l15-5M868 487l9 13M852 487l-9 13M847 472l-15-5" stroke="#22262e" strokeWidth="3" fill="#22262e" /></>;
}

/** The morning paper, on the news desk where a ball would be. */
function Paper() {
  return (
    <>
      <path d="M822 452h70v54h-70z" fill="#fff" />
      <path d="M892 460h10v40q0 6-10 6z" fill="#dfe4ee" />
      <path d="M830 462h54" stroke="#22262e" strokeWidth="7" />
      <path d="M830 474h24M830 482h24M830 490h24M830 498h54" stroke="#8a93a6" strokeWidth="3" />
      <rect x="860" y="472" width="24" height="20" fill="#8cd2f4" />
    </>
  );
}

/** Below this size the family's name and "SPORTS NETWORK" take a line each, so a long name stays readable. */
const ONE_LINE_MIN = 23;
const DESK_TEXT_W = 520;

export const StageDesk = memo(function StageDesk({ c, sport, family, news = false }: { c: StageColours; sport: ChantSport; family: string; news?: boolean }) {
  const name = family.toUpperCase();
  const network = news ? "NEWS NETWORK" : "SPORTS NETWORK";
  const [oneLine, setOneLine] = useState({ name, size: 40 });
  const stacked = oneLine.name === name && oneLine.size < ONE_LINE_MIN;
  return (
    <Layer>
      <rect x={-PAST} y="500" width={WIDE} height="200" fill={c.accent} />
      <rect x={-PAST} y="500" width={WIDE} height="18" fill="#fff" opacity=".42" />
      <rect x={-PAST} y="588" width={WIDE} height="112" fill="#000" opacity=".16" />
      <g data-stage-network>
        {stacked ? (
          <>
            <SignText x={450} y={537} size={31} max={DESK_TEXT_W} fill={c.ink}>{name}</SignText>
            <SignText x={450} y={569} size={24} max={DESK_TEXT_W} fill={c.ink}>{network}</SignText>
          </>
        ) : (
          <SignText x={450} y={554} size={40} max={DESK_TEXT_W} fill={c.ink} onSize={size => setOneLine({ name, size })}>{`${name} ${network}`}</SignText>
        )}
      </g>
      <path d="M60 452h42l-5 56H65z" fill="#fff" />
      <path d="M96 462q26 0 18 22-6 12-20 10" fill="none" stroke="#fff" strokeWidth="7" />
      {news ? <Paper /> : <Ball sport={sport} />}
    </Layer>
  );
});

// One thermostat as a dark display panel (the thermostats view): a big thin
// temperature, the mode and what it's doing, the setpoints, humidity small.
// With a control (an exit PIN is set, the server sent a key and a range) each
// setpoint gets − / +, which only move a target here; "Set 70°" then asks for
// the PIN (KioskThermostatPin.tsx) and the server checks everything again.
// Inspired by a thermostat's own screen; no maker's logo, name or artwork.

import { FitText } from "./KioskFitText";
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Droplets, Flame, Minus, Plus, RotateCcw, Snowflake, WifiOff } from "lucide-react";
import { createPortal } from "react-dom";
import { KIOSK_TAP } from "./kioskSizes";
import { kioskDegrees, type KioskThermostat } from "./KioskThermostats";
import {
  hasChange, modeWord, runningWord, setpointLabel, setpointsFor, shownSetpoint, stepSetpoint,
  type PendingTarget, type SetpointKind,
} from "./kioskThermostatControl";
import { ThermostatPinSheet, type ThermostatAsk } from "./KioskThermostatPin";

/**
 * tall: the temperature centred above its controls. row: temperature left, controls stacked right.
 * line: one line, controls side by side (a short, wide window). compact: one line, no controls.
 */
export type PanelLayout = "tall" | "row" | "line" | "compact";

/** The dark display, the same in light and dark (a thermostat's screen is dark), a touch deeper at night. */
export const THERMOSTAT_PANEL = "rounded-[1.75rem] bg-neutral-900/90 text-white shadow-[0_10px_36px_-14px_rgb(0_0_0/0.6)] backdrop-blur-xl dark:bg-black/70";
/** The panel's edge: a faint line, or a red one on an alert (one or the other: with both, the faint colour won and the alert ring was invisible). */
export function panelRing(alert: boolean): string {
  return alert ? "ring-4 ring-red-500/80" : "ring-1 ring-white/10";
}
const HEAT_TEXT = "text-orange-300";
const COOL_TEXT = "text-sky-300";
const QUIET = "text-white/65";
/** A target picked and not sent is forgotten after this long untouched (a kid poking + and walking away). */
const PENDING_IDLE_MS = 45_000;
const NOTE_MS = 6_000;

// Fixed pieces, so a panel's height is known before it's drawn (thermostatGrid uses these).
const PAD = 20;
const LINE = 28;
const STEP_ROW = 56;
const ACTION_ROW = 52;
const SECTION_GAP = 8;
const TEMP_MIN = { tall: 76, row: 56, compact: 40 };
// The line layout's pieces, side by side: the reading, each − / + (fixed, so the label never jumps), the action.
const LINE_HEIGHT = 72;
const LINE_READING = 300;
const LINE_STEPPER = 256;
const LINE_ACTION = 232;
const LINE_GAP = 32;

function controlKinds(t: KioskThermostat): SetpointKind[] {
  if (!t.control || !t.key || !t.online) return [];
  return setpointsFor(t.mode).filter(kind => t.control![kind]);
}

/** The smallest height a panel's content needs in this layout. */
export function panelMinHeight(t: KioskThermostat, layout: PanelLayout): number {
  const kinds = controlKinds(t);
  if (layout === "compact") return 64;
  if (layout === "line") return LINE_HEIGHT;
  // Each − / + row and the action row are 8 px apart (Controls' gap), so the gap counts once per − / +.
  if (layout === "row") return kinds.length ? 24 + kinds.length * STEP_ROW + ACTION_ROW - SECTION_GAP : 104;
  const controls = kinds.length ? kinds.length * STEP_ROW + ACTION_ROW + SECTION_GAP * kinds.length : LINE;
  return PAD * 2 + LINE + TEMP_MIN.tall + LINE + controls + SECTION_GAP * 3;
}

export function panelMinWidth(t: KioskThermostat, layout: PanelLayout): number {
  if (layout === "compact") return 280;
  if (layout === "line") {
    const kinds = controlKinds(t).length;
    // Padding and gaps, the reading, then the − / + and the action (or, with no controls, the setpoints in words).
    return 80 + LINE_READING + (kinds ? kinds * (LINE_STEPPER + LINE_GAP) + LINE_ACTION : 240);
  }
  if (layout === "row") return controlKinds(t).length ? 560 : 340;
  return 300;
}

function RunningIcon({ running, className = "h-5 w-5" }: { running: KioskThermostat["running"]; className?: string }) {
  if (running === "heating") return <Flame className={`${className} shrink-0 text-orange-400`} aria-hidden />;
  if (running === "cooling") return <Snowflake className={`${className} shrink-0 text-sky-400`} aria-hidden />;
  return null;
}

/** "Heat · Heating" with the mode as a small chip; "Not reporting" when offline. */
function StatusLine({ t, className = "" }: { t: KioskThermostat; className?: string }) {
  if (!t.online) {
    return <span className={`flex min-w-0 items-center gap-1.5 ${QUIET} ${className}`}><WifiOff className="h-4 w-4 shrink-0" /><span>Not reporting</span></span>;
  }
  const running = runningWord(t.running);
  return (
    <span className={`flex min-w-0 items-center gap-2 ${className}`}>
      <span className="shrink-0 rounded-full bg-white/12 px-2.5 py-0.5 text-sm font-medium text-white/85">{modeWord(t.mode)}</span>
      {running && (
        <span className={`flex min-w-0 items-center gap-1 text-base font-medium ${t.running === "heating" ? "text-orange-300" : "text-sky-300"}`}>
          <RunningIcon running={t.running} className="h-4 w-4" /><FitText min={0.75}>{running}</FitText>
        </span>
      )}
    </span>
  );
}

function Humidity({ value }: { value: number | null }) {
  if (value === null) return null;
  return <span className={`flex shrink-0 items-center gap-1 text-base tabular-nums ${QUIET}`}><Droplets className="h-4 w-4" aria-hidden /><span>{value}%</span><span className="sr-only"> humidity</span></span>;
}

/** The setpoints in words, for a panel with no controls: "Heat to 68 · Cool to 76". */
function SetpointText({ t }: { t: KioskThermostat }) {
  const kinds = setpointsFor(t.mode);
  if (!t.online || kinds.length === 0) return null;
  return (
    <span className="flex min-w-0 items-center gap-3 text-lg">
      {kinds.map(kind => (
        <span key={kind} className={`whitespace-nowrap ${kind === "heat" ? HEAT_TEXT : COOL_TEXT}`}>{setpointLabel(kind, kind === "heat" ? t.heatSetpoint : t.coolSetpoint, t.unit)}</span>
      ))}
    </span>
  );
}

function Stepper({ t, kind, pending, onStep }: { t: KioskThermostat; kind: SetpointKind; pending: PendingTarget | null; onStep: (next: PendingTarget) => void }) {
  const control = t.control!;
  const down = stepSetpoint(t, control, kind, pending, -1);
  const up = stepSetpoint(t, control, kind, pending, 1);
  const value = shownSetpoint(t, kind, pending);
  const changed = pending?.kind === kind && hasChange(t, pending);
  const button = "flex shrink-0 items-center justify-center rounded-full bg-white/12 text-white active:bg-white/25 disabled:opacity-30";
  const label = setpointLabel(kind, value, t.unit);
  return (
    <div className="flex min-w-0 items-center gap-3" style={{ height: STEP_ROW - SECTION_GAP }}>
      <button type="button" className={button} style={{ height: KIOSK_TAP, width: KIOSK_TAP }} disabled={!down}
        onClick={() => down && onStep(down)} aria-label={`${kind === "heat" ? "Heat" : "Cool"} down`}>
        <Minus className="h-6 w-6" />
      </button>
      <span className={`min-w-0 flex-1 break-words text-center text-xl tabular-nums ${kind === "heat" ? HEAT_TEXT : COOL_TEXT} ${changed ? "font-semibold" : "font-normal"}`}
        aria-live="polite">
        {label}
      </span>
      <button type="button" className={button} style={{ height: KIOSK_TAP, width: KIOSK_TAP }} disabled={!up}
        onClick={() => up && onStep(up)} aria-label={`${kind === "heat" ? "Heat" : "Cool"} up`}>
        <Plus className="h-6 w-6" />
      </button>
    </div>
  );
}

type Note = { tone: "ok" | "problem"; text: string } | null;

/** The − / + rows and the one action under them: Set / Cancel, Back to schedule, or a short note. */
function Controls({ t, kinds, across = false }: { t: KioskThermostat; kinds: SetpointKind[]; across?: boolean }) {
  const [pending, setPending] = useState<PendingTarget | null>(null);
  const [ask, setAsk] = useState<ThermostatAsk | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [touched, setTouched] = useState(0);
  const anchor = useRef<HTMLDivElement | null>(null);

  // A new reading (the change landed, or someone changed it at the thermostat) starts fresh.
  const readingKey = `${t.mode}:${t.heatSetpoint}:${t.coolSetpoint}`;
  const lastReading = useRef(readingKey);
  useEffect(() => {
    if (lastReading.current !== readingKey) { lastReading.current = readingKey; setPending(null); }
  }, [readingKey]);
  useEffect(() => {
    if (!pending || ask) return;
    const timer = window.setTimeout(() => setPending(null), PENDING_IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [pending, touched, ask]);
  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => setNote(null), note.tone === "ok" ? NOTE_MS : NOTE_MS * 2);
    return () => window.clearTimeout(timer);
  }, [note]);

  const change = hasChange(t, pending) ? pending : null;
  const where = t.name && t.name !== t.place ? t.name : t.place;
  const step = (next: PendingTarget) => { setNote(null); setPending(next); setTouched(n => n + 1); };
  const host = ask ? (anchor.current?.closest("[data-kiosk-root]") ?? document.body) : null;
  const pill = "flex items-center justify-center gap-2 rounded-full px-5 text-base font-semibold";
  return (
    <div ref={anchor} className={`flex min-w-0 ${across ? "flex-row items-center" : "flex-col"}`} style={{ gap: across ? LINE_GAP : SECTION_GAP }}>
      {kinds.map(kind => (
        <div key={kind} className={across ? "shrink-0" : "min-w-0"} style={across ? { width: LINE_STEPPER } : undefined}>
          <Stepper t={t} kind={kind} pending={pending} onStep={step} />
        </div>
      ))}
      <div className={`flex min-w-0 items-center gap-2 ${across ? "shrink-0 justify-end" : "justify-center"}`}
        style={across ? { width: LINE_ACTION, height: KIOSK_TAP } : { height: ACTION_ROW - SECTION_GAP }}>
        {change ? (
          <>
            <button type="button" onClick={() => setAsk({ key: t.key!, where, kind: change.kind, value: change.value, unit: t.unit, both: kinds.length > 1 })}
              className={`${pill} min-w-0 flex-1 bg-white text-neutral-900 active:bg-white/80`} style={{ height: KIOSK_TAP }}>
              {/* "Set 75°": the − / + being changed is the bold one, and the PIN pad names it ("Set Upstairs cooling to 75°"). */}
              <span className="whitespace-nowrap">Set {kioskDegrees(change.value, t.unit)}</span>
            </button>
            <button type="button" onClick={() => setPending(null)} className={`${pill} shrink-0 bg-white/12 text-white active:bg-white/25`} style={{ height: KIOSK_TAP }}>
              Cancel
            </button>
          </>
        ) : note ? (
          <p role="status" className={`min-w-0 break-words text-center text-base leading-snug ${note.tone === "ok" ? "text-emerald-300" : "text-amber-300"}`}>{note.text}</p>
        ) : t.control?.held ? (
          <button type="button" onClick={() => setAsk({ key: t.key!, where, resume: true, unit: t.unit })}
            className={`${pill} min-w-0 bg-white/12 text-white active:bg-white/25`} style={{ height: KIOSK_TAP }}>
            <RotateCcw className="h-5 w-5 shrink-0" /><FitText min={0.75}>Back to schedule</FitText>
          </button>
        ) : null}
      </div>
      {host && ask && createPortal(
        <ThermostatPinSheet
          ask={ask}
          onClose={() => setAsk(null)}
          onDone={text => { setAsk(null); setPending(null); setNote({ tone: "ok", text }); }}
          // The target goes too: otherwise "Set 70°" stays in the action row and hides why it didn't work.
          onProblem={text => { setAsk(null); setPending(null); setNote({ tone: "problem", text }); }}
        />,
        host,
      )}
    </div>
  );
}

/** `place`: where the grid puts it (a lone last panel is centred under the others). */
export function ThermostatPanel({ t, layout, place }: { t: KioskThermostat; layout: PanelLayout; place?: React.CSSProperties }) {
  const alert = t.alert !== null;
  const kinds = layout === "compact" ? [] : controlKinds(t);
  const temp = t.online ? kioskDegrees(t.temperature, t.unit) : "–";
  const where = t.name === t.place || !t.name ? t.place : `${t.place} · ${t.name}`;
  const tempTone = alert ? "text-red-400" : "text-white";
  const shell = `${THERMOSTAT_PANEL} ${panelRing(alert)} flex min-h-0 min-w-0 overflow-hidden`;
  const label = `${where}, ${temp}${t.online ? `, ${modeWord(t.mode)}${runningWord(t.running) ? `, ${runningWord(t.running)}` : ""}` : ", not reporting"}`;

  if (layout === "compact") {
    return (
      <div className={`${shell} items-center gap-3 px-4`} style={place} aria-label={label} data-testid="kiosk-thermostat">
        <span className={`w-[2.4em] shrink-0 text-center text-4xl font-extralight leading-none tabular-nums ${tempTone}`}>{temp}</span>
        <span className="flex min-w-0 flex-1 flex-col">
          <FitText className="text-lg" min={0.7}>{where}</FitText>
          <StatusLine t={t} className="text-sm" />
        </span>
        <Humidity value={t.humidity} />
      </div>
    );
  }

  if (layout === "line") {
    return (
      <div className={`${shell} items-center gap-5 px-5`} style={place} aria-label={label} data-testid="kiosk-thermostat">
        <span className={`w-[2.4em] shrink-0 text-center text-4xl font-extralight leading-none tabular-nums ${tempTone}`}>{temp}</span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-2 text-lg">
            {alert && <AlertTriangle className="h-5 w-5 shrink-0 text-red-400" aria-hidden />}
            <FitText min={0.7}>{where}</FitText>
          </span>
          <span className="flex min-w-0 items-center gap-3"><StatusLine t={t} className="text-sm" /><Humidity value={t.humidity} /></span>
        </span>
        {kinds.length > 0
          ? <div className="shrink-0"><Controls t={t} kinds={kinds} across /></div>
          : <div className="flex max-w-[50%] shrink-0 justify-end"><SetpointText t={t} /></div>}
      </div>
    );
  }

  if (layout === "row") {
    return (
      <div className={`${shell} items-center gap-4 px-5 py-3`} style={place} aria-label={label} data-testid="kiosk-thermostat">
        <span className={`min-w-[1.9em] shrink-0 text-center font-extralight leading-none tabular-nums ${tempTone}`} style={{ fontSize: "clamp(2.75rem, 6vh, 4rem)" }}>{temp}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 items-center gap-2 text-lg">
            {alert && <AlertTriangle className="h-5 w-5 shrink-0 text-red-400" aria-hidden />}
            <FitText min={0.7}>{where}</FitText>
          </span>
          <StatusLine t={t} />
          <span className="flex min-w-0 items-center gap-3">{kinds.length === 0 && <SetpointText t={t} />}<Humidity value={t.humidity} /></span>
        </span>
        {kinds.length > 0 && <div className="w-[14rem] shrink-0"><Controls t={t} kinds={kinds} /></div>}
      </div>
    );
  }

  // Tall: the temperature centred and as big as the panel allows.
  return (
    <div className={`${shell} flex-col`} style={{ ...place, padding: PAD, gap: SECTION_GAP }} aria-label={label} data-testid="kiosk-thermostat">
      <div className="flex min-w-0 shrink-0 items-center gap-2" style={{ height: LINE }}>
        {alert && <AlertTriangle className="h-5 w-5 shrink-0 text-red-400" aria-hidden />}
        <FitText className="min-w-0 flex-1 text-lg text-white/85" min={0.7}>{where}</FitText>
        <Humidity value={t.humidity} />
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center" style={{ minHeight: TEMP_MIN.tall, containerType: "size" }}>
        <span className={`font-extralight leading-none tabular-nums tracking-tight ${tempTone}`} style={{ fontSize: "min(92cqh, 34cqw, 11rem)" }}>{temp}</span>
      </div>
      <div className="flex min-w-0 shrink-0 items-center justify-center" style={{ height: LINE }}><StatusLine t={t} /></div>
      {kinds.length > 0
        ? <div className="shrink-0"><Controls t={t} kinds={kinds} /></div>
        : <div className="flex min-w-0 shrink-0 items-center justify-center" style={{ height: LINE }}><SetpointText t={t} /></div>}
    </div>
  );
}

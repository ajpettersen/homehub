import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { CloudRain, House, Shirt, X } from "lucide-react";
import { KIOSK_TAP, KIOSK_TEXT } from "./kioskSizes";

// The wall screen's rain radar and "what to wear".
//
// The server decides both (api-server lib/weatherWear.ts): the weather in
// /api/kiosk/summary carries `wear` (one plain line for 7 am–4 pm) and
// `radar` (true when rain or snow is likely within a few hours, or a
// thunderstorm is in the forecast). These pieces are for the weather card:
//
//   <KioskWearLine wear={weather.wear} />      one line, truncates, fixed height
//   <KioskRadarButton show={weather.radar} />  nothing when radar is false
//
// The radar itself covers the whole screen from its own small React root on
// <body>, like the camera view, with an X, and goes back by itself after
// 75 seconds. It is RainViewer's last hour of radar over an OpenStreetMap
// map, both passed through HomeHub's server (/api/kiosk/radar): this page
// never contacts either company, and never learns a latitude or longitude,
// only a grid of squares and where home is on it. Read-only.

export interface KioskWear { line: string; day: "today" | "tomorrow" }

/** Fixed height, for Home's fixed rows. */
export const KIOSK_WEAR_HEIGHT = 40;

/**
 * "What to wear", one line. Nothing when the server had nothing to say.
 * On glass it's sky blue (like the recess advice); `onPhoto` drops the colour
 * so it takes the white text and shadow of ON_PHOTO, since dark blue straight
 * on the daytime photo is hard to read.
 */
export function KioskWearLine({ wear, onPhoto = false, className = "" }: { wear: KioskWear | null | undefined; onPhoto?: boolean; className?: string }) {
  if (!wear) return null;
  return (
    <p className={`flex min-w-0 shrink-0 items-center gap-2 ${KIOSK_TEXT.value} font-medium ${onPhoto ? "" : "text-sky-800 dark:text-sky-300"} ${className}`} style={{ height: KIOSK_WEAR_HEIGHT }} aria-label={`What to wear: ${wear.line}`}>
      <Shirt className="h-6 w-6 shrink-0" aria-hidden />
      <span className="min-w-0 truncate">{wear.line}</span>
    </p>
  );
}

/** The weather card's "Radar" button: only when the server says rain or storms are near. */
export function KioskRadarButton({ show, className = "" }: { show: boolean | undefined; className?: string }) {
  if (!show) return null;
  return (
    <button
      type="button"
      onClick={openKioskRadar}
      data-testid="kiosk-radar-open"
      className={`inline-flex shrink-0 items-center gap-2 rounded-full bg-sky-600 px-4 text-white shadow-sm active:bg-sky-700 ${KIOSK_TEXT.button} ${className}`}
      style={{ minHeight: KIOSK_TAP }}
    >
      <CloudRain className="h-5 w-5" aria-hidden /> Radar
    </button>
  );
}

// ── the overlay ──────────────────────────────────────────────────────────────

/** The overlay's bars: readable on the light day map and still edged on the dark night map. */
const PILL = "bg-black/60 text-white ring-1 ring-white/20 backdrop-blur-md";

const AUTO_CLOSE_MS = 75_000;
const FRAME_MS = 700;
const HOLD_LAST_MS = 2_000;
/** Radar squares one opening may ask for, under the server's 80 a minute to RainViewer (with room for the frame list). */
const RAIN_SQUARES_PER_LOAD = 72;

let openCount = 0;
const listeners = new Set<() => void>();
let rootStarted = false;

/** Opens the radar over the whole screen (or starts it again if it's open). */
export function openKioskRadar(): void {
  if (typeof document === "undefined") return;
  if (!rootStarted) {
    rootStarted = true;
    const holder = document.createElement("div");
    holder.dataset.kioskRadarRoot = "";
    document.body.appendChild(holder);
    createRoot(holder).render(<RadarOverlay />);
  }
  openCount++;
  for (const listener of listeners) listener();
}

interface RadarData {
  available: boolean;
  area: string;
  frames: number[];
  cols: number;
  rows: number;
  tile: number;
  mapTile: number;
  homeX: number;
  homeY: number;
}

function useWindowSize(active: boolean): { width: number; height: number } {
  const [size, setSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    if (!active) return;
    const read = () => setSize({ width: window.innerWidth, height: window.innerHeight });
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, [active]);
  return size;
}

function frameLabel(time: number, latest: boolean): string {
  const clock = new Date(time * 1000).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return latest ? `${clock} (latest)` : clock;
}

/** A square that couldn't load (RainViewer busy) tries once more a little later. */
function Square({ src, className, style }: { src: string; className?: string; style: CSSProperties }) {
  const [attempt, setAttempt] = useState(0);
  const [gone, setGone] = useState(false);
  if (gone) return null;
  return (
    <img
      src={attempt ? `${src}?again=${attempt}` : src}
      alt=""
      draggable={false}
      className={className}
      style={style}
      onError={() => {
        if (attempt >= 1) { setGone(true); return; }
        // After the server's per-minute window has passed (a square that just failed waits a minute there too).
        window.setTimeout(() => setAttempt(1), 65_000);
      }}
    />
  );
}

function RadarOverlay() {
  const request = useSyncExternalStore(
    listener => { listeners.add(listener); return () => listeners.delete(listener); },
    () => openCount,
  );
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<RadarData | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [frame, setFrame] = useState(0);
  const close = useCallback(() => { setOpen(false); setData(null); }, []);

  useEffect(() => {
    if (request === 0) return;
    setOpen(true);
    setProblem(null);
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/kiosk/radar", { cache: "no-store" });
        const body = response.ok ? await response.json() as RadarData : null;
        if (cancelled) return;
        if (!body) setProblem("The radar isn't answering right now. Try again in a minute.");
        else if (!body.available) setProblem("Set the weather place in HomeHub Settings → Calendar & weather to see the radar.");
        else { setData(body); setFrame(body.frames.length); /* clamped to the latest shown frame */ }
      } catch {
        if (!cancelled) setProblem("The radar isn't answering right now. Try again in a minute.");
      }
    })();
    return () => { cancelled = true; };
  }, [request]);

  // Back to the wall screen by itself, like the camera view.
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(close, AUTO_CLOSE_MS);
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => { window.clearTimeout(timer); window.removeEventListener("keydown", onKey); };
  }, [open, request, close]);

  const { width, height } = useWindowSize(open);
  const view = useMemo(() => {
    if (!data) return null;
    // The grid reaches far enough from home to cover a 1472-wide screen; bigger screens zoom in a little.
    const reach = Math.min(data.homeX, data.cols * data.tile - data.homeX, data.homeY, data.rows * data.tile - data.homeY);
    // 2px spare on every side, so no hairline of background shows at an exact fit.
    const scale = Math.max(1, (width / 2 + 2) / reach, (height / 2 + 2) / reach);
    const left = width / 2 - data.homeX * scale;
    const top = height / 2 - data.homeY * scale;
    const visible = (start: number, size: number, max: number) => start + size > 0 && start < max;
    const squares = (tile: number, cols: number, rows: number) => {
      const out: Array<{ col: number; row: number; x: number; y: number; size: number }> = [];
      const size = tile * scale;
      for (let col = 0; col < cols; col++) for (let row = 0; row < rows; row++) {
        const x = left + col * size;
        const y = top + row * size;
        if (visible(x, size, width) && visible(y, size, height)) out.push({ col, row, x, y, size });
      }
      return out;
    };
    return { rain: squares(data.tile, data.cols, data.rows), map: squares(data.mapTile, data.cols * 2, data.rows * 2) };
  }, [data, width, height]);
  // RainViewer answers 100 requests a minute; the server keeps to 80. A big
  // screen that shows many squares plays fewer frames, so its first load fits.
  const frames = useMemo(() => {
    if (!data || !view) return [];
    const most = Math.max(2, Math.floor(RAIN_SQUARES_PER_LOAD / Math.max(1, view.rain.length)));
    return data.frames.slice(-most);
  }, [data, view]);

  // Play the last hour over and over, resting on the latest frame.
  const count = frames.length;
  const shown = Math.min(frame, Math.max(0, count - 1));
  useEffect(() => {
    if (!open || count < 2) return;
    const last = shown === count - 1;
    const timer = window.setTimeout(() => setFrame(last ? 0 : shown + 1), last ? HOLD_LAST_MS : FRAME_MS);
    return () => window.clearTimeout(timer);
  }, [open, shown, count]);

  // Light by day, dark at night, read from the wall screen (this root sits outside it).
  const [dark, setDark] = useState(false);
  useEffect(() => {
    if (!open) return;
    setDark(document.querySelector("#root .dark") !== null || document.documentElement.classList.contains("dark"));
  }, [open, request]);


  if (!open) return null;
  const base = data ? `/api/kiosk/radar/${encodeURIComponent(data.area)}` : "";
  // Newest first in the page, so the latest frame loads before the older ones.
  const framesNewestFirst = frames.map((time, index) => ({ time, index })).reverse();
  return (
    <div className={`fixed inset-0 z-[400] overflow-clip bg-slate-200 ${dark ? "dark bg-slate-900" : ""}`} role="dialog" aria-modal="true" aria-label="Rain radar" data-testid="kiosk-radar">
      {view && (
        <>
          {/* The map, dimmed at night so the screen stays dark. */}
          <div className="absolute inset-0" style={dark ? { filter: "invert(1) hue-rotate(180deg) brightness(0.85) contrast(0.9)" } : undefined}>
            {view.map.map(square => (
              <Square key={`m${square.col}-${square.row}`} src={`${base}/map/${square.col}/${square.row}.png`} className="absolute max-w-none select-none" style={{ left: square.x, top: square.y, width: square.size, height: square.size }} />
            ))}
          </div>
          {framesNewestFirst.map(({ time, index }) => (
            <div key={time} className="absolute inset-0 transition-opacity duration-200" style={{ opacity: index === shown ? 0.85 : 0 }} aria-hidden={index !== shown}>
              {view.rain.map(square => (
                <Square key={`r${square.col}-${square.row}`} src={`${base}/rain/${time}/${square.col}/${square.row}.png`} className="absolute max-w-none select-none" style={{ left: square.x, top: square.y, width: square.size, height: square.size }} />
              ))}
            </div>
          ))}
          {/* Home, in the middle. */}
          <div className="pointer-events-none absolute left-1/2 top-1/2 flex h-12 w-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-rose-600 text-white shadow-lg ring-4 ring-white" aria-label="Home">
            <House className="h-6 w-6" aria-hidden />
          </div>
        </>
      )}
      {!data && (
        <div className="flex h-full items-center justify-center p-8">
          <p className="max-w-xl rounded-3xl bg-background/85 px-8 py-6 text-center text-2xl text-foreground shadow-lg backdrop-blur">
            {problem ?? "Loading the radar…"}
          </p>
        </div>
      )}
      {/* Top: what it is, the frame's time, and the X. One row; the label truncates first. */}
      <div className="pointer-events-none absolute inset-x-4 top-4 flex items-center gap-3">
        <p className={`flex min-h-12 min-w-0 items-center gap-2 rounded-full px-5 text-xl font-semibold ${PILL}`}>
          <CloudRain className="h-6 w-6 shrink-0" aria-hidden />
          <span className="truncate">Rain radar{data && count > 0 ? ` · ${frameLabel(frames[shown], shown === count - 1)}` : ""}</span>
        </p>
        <button
          type="button"
          onClick={close}
          aria-label="Close radar"
          data-testid="kiosk-radar-close"
          className="pointer-events-auto ml-auto flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-black/60 text-white ring-1 ring-white/40 backdrop-blur-md active:bg-white/30"
        >
          <X className="h-8 w-8" />
        </button>
      </div>
      {/* Bottom: how to read it, and the credits RainViewer and OpenStreetMap ask for. Plain text on purpose, not links: the wall screen must never navigate away. */}
      {data && (
        // When both don't fit on one row (narrow portrait), the credits move to their own row under the legend.
        <div className="pointer-events-none absolute inset-x-4 bottom-4 flex flex-wrap items-end justify-between gap-3">
          <div className={`flex h-12 shrink-0 items-center gap-3 rounded-full px-5 text-base font-medium ${PILL}`}>
            <span>Light</span>
            <span className="h-3 w-28 rounded-full" style={{ background: "linear-gradient(90deg, #88ddee, #0099cc, #0077aa, #005588, #ffee00, #ff4400)" }} aria-hidden />
            <span>Heavy</span>
          </div>
          <p className={`flex h-9 min-w-0 max-w-full items-center rounded-full px-4 text-sm ${PILL}`}>
            <span className="min-w-0 truncate">Radar: RainViewer (rainviewer.com) · Map © OpenStreetMap contributors</span>
          </p>
        </div>
      )}
    </div>
  );
}

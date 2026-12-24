import { FitBlock, FitText } from "./KioskFitText";
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Cctv, Loader2, Music, Pause, Play, ShoppingCart } from "lucide-react";
import { KIOSK_TEXT } from "./kioskSizes";
import { useFontsReady } from "./useTextFit";
import { CAMERA_NAME_SEPARATOR, type MeasureText, planCamerasTile } from "./camerasTileFit";
import type { KioskGroceryRequest } from "./KidRequests";
import type { QuickMusic, QuickPlaylist } from "./KioskMusic";

// The tiles under Home's calendar (pages/Kiosk.tsx → HomeTab). Each one either
// answers a question at a glance or does something in one tap; a tile that is
// only a way to another tab doesn't belong here (the tabs are along the bottom).
//
// Two sizes: "row", the landscape row across the bottom (a label line and two
// lines of content), and "slim", one line, for portrait and short windows.
// Heights are fixed (nothing on the wall screen scrolls); text that doesn't fit gets smaller, then wraps
// (FitText), never "…" (owner, 2026-12-17).

export type TileSize = "row" | "slim";
/** The landscape row's height, and the slim tile's. */
// Normal fits Music's busiest content exactly: a 28 px label, a 48 px now-playing
// line and a row of 48 px playlist buttons, with 6 px gaps and 12 px padding.
export const HOME_ROW_TILE = { normal: 160, compact: 112 };
/** Below this a row tile drops its extras (the Ask pill, the album art) so the words keep room. */
export const NARROW_ROW_TILE = 300;

export function TileShell({ size, glass, label, icon, tone, onClick, children, ariaLabel }: {
  size: TileSize; glass: string; label: ReactNode; icon: ReactNode; tone: string;
  onClick?: () => void; children: ReactNode; ariaLabel?: string;
}) {
  const body = size === "row" ? (
    <>
      <span className={`flex h-7 min-w-0 shrink-0 items-center gap-2.5 text-muted-foreground ${KIOSK_TEXT.label}`}>
        <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg [&_svg]:h-4 [&_svg]:w-4 ${tone}`}>{icon}</span>
        <FitText min={0.85}>{label}</FitText>
      </span>
      <span className="flex min-h-0 min-w-0 flex-1 flex-col justify-center">{children}</span>
    </>
  ) : (
    <>
      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl [&_svg]:h-5 [&_svg]:w-5 ${tone}`}>{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col justify-center">
        <FitText className={`text-muted-foreground ${KIOSK_TEXT.label}`} min={0.85}>{label}</FitText>
        {children}
      </span>
    </>
  );
  const shell = `flex h-full w-full min-w-0 overflow-hidden rounded-[1.75rem] text-left ${size === "row" ? "flex-col gap-1.5 px-5 py-3" : "items-center gap-3 px-4"} ${glass}`;
  // A tile with its own buttons (Music) can't be one big button: its body is a div.
  return onClick
    ? <button type="button" onClick={onClick} aria-label={ariaLabel} className={`${shell} active:opacity-80`}>{body}</button>
    : <div className={shell} aria-label={ariaLabel} role="group">{body}</div>;
}

/**
 * A tile that was on Home last time, while its data is still on the way: the
 * same slot, so the row doesn't redraw when the data arrives.
 */
export function TilePlaceholder({ size, glass }: { size: TileSize; glass: string }) {
  return (
    <div aria-hidden className={`flex h-full w-full min-w-0 overflow-hidden rounded-[1.75rem] ${size === "row" ? "flex-col gap-3 px-5 py-4" : "items-center gap-3 px-4"} ${glass}`}>
      <span className={`hh-bone shrink-0 rounded-lg ${size === "row" ? "h-7 w-28" : "h-10 w-10 rounded-xl"}`} />
      <span className="flex min-w-0 flex-1 flex-col justify-center gap-2">
        <span className="hh-bone block h-5 w-3/4 rounded-full" />
        {size === "row" && <span className="hh-bone block h-4 w-1/2 rounded-full" />}
      </span>
    </div>
  );
}

// ── Grocery ask: one tap opens the kids' grocery-ask sheet; asks wait for a parent ──

export function GroceryTile({ size, glass, tone, waiting, pendingOnTheWay, onAsk, narrow = false }: {
  size: TileSize; glass: string; tone: string; waiting: KioskGroceryRequest[];
  /** A narrow row tile: no Ask pill (the whole tile is the button). */
  narrow?: boolean;
  /** Asks sent from this screen that the server hasn't answered yet (they count as waiting). */
  pendingOnTheWay?: number; onAsk: () => void;
}) {
  const count = waiting.length + (pendingOnTheWay ?? 0);
  const words = waiting.slice(0, 3).map(item => item.text).join(", ");
  return (
    <TileShell size={size} glass={glass} tone={tone} icon={<ShoppingCart />} label="Grocery ask" onClick={onAsk} ariaLabel={count ? `Grocery ask, ${count} waiting for a parent` : "Grocery ask"}>
      <span className="flex min-w-0 items-center gap-3">
        <span className="min-w-0 flex-1">
          <FitText className={KIOSK_TEXT.value}>{size === "row" ? "Ask for something" : count ? `${count} waiting` : "Ask for something"}</FitText>
          {size === "row" && (
            <FitText className="text-base text-muted-foreground">
              {count ? `${count} waiting for a parent${words ? ` · ${words}` : ""}` : "A parent says yes in the app"}
            </FitText>
          )}
        </span>
        {size === "row" && !narrow && (
          <span className="flex h-12 shrink-0 items-center gap-1.5 rounded-full bg-primary px-4 text-base font-medium text-primary-foreground" aria-hidden>
            <ShoppingCart className="h-5 w-5" /> Ask
          </span>
        )}
      </span>
    </TileShell>
  );
}

// ── Cameras: "who's out there?" One tap opens the live view (the picker, or the only camera) ──
// Names and a count only: the tile never shows a camera picture. A name is never cut mid-word: only whole
// names that fit, then "+N more" (camerasTileFit.ts), measured against the tile's own width and height.

let measureCanvas: CanvasRenderingContext2D | null = null;
function textMeasure(family: string): MeasureText {
  measureCanvas ??= document.createElement("canvas").getContext("2d");
  return (text, px, weight = 400) => {
    if (!measureCanvas) return text.length * px * 0.6;
    measureCanvas.font = `${weight} ${px}px ${family}`;
    return measureCanvas.measureText(text).width;
  };
}

/** The tile's content row: its width, the height its words may use, and the font they're drawn in. */
function useCameraTileRoom(size: TileSize) {
  const ref = useRef<HTMLSpanElement>(null);
  // The wall screen's font changing (Settings → Wall screen → Font), or its file arriving late, changes every width.
  const fonts = useFontsReady();
  const [room, setRoom] = useState({ width: 0, height: 0, family: "", fonts: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => {
      // Row: TileShell's content area (fixed by the tile's height). Slim: the tile under its 16 px label,
      // keeping 4 px above and below so two lines never touch the tile's edge.
      const height = size === "row"
        ? element.parentElement?.clientHeight ?? 0
        : Math.max(0, (element.closest("button")?.clientHeight ?? 0) - 16 - 8);
      const width = element.clientWidth;
      const family = getComputedStyle(element).fontFamily;
      setRoom(old => old.width === width && old.height === height && old.family === family && old.fonts === fonts ? old : { width, height, family, fonts });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    if (element.parentElement) observer.observe(element.parentElement);
    return () => observer.disconnect();
  }, [size, fonts]);
  return { ref, room };
}

export function CamerasTile({ size, glass, tone, cameras, onOpen, narrow = false }: {
  size: TileSize; glass: string; tone: string; cameras: { key: string; name: string }[]; onOpen: () => void;
  /** A narrow row tile: no Look pill (the whole tile is the button). */
  narrow?: boolean;
}) {
  const { ref, room } = useCameraTileRoom(size);
  const names = cameras.map(camera => camera.name);
  const namesKey = names.join("\n");
  const plan = useMemo(
    () => planCamerasTile({ names: namesKey.split("\n"), size, width: room.width, height: room.height, narrow, measure: textMeasure(room.family || "sans-serif") }),
    // room.fonts: measure again once the web font is in, and whenever the wall screen's font changes.
    [namesKey, size, room.width, room.height, room.family, room.fonts, narrow],
  );
  const one = cameras.length === 1 ? cameras[0] : null;
  const label = one ? `Camera · ${one.name}` : `Cameras, ${cameras.length}`;
  const line = "block truncate";
  let words: ReactNode;
  if (plan.kind === "one") {
    const font = plan.font === "lg" ? `${KIOSK_TEXT.value} leading-7` : `text-base font-normal ${plan.font === "tight" ? "leading-5" : "leading-6"}`;
    words = (
      <>
        {plan.lines.map((text, index) => <span key={index} className={`${line} ${font}`}>{text}</span>)}
        {plan.subtitle && <span className={`${line} text-base leading-6 text-muted-foreground`}>Tap to watch live</span>}
      </>
    );
  } else if (size === "slim") {
    words = <span className={`${line} ${KIOSK_TEXT.value}`}>{cameras.length} cameras</span>;
  } else {
    words = (
      <>
        <span className={`${line} ${KIOSK_TEXT.value} leading-7`}>Who's out there?</span>
        {plan.count !== null
          ? <span className={`${line} text-base leading-6 text-muted-foreground`}>{plan.count}</span>
          : plan.lines.map((items, index) => {
            // "+N more" is the last item of the last line: in the foreground colour, like a link.
            const more = plan.hidden > 0 && index === plan.lines.length - 1;
            const names = more ? items.slice(0, -1) : items;
            return (
              <span key={index} className={`${line} whitespace-nowrap text-base leading-6 text-muted-foreground`}>
                {names.join(CAMERA_NAME_SEPARATOR)}
                {more && <>{names.length > 0 && CAMERA_NAME_SEPARATOR}<span className="text-foreground">{items[items.length - 1]}</span></>}
              </span>
            );
          })}
      </>
    );
  }
  return (
    <TileShell size={size} glass={glass} tone={tone} icon={<Cctv />} label="Cameras" onClick={onOpen} ariaLabel={one ? `Watch ${one.name} live` : `${label}. Pick one to watch live`}>
      <span ref={ref} className="flex min-w-0 items-center gap-3">
        <span className="min-w-0 flex-1">{words}</span>
        {size === "row" && plan.pill && (
          <span className="flex h-12 shrink-0 items-center gap-1.5 rounded-full bg-primary px-4 text-base font-medium text-primary-foreground" aria-hidden>
            <Play className="h-5 w-5" /> Look
          </span>
        )}
      </span>
    </TileShell>
  );
}

// ── Music: what's playing with play/pause, and each person's playlists one tap away ──

export function MusicTile({ size, glass, tone, music, onOpenMusic, chipRoom, narrow = false }: {
  size: TileSize; glass: string; tone: string; music: QuickMusic; onOpenMusic: () => void;
  /** A narrow row tile: no album art, so the song's title keeps room. */
  narrow?: boolean;
  /** How many playlist buttons fit across (the tile's width decides). */
  chipRoom: number;
}) {
  const playing = music.nowPlaying;
  const artHidden = (music.status?.text ?? playing?.title ?? "").length > 40 ? "hidden" : "@max-[15rem]:hidden";
  const play = async (playlist: QuickPlaylist) => { if (!(await music.play(playlist))) onOpenMusic(); };
  const toggle = (
    <button
      type="button"
      onClick={() => void music.toggle()}
      disabled={!!music.inactive || !!music.busy || (!playing && !music.placeName)}
      aria-label={playing?.isPlaying ? "Pause" : "Play"}
      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground active:scale-95 disabled:opacity-40"
    >
      {music.busy === "pause" || music.busy === "play" ? <Loader2 className="h-5 w-5 animate-spin" /> : playing?.isPlaying ? <Pause className="h-5 w-5" /> : <Play className="ml-0.5 h-5 w-5" />}
    </button>
  );
  const nowLine = (
    <button type="button" onClick={onOpenMusic} className="@container flex min-w-0 flex-1 items-center gap-3 self-stretch text-left active:opacity-70">
      {/* The art gives its room to the words in a narrow tile, or to a long title. */}
      {narrow ? null : playing?.imageUrl
        ? <img src={playing.imageUrl} alt="" className={`h-12 w-12 shrink-0 rounded-lg object-cover ${artHidden}`} />
        : <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground ${artHidden}`}><Music className="h-5 w-5" /></span>}
      {/* The whole title and the line under it, about as tall as the art (so the playlist buttons fit under
          it): they wrap and get smaller together until both fit, never "…". */}
      <FitBlock className="max-h-14 min-w-0 flex-1" max={music.status ? 16 : 18} min={11} lineHeight={1.25}
        contentKey={`${music.status?.text ?? (playing ? playing.title : "")}|${playing?.subtitle ?? music.placeName ?? ""}`}>
        <span className={`block ${music.status && !music.status.ok ? "text-destructive" : ""}`}>
          {music.status?.text ?? (playing ? playing.title : "Nothing playing")}
        </span>
        {!music.status && <span className="block text-[0.875em] text-muted-foreground">{playing ? playing.subtitle : music.placeName ? `Plays on ${music.placeName}` : "Pick a place on the Music tab"}</span>}
      </FitBlock>
    </button>
  );
  // One button per person (their first tagged playlist); the Music tab has the rest.
  const chips = music.playlists.filter((item, index, all) => all.findIndex(other => other.person === item.person) === index).slice(0, Math.max(0, chipRoom));
  const label = music.placeName ? <>Music · <span className="normal-case tracking-normal">{music.placeName}</span></> : "Music";
  if (size === "slim") {
    return (
      <TileShell size={size} glass={glass} tone={tone} icon={<Music />} label={label}>
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1"><FitText className={KIOSK_TEXT.value} min={0.7}>{music.status?.text ?? (playing ? playing.title : "Nothing playing")}</FitText></span>
          {toggle}
        </span>
      </TileShell>
    );
  }
  return (
    <TileShell size={size} glass={glass} tone={tone} icon={<Music />} label={label}>
      <span className="flex min-w-0 items-center gap-3">{nowLine}{toggle}</span>
      {chips.length > 0 && (
        <span className="mt-1.5 flex min-w-0 gap-2">
          {chips.map(playlist => (
            <button
              key={`${playlist.person}:${playlist.id}`}
              type="button"
              onClick={() => void play(playlist)}
              disabled={!!music.inactive || !!music.busy}
              aria-label={`Play ${playlist.name}`}
              title={playlist.name}
              className="flex h-12 min-w-0 flex-1 items-center justify-center gap-2 rounded-full bg-secondary px-3 text-base font-medium text-secondary-foreground active:scale-95 disabled:opacity-50"
            >
              {music.busy === "play" ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : <Play className="h-4 w-4 shrink-0" />}
              {/* The kid's name: they look for their own (the playlist's name is in the label and tooltip). */}
              <FitText min={0.75}>{playlist.person}</FitText>
            </button>
          ))}
        </span>
      )}
    </TileShell>
  );
}

// ── Temperature: the main thermostat as a small dark display (KioskThermostatTile.tsx) ──
export { TemperatureTile } from "./KioskThermostatTile";

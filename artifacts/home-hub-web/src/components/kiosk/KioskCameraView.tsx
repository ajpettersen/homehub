import { FitText } from "./KioskFitText";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { Cctv, X } from "lucide-react";
import { RingLiveView, type RingViewCamera } from "@/components/ring/RingLiveView";
import { KIOSK_TEXT } from "./kioskSizes";

// The wall screen's camera view: "Homie, show me the sport court" covers the
// whole screen with that camera's live video and an X in the top right.
//
// Self-contained on purpose. The view is drawn by its own small React root
// on <body>, started the first time a camera is asked for, so nothing the
// rest of the wall screen does (Talk listening again, a tab switch, the
// night clock, a failed refresh) can take a view down before its time: it
// ends with the X, the server's 75 s, or another camera. <KioskCameraHost />
// next to the Talk sheet (KioskVoice.tsx) only makes sure that root exists,
// and Talk opens a camera with showKioskCamera() from the voice answer's
// "camera.show" action. The Home tab's Cameras tile
// uses useKioskCameras() (hide the tile when the list is empty) and
// openKioskCamera() below; the view itself stays mounted here. The screen only ever knows the cameras a parent
// allowed for it (Settings → Ring), and the server checks again on opening.
// Two cameras in the answer ("the cabin") shows a quick "Which camera?".

/** What was asked for last: the cameras to show (one opens, several ask which), and a count so asking again counts. */
let asked: { cameras: RingViewCamera[]; n: number } = { cameras: [], n: 0 };
const askedListeners = new Set<() => void>();
/** True while the camera view (or its picker) covers the screen. */
let viewOpen = false;
let rootStarted = false;

function startRoot(): void {
  if (rootStarted || typeof document === "undefined") return;
  rootStarted = true;
  const holder = document.createElement("div");
  holder.dataset.kioskCameraRoot = "";
  document.body.appendChild(holder);
  createRoot(holder).render(<CameraOverlay />);
}

/** Talk doesn't listen for a follow-up while someone is watching a camera. */
export function kioskCameraOpen(): boolean {
  return viewOpen;
}
/** The wall screen's frosted glass, as in pages/Kiosk.tsx and RingLiveView. */
const GLASS = "border border-[hsl(var(--glow-a)/0.7)] bg-background/78 shadow-[0_8px_32px_-12px_rgb(0_0_0/0.35)] backdrop-blur-2xl dark:border-white/10 dark:bg-background/60";
/** With nothing playing (ended, failed, or the picker untouched), the screen goes back by itself. */
const IDLE_CLOSE_MS = 30_000;

export function showKioskCamera(cameras: RingViewCamera[]): void {
  const clean = cameras.filter(camera => camera && typeof camera.key === "string" && typeof camera.name === "string").slice(0, 8);
  if (clean.length === 0) return;
  startRoot();
  viewOpen = true;
  asked = { cameras: clean, n: asked.n + 1 };
  for (const listener of askedListeners) listener();
}

// ── the Cameras tile's list ──────────────────────────────────────────────────
// The cameras a parent allowed on this screen (key and name only), kept in
// one place for every tile that asks. Read from HomeHub alone: it never
// makes a call to Ring.

const LIST_REFRESH_MS = 60_000;
let known: { cameras: RingViewCamera[]; loading: boolean } = { cameras: [], loading: true };
let lastLoad = 0;
let loadingNow: Promise<RingViewCamera[]> | null = null;
const listeners = new Set<() => void>();

function setKnown(cameras: RingViewCamera[]): void {
  const same = !known.loading && known.cameras.length === cameras.length
    && known.cameras.every((camera, index) => camera.key === cameras[index].key && camera.name === cameras[index].name);
  if (same) return;
  known = { cameras, loading: false };
  for (const listener of listeners) listener();
}

/** Asks for the list now (`force`: even if it was just asked, e.g. right after the screen was paired). */
export function loadKioskCameras(force = false): Promise<RingViewCamera[]> {
  if (loadingNow) return loadingNow;
  if (!force && !known.loading && Date.now() - lastLoad < LIST_REFRESH_MS / 2) return Promise.resolve(known.cameras);
  loadingNow = (async () => {
    try {
      const response = await fetch("/api/kiosk/ring/cameras");
      // Not paired, or an older server: no cameras.
      const body = response.ok ? await response.json().catch(() => null) as { cameras?: unknown } | null : null;
      const cameras = Array.isArray(body?.cameras)
        ? (body.cameras as RingViewCamera[]).filter(camera => camera && typeof camera.key === "string" && typeof camera.name === "string")
          .slice(0, 8).map(({ key, name }) => ({ key, name }))
        // Un-paired: no cameras. A server hiccup: keep what was shown.
        : response.ok || response.status === 401 ? [] : known.cameras;
      setKnown(cameras);
    } catch {
      // Offline for a moment: keep what was shown.
      setKnown(known.cameras);
    } finally {
      lastLoad = Date.now();
      loadingNow = null;
    }
    return known.cameras;
  })();
  return loadingNow;
}

/**
 * The cameras this wall screen may show, for a Cameras tile: hide the tile
 * while `cameras` is empty. Refreshed every minute and when the screen
 * comes back into view.
 */
export function useKioskCameras(): { cameras: RingViewCamera[]; loading: boolean } {
  const state = useSyncExternalStore(
    listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => known,
  );
  useEffect(() => {
    void loadKioskCameras();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void loadKioskCameras(); }, LIST_REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void loadKioskCameras(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, []);
  return state;
}

/**
 * Opens the camera view from a tap. With a key: that camera. Without: the
 * only allowed camera, or the "Which camera?" picker when there are several.
 * Does nothing when no camera is allowed (or the key isn't one of them);
 * the server checks again when the view opens.
 */
export function openKioskCamera(key?: string): void {
  const open = (cameras: RingViewCamera[]) => showKioskCamera(key === undefined ? cameras : cameras.filter(camera => camera.key === key));
  if (!known.loading && (key === undefined ? known.cameras.length > 0 : known.cameras.some(camera => camera.key === key))) open(known.cameras);
  else void loadKioskCameras(true).then(open);
}

/** From a voice answer's actions: opens the camera view if one of them asks for it. */
export function showCameraFromVoice(actions: readonly { type: string; cameras?: unknown }[]): void {
  const action = actions.find(item => item.type === "camera.show" && Array.isArray(item.cameras));
  if (action) showKioskCamera(action.cameras as RingViewCamera[]);
}

/** Mounted with the Talk sheet: makes sure the camera view's own root is there. Draws nothing itself. */
export function KioskCameraHost() {
  useEffect(() => { startRoot(); }, []);
  return null;
}

function CameraOverlay() {
  const request = useSyncExternalStore(
    listener => { askedListeners.add(listener); return () => { askedListeners.delete(listener); }; },
    () => asked,
  );
  const [choices, setChoices] = useState<RingViewCamera[]>([]);
  const [camera, setCamera] = useState<RingViewCamera | null>(null);
  const [idle, setIdle] = useState(true);
  // Why the view on screen is being closed, for the server's log: one fixed word.
  const closeWhy = useRef("gone");

  const close = useCallback((why: string) => { closeWhy.current = why; setCamera(null); setChoices([]); }, []);

  useEffect(() => {
    if (request.cameras.length === 0) return;
    closeWhy.current = "other";
    setChoices(request.cameras);
    setCamera(request.cameras.length === 1 ? request.cameras[0] : null);
    setIdle(request.cameras.length !== 1);
  }, [request]);

  const open = choices.length > 0;
  useEffect(() => { viewOpen = open; }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close("x"); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);
  // Nothing playing and nobody tapping: back to the wall screen.
  useEffect(() => {
    if (!open || !idle) return;
    const timer = window.setTimeout(() => close("idle"), IDLE_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [open, idle, camera, close]);

  // A still picture counts as nothing playing: it isn't left on the wall.
  const [picture, setPicture] = useState(false);
  const onPhase = useCallback((phase: string) => {
    setIdle(phase === "ended" || phase === "failed" || phase === "still");
    setPicture(phase === "live" || phase === "still");
  }, []);
  // This root sits outside the wall screen's own element, which is where "dark" is set (sunset to sunrise, or
  // the family's setting), so read it from there: light by day and dark at night, like the rest of the screen.
  const [dark, setDark] = useState(false);
  useEffect(() => {
    if (!open) return;
    const read = () => setDark(document.querySelector("#root .dark") !== null || document.documentElement.classList.contains("dark"));
    read();
    const timer = window.setInterval(read, 15_000);
    return () => window.clearInterval(timer);
  }, [open]);
  const showing = camera !== null && picture;
  const threeAcross = choices.length >= 5 || choices.length === 3;

  if (!open) return null;
  // Its own root on <body>, so no frosted card or tab bar can clip it.
  return (
    <div
      // No picture yet: the wall screen itself, frosted, behind a glass card. With a picture: black around it.
      data-kiosk-overlay
      className={`fixed inset-0 z-[400] transition-colors duration-300 ${dark ? "dark" : ""} ${showing ? "bg-black text-white" : "bg-background/45 text-foreground backdrop-blur-2xl dark:bg-black/55"}`}
      role="dialog" aria-modal="true" aria-label={camera ? `${camera.name} camera` : "Which camera?"} data-testid="kiosk-camera">
      {camera ? (
        <RingLiveView key={camera.key} api="kiosk" camera={camera} big onPhase={onPhase} closeWhy={closeWhy} />
      ) : (
        // Centred like the camera's own card: room for the X above on narrow screens (and the same below, so it
        // stays in the middle); on wide ones the card ends well short of the X. Names never cut off: each row is a
        // fixed height with room for two lines, and from 5 cameras (or exactly 3) a wide screen gets three columns.
        <div className="flex h-full w-full items-center justify-center overflow-hidden p-6 pt-24 min-[700px]:pb-24 min-[1100px]:py-6">
          <div className={`${GLASS} flex max-h-full w-full ${threeAcross ? "max-w-6xl" : "max-w-4xl"} flex-col items-center gap-6 overflow-hidden rounded-3xl px-6 py-8 min-[700px]:px-8`}>
          <p className="text-3xl font-semibold">Which camera?</p>
          <div className={`grid w-full grid-cols-1 gap-3 min-[520px]:grid-cols-2 min-[700px]:gap-4 ${threeAcross ? "min-[1100px]:grid-cols-3" : ""}`}>
            {choices.slice(0, 8).map(choice => (
              <button
                key={choice.key}
                type="button"
                onClick={() => { closeWhy.current = "gone"; setCamera(choice); setIdle(false); }}
                className="flex h-20 min-w-0 items-center gap-3 rounded-2xl bg-foreground/[0.06] px-4 text-left text-xl font-semibold leading-tight active:bg-foreground/15 min-[700px]:h-24 min-[700px]:gap-4 min-[700px]:px-5 min-[700px]:text-2xl"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary min-[700px]:h-12 min-[700px]:w-12"><Cctv className="h-5 w-5 min-[700px]:h-6 min-[700px]:w-6" /></span>
                {/* Two lines fit the row; "…" only for a name too long for even that. */}
                <span className="line-clamp-2 min-w-0 break-words" data-camera-name>{choice.name}</span>
              </button>
            ))}
          </div>
          </div>
        </div>
      )}
      {/* One row, so the name, "Other camera" and the X can never overlap: a long name gets smaller. */}
      <div className="pointer-events-none absolute inset-x-4 top-4 flex items-center gap-3">
        {/* The name takes the left; "Other camera" and the X keep to the right, in the same place with or without it. */}
        <div className="flex min-w-0 flex-1">
          {camera && (
            <p className={`flex min-h-12 min-w-0 items-center rounded-full bg-black/55 px-5 text-xl font-semibold text-white backdrop-blur-md transition-opacity duration-300 ${showing ? "" : "opacity-0"}`}>
              <FitText min={0.7}>{camera.name}</FitText>
            </p>
          )}
        </div>
        {camera && choices.length > 1 && (
          <button type="button" onClick={() => { closeWhy.current = "other"; setCamera(null); setIdle(true); }} className={`pointer-events-auto min-h-12 shrink-0 rounded-full bg-black/60 px-5 text-white ring-1 ring-white/40 active:bg-white/30 ${KIOSK_TEXT.button}`}>
            Other camera
          </button>
        )}
        <button
          type="button"
          onClick={() => close("x")}
          aria-label="Close camera"
          data-testid="kiosk-camera-close"
          className="pointer-events-auto ml-auto flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-black/60 text-white ring-1 ring-white/40 active:bg-white/30"
        >
          <X className="h-8 w-8" />
        </button>
      </div>
    </div>
  );
}

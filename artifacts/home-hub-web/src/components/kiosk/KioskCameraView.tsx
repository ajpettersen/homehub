import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Cctv, X } from "lucide-react";
import { RingLiveView, type RingViewCamera } from "@/components/ring/RingLiveView";
import { KIOSK_TEXT } from "./kioskSizes";

// The wall screen's camera view: "Homie, show me the sport court" covers the
// whole screen with that camera's live video and an X in the top right.
//
// Self-contained on purpose: <KioskCameraHost /> is mounted once, next to
// the Talk sheet (KioskVoice.tsx), and Talk opens it with showKioskCamera()
// from the voice answer's "camera.show" action. The screen only ever knows the cameras a parent
// allowed for it (Settings → Ring), and the server checks again on opening.
// Two cameras in the answer ("the cabin") shows a quick "Which camera?".

const EVENT = "homehub:show-camera";
/** With nothing playing (ended, failed, or the picker untouched), the screen goes back by itself. */
const IDLE_CLOSE_MS = 30_000;

export function showKioskCamera(cameras: RingViewCamera[]): void {
  const clean = cameras.filter(camera => camera && typeof camera.key === "string" && typeof camera.name === "string").slice(0, 8);
  if (clean.length > 0) window.dispatchEvent(new CustomEvent(EVENT, { detail: clean }));
}

/** From a voice answer's actions: opens the camera view if one of them asks for it. */
export function showCameraFromVoice(actions: readonly { type: string; cameras?: unknown }[]): void {
  const action = actions.find(item => item.type === "camera.show" && Array.isArray(item.cameras));
  if (action) showKioskCamera(action.cameras as RingViewCamera[]);
}

export function KioskCameraHost() {
  const [choices, setChoices] = useState<RingViewCamera[]>([]);
  const [camera, setCamera] = useState<RingViewCamera | null>(null);
  const [idle, setIdle] = useState(true);

  const close = useCallback(() => { setCamera(null); setChoices([]); }, []);

  useEffect(() => {
    const onShow = (event: Event) => {
      const cameras = (event as CustomEvent<RingViewCamera[]>).detail;
      if (!Array.isArray(cameras) || cameras.length === 0) return;
      setChoices(cameras);
      setCamera(cameras.length === 1 ? cameras[0] : null);
      setIdle(cameras.length !== 1);
    };
    window.addEventListener(EVENT, onShow);
    return () => window.removeEventListener(EVENT, onShow);
  }, []);

  const open = choices.length > 0;
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);
  // Nothing playing and nobody tapping: back to the wall screen.
  useEffect(() => {
    if (!open || !idle) return;
    const timer = window.setTimeout(close, IDLE_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [open, idle, camera, close]);

  const onPhase = useCallback((phase: string) => setIdle(phase === "ended" || phase === "failed"), []);

  if (!open) return null;
  // On <body>, so no frosted card or tab bar can clip it.
  return createPortal(
    <div className="fixed inset-0 z-[400] bg-black text-white" role="dialog" aria-modal="true" aria-label={camera ? `${camera.name} camera` : "Which camera?"} data-testid="kiosk-camera">
      {camera ? (
        <RingLiveView key={camera.key} api="kiosk" camera={camera} big onPhase={onPhase} />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center gap-6 px-6">
          <p className="text-3xl font-semibold">Which camera?</p>
          <div className="grid w-full max-w-3xl grid-cols-1 gap-4 min-[700px]:grid-cols-2">
            {choices.slice(0, 6).map(choice => (
              <button
                key={choice.key}
                type="button"
                onClick={() => { setCamera(choice); setIdle(false); }}
                className="flex min-h-20 items-center gap-4 rounded-2xl bg-white/15 px-6 text-left text-2xl font-semibold active:bg-white/30"
              >
                <Cctv className="h-8 w-8 shrink-0" />
                <span className="min-w-0 truncate">{choice.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {camera && (
        <div className="pointer-events-none absolute left-4 top-4 flex max-w-[60%] items-center gap-2">
          <p className={`truncate rounded-full bg-black/60 px-4 py-2 ${KIOSK_TEXT.button}`}>{camera.name}</p>
          {choices.length > 1 && (
            <button type="button" onClick={() => { setCamera(null); setIdle(true); }} className={`pointer-events-auto min-h-12 shrink-0 rounded-full bg-black/60 px-4 ${KIOSK_TEXT.button}`}>
              Other camera
            </button>
          )}
        </div>
      )}
      <button
        type="button"
        onClick={close}
        aria-label="Close camera"
        data-testid="kiosk-camera-close"
        className="absolute right-4 top-4 flex h-14 w-14 items-center justify-center rounded-full bg-black/60 text-white ring-1 ring-white/40 active:bg-white/30"
      >
        <X className="h-8 w-8" />
      </button>
    </div>,
    document.body,
  );
}

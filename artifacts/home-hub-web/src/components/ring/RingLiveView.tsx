import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, Play, RefreshCw } from "lucide-react";

// A Ring camera, live. The browser makes a WebRTC offer that can only
// RECEIVE VIDEO (no sound, nothing sent back), HomeHub's server passes it
// to Ring for this one camera and returns Ring's answer, and the video then
// comes straight from Ring. The server ends every view after a little over
// a minute; "Keep watching" starts another. When live video can't connect,
// the camera's latest still picture is shown instead. Nothing is saved.
//
// Used by the wall screen (api "kiosk": only cameras a parent allowed there)
// and by parents in the signed-in app (api "app").

export interface RingViewCamera { key: string; name: string }

type Phase =
  | { kind: "connecting" }
  | { kind: "live"; endsAt: number }
  | { kind: "ended" }
  | { kind: "still"; url: string }
  | { kind: "failed"; message: string };

const STUN: RTCIceServer[] = [{ urls: ["stun:stun.kinesisvideo.us-east-1.amazonaws.com:443", "stun:stun.l.google.com:19302"] }];
/** How long to wait for this browser's own network candidates before sending the offer. */
const GATHER_MS = 2500;
/** After Ring answers, how long the picture may take to appear before falling back to a still. */
const FIRST_PICTURE_MS = 15_000;

const base = (api: "kiosk" | "app") => (api === "kiosk" ? "/api/kiosk/ring" : "/api/ring");

function gathered(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise(resolve => {
    const timer = window.setTimeout(resolve, GATHER_MS);
    pc.addEventListener("icegatheringstatechange", () => {
      if (pc.iceGatheringState === "complete") { window.clearTimeout(timer); resolve(); }
    });
  });
}

/** Runs one view of one camera; `attempt` going up starts over ("Keep watching", "Try again"). */
function useRingView(api: "kiosk" | "app", cameraKey: string, attempt: number, video: React.RefObject<HTMLVideoElement | null>, closeWhy?: React.RefObject<string>) {
  const [phase, setPhase] = useState<Phase>({ kind: "connecting" });

  useEffect(() => {
    let over = false;
    let viewId: string | null = null;
    let stillUrl: string | null = null;
    let pc: RTCPeerConnection | null = null;
    const timers: number[] = [];
    setPhase({ kind: "connecting" });

    // `why` goes to the server's log as one fixed word, so a view that dropped can be told from one someone closed.
    const stopVideo = (why: string) => {
      pc?.close();
      pc = null;
      if (video.current) video.current.srcObject = null;
      if (viewId) {
        void fetch(`${base(api)}/view/${encodeURIComponent(viewId)}?why=${encodeURIComponent(why)}`, { method: "DELETE", keepalive: true }).catch(() => undefined);
        viewId = null;
      }
    };

    // Live video didn't work: the latest still picture, or the reason in words.
    const fallBack = async (message: string) => {
      stopVideo("failed");
      try {
        const response = await fetch(`${base(api)}/still`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ camera: cameraKey }), cache: "no-store",
        });
        if (!response.ok || !(response.headers.get("content-type") ?? "").startsWith("image/jpeg")) throw new Error();
        const url = URL.createObjectURL(await response.blob());
        if (over) { URL.revokeObjectURL(url); return; }
        stillUrl = url;
        setPhase({ kind: "still", url });
      } catch {
        if (!over) setPhase({ kind: "failed", message });
      }
    };

    void (async () => {
      if (typeof RTCPeerConnection === "undefined") {
        await fallBack("This screen can't play live video.");
        return;
      }
      try {
        const connection = new RTCPeerConnection({ iceServers: STUN });
        pc = connection;
        // Video only, and only towards this screen.
        connection.addTransceiver("video", { direction: "recvonly" });
        connection.addEventListener("track", event => {
          if (over || event.track.kind !== "video" || !video.current) return;
          video.current.srcObject = event.streams[0] ?? new MediaStream([event.track]);
          void video.current.play().catch(() => undefined);
        });
        connection.addEventListener("connectionstatechange", () => {
          if (over || pc !== connection) return;
          if (connection.connectionState === "failed") void fallBack("Live video couldn't connect on this network.");
        });
        await connection.setLocalDescription(await connection.createOffer());
        await gathered(connection);
        if (over) return;
        const response = await fetch(`${base(api)}/view`, {
          method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
          body: JSON.stringify({ camera: cameraKey, offer: connection.localDescription?.sdp }),
        });
        const result = await response.json().catch(() => null) as {
          viewId?: string; answer?: string; candidates?: { candidate: string; sdpMLineIndex: number }[]; seconds?: number; error?: string; problem?: string;
        } | null;
        if (over) {
          if (result?.viewId) void fetch(`${base(api)}/view/${encodeURIComponent(result.viewId)}`, { method: "DELETE", keepalive: true }).catch(() => undefined);
          return;
        }
        if (!response.ok || !result?.viewId || !result.answer) {
          const message = result?.error ?? "The camera couldn't be reached.";
          // Not allowed, or over the limit: say so, and don't go round it with a picture.
          if (response.status === 404 || response.status === 429) { stopVideo("failed"); setPhase({ kind: "failed", message }); } else await fallBack(message);
          return;
        }
        viewId = result.viewId;
        const seconds = Math.max(5, Math.min(300, result.seconds ?? 75));
        await connection.setRemoteDescription({ type: "answer", sdp: result.answer });
        for (const candidate of result.candidates ?? []) {
          void connection.addIceCandidate(candidate).catch(() => undefined);
        }
        // The server ends it then; show "Keep watching" at the same moment.
        const endsAt = Date.now() + seconds * 1000;
        timers.push(window.setTimeout(() => { if (!over) { stopVideo("ended"); setPhase({ kind: "ended" }); } }, seconds * 1000));
        const element = video.current;
        const onPicture = () => { if (!over && viewId) setPhase({ kind: "live", endsAt }); };
        element?.addEventListener("playing", onPicture, { once: true });
        timers.push(window.setTimeout(() => {
          if (!over && viewId && !(element && element.readyState >= 2 && !element.paused)) void fallBack("Live video couldn't connect.");
        }, FIRST_PICTURE_MS));
      } catch {
        if (!over) await fallBack("Live video couldn't start.");
      }
    })();

    return () => {
      over = true;
      for (const timer of timers) window.clearTimeout(timer);
      stopVideo(closeWhy?.current ?? "gone");
      if (stillUrl) URL.revokeObjectURL(stillUrl);
    };
  }, [api, cameraKey, attempt, video, closeWhy]);

  return phase;
}

function Countdown({ endsAt }: { endsAt: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.ceil((endsAt - now) / 1000));
  return <span className="tabular-nums">{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</span>;
}

/**
 * Fills its parent (which should be dark). `big` is the wall screen: larger
 * words and 56px buttons. `onPhase` lets the parent know when nothing is
 * playing anymore (to close itself after a while).
 */
export function RingLiveView({ api, camera, big = false, onPhase, closeWhy }: {
  api: "kiosk" | "app"; camera: RingViewCamera; big?: boolean; onPhase?: (phase: Phase["kind"]) => void;
  /** Read when the view is taken down: why ("x", "idle", "other"…). */
  closeWhy?: React.RefObject<string>;
}) {
  const video = useRef<HTMLVideoElement | null>(null);
  const [attempt, setAttempt] = useState(0);
  const phase = useRingView(api, camera.key, attempt, video, closeWhy);
  useEffect(() => { onPhase?.(phase.kind); }, [phase.kind, onPhase]);

  const words = big ? "text-xl" : "text-base";
  // The one line that says what is going on: a size up on the wall screen, to read from across the room.
  const headline = big ? "text-2xl font-semibold" : "font-semibold";
  const button = `inline-flex items-center justify-center gap-2 rounded-full bg-white font-semibold text-black shadow-lg active:scale-95 ${big ? "min-h-14 px-8 text-xl" : "min-h-11 px-5 text-base"}`;
  const again = () => setAttempt(value => value + 1);

  return (
    <div className="relative h-full w-full overflow-hidden bg-black text-white" data-testid="ring-live-view" data-phase={phase.kind}>
      {/* Muted always: a view is video only. */}
      <video ref={video} muted playsInline autoPlay disablePictureInPicture className={`h-full w-full object-contain ${phase.kind === "live" || phase.kind === "connecting" ? "" : "hidden"}`} />
      {phase.kind === "still" && <img src={phase.url} alt={`${camera.name}, latest picture`} className="h-full w-full object-contain" />}

      {phase.kind === "connecting" && (
        <div className={`absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center ${words}`} role="status">
          <Loader2 className={`${big ? "h-12 w-12" : "h-8 w-8"} animate-spin`} />
          <p className={`max-w-3xl ${headline}`}>Connecting to {camera.name}…</p>
          <p className="text-white/70">A battery camera can take a few seconds to wake up.</p>
        </div>
      )}
      {phase.kind === "live" && (
        <p className={`absolute bottom-4 left-4 flex items-center gap-2 rounded-full bg-black/60 px-4 py-2 font-medium ${big ? "text-lg" : "text-sm"}`}>
          <span className="h-2.5 w-2.5 rounded-full bg-red-500" aria-hidden /> Live · <Countdown endsAt={phase.endsAt} />
        </p>
      )}
      {phase.kind === "ended" && (
        <div className={`absolute inset-0 flex flex-col items-center justify-center gap-5 px-6 text-center ${words}`}>
          <p className={headline}>The live view ended.</p>
          <button type="button" className={button} onClick={again} data-testid="ring-keep-watching"><Play className="h-5 w-5" /> Keep watching</button>
        </div>
      )}
      {phase.kind === "still" && (
        <div className={`absolute inset-x-0 bottom-0 flex flex-wrap items-center justify-center gap-x-5 gap-y-3 bg-black/70 px-6 py-4 text-center ${words}`}>
          <p>Live video couldn't connect. This is the camera's latest picture.</p>
          <button type="button" className={button} onClick={again}><RefreshCw className="h-5 w-5" /> Try live again</button>
        </div>
      )}
      {phase.kind === "failed" && (
        <div className={`absolute inset-0 flex flex-col items-center justify-center gap-5 px-6 text-center ${words}`} role="alert">
          <AlertTriangle className={`${big ? "h-12 w-12" : "h-8 w-8"} text-amber-400`} />
          <p className={`max-w-xl ${headline}`}>{phase.message}</p>
          <button type="button" className={button} onClick={again}><RefreshCw className="h-5 w-5" /> Try again</button>
        </div>
      )}
    </div>
  );
}

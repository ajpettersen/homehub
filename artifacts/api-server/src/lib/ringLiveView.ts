// A Ring camera's live view, brokered for one camera at a time.
//
// The browser (the wall screen, or a parent's signed-in app) makes a WebRTC
// offer that only RECEIVES VIDEO. This module asks Ring for a signalling
// ticket, opens Ring's signalling WebSocket, starts a live view for the one
// camera the caller was allowed, and hands back Ring's answer. Video then
// flows straight from Ring to that browser; none of it passes through
// HomeHub, and nothing is recorded or saved.
//
// What never leaves the server: Ring's token, the ticket (it works for ANY
// camera on the account), Ring's camera id, and the socket itself. The
// browser gets an SDP answer for this one session and a random view id.
//
// UNOFFICIAL, like the rest of Ring: this is the signalling Home Assistant's
// integration (python-ring-doorbell's webrtcstream.py) and ring-client-api
// use. Check them first if it stops working.

import { randomBytes, randomUUID } from "node:crypto";
import { RING_APP_USER_AGENT, RingError, fetchRingLiveTicket, ringSignalBase, type RingProblem, type RingTokenStore } from "./ringClient";

/** How long a view runs before the server ends it. "Keep watching" starts a new one. */
export const RING_VIEW_MS = 75_000;
/** Battery cameras take a while to wake; after this the view gives up. */
export const RING_VIEW_ANSWER_TIMEOUT_MS = 20_000;
/** Ring's side closes a session that isn't pinged about this often. */
const PING_MS = 5_000;
/** After the answer, wait this long for Ring's network candidates before replying. */
const CANDIDATE_GRACE_MS = 400;
const MAX_OFFER_CHARS = 20_000;
const MAX_CANDIDATES = 40;

export type RingViewProblem = RingProblem | "bad_offer" | "no_answer" | "camera_refused";

export class RingViewError extends Error {
  constructor(public readonly problem: RingViewProblem, message: string) {
    super(message);
    this.name = "RingViewError";
  }
}

export function ringViewProblemMessage(problem: RingViewProblem): string {
  switch (problem) {
    case "bad_offer": return "This screen couldn't start the video.";
    case "no_answer": return "The camera didn't answer. It may be offline or waking up.";
    case "camera_refused": return "The camera couldn't start a live view right now.";
    case "not_connected": return "Ring isn't connected.";
    case "reconnect": return "Ring needs to be connected again in the HomeHub app.";
    case "rate_limited": return "Ring asked us to slow down. Try again in a few minutes.";
    default: return "Ring isn't available right now.";
  }
}

/**
 * The only offer accepted: video, receive-only, no audio and no data
 * channel. So a view can never listen in or talk back, whatever the page
 * that made the offer intended.
 */
export function checkViewOffer(offer: unknown): string {
  if (typeof offer !== "string" || offer.length > MAX_OFFER_CHARS || !offer.startsWith("v=0")) throw new RingViewError("bad_offer", "not an offer");
  if (/[^\x09\x0a\x0d\x20-\x7e]/.test(offer)) throw new RingViewError("bad_offer", "odd characters");
  // Lines are read every way a parser at Ring might read them (\r\n, a bare \r, a bare \n), so nothing can hide a second section.
  const lines = sdpLines(offer);
  if (!onlyVideo(lines)) throw new RingViewError("bad_offer", "exactly one video section");
  const directions = lines.filter(line => /^a=(sendrecv|sendonly|recvonly|inactive)\b/.test(line));
  if (directions.length !== 1 || directions[0] !== "a=recvonly" || lines.indexOf("a=recvonly") < lines.findIndex(line => line.startsWith("m="))) {
    throw new RingViewError("bad_offer", "must be receive-only");
  }
  return offer;
}

const sdpLines = (sdp: string) => sdp.split(/\r\n|\r|\n/).map(line => line.trim());
/** Exactly one media section, and it is video. */
function onlyVideo(lines: string[]): boolean {
  const media = lines.filter(line => line.startsWith("m="));
  return media.length === 1 && media[0].startsWith("m=video ");
}

/** Ring's answer must be video only too; anything else is never handed to the browser. */
export function answerIsVideoOnly(answer: string): boolean {
  return onlyVideo(sdpLines(answer));
}

/**
 * Ring answers a receive-only offer with "sendrecv", which browsers refuse;
 * it has to say "sendonly" (the same fix python-ring-doorbell makes).
 */
export function fixViewAnswer(answer: string): string {
  return answer.replace(/^a=sendrecv(?=\r?$)/gm, "a=sendonly");
}

export interface RingViewCandidate { candidate: string; sdpMLineIndex: number }

export interface RingViewStarted {
  viewId: string;
  answer: string;
  candidates: RingViewCandidate[];
  /** When the server will end it (ms since 1970). */
  endsAt: number;
}

/** Who is watching: the wall screen and the signed-in app each get one view per household at a time. */
export type RingViewSource = "wall" | "app";

interface OpenView {
  id: string;
  close: (tellRing: boolean) => void;
}

const open = new Map<string, OpenView>();
const slot = (householdId: number, source: RingViewSource) => `${householdId}:${source}`;

/** Ends a view. With `viewId`, only if that is still the one open (a stale tab can't end a newer view). */
export function stopRingView(householdId: number, source: RingViewSource, viewId?: string): boolean {
  const view = open.get(slot(householdId, source));
  if (!view || (viewId !== undefined && view.id !== viewId)) return false;
  view.close(true);
  return true;
}

/** Ends everything for a household: Ring was disconnected, or a camera was taken off the wall screen. */
export function stopAllRingViews(householdId: number): void {
  stopRingView(householdId, "wall");
  stopRingView(householdId, "app");
}

export function openRingViewCount(): number {
  return open.size;
}

interface SignalMessage { method?: unknown; body?: Record<string, unknown> | null }

/**
 * Starts a live view of one camera. `cameraId` is Ring's id and must come
 * from the server's own records, never from the browser. Resolves once Ring
 * has answered; the view then stays up until stopRingView or `maxMs`.
 */
export async function startRingView(input: {
  householdId: number;
  source: RingViewSource;
  cameraId: string;
  offer: unknown;
  store: RingTokenStore;
  maxMs?: number;
  answerTimeoutMs?: number;
  /** Aborted when whoever asked has gone away: the view is ended instead of running with nobody watching. */
  signal?: AbortSignal;
}): Promise<RingViewStarted> {
  const offer = checkViewOffer(input.offer);
  if (!/^\d{1,20}$/.test(input.cameraId)) throw new RingViewError("bad_offer", "bad camera id");
  const key = slot(input.householdId, input.source);
  // One at a time: a new view replaces the old one.
  open.get(key)?.close(true);

  let ticket: string;
  try {
    ticket = await fetchRingLiveTicket(input.householdId, input.store);
  } catch (error) {
    throw new RingViewError(error instanceof RingError ? error.problem : "unavailable", "no ticket");
  }
  if (input.signal?.aborted) throw new RingViewError("unavailable", "nobody is waiting");
  // Again, for a view that started while the ticket was being fetched.
  open.get(key)?.close(true);

  const viewId = randomBytes(18).toString("base64url");
  const dialogId = randomUUID();
  const doorbotId = Number(input.cameraId);
  const maxMs = input.maxMs ?? RING_VIEW_MS;
  const url = `${ringSignalBase()}/ws?api_version=4.0&auth_type=ring_solutions&client_id=ring_site-${randomUUID()}&token=${encodeURIComponent(ticket)}`;

  return new Promise<RingViewStarted>((resolve, reject) => {
    let sessionId: string | null = null;
    let answered = false;
    let replied = false;
    let closed = false;
    const candidates: RingViewCandidate[] = [];
    let ping: ReturnType<typeof setInterval> | undefined;
    let endTimer: ReturnType<typeof setTimeout> | undefined;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;

    // Node's WebSocket takes request headers as an extra option. Ring closes the socket at once without a User-Agent.
    const socket = new (WebSocket as unknown as new (url: string, options: { headers: Record<string, string> }) => WebSocket)(url, {
      headers: { "User-Agent": RING_APP_USER_AGENT },
    });

    const send = (method: string, body: Record<string, unknown> = {}) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      try {
        socket.send(JSON.stringify({ method, dialog_id: dialogId, body: { ...body, doorbot_id: doorbotId, ...(sessionId ? { session_id: sessionId } : {}) } }));
      } catch {
        // The socket went away; its close handler tidies up.
      }
    };

    const close = (tellRing: boolean, problem?: RingViewProblem) => {
      if (closed) return;
      closed = true;
      clearInterval(ping);
      clearTimeout(endTimer);
      clearTimeout(graceTimer);
      clearTimeout(answerTimer);
      if (open.get(key)?.id === viewId) open.delete(key);
      if (tellRing) send("close", { reason: { code: 0, text: "" } });
      try {
        socket.close();
      } catch {
        // Already closed.
      }
      input.signal?.removeEventListener("abort", onAbort);
      if (!replied) {
        replied = true;
        reject(new RingViewError(problem ?? "unavailable", "view ended before it started"));
      }
    };
    const onAbort = () => close(true, "unavailable");
    input.signal?.addEventListener("abort", onAbort, { once: true });

    const answerTimer = setTimeout(() => close(true, "no_answer"), input.answerTimeoutMs ?? RING_VIEW_ANSWER_TIMEOUT_MS);
    open.set(key, { id: viewId, close: tellRing => close(tellRing) });

    // An unhandled "error" on a socket would take the whole server down.
    socket.addEventListener("error", () => close(false, "unavailable"));
    socket.addEventListener("close", () => close(false, answered ? undefined : "camera_refused"));
    socket.addEventListener("open", () => {
      send("live_view", { stream_options: { audio_enabled: false, video_enabled: true }, sdp: offer, type: "offer" });
      // The offer already lists this browser's network candidates; Ring's own apps also send each one, so do the same.
      for (const line of offer.match(/^a=candidate:.*$/gm) ?? []) {
        send("ice", { ice: line.slice(2).trim(), mlineindex: 0 });
      }
    });
    socket.addEventListener("message", event => {
      if (closed || typeof event.data !== "string" || event.data.length > 100_000) return;
      let message: SignalMessage;
      try {
        message = JSON.parse(event.data) as SignalMessage;
      } catch {
        return;
      }
      const body = message.body ?? {};
      switch (message.method) {
        case "session_created":
          if (typeof body.session_id === "string" && body.session_id.length < 2048) sessionId = body.session_id;
          return;
        case "ice":
          if (typeof body.ice === "string" && body.ice.length < 500 && candidates.length < MAX_CANDIDATES) {
            candidates.push({ candidate: body.ice, sdpMLineIndex: Number(body.mlineindex) === 0 ? 0 : 0 });
          }
          return;
        case "notification":
          // As both libraries do once the camera is up.
          if (body.text === "camera_connected") send("camera_options", { stealth_mode: false });
          return;
        case "sdp": {
          if (answered || typeof body.sdp !== "string" || body.sdp.length > MAX_OFFER_CHARS * 2) return;
          if (!answerIsVideoOnly(body.sdp)) {
            close(true, "camera_refused");
            return;
          }
          answered = true;
          clearTimeout(answerTimer);
          const answer = fixViewAnswer(body.sdp);
          // Needed for the view to last past about a minute, then a ping every few seconds.
          send("activate_session");
          ping = setInterval(() => send("ping"), PING_MS);
          const endsAt = Date.now() + maxMs;
          endTimer = setTimeout(() => close(true), maxMs);
          const reply = () => {
            if (replied) return;
            replied = true;
            resolve({ viewId, answer, candidates: [...candidates], endsAt });
          };
          if (/^a=candidate:/m.test(answer)) reply();
          else graceTimer = setTimeout(reply, CANDIDATE_GRACE_MS);
          return;
        }
        case "close":
          close(false, "camera_refused");
          return;
        default:
      }
    });
  });
}

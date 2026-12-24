// Where the screen's speech is asked for (lib/kioskAudio.ts, lib/deviceSpeech.ts).
// The kitchen wall screen speaks through /api/kiosk/voice/*. The gym screen
// (pages/WorkoutScreen.tsx) speaks through /api/kiosk/gym/voice/*, in its own
// voice and style (Settings → Wall screen → Screens), and those routes only
// ever say a kid's congratulations (api-server routes/kioskGymSpeech.ts): its
// check knows none of the server's fixed wording, so the gym never lets a
// device voice say a line without asking it.
//
// One paired browser can switch between the two without a reload
// (pages/KioskEntry.tsx rechecks its role every minute), so a change drops
// what was cleared, remembered or chosen for the other.

export interface KioskSpeechRoutes {
  /** GET ?timezone=: the voice choice (`tablet`, `style`, `sound`, hype `cheers`). */
  choice: string;
  /** POST {text}: one part's audio, streamed as raw PCM. */
  stream: string;
  /** POST {text}: whether a voice the server didn't make may say exactly this line. */
  check: string;
  /** The server's own fixed wording (lib/kioskOwnLines.ts) may be said by a device voice without asking. */
  ownLinesFree: boolean;
}

export const KITCHEN_SPEECH: KioskSpeechRoutes = Object.freeze({
  choice: "/api/kiosk/voice/speech",
  stream: "/api/kiosk/voice/speak-stream",
  check: "/api/kiosk/voice/speak-check",
  ownLinesFree: true,
});

export const GYM_SPEECH: KioskSpeechRoutes = Object.freeze({
  choice: "/api/kiosk/gym/voice/speech",
  stream: "/api/kiosk/gym/voice/speak-stream",
  check: "/api/kiosk/gym/voice/speak-check",
  ownLinesFree: false,
});

let routes: KioskSpeechRoutes = KITCHEN_SPEECH;
const listeners = new Set<() => void>();

/** The routes speech uses now: the kitchen's unless the gym screen is showing. */
export function speechRoutes(): KioskSpeechRoutes {
  return routes;
}

/** Switches speech to these routes (the gym screen while it shows; the kitchen's again after). */
export function setSpeechRoutes(next: KioskSpeechRoutes): void {
  if (next === routes) return;
  routes = next;
  for (const listener of listeners) listener();
}

/** Calls `listener` after every switch; returns a function that stops it. */
export function onSpeechRoutesChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// "Show me the sport court": opening a camera's live view on the wall screen
// by voice. Pattern-matched only; the AI step has no camera tool.
//
// A phrase counts only when it starts with a "show me" kind of cue AND names
// a camera a parent allowed on the wall screen (or says "camera"). So "show
// me the calendar" is still the calendar, and nothing heard in passing can
// open a camera nobody switched on. This file only decides WHICH allowed
// camera was meant; routes/kioskRing.ts checks again when the screen opens it.

import { placeFit } from "./musicPlaces";
import { pickSoundAlike } from "./soundAlike";

export interface VoiceCamera {
  /** The random key the screen opens it with. */
  key: string;
  /** What to show and say. */
  name: string;
  /** Other names it answers to (Ring's own name, when the family gave it another). */
  otherNames?: string[];
  kind: "doorbell" | "camera";
}

export type CameraVoiceAction = { type: "camera.show"; cameras: { key: string; name: string }[] };

const CUE = /^(?:(?:can|could|will|would) (?:you|i|we) |i (?:want|wanna|would like|need) to |let me |let's |lets )?(?:please )?(show(?: me| us)?|pull up|bring up|put up|put on|open(?: up)?|see|look at|check(?: on)?|view|watch|what's happening (?:in|at|on)|whats happening (?:in|at|on)|who's at|whos at|who is at)\b ?(.*)$/;
/** Words that mean "a camera" without naming one. */
const CAMERA_WORDS = /\b(?:ring|cameras?|cams?|video|feed|live view|live)\b/g;
const SAID_CAMERA = /\b(?:cameras?|cams?)\b/;
const SMALL_WORDS = /\b(?:the|a|an|my|our|in|at|on|of|from|for|to|please|now|right|again|me|us|up|is|what's|whats|happening|going|out|outside|screen)\b/g;

/** Cheap test for the route: is it worth loading the allowed cameras for this? */
export function mightBeAboutCameras(text: string): boolean {
  return CUE.test(text.trim());
}

const tidy = (text: string) => text.replace(/\s+/g, " ").trim();
/** A camera's name without the word "camera" ("Sport Court Cam" is the sport court). */
const bare = (name: string) => tidy(name.toLowerCase().replace(CAMERA_WORDS, " ")) || name;

function fitOf(said: string, camera: VoiceCamera): "exact" | "partial" | null {
  let best: "exact" | "partial" | null = null;
  for (const name of [camera.name, ...(camera.otherNames ?? [])]) {
    const fit = placeFit(said, bare(name));
    if (fit === "exact") return "exact";
    if (fit) best = fit;
  }
  return best;
}

const shown = (cameras: VoiceCamera[]): CameraVoiceAction => ({ type: "camera.show", cameras: cameras.map(({ key, name }) => ({ key, name })) });

/**
 * `text` is a normalized transcript (lib/voiceCommands.ts). Returns null when
 * this isn't about a camera, so the other patterns get their turn. One
 * camera in the answer opens it; several ("the cabin" has two) make the
 * screen ask which; none (only when "camera" was said) is a polite no.
 */
export function parseCameraPhrase(text: string, cameras: VoiceCamera[]): CameraVoiceAction | null {
  const match = CUE.exec(text.trim());
  if (!match) return null;
  const rest = match[2] ?? "";
  const saidCamera = SAID_CAMERA.test(rest);
  const place = tidy(rest.replace(CAMERA_WORDS, " ").replace(SMALL_WORDS, " "));

  if (!place) {
    // "Show me the cameras": whichever are allowed. Without the word, it isn't about cameras.
    return saidCamera ? shown(cameras) : null;
  }
  if (cameras.length === 0) return saidCamera ? shown([]) : null;

  // "The doorbell" and "the front door" mean the doorbell camera, whatever it's called.
  if (/^(?:door ?bell|front door ?bell)$/.test(place)) {
    const doorbells = cameras.filter(camera => camera.kind === "doorbell");
    if (doorbells.length) return shown(doorbells);
  }
  const fits = cameras.map(camera => ({ camera, fit: fitOf(place, camera) })).filter(entry => entry.fit);
  const exact = fits.filter(entry => entry.fit === "exact");
  if (exact.length) return shown(exact.map(entry => entry.camera));
  if (fits.length) return shown(fits.map(entry => entry.camera));
  if (/^front door$/.test(place)) {
    const doorbells = cameras.filter(camera => camera.kind === "doorbell");
    if (doorbells.length === 1) return shown(doorbells);
  }
  // Misheard ("the sporkord camera"): only when "camera" was said, so an ordinary "show me…" isn't taken over.
  if (saidCamera) {
    const heard = pickSoundAlike(place, cameras, camera => bare(camera.name));
    if (heard.kind === "match") return shown([heard.item]);
    if (heard.kind === "ambiguous") return shown(heard.options);
    return shown([]);
  }
  return null;
}

export function cameraReply(action: CameraVoiceAction): string {
  if (action.cameras.length === 0) return "I can't show that camera here. A parent can allow cameras for this screen in the HomeHub app.";
  if (action.cameras.length === 1) return `Here's the ${bare(action.cameras[0].name)} camera.`;
  return `There are ${action.cameras.length}. Tap the one you want.`;
}

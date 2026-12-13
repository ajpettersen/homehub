// "Show me the sport court": opening a camera's live view on the wall screen
// by voice. Pattern-matched only; the AI step has no camera tool.
//
// A phrase counts only when it has a "show me" kind of cue AND names a camera
// a parent allowed on the wall screen (or says "camera"). So "show me the
// calendar" is still the calendar, and nothing heard in passing can open a
// camera nobody switched on. "Show it again" means the camera this screen
// showed in the last few minutes. This file only decides WHICH allowed
// camera was meant; routes/kioskRing.ts checks again when the screen opens it.
//
// Something that is plainly about a camera but names none that's allowed
// gets a plain answer with the allowed names, rather than going to the AI
// step (which can only say no).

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

/**
 * `cameras` empty with `offer`: nothing was opened; `offer` is the allowed
 * cameras' names, for the answer ("I can show the sport court…").
 */
export type CameraVoiceAction = { type: "camera.show"; cameras: { key: string; name: string }[]; offer?: string[]; named?: boolean };

/** "Okay, now show me…": words before the ask that mean nothing. */
const LEAD = /^(?:(?:okay|ok|now|and|so|then|hey|please|well|alright|all right|um|uh) )+/;
const ASK = "(?:(?:can|could|will|would) (?:you|i|we) |i (?:want|wanna|would like|need) to |let me |let's |lets )?(?:please )?";
/** Cues that mean "show me" by themselves. */
const STRONG = "show(?: me| us)?|pull up|bring up|put up|open(?: up)?|see|look at|check(?: on)?|view|watch"
  + "|(?:what's|whats|what is) (?:happening|going on) (?:in|at|on|with|out)"
  + "|(?:who's|whos|who is) (?:in|at|on|out)"
  + "|is (?:there )?(?:anyone|anybody|someone|somebody) (?:out )?(?:in|at|on|by)";
/** Cues that mean plenty of other things ("put on some music"): they also need "camera", "back" or "again". */
const WEAK = "put on|put|bring|turn on|switch on|go back to|go to|back to|get";
/** "Play" is music's word: it's a camera only with "video", "ring", "camera" or "feed" AND an allowed camera's name ("play the video on ring on the cabin lake side"). */
const PLAY = "play|start|run";
const CUE = new RegExp(`^${ASK}(?:(${STRONG})|(${WEAK})|(${PLAY}))\\b ?(.*)$`);
const SAID_VIDEO = /\b(?:ring|cameras?|cams?|video|feed|live view)\b/;
/** Words that mean "a camera" without naming one. */
const CAMERA_WORDS = /\b(?:ring|cameras?|cams?|video|feed|live view|live)\b/g;
const SAID_CAMERA = /\b(?:cameras?|cams?)\b/;
const SAID_RING = /\b(?:ring|cameras?|cams?)\b/;
const SAID_AGAIN = /\b(?:again|back|(?:1|one) more time|once more)\b/;
const SMALL_WORDS = /\b(?:the|a|an|my|our|in|at|on|of|from|for|to|please|now|right|again|me|us|up|is|what's|whats|happening|going|out|outside|screen|back|1|one|once|more|time|there|here|with)\b/g;
/**
 * Places a camera looks at ("show me the driveway"): asked for with a "show
 * me" cue but matching no allowed camera, they get "that camera isn't on the
 * wall screen". A fixed list, never the household's other Ring cameras, so the
 * answer is the same whether such a camera exists or not.
 */
const CAMERA_PLACE = /^(?:(?:cabin|house|home|lake|front|side|garage|basement|kids|baby's|babys|baby)\s)*(?:drive ?way|garage(?: door)?|yard|back ?yard|front yard|side yard|porch|deck|patio|(?:front|side|garage|patio|deck) door|door ?bell|gate|dock|lake ?side|lake|nursery|baby room|basement|garden|pool|shed|barn|mailbox|street|walkway|sidewalk|entry(?: ?way)?|mudroom|alley)$/;
/** "Open the garage" isn't a request to look at it. */
const LOOK = /^(?:show|pull up|bring up|put up|see|look at|check|view|watch|what|who|is )/;

/** "Show it again": the one that was just up. */
const IT = /^(?:it|that|that 1|that one|this|this 1|this one|them|same|same 1|same one|last 1|last one)?$/;

/** Did this sound like it's about a camera? Only then are the allowed cameras' names given to the AI step. */
export function mightBeAboutCameras(text: string): boolean {
  const said = text.trim().replace(LEAD, "");
  return CUE.test(said) || SAID_RING.test(said);
}

const tidy = (text: string) => text.replace(/\s+/g, " ").trim();
/** A camera's name without the word "camera" ("Sport Court Cam" is the sport court). */
const bare = (name: string) => tidy(name.toLowerCase().replace(CAMERA_WORDS, " ")) || name;

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

function fitOf(said: string, camera: VoiceCamera): "exact" | "partial" | null {
  let best: "exact" | "partial" | null = null;
  for (const name of [camera.name, ...(camera.otherNames ?? [])]) {
    const fit = placeFit(said, bare(name));
    if (fit === "exact") return "exact";
    if (fit) best = fit;
    // "Lake side" is "Lakeside", and "the cabin lake side" still means a camera called "Lakeside".
    const heard = squash(said);
    const called = squash(bare(name));
    if (heard && heard === called) return "exact";
    if (called.length >= 4 && heard.length >= 4 && (heard.includes(called) || called.includes(heard))) best ??= "partial";
  }
  return best;
}

const shown = (cameras: VoiceCamera[]): CameraVoiceAction => ({ type: "camera.show", cameras: cameras.map(({ key, name }) => ({ key, name })) });
/** About a camera, but none that's allowed: say which ones are. */
const none = (cameras: VoiceCamera[], named = false): CameraVoiceAction => ({ type: "camera.show", cameras: [], offer: cameras.slice(0, 8).map(camera => camera.name), ...(named ? { named } : {}) });

/**
 * `text` is a normalized transcript (lib/voiceCommands.ts). Returns null when
 * this isn't about a camera, so the other patterns get their turn. One
 * camera in the answer opens it; several ("the cabin" has two) make the
 * screen ask which; none (only when "camera" was said) is a plain answer
 * with the allowed names. `lastKey` is the camera this screen showed in the
 * last few minutes, for "show it again".
 */
export function parseCameraPhrase(text: string, cameras: VoiceCamera[], lastKey: string | null = null): CameraVoiceAction | null {
  const said = text.trim().replace(LEAD, "");
  const match = CUE.exec(said);
  // No cue: only "sport court camera", "the cameras", "sport court again".
  const rest = match ? match[4] ?? "" : said;
  const saidCamera = SAID_CAMERA.test(rest);
  const saidAgain = SAID_AGAIN.test(rest) || /\bback\b/.test(match?.[2] ?? "");
  if (!match && !saidCamera && !saidAgain) return null;
  // "Put on…", "turn on…", "go to…" are about a camera only with one of those words.
  if (match?.[2] && !saidCamera && !saidAgain && !SAID_VIDEO.test(rest)) return null;
  const strong = Boolean(match?.[1]);
  // "Play…" belongs to music unless it says "video", "ring" or "camera", and then only for a camera that's allowed.
  const play = Boolean(match?.[3]);
  if (play && !SAID_VIDEO.test(rest)) return null;
  const place = tidy(rest.replace(CAMERA_WORDS, " ").replace(SMALL_WORDS, " "));

  if (play) {
    if (place === "") return SAID_CAMERA.test(rest) && cameras.length ? shown(cameras) : null;
    const named = cameras.map(camera => ({ camera, fit: fitOf(place, camera) })).filter(entry => entry.fit);
    const whole = named.filter(entry => entry.fit === "exact");
    if (whole.length) return shown(whole.map(entry => entry.camera));
    return named.length ? shown(named.map(entry => entry.camera)) : null;
  }
  if (IT.test(place)) {
    // "Show it again", "bring it back", "show me again": the one that was just up, if it's still allowed.
    const last = lastKey ? cameras.find(camera => camera.key === lastKey) : undefined;
    // "Watch this" or "open it" heard in passing isn't enough: it needs "again"/"back", or a plain "show it".
    const showIt = /^(?:show|pull up|bring up|put up)/.test(match?.[1] ?? "");
    if (match && last && (saidAgain || (place && showIt))) return shown([last]);
    // "Show me the cameras", "show me Ring": whichever are allowed. Without such a word, it isn't about cameras.
    // With no cue at all, only "cameras" / "the cameras".
    const saidAll = match ? saidCamera || (strong && SAID_RING.test(rest)) : /\bcameras\b/.test(rest) && !saidAgain;
    if (place === "" && saidAll) return cameras.length ? shown(cameras) : none(cameras);
    return null;
  }
  // "Show me the driveway" for a camera that isn't allowed here (or doesn't exist): say so, and how it's turned on.
  const lookedFor = Boolean(match?.[1]) && LOOK.test(match?.[1] ?? "") && CAMERA_PLACE.test(place);
  if (cameras.length === 0) return match && (saidCamera || lookedFor) ? none(cameras, place !== "") : null;

  // "The doorbell" and "the front door" mean the doorbell camera, whatever it's called.
  if (/^(?:door ?bell|front door ?bell)$/.test(place)) {
    const doorbells = cameras.filter(camera => camera.kind === "doorbell");
    if (doorbells.length) return shown(doorbells);
  }
  const fits = cameras.map(camera => ({ camera, fit: fitOf(place, camera) })).filter(entry => entry.fit);
  const exact = fits.filter(entry => entry.fit === "exact");
  if (exact.length) return shown(exact.map(entry => entry.camera));
  // Without a cue ("sport court camera"), only its whole name counts.
  if (!match) return null;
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
    return none(cameras, true);
  }
  return lookedFor ? none(cameras, true) : null;
}

const orList = (names: string[]) => names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;

export function cameraReply(action: CameraVoiceAction): string {
  if (action.cameras.length === 0) {
    const names = (action.offer ?? []).map(name => `the ${bare(name)}`);
    if (action.named) {
      const off = "That camera isn't on the wall screen. A parent can turn it on in the HomeHub app.";
      return names.length ? `${off} I can show ${orList(names)}.` : off;
    }
    if (names.length === 0) return "I can't show that camera here. A parent can allow cameras for this screen in the HomeHub app.";
    if (names.length === 1) return `I can show ${names[0]} here. Say "show me ${names[0]}".`;
    return `I can show ${orList(names)} here. Say "show me" and the one you want.`;
  }
  if (action.cameras.length === 1) return `Here's the ${bare(action.cameras[0].name)} camera.`;
  return `There are ${action.cameras.length}. Tap the one you want.`;
}

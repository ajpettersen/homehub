// Home check walk-through: picks stills out of a video in the browser, so the
// video itself never leaves the phone. Each still is drawn small (which also
// leaves behind the location a phone writes into a video) and sent on its own.
// Server: api-server lib/homeCheckPlans.ts.
import { HomeCheckApiError } from "@/lib/homeCheck";
import { WALK_MIN_SECONDS, sharpness, smallSize, stillSlots } from "@/lib/homeCheckRules";

export interface Still {
  /** A JPEG data URL. */
  image: string;
  /** Seconds into the video. */
  at: number;
}

const STILL_CHARS = Math.floor(480 * 1024 * 4 / 3);
const sleep = (ms: number) => new Promise<void>(resolve => window.setTimeout(resolve, ms));

function once(video: HTMLVideoElement, event: string, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => { cleanup(); resolve(); };
    const fail = () => { cleanup(); reject(new Error(event)); };
    const timer = window.setTimeout(fail, ms);
    const cleanup = () => {
      window.clearTimeout(timer);
      video.removeEventListener(event, done);
      video.removeEventListener("error", fail);
    };
    video.addEventListener(event, done);
    video.addEventListener("error", fail);
  });
}

async function seek(video: HTMLVideoElement, seconds: number): Promise<void> {
  const landed = once(video, "seeked", 8000);
  video.currentTime = seconds;
  await landed;
  // The picture for the new moment is painted a beat after "seeked".
  const painted = "requestVideoFrameCallback" in video
    ? new Promise<void>(resolve => (video as HTMLVideoElement & { requestVideoFrameCallback: (done: () => void) => void }).requestVideoFrameCallback(() => resolve()))
    : sleep(60);
  await Promise.race([painted, sleep(150)]);
}

/** A video recorded in the browser can say it has no length until its end is looked for. */
async function lengthOf(video: HTMLVideoElement): Promise<number> {
  if (Number.isFinite(video.duration)) return video.duration;
  const found = once(video, "durationchange", 8000).catch(() => undefined);
  video.currentTime = 1e7;
  await found;
  return Number.isFinite(video.duration) ? video.duration : 0;
}

const cantRead = () => new HomeCheckApiError("This browser couldn't read that video. Try one filmed with your phone's camera.", 0);

/**
 * Up to `max` stills from a walk-through video, spread along it, the sharper
 * of two moments in each stretch. `onProgress` hears how far along it is.
 * Throws a HomeCheckApiError with words for the person.
 */
export async function stillsFromVideo(file: File, max: number, onProgress: (done: number, total: number) => void): Promise<Still[]> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  const full = document.createElement("canvas");
  const tiny = document.createElement("canvas");
  try {
    const ready = once(video, "loadedmetadata", 20_000);
    video.src = url;
    video.load();
    await ready.catch(() => { throw cantRead(); });
    // Some phones won't paint a frame for a video that has never played.
    await video.play().then(() => video.pause(), () => undefined);
    const duration = await lengthOf(video);
    const slots = stillSlots(duration, max);
    if (!slots.length) {
      throw duration > 0 && duration < WALK_MIN_SECONDS
        ? new HomeCheckApiError("That video is too short. Film for at least half a minute.", 0)
        : cantRead();
    }
    const size = smallSize(video.videoWidth, video.videoHeight);
    if (Math.min(size.width, size.height) < 64) throw cantRead();
    full.width = size.width;
    full.height = size.height;
    tiny.width = 96;
    tiny.height = Math.max(3, Math.round(96 * size.height / size.width));
    const big = full.getContext("2d");
    const little = tiny.getContext("2d", { willReadFrequently: true });
    if (!big || !little) throw cantRead();

    const stills: Still[] = [];
    let failures = 0;
    for (const [index, moments] of slots.entries()) {
      let best: (Still & { sharp: number }) | null = null;
      for (const moment of moments) {
        try {
          await seek(video, moment);
        } catch {
          // One moment that won't load is skipped; a video that won't seek at all is given up on.
          if (++failures > 6 && !stills.length) throw cantRead();
          continue;
        }
        little.drawImage(video, 0, 0, tiny.width, tiny.height);
        const { sharp, light } = sharpness(little.getImageData(0, 0, tiny.width, tiny.height).data, tiny.width, tiny.height);
        // A black frame (lens covered, or a frame the browser couldn't decode) shows nothing.
        if (light < 6 || (best && sharp <= best.sharp)) continue;
        big.drawImage(video, 0, 0, size.width, size.height);
        let image = "";
        for (const quality of [0.8, 0.65, 0.5]) {
          image = full.toDataURL("image/jpeg", quality);
          if (image.length <= STILL_CHARS) break;
        }
        if (image.startsWith("data:image/jpeg") && image.length <= STILL_CHARS) best = { image, at: Math.round(moment), sharp };
      }
      if (best) stills.push({ image: best.image, at: best.at });
      onProgress(index + 1, slots.length);
    }
    return stills;
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
    full.width = 0;
    tiny.width = 0;
  }
}

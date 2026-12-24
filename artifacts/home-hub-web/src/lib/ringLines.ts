// Home's "At the door" card, condensed (owner, 2026-12-23: "ring recent motion
// should be super condensed on home app"): one short line per camera with its
// latest ring or motion and today's count ("Driveway · motion 6:12 PM · 4
// today"), cameras that rang today first; an offline camera or a low battery
// stays on its line, in red. The whole list of rings and motion is one tap
// away. Pure (devices, events and the clock in, lines out), so
// test/ring-lines.test.mjs can check it.

export type RingLineKind = "doorbell" | "camera" | "chime";
export interface RingLineDevice { name: string; kind: RingLineKind; battery: number | null; online: boolean | null }
export interface RingLineEvent { at: string; device: string; deviceKind: RingLineKind; kind: "ding" | "motion" }

/** A battery at or under this is shown in red. */
export const LOW_BATTERY = 20;
/** Ring's history gives HomeHub this many events per camera: when they're all today, there may be more. */
export const PER_CAMERA_HISTORY = 20;

export interface RingLine {
  name: string;
  kind: RingLineKind;
  /** The newest ring or motion listed for it. */
  latest: { kind: "ding" | "motion"; at: Date } | null;
  /** The newest ring today, if it rang today. */
  ringAt: Date | null;
  /** The newest motion today. */
  motionAt: Date | null;
  ringsToday: number;
  motionToday: number;
  /** Every listed event of this camera is today and there are a lot: the counts may be short ("20+"). */
  more: boolean;
  trouble: "offline" | "battery" | null;
  battery: number | null;
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** One line per doorbell or camera (and a chime only when it's offline or low), in the order to show them. */
export function ringLines(devices: RingLineDevice[], events: RingLineEvent[], now: Date = new Date()): RingLine[] {
  const lines = new Map<string, RingLine & { older: boolean; listed: number }>();
  const lineFor = (name: string, kind: RingLineKind) => {
    let line = lines.get(name);
    if (!line) {
      line = { name, kind, latest: null, ringAt: null, motionAt: null, ringsToday: 0, motionToday: 0, more: false, trouble: null, battery: null, older: false, listed: 0 };
      lines.set(name, line);
    }
    return line;
  };
  for (const device of devices) {
    const trouble = device.online === false ? "offline" : device.battery !== null && device.battery <= LOW_BATTERY ? "battery" : null;
    if (device.kind === "chime" && !trouble) continue;
    const line = lineFor(device.name, device.kind);
    line.trouble = trouble;
    line.battery = device.battery;
  }
  for (const event of events) {
    const at = new Date(event.at);
    if (Number.isNaN(at.getTime())) continue;
    const line = lineFor(event.device, event.deviceKind);
    line.listed += 1;
    if (!line.latest || at > line.latest.at) line.latest = { kind: event.kind, at };
    if (!sameDay(at, now)) { line.older = true; continue; }
    if (event.kind === "ding") {
      line.ringsToday += 1;
      if (!line.ringAt || at > line.ringAt) line.ringAt = at;
    } else {
      line.motionToday += 1;
      if (!line.motionAt || at > line.motionAt) line.motionAt = at;
    }
  }
  const result = [...lines.values()].map(({ older, listed, ...line }) => ({ ...line, more: !older && listed >= PER_CAMERA_HISTORY }));
  // Rang today first (newest ring first), then the newest anything, then the quiet ones by name.
  return result.sort((a, b) =>
    (b.ringAt?.getTime() ?? -1) - (a.ringAt?.getTime() ?? -1)
    || (b.latest?.at.getTime() ?? -1) - (a.latest?.at.getTime() ?? -1)
    || a.name.localeCompare(b.name));
}

function clock(at: Date, locale?: string): string {
  return at.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
}

/** "yesterday 9:40 PM", "Mon 9:40 PM" (this past week), "Dec 18" (before that). */
function whenBefore(at: Date, now: Date, locale?: string): string {
  const startOf = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(at)) / 86_400_000);
  if (days === 1) return `yesterday ${clock(at, locale)}`;
  if (days > 1 && days < 7) return `${at.toLocaleDateString(locale, { weekday: "short" })} ${clock(at, locale)}`;
  return at.toLocaleDateString(locale, { month: "short", day: "numeric" });
}

/** What happened at it, after its name: "rang 6:14 PM · 2 rings, 4 motion today", "motion 6:12 PM · 4 today". */
export function ringLineText(line: RingLine, now: Date = new Date(), locale?: string): string {
  const plus = line.more ? "+" : "";
  if (line.ringAt) {
    const counts = [
      line.ringsToday > 1 || line.more ? `${line.ringsToday}${plus} rings` : null,
      line.motionToday > 0 ? `${line.motionToday}${plus} motion` : null,
    ].filter(Boolean);
    return `rang ${clock(line.ringAt, locale)}${counts.length > 0 ? ` · ${counts.join(", ")} today` : ""}`;
  }
  if (line.motionAt) {
    return `motion ${clock(line.motionAt, locale)}${line.motionToday > 1 || line.more ? ` · ${line.motionToday}${plus} today` : ""}`;
  }
  if (line.latest) return `${line.latest.kind === "ding" ? "rang" : "motion"} ${whenBefore(line.latest.at, now, locale)}`;
  return "nothing lately";
}

/** The red part, if any: "offline", "battery 15%". */
export function ringLineTrouble(line: RingLine): string | null {
  if (line.trouble === "offline") return "offline";
  if (line.trouble === "battery") return `battery ${line.battery}%`;
  return null;
}

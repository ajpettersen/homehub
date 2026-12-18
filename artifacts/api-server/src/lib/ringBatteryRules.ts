// Ring camera batteries: when a camera is "low", with no database or
// network, so test:ring-battery can pin it down. lib/ringBatteryWatch.ts
// applies it to what Ring's device list says.
//
// A low spell starts when a battery camera reads LOW_AT or less and ends
// when it reads OK_AT or more (a charge or a fresh battery), so a camera
// wobbling around 20% in the cold can't start a new spell, and a new alert,
// every few hours. Between the two nothing changes. Only battery devices:
// a wired one (no battery reading) never has a spell, nor one that reads 100
// all the time. A camera that goes offline while low "may be dead"; that is
// the same spell, not a new one.

export const LOW_AT = 20;
export const OK_AT = 40;

/** One device from Ring's list, as this needs it. `key` is a keyed hash of Ring's id, never the id. */
export interface BatteryDevice {
  key: string;
  name: string;
  kind: "doorbell" | "camera" | "chime";
  battery: number | null;
  online: boolean | null;
}

/** A camera in a low spell: its last reading, and whether it went offline while low. */
export interface LowBattery {
  key: string;
  name: string;
  /** The last percent Ring gave (null if it stopped saying while offline). */
  percent: number | null;
  dead: boolean;
}

/**
 * Which cameras are low after this reading, given which were low before (by
 * key). A camera Ring no longer lists, or one that stopped reporting a
 * battery while online, isn't low any more.
 */
export function nextLowBatteries(before: ReadonlyMap<string, Pick<LowBattery, "percent" | "dead">>, devices: BatteryDevice[]): LowBattery[] {
  const lows: LowBattery[] = [];
  const seen = new Set<string>();
  for (const device of devices) {
    if (device.kind === "chime" || seen.has(device.key)) continue;
    seen.add(device.key);
    const was = before.get(device.key);
    const offline = device.online === false;
    if (was) {
      if (device.battery === null) {
        // Offline with no reading: likely flat. Online with none: it's on a wire now.
        if (offline) lows.push({ key: device.key, name: device.name, percent: was.percent, dead: true });
        continue;
      }
      if (device.battery >= OK_AT) continue;
      lows.push({ key: device.key, name: device.name, percent: device.battery, dead: offline });
      continue;
    }
    if (device.battery !== null && device.battery <= LOW_AT) {
      lows.push({ key: device.key, name: device.name, percent: device.battery, dead: offline });
    }
  }
  return lows;
}

// ── how a spell is kept: one Home → Activity row (kind ring.battery-low) ─────

/** The row's `detail`: "15" while low, "dead:15" (or "dead") once it's offline. */
export function batteryDetail(low: Pick<LowBattery, "percent" | "dead">): string {
  const percent = low.percent === null ? null : String(Math.max(0, Math.min(100, Math.round(low.percent))));
  if (low.dead) return percent === null ? "dead" : `dead:${percent}`;
  return percent ?? "dead";
}

export function parseBatteryDetail(detail: string | null): Pick<LowBattery, "percent" | "dead"> | null {
  const match = /^(dead)?(?::?(\d{1,3}))?$/.exec(detail ?? "");
  if (!match || (!match[1] && !match[2])) return null;
  const percent = match[2] === undefined ? null : Math.min(100, Number(match[2]));
  return { percent, dead: match[1] === "dead" || percent === null };
}

/** The row's group key: which camera, by its keyed hash. */
export const batteryGroupKey = (key: string) => `ring-battery:${key}`;
export function keyFromGroupKey(groupKey: string | null): string | null {
  const match = /^ring-battery:([A-Za-z0-9_-]{8,40})$/.exec(groupKey ?? "");
  return match ? match[1] : null;
}

// ── the words ────────────────────────────────────────────────────────────────

/** Ring's or the family's name for it, tidied for a sentence's start ("doorbell" → "Doorbell"). */
export function cameraName(name: string): string {
  const clean = name.replace(/\s+/g, " ").trim().slice(0, 40);
  return clean ? clean[0].toUpperCase() + clean.slice(1) : "A Ring camera";
}

/** Whether the name already says what it is ("Driveway Cam", "Doorbell"), so "camera" isn't said twice. */
export function namesItsKind(name: string): boolean {
  return /\b(cam|camera|cameras|doorbell|bell|doorbot|floodlight|spotlight|stick ?up)\b/i.test(name);
}

/** What to call it after its name: "camera", or nothing when the name already says ("Driveway Cam"). */
export function cameraNoun(name: string): "camera" | null {
  return namesItsKind(name) ? null : "camera";
}

/**
 * Home's row, after the name (`noun` from cameraNoun, kept as the row's
 * target): "camera battery 15%", "camera's battery may be dead".
 */
export function batteryRowText(noun: string | null, detail: string | null): string {
  const state = parseBatteryDetail(detail);
  const word = noun === "camera" ? "camera" : "";
  if (!state || state.dead) return word ? `${word}'s battery may be dead` : "battery may be dead";
  return `${word ? `${word} ` : ""}battery ${state.percent}%`;
}

/** The phone alert's words: "Front Door battery is low (15%). Charge it or swap the battery." */
export function batteryAlertWords(name: string, detail: string | null): { title: string; body: string } {
  const label = cameraName(name);
  const state = parseBatteryDetail(detail);
  if (!state || state.dead) {
    const whose = namesItsKind(label) ? `${label}'s` : `${label} camera's`;
    return { title: "Camera battery may be dead", body: `${whose} battery may be dead. Charge it or swap the battery.` };
  }
  return { title: "Camera battery low", body: `${label} battery is low (${state.percent}%). Charge it or swap the battery.` };
}

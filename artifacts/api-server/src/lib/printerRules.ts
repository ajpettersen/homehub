// The 3D printer (Bambu Lab P1S / P2S), watched only: the rules, with no
// database or network (test:printer). The wall tablet's app reads the printer
// over the home Wi-Fi (artifacts/wall-screen-android Printer*.java) and posts
// a small status to /api/relay/printer; HomeHub never sends the printer
// anything, and the tablet only ever asks it for its full status.
//
// - Everything the tablet says is untrusted text from a device on the Wi-Fi:
//   fixed words, whole numbers in range, a cleaned name, nothing else kept.
// - A print is known by when HomeHub first saw it going (`jobStartedAt`). Its
//   finish, failure and first call for help are each noted once. A printer
//   that was already done when HomeHub first looked was never seen going, so
//   nothing is noted, and a restart or reconnect finds the same print.
import { isIP } from "node:net";

/** How the tablet is getting on with the printer. */
export const PRINTER_LINKS = [
  /** Reading its status. */
  "ok",
  /** Looking for it, or connecting. */
  "looking",
  /** Not found, or it doesn't answer (often just switched off). */
  "unreachable",
  /** More than one printer on the Wi-Fi and no address to pick one. */
  "several",
  /** It refused the access code. */
  "code_refused",
  /** The code worked but it shares no status here. HomeHub stops there. */
  "no_status",
  /** What answered isn't a Bambu Lab printer HomeHub recognises, or isn't the same printer as before. */
  "certificate",
] as const;
export type PrinterLink = (typeof PRINTER_LINKS)[number];

export const PRINTER_STATES = ["idle", "preparing", "printing", "paused", "help", "finished", "failed", "cancelled"] as const;
export type PrinterState = (typeof PRINTER_STATES)[number];
const ACTIVE: ReadonlySet<string> = new Set<PrinterState>(["preparing", "printing", "paused", "help"]);

/** Why it stopped and needs a person. */
export const PRINTER_PROBLEMS = ["filament", "cover", "jam", "heat", "other"] as const;
export type PrinterProblem = (typeof PRINTER_PROBLEMS)[number];

/** Bambu's access code: 8 letters or digits on the printer's screen. A little slack in case a model differs. */
export function cleanAccessCode(value: unknown): string | "zeros" | null {
  if (typeof value !== "string") return null;
  const code = value.replace(/[\s-]/g, "");
  if (!/^[A-Za-z0-9]{6,16}$/.test(code)) return null;
  // The printer shows zeros until it has made one.
  return /^0+$/.test(code) ? "zeros" : code;
}

const PRIVATE_V4 = /^(10\.\d{1,3}|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}$/;

/** A home-network IPv4 address typed as numbers, never a name to look up. The tablet checks again. */
export function cleanPrinterAddress(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const address = value.trim();
  if (isIP(address) !== 4 || !PRIVATE_V4.test(address)) return null;
  const last = Number(address.split(".")[3]);
  return last === 0 || last === 255 ? null : address;
}

export const PRINTER_SERIAL = /^[0-9A-Z]{10,24}$/;

/** The file's name as Bambu Studio sent it: plain words, no links or markup, 60 characters. */
export function cleanPrintName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.slice(0, 400)
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}<>]/gu, " ")
    .replace(/(?:https?:\/\/|www\.)\S*/gi, " ")
    .replace(/(?:\.gcode)?\.(?:3mf|gcode|stl)\b/gi, "")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!name) return null;
  const letters = [...name];
  return letters.length > 60 ? `${letters.slice(0, 59).join("").trim()}…` : name;
}

export interface PrinterReport {
  link: PrinterLink;
  /** The serial number on the certificate the tablet checked; stored sealed the first time, never shown. */
  serial: string | null;
  /** null when the tablet has no reading. */
  reading: {
    state: PrinterState;
    percent: number | null;
    minutesLeft: number | null;
    layer: number | null;
    layers: number | null;
    problem: PrinterProblem | null;
    name: string | null;
    /** A short hash the tablet makes of the printer's own job id, so a second print isn't taken for the first. */
    job: string | null;
  } | null;
}

function whole(value: unknown, max: number): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max ? value : null;
}

/** The tablet's report, checked field by field; null when it isn't one. */
export function cleanPrinterReport(value: unknown): PrinterReport | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  const link = PRINTER_LINKS.find(item => item === body.link);
  if (!link) return null;
  const serial = link === "ok" && typeof body.serial === "string" && PRINTER_SERIAL.test(body.serial) ? body.serial : null;
  const state = link === "ok" ? PRINTER_STATES.find(item => item === body.state) : undefined;
  if (!state) return { link, serial, reading: null };
  const going = ACTIVE.has(state);
  const layers = going ? whole(body.layers, 100_000) : null;
  const layer = going ? whole(body.layer, 100_000) : null;
  return {
    link,
    serial,
    reading: {
      state,
      // Until it's printing, the printer still says the last print's numbers.
      percent: going && state !== "preparing" ? whole(body.percent, 100) : null,
      minutesLeft: going && state !== "preparing" ? whole(body.minutesLeft, 60 * 24 * 30) : null,
      layer: state === "preparing" ? null : layer,
      layers: state === "preparing" || !layers || (layer !== null && layer > layers) ? null : layers,
      problem: state === "help" ? PRINTER_PROBLEMS.find(item => item === body.problem) ?? "other" : null,
      name: going || state === "failed" ? cleanPrintName(body.name) : null,
      job: typeof body.job === "string" && /^[0-9a-f]{16}$/.test(body.job) ? body.job : null,
    },
  };
}

/** printer_status, without its household. */
export interface PrinterStatus {
  link: string;
  reportedAt: Date;
  state: string | null;
  stateAt: Date | null;
  percent: number | null;
  minutesLeft: number | null;
  layer: number | null;
  layers: number | null;
  problem: string | null;
  printName: string | null;
  jobKey: string | null;
  jobStartedAt: Date | null;
  jobEndedAt: Date | null;
  finishedAt: Date | null;
  failedAt: Date | null;
  helpAt: Date | null;
}

/** Back to printing this soon after "done", with nothing saying it's another print: the same one flickering. */
export const SAME_PRINT_MS = 2 * 60_000;
/** Found finished after this long without a word: too old to be news. */
export const PRINT_NEWS_MS = 12 * 60 * 60_000;

/** The next status after a report. Pure; the caller holds the row. */
export function nextPrinterStatus(prev: PrinterStatus | null, report: PrinterReport, now: Date): PrinterStatus {
  const job = {
    jobKey: prev?.jobKey ?? null,
    jobStartedAt: prev?.jobStartedAt ?? null,
    jobEndedAt: prev?.jobEndedAt ?? null,
    finishedAt: prev?.finishedAt ?? null,
    failedAt: prev?.failedAt ?? null,
    helpAt: prev?.helpAt ?? null,
  };
  const reading = report.reading;
  if (!reading) {
    // No reading: the last one stands, with its own time.
    return {
      link: report.link, reportedAt: now,
      state: prev?.state ?? null, stateAt: prev?.stateAt ?? null, percent: prev?.percent ?? null, minutesLeft: prev?.minutesLeft ?? null,
      layer: prev?.layer ?? null, layers: prev?.layers ?? null, problem: prev?.problem ?? null, printName: prev?.printName ?? null,
      ...job,
    };
  }
  const wasGoing = !!prev?.state && ACTIVE.has(prev.state) && job.jobStartedAt !== null;
  const otherJob = !!reading.job && !!job.jobKey && reading.job !== job.jobKey;
  if (ACTIVE.has(reading.state)) {
    // A new print always starts by preparing, so that's never a flicker.
    const flicker = !wasGoing && !otherJob && reading.state !== "preparing" && job.jobStartedAt !== null && job.jobEndedAt !== null
      && now.getTime() - job.jobEndedAt.getTime() < SAME_PRINT_MS;
    if (otherJob || (!wasGoing && !flicker)) {
      job.jobStartedAt = now;
      job.finishedAt = null;
      job.failedAt = null;
      job.helpAt = null;
      job.jobKey = reading.job;
    }
    job.jobEndedAt = null;
    job.jobKey = reading.job ?? job.jobKey;
    if (reading.state === "help" && !job.helpAt) job.helpAt = now;
  } else if (wasGoing) {
    job.jobEndedAt = now;
    const news = !otherJob && !!prev?.stateAt && now.getTime() - prev.stateAt.getTime() < PRINT_NEWS_MS;
    if (news && !job.finishedAt && !job.failedAt) {
      if (reading.state === "finished") job.finishedAt = now;
      if (reading.state === "failed") job.failedAt = now;
    }
  }
  return {
    link: report.link, reportedAt: now, state: reading.state, stateAt: now, percent: reading.percent, minutesLeft: reading.minutesLeft,
    layer: reading.layer, layers: reading.layers, problem: reading.problem, printName: reading.name, ...job,
  };
}

// ── What each place shows ────────────────────────────────────────────────────

/** Home's card says how old its reading is after this. */
export const CARD_STALE_MS = 5 * 60_000;
/** …and goes away after this: a tablet that's off can't say the print ended. */
export const CARD_GONE_MS = 60 * 60_000;
/** A failed print stays on Home this long, or until the next one starts. */
export const FAILED_CARD_MS = 6 * 60 * 60_000;
/** The wall screen's pop-up is only for a print that just finished. */
export const WALL_FINISHED_MS = 10 * 60_000;
/** "Needs help" is only pushed while the printer still says so. */
export const HELP_FRESH_MS = 10 * 60_000;

export interface PrinterCard {
  state: "preparing" | "printing" | "paused" | "help" | "failed";
  name: string | null;
  percent: number | null;
  minutesLeft: number | null;
  layer: number | null;
  layers: number | null;
  problem: PrinterProblem | null;
  /** When it was read, and whether that's a while ago. */
  at: string;
  stale: boolean;
}

/** Home's card for parents: only while something is printing or needs a look. */
export function printerCard(status: PrinterStatus | null, now: number): PrinterCard | null {
  if (!status?.stateAt || !status.state) return null;
  const age = now - status.stateAt.getTime();
  const failed = status.state === "failed" && status.failedAt !== null && now - status.failedAt.getTime() < FAILED_CARD_MS;
  if (!failed && !(ACTIVE.has(status.state) && age < CARD_GONE_MS)) return null;
  return {
    state: status.state as PrinterCard["state"],
    name: status.printName,
    percent: status.percent,
    minutesLeft: status.minutesLeft,
    layer: status.layer,
    layers: status.layers,
    problem: status.state === "help" ? PRINTER_PROBLEMS.find(item => item === status.problem) ?? "other" : null,
    at: status.stateAt.toISOString(),
    stale: !failed && age > CARD_STALE_MS,
  };
}

/** When the print the wall screen may announce finished, or null. */
export function justFinished(status: Pick<PrinterStatus, "finishedAt"> | null, now: number): Date | null {
  const at = status?.finishedAt;
  if (!at) return null;
  const age = now - at.getTime();
  return age >= -60_000 && age < WALL_FINISHED_MS ? at : null;
}

/** What to push to parents about this print right now (each goes to a phone once: its key is the print's). */
export function printerNews(status: Pick<PrinterStatus, "state" | "stateAt" | "problem" | "jobStartedAt" | "finishedAt" | "failedAt" | "helpAt">, now: number):
  Array<{ what: "done" | "failed" | "help"; jobStartedAt: number; problem: string | null }> {
  if (!status.jobStartedAt) return [];
  const jobStartedAt = status.jobStartedAt.getTime();
  const fresh = (at: Date | null) => !!at && now - at.getTime() < PRINT_NEWS_MS;
  if (fresh(status.finishedAt)) return [{ what: "done", jobStartedAt, problem: null }];
  if (fresh(status.failedAt)) return [{ what: "failed", jobStartedAt, problem: null }];
  if (status.state === "help" && status.helpAt && status.stateAt && now - status.stateAt.getTime() < HELP_FRESH_MS) {
    return [{ what: "help", jobStartedAt, problem: status.problem }];
  }
  return [];
}

// ── Settings ─────────────────────────────────────────────────────────────────

export type TabletState = "missing" | "offline" | "checking" | "old_app" | "ready";

/**
 * Whether the wall tablet's app can read the printer: paired at all, checking
 * in, and new enough to ask about it (an older app never calls
 * /relay/printer; just after HomeHub restarts, nobody has yet).
 */
export function tabletState(input: { paired: boolean; lastSeenAt: number | null; askedAt: number | null; serverStartedAt: number; now: number }): TabletState {
  if (!input.paired) return "missing";
  if (input.askedAt !== null && input.now - input.askedAt < 3 * 60_000) return "ready";
  if (input.lastSeenAt === null || input.now - input.lastSeenAt > 3 * 60_000) return "offline";
  return input.now - input.serverStartedAt < 3 * 60_000 ? "checking" : "old_app";
}

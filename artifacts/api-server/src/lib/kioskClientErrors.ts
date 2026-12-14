// Crash reports from the wall screen (POST /api/kiosk/client-error). The
// screen has nobody watching its console, so when a tab fails to draw or a
// script error escapes, it sends a short report here and the server logs it
// with a fixed prefix. Nothing is stored. Everything in a report is checked,
// shortened and stripped of control characters before it reaches the log, and
// reports are capped per household and server-wide so a crash loop can't
// flood the logs.

export const CLIENT_ERROR_LOG_PREFIX = "Wall screen client error";
/** The body parser's limit for this route. */
export const CLIENT_ERROR_BODY_LIMIT = "4kb";
export const CLIENT_ERROR_WINDOW_MS = 60 * 60 * 1000;
export const CLIENT_ERROR_MAX_PER_HOUSEHOLD = 10;
export const CLIENT_ERROR_MAX_SERVER_WIDE = 60;

const SOURCES = ["tab", "error", "rejection", "bridge"] as const;
const LIMITS = { tab: 24, name: 60, message: 240, stackLine: 160, stackLines: 8, build: 40 };

export interface ClientErrorReport {
  source: (typeof SOURCES)[number];
  tab: string | null;
  name: string;
  message: string;
  stack: string[];
  componentStack: string[];
  build: string | null;
  viewport: { width: number; height: number } | null;
  wallApp: boolean;
}

/**
 * One line of plain text: control characters (newlines included, and the
 * Unicode line and paragraph separators) become spaces, a URL or path loses its
 * query and fragment (a fragment can hold the pairing key), key=… values are
 * blanked, and it's cut to `max`.
 */
export function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value
    .slice(0, max * 4)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
    // Any URL or path loses its query and fragment, absolute or not.
    .replace(/((?:\b[a-z][a-z0-9+.-]*:\/\/|\/)[^\s?#()'"]*)[?#][^\s()'"]*/gi, "$1")
    // And anything shaped like a secret is blanked wherever it appears.
    .replace(/\b(key|token|code|secret|sig|password)=[^\s&]*/gi, "$1=…")
    .replace(/ {2,}/g, " ")
    .trim()
    .slice(0, max);
}

function cleanLines(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return value
    .slice(0, LIMITS.stackLine * LIMITS.stackLines * 4)
    .split(/\r?\n/)
    .map(line => cleanText(line, LIMITS.stackLine))
    .filter(Boolean)
    .slice(0, LIMITS.stackLines);
}

function cleanSize(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 20_000 ? value : null;
}

/** The report the screen sent, checked field by field, or null if it isn't one. Any other field is ignored. */
export function parseClientErrorReport(body: unknown): ClientErrorReport | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const data = body as Record<string, unknown>;
  const source = SOURCES.find(item => item === data.source);
  if (!source) return null;
  const name = cleanText(data.name, LIMITS.name) || "Error";
  const tab = typeof data.tab === "string" && /^[a-z][a-z-]{0,23}$/.test(data.tab) ? data.tab : null;
  const build = typeof data.build === "string" && /^[A-Za-z0-9._-]{1,40}$/.test(data.build) ? data.build : null;
  const viewportData = data.viewport as { width?: unknown; height?: unknown } | null | undefined;
  const width = cleanSize(viewportData?.width);
  const height = cleanSize(viewportData?.height);
  return {
    source,
    tab,
    name,
    message: cleanText(data.message, LIMITS.message),
    stack: cleanLines(data.stack),
    componentStack: cleanLines(data.componentStack),
    build,
    viewport: width !== null && height !== null ? { width, height } : null,
    wallApp: data.wallApp === true,
  };
}

// Fixed hourly windows, in memory. A restart forgets them, which is fine: the
// cap exists to stop a loop, not to count precisely.
let windowStart = 0;
let serverCount = 0;
let dropped = 0;
const householdCounts = new Map<number, number>();

/**
 * Whether a report from this household may be logged now. When it may, also
 * says how many were dropped since the last one that was logged.
 */
export function takeClientErrorSlot(householdId: number, now = Date.now()): { ok: true; droppedBefore: number } | { ok: false } {
  if (now - windowStart >= CLIENT_ERROR_WINDOW_MS || now < windowStart) {
    windowStart = now;
    serverCount = 0;
    householdCounts.clear();
  }
  const count = householdCounts.get(householdId) ?? 0;
  if (count >= CLIENT_ERROR_MAX_PER_HOUSEHOLD || serverCount >= CLIENT_ERROR_MAX_SERVER_WIDE) {
    dropped += 1;
    return { ok: false };
  }
  householdCounts.set(householdId, count + 1);
  serverCount += 1;
  const droppedBefore = dropped;
  dropped = 0;
  return { ok: true, droppedBefore };
}

/** For tests. */
export function resetClientErrorSlots(): void {
  windowStart = 0;
  serverCount = 0;
  dropped = 0;
  householdCounts.clear();
}

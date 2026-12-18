// Home check (Maintenance → a home → Home check): photos of set spots, a few
// quick questions, then findings from a vision model, each of which can
// become a maintenance task. Server: api-server routes/homeChecks.ts.
// Parents only; nothing here reaches the wall screen.
import { getResolvedTimeZone } from "@/lib/dateOnly";
import { modelSize, smallSize, type RemindEvery, type Severity } from "@/lib/homeCheckRules";

export type CheckStatus = "taking" | "asking" | "questions" | "reviewing" | "done";
export type Mark = "useful" | "knew" | "wrong";

export interface Shot {
  key: string;
  area: string;
  title: string;
  how: string;
  /** Where it is in this home, from the walk-through. */
  where?: string;
  /** The walk-through still that shows it. */
  frameId?: number | null;
  /** Only at this home: the walk-through added it. */
  custom?: boolean;
}

/** off: not switched on yet. none: never offered. */
export type PlanStatus = "off" | "none" | "filming" | "planning" | "ready" | "skipped";

/** Where a home's filmed walk-through stands (api-server lib/homeCheckPlans.ts). */
export interface HomePlan {
  status: PlanStatus;
  problem: string | null;
  stalled: boolean;
  /** Stills waiting to be looked at. */
  frames: number;
  /** This home has its own list in use. */
  hasList: boolean;
  summary: string;
  madeAt: string | null;
  spots: number;
  ownSpots: number;
  leftOut: Array<{ key: string; title: string; reason: string }>;
  limits: { frames: number; minFrames: number };
  modelReady: boolean;
}

export interface Finding {
  title: string;
  severity: Severity;
  evidence: string;
  /** Fractions of the photo's width and height. */
  box: { x: number; y: number; w: number; h: number } | null;
  why: string;
  action: string;
  who: "diy" | "pro" | "either";
  costLow: number;
  costHigh: number;
  confidence: "high" | "medium" | "low";
  category: string;
}

export interface PhotoReview {
  subject: string;
  quality: "good" | "usable" | "retake";
  retakeTip: string;
  equipment: { kind: string; make: string; model: string; serial: string; made: string; madeHow: string } | null;
  sinceLast: string;
  findings: Finding[];
  looksFine: string;
  cantTell: string[];
}

export interface CheckPhoto {
  id: number;
  shot: string;
  width: number;
  height: number;
  reviewed: boolean;
  problem: string | null;
  review: PhotoReview | null;
  marks: Record<string, { mark: Mark; taskId: number | null }>;
}

export interface Question { id: string; photoId: number | null; question: string; options: string[]; why: string }

export interface CheckSummary {
  headline: string;
  items: Array<{ title: string; severity: Severity; photoIds: number[]; reasoning: string; nextStep: string }>;
  equipment: Array<{ kind: string; made: string; note: string }>;
  nextTime: string[];
}

export interface HomeCheck {
  id: number;
  status: CheckStatus;
  problem: string | null;
  stalled: boolean;
  createdAt: string;
  finishedAt: string | null;
  comparedTo: string | null;
  modelReady: boolean;
  property: { id: string; name: string; isCabin: boolean };
  shots: Shot[];
  plan: HomePlan;
  limits: { photos: number; perShot: number; perOther: number };
  photos: CheckPhoto[];
  questions: Question[];
  answers: Record<string, string>;
  progress: { done: number; total: number };
  summary: CheckSummary | null;
}

/** How often a home is due for a check, and where that stands (api-server lib/homeCheckReminders.ts). */
export interface HomeReminder {
  /** Months between checks; null = never reminded. */
  every: RemindEvery | null;
  /** The latest day it came due ("YYYY-MM-DD"), if it has. */
  dueDay: string | null;
  nextDay: string | null;
  /** Due in the last two weeks: Home shows it. */
  showing: boolean;
}

export interface DueHomeCheck { propertyId: number; name: string; dueDay: string }

export interface CheckOverview {
  ready: boolean;
  modelReady: boolean;
  activeId: number | null;
  plan?: PlanStatus;
  /** Null (or missing) until reminders are switched on by the server update. */
  reminder?: HomeReminder | null;
  checks: Array<{ id: number; status: CheckStatus; createdAt: string; finishedAt: string | null; photoCount: number; counts: Record<Severity, number> }>;
}

export const OTHER_SHOT = "other";
export const NOT_SURE = "Not sure";

export class HomeCheckApiError extends Error {
  constructor(message: string, readonly status: number, readonly notReady = false) {
    super(message);
  }
}

export const homeCheckApi = <T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> => send<T>(`/api/home-checks${path}`, init);

/** One step of a home's walk-through; answers where it stands afterwards. */
export const homePlanApi = (propertyId: string, step: "film" | "frames" | "make" | "cancel" | "skip" | "spots", body: Record<string, unknown> = {}): Promise<HomePlan> =>
  send<HomePlan>(`/api/home-check-plans/${encodeURIComponent(propertyId)}/${step}`, { method: "POST", body });

async function send<T>(url: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const response = await fetch(url, {
    method: init?.method ?? "GET",
    cache: "no-store",
    headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const data = await response.json().catch(() => ({})) as { error?: string; notReady?: boolean };
  if (!response.ok) {
    const fallback = response.status === 413 ? "That photo is too big." : "Something went wrong. Try again.";
    throw new HomeCheckApiError(data.error ?? fallback, response.status, !!data.notReady);
  }
  return data as T;
}

export const withZone = (body: Record<string, unknown> = {}) => ({ ...body, timezone: getResolvedTimeZone() });

export const photoUrl = (checkId: number, photoId: number, size: "small" | "full" = "full") =>
  `/api/home-checks/${checkId}/photos/${photoId}${size === "small" ? "?size=small" : ""}`;

export const stillUrl = (propertyId: string, frameId: number) => `/api/home-check-plans/${encodeURIComponent(propertyId)}/frames/${frameId}`;

export const homeCheckHref = (checkId: number) => `/home-check/${checkId}`;

/** Starts a home's check, or opens the one under way (pages/HomeCheckStart.tsx): where a reminder leads. */
export const homeCheckStartHref = (propertyId: number | string) => `/home-check/start/${encodeURIComponent(String(propertyId))}`;

/** A home's visits and its reminder, for the card. The clock goes along so "due" is the person's own day. */
export const homeCheckOverview = (propertyId: string): Promise<CheckOverview> =>
  homeCheckApi<CheckOverview>(`?propertyId=${encodeURIComponent(propertyId)}&timezone=${encodeURIComponent(getResolvedTimeZone())}`);

/** Every 1, 3, 6 or 12 months, or null for never. */
export const saveHomeReminder = (propertyId: string, every: RemindEvery | null): Promise<HomeReminder> =>
  send<HomeReminder>(`/api/home-check-reminders/${encodeURIComponent(propertyId)}`, { method: "PUT", body: withZone({ every }) });

/** Homes whose check came due in the last two weeks (parents only; anyone else gets none). */
export const dueHomeChecks = (): Promise<DueHomeCheck[]> =>
  send<{ due: DueHomeCheck[] }>(`/api/home-check-reminders/due?timezone=${encodeURIComponent(getResolvedTimeZone())}`).then(answer => answer.due ?? []);

// ── getting a phone photo ready ───────────────────────────────────────────────

const FULL_CHARS = Math.floor(3.8 * 1024 * 1024 * 4 / 3);
const SMALL_CHARS = Math.floor(480 * 1024 * 4 / 3);

function loadPicture(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const picture = new Image();
    picture.onload = () => { URL.revokeObjectURL(url); resolve(picture); };
    picture.onerror = () => { URL.revokeObjectURL(url); reject(new Error("unreadable")); };
    picture.src = url;
  });
}

/** Redraws the picture at a size, as a JPEG. Redrawing is what leaves the phone's location behind. */
function drawn(picture: HTMLImageElement, size: { width: number; height: number }, maxChars: number): string {
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no canvas");
  context.drawImage(picture, 0, 0, size.width, size.height);
  let url = "";
  for (const quality of [0.86, 0.75, 0.6, 0.45]) {
    url = canvas.toDataURL("image/jpeg", quality);
    if (url.length <= maxChars) break;
  }
  canvas.width = 0; // hand the memory back (phones keep few canvases)
  if (!url.startsWith("data:image/jpeg") || url.length > maxChars) throw new Error("too big");
  return url;
}

/**
 * A photo from the camera or the library, made ready to send: upright, with
 * no location or other details, at the size the model reads plus a small
 * copy. Throws a HomeCheckApiError with words for the person when the file
 * isn't a picture this browser can open.
 */
export async function preparePhoto(file: File): Promise<{ image: string; small: string }> {
  let picture: HTMLImageElement;
  try {
    picture = await loadPicture(file);
  } catch {
    throw new HomeCheckApiError(/heic|heif/i.test(`${file.type} ${file.name}`)
      ? "This browser can't open that kind of photo. Add it from your phone instead."
      : "That file isn't a photo this browser can open.", 0);
  }
  const { naturalWidth: width, naturalHeight: height } = picture;
  if (Math.min(width, height) < 64) throw new HomeCheckApiError("That photo is too small to look at.", 0);
  try {
    return { image: drawn(picture, modelSize(width, height), FULL_CHARS), small: drawn(picture, smallSize(width, height), SMALL_CHARS) };
  } catch {
    throw new HomeCheckApiError("That photo couldn't be made ready. Try taking it again.", 0);
  }
}

// Home check: the rules that need no database or model, so they can be
// tested on their own (`test:home-check-rules`). What a photo upload may be,
// what a model's answer is allowed to contain, and what a finding becomes
// when a parent adds it to Maintenance.
import { imageSize } from "./memberAvatars";
import { stripPhotoMetadata } from "./photoMetadata";
import { addMaintenanceDays } from "./maintenanceDates";

export const HOME_CHECK_LIMITS = {
  /** Photos in one visit. */
  photosPerCheck: 40,
  /** Photos of one spot ("other" has its own, larger number). */
  perShot: 3,
  perOther: 12,
  /** Bytes after decoding. A phone photo at the model's size is 0.4 to 1.5 MB. */
  imageBytes: 4 * 1024 * 1024,
  smallBytes: 512 * 1024,
  /** The largest picture a vision model reads whole: 28 px patches, an edge limit and a patch limit. */
  edge: 2576,
  patches: 4784,
  /** The small copy: first look and thumbnails. */
  smallEdge: 1120,
  minEdge: 64,
  questions: 8,
  options: 4,
  findingsPerPhoto: 10,
  /** Finished visits kept per home; older ones (and their photos) go when a new visit starts. */
  keptPerProperty: 8,
  /** Stills from a filmed walk-through: how many the model is shown, and the fewest worth asking about. */
  walkFrames: 40,
  walkMinFrames: 6,
  /** Spots a walk-through may add beyond the built-in ones. */
  walkExtraSpots: 12,
} as const;

export const SEVERITIES = ["fix_now", "this_season", "watch"] as const;
export type Severity = typeof SEVERITIES[number];
export const WHO = ["diy", "pro", "either"] as const;
export const CONFIDENCE = ["high", "medium", "low"] as const;
/** Maintenance's own categories (maintenance_tasks.category). */
export const TASK_CATEGORIES = ["filter", "water", "seasonal", "appliance", "yard", "cleaning", "other"] as const;
export const MARKS = ["useful", "knew", "wrong"] as const;
export type Mark = typeof MARKS[number];
export const NOT_SURE = "Not sure";

// ── photos ────────────────────────────────────────────────────────────────────

/** True when a model reads a picture of this size whole, without shrinking it (so its pixel boxes are ours). */
export function fitsModel(width: number, height: number, edge: number = HOME_CHECK_LIMITS.edge, patches: number = HOME_CHECK_LIMITS.patches): boolean {
  const across = Math.ceil(width / 28);
  const down = Math.ceil(height / 28);
  return across * 28 <= edge && down * 28 <= edge && across * down <= patches;
}

const DATA_URL = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/;

export type PhotoPart =
  | { ok: true; bytes: Buffer; width: number; height: number }
  | { ok: false; status: 400 | 413; error: string };

/**
 * One uploaded picture (a base64 JPEG data URL): really a JPEG, within the
 * byte and pixel limits, returned with any metadata removed. The browser
 * already redrew it (which drops the location a phone writes into a photo);
 * this makes sure of it whatever sent it.
 */
export function parsePhoto(image: unknown, size: "full" | "small"): PhotoPart {
  const bad = { ok: false as const, status: 400 as const, error: "That photo didn't come through. Try it again." };
  if (typeof image !== "string") return bad;
  const maxBytes = size === "full" ? HOME_CHECK_LIMITS.imageBytes : HOME_CHECK_LIMITS.smallBytes;
  if (image.length > Math.ceil(maxBytes * 4 / 3) + 64) return { ok: false, status: 413, error: "That photo is too big." };
  const match = DATA_URL.exec(image);
  if (!match) return bad;
  const raw = Buffer.from(match[1], "base64");
  if (raw.length > maxBytes) return { ok: false, status: 413, error: "That photo is too big." };
  // These bytes go on to the model, so only the picture and its colour are kept.
  const bytes = stripPhotoMetadata("image/jpeg", raw, { strict: true });
  const dims = bytes ? imageSize("image/jpeg", bytes) : null;
  if (!bytes || !dims) return bad;
  const { width, height } = dims;
  if (Math.min(width, height) < HOME_CHECK_LIMITS.minEdge) return bad;
  const fits = size === "full"
    ? fitsModel(width, height)
    : Math.max(width, height) <= HOME_CHECK_LIMITS.smallEdge;
  if (!fits) return bad;
  return { ok: true, bytes, width, height };
}

// ── what a model's answer may contain ─────────────────────────────────────────

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/**
 * One line of plain text: no control characters, trimmed, cut to `max`.
 * Never half an emoji: Postgres refuses a lone surrogate in JSON, and one
 * refused save would stop a whole visit's review.
 */
export function plain(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(LONE_SURROGATE, "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1).replace(LONE_SURROGATE, "").trimEnd()}…` : text;
}

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  (allowed as readonly unknown[]).includes(value) ? value as T : fallback;

const whole = (value: unknown, max: number): number => {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 0;
  return Math.min(Math.max(n, 0), max);
};

export interface Question {
  id: string;
  /** The photo it is about, or null for a question about the whole home. */
  photoId: number | null;
  question: string;
  options: string[];
  why: string;
}

/** The quick questions, checked: real photos only, 2 to 4 short answers, at most 8, no repeats. */
export function tidyQuestions(raw: unknown, photoIds: number[]): Question[] {
  const list = Array.isArray((raw as { questions?: unknown })?.questions) ? (raw as { questions: unknown[] }).questions : [];
  const known = new Set(photoIds);
  const seen = new Set<string>();
  const out: Question[] = [];
  for (const item of list) {
    if (out.length >= HOME_CHECK_LIMITS.questions) break;
    const entry = item as Record<string, unknown>;
    const question = plain(entry?.question, 200);
    const options = [...new Set((Array.isArray(entry?.options) ? entry.options : [])
      .map(option => plain(option, 60))
      .filter(option => option && option.toLowerCase() !== NOT_SURE.toLowerCase()))].slice(0, HOME_CHECK_LIMITS.options);
    const key = question.toLowerCase();
    if (!question || options.length < 2 || seen.has(key)) continue;
    seen.add(key);
    const photo = Number(String(entry?.photo ?? "").replace(/[^0-9]/g, ""));
    out.push({
      id: `q${out.length + 1}`,
      photoId: known.has(photo) ? photo : null,
      question,
      options,
      why: plain(entry?.why, 200),
    });
  }
  return out;
}

/** The answers a parent tapped: only for questions that were asked, only an offered option or "Not sure". */
export function cleanAnswers(body: unknown, questions: Question[]): Record<string, string> {
  const given = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const out: Record<string, string> = {};
  for (const question of questions) {
    const answer = given[question.id];
    if (typeof answer === "string" && (answer === NOT_SURE || question.options.includes(answer))) out[question.id] = answer;
  }
  return out;
}

export interface Finding {
  title: string;
  severity: Severity;
  evidence: string;
  /** Where in the photo, as fractions of its width and height. Null when it isn't about a place. */
  box: { x: number; y: number; w: number; h: number } | null;
  why: string;
  action: string;
  who: typeof WHO[number];
  costLow: number;
  costHigh: number;
  confidence: typeof CONFIDENCE[number];
  category: typeof TASK_CATEGORIES[number];
}

export interface Equipment {
  kind: string;
  make: string;
  model: string;
  serial: string;
  made: string;
  madeHow: string;
}

export interface PhotoReview {
  subject: string;
  quality: "good" | "usable" | "retake";
  retakeTip: string;
  equipment: Equipment | null;
  /** What changed since the last visit's photo of this spot. Empty without one. */
  sinceLast: string;
  findings: Finding[];
  looksFine: string;
  cantTell: string[];
}

function tidyBox(raw: unknown, width: number, height: number): Finding["box"] {
  const box = raw as Record<string, unknown> | null;
  const n = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : NaN;
  const x1 = Math.min(Math.max(Math.min(n(box?.x1), n(box?.x2)), 0), width);
  const x2 = Math.min(Math.max(Math.max(n(box?.x1), n(box?.x2)), 0), width);
  const y1 = Math.min(Math.max(Math.min(n(box?.y1), n(box?.y2)), 0), height);
  const y2 = Math.min(Math.max(Math.max(n(box?.y1), n(box?.y2)), 0), height);
  if (![x1, x2, y1, y2].every(Number.isFinite) || x2 - x1 < 4 || y2 - y1 < 4) return null;
  const round = (value: number) => Math.round(value * 10000) / 10000;
  return { x: round(x1 / width), y: round(y1 / height), w: round((x2 - x1) / width), h: round((y2 - y1) / height) };
}

/** One photo's review, checked and cut to size. `width`/`height` are the photo's, for its pixel boxes. */
export function tidyReview(raw: unknown, width: number, height: number, hadEarlier: boolean): PhotoReview | null {
  if (!raw || typeof raw !== "object") return null;
  const review = raw as Record<string, unknown>;
  const label = review.equipment as Record<string, unknown> | undefined;
  const equipment: Equipment | null = label?.label_read === true && plain(label.kind, 60)
    ? {
      kind: plain(label.kind, 60), make: plain(label.make, 60), model: plain(label.model, 60),
      serial: plain(label.serial, 60), made: plain(label.made, 40), madeHow: plain(label.made_how, 200),
    }
    : null;
  const findings: Finding[] = [];
  for (const item of Array.isArray(review.findings) ? review.findings : []) {
    if (findings.length >= HOME_CHECK_LIMITS.findingsPerPhoto) break;
    const entry = item as Record<string, unknown>;
    const title = plain(entry?.title, 120);
    const action = plain(entry?.action, 800);
    if (!title || !action) continue;
    const costLow = whole(entry.cost_low_usd, 200_000);
    findings.push({
      title,
      severity: oneOf(entry.severity, SEVERITIES, "watch"),
      evidence: plain(entry.evidence, 800),
      box: entry.has_box === true ? tidyBox(entry.box, width, height) : null,
      why: plain(entry.why_it_matters, 800),
      action,
      who: oneOf(entry.who, WHO, "either"),
      costLow,
      costHigh: Math.max(costLow, whole(entry.cost_high_usd, 200_000)),
      confidence: oneOf(entry.confidence, CONFIDENCE, "low"),
      category: oneOf(entry.category, TASK_CATEGORIES, "other"),
    });
  }
  return {
    subject: plain(review.subject, 160),
    quality: oneOf(review.photo_quality, ["good", "usable", "retake"] as const, "usable"),
    retakeTip: plain(review.retake_tip, 600),
    equipment,
    sinceLast: hadEarlier ? plain(review.since_last, 600) : "",
    findings,
    looksFine: plain(review.looks_fine, 700),
    cantTell: (Array.isArray(review.cant_tell) ? review.cant_tell : []).map(item => plain(item, 400)).filter(Boolean).slice(0, 5),
  };
}

export interface Summary {
  headline: string;
  items: Array<{ title: string; severity: Severity; photoIds: number[]; reasoning: string; nextStep: string }>;
  equipment: Array<{ kind: string; made: string; note: string }>;
  nextTime: string[];
}

/** The visit's short report, checked: it may only point at this visit's photos. */
export function tidySummary(raw: unknown, photoIds: number[]): Summary | null {
  if (!raw || typeof raw !== "object") return null;
  const summary = raw as Record<string, unknown>;
  const known = new Set(photoIds);
  const items: Summary["items"] = [];
  for (const item of Array.isArray(summary.items) ? summary.items : []) {
    if (items.length >= 12) break;
    const entry = item as Record<string, unknown>;
    const title = plain(entry?.title, 120);
    if (!title) continue;
    items.push({
      title,
      severity: oneOf(entry.severity, SEVERITIES, "watch"),
      photoIds: [...new Set((Array.isArray(entry.photos) ? entry.photos : [])
        .map(photo => Number(String(photo).replace(/[^0-9]/g, "")))
        .filter(id => known.has(id)))].slice(0, 6),
      reasoning: plain(entry.reasoning, 400),
      nextStep: plain(entry.next_step, 300),
    });
  }
  return {
    headline: plain(summary.headline, 400),
    items,
    equipment: (Array.isArray(summary.equipment) ? summary.equipment : [])
      .map(item => {
        const entry = item as Record<string, unknown>;
        return { kind: plain(entry?.kind, 60), made: plain(entry?.made, 40), note: plain(entry?.note, 400) };
      })
      .filter(item => item.kind).slice(0, 12),
    nextTime: (Array.isArray(summary.next_time) ? summary.next_time : []).map(item => plain(item, 400)).filter(Boolean).slice(0, 5),
  };
}

// ── a finding as a maintenance task ───────────────────────────────────────────

/** When a finding's task is due: a week for "fix now", about six weeks for "this season", a look in three months for "watch". */
export function dueDateFor(severity: Severity, today: string): string {
  return addMaintenanceDays(today, severity === "fix_now" ? 7 : severity === "this_season" ? 45 : 90);
}

/** The one-off maintenance task a finding becomes. `checkedOn` is the visit's date, e.g. "Dec 17, 2026". */
export function taskFromFinding(finding: Finding, today: string, checkedOn: string) {
  const title = finding.severity === "watch" && !/^(check|look|watch|keep)/i.test(finding.title)
    ? `Check again: ${finding.title}`
    : finding.title;
  const lines = [finding.action];
  if (finding.why) lines.push(`Why: ${finding.why}`);
  if (finding.evidence) lines.push(`Seen: ${finding.evidence}`);
  if (finding.costHigh > 0) lines.push(`Rough cost: ${costRange(finding.costLow, finding.costHigh)}${finding.who === "pro" ? " (a pro)" : finding.who === "diy" ? " (do it yourself)" : ""}`);
  lines.push(`From the home check on ${checkedOn}.`);
  return {
    title: plain(title, 140),
    description: lines.join("\n"),
    category: finding.category,
    nextDueDate: dueDateFor(finding.severity, today),
  };
}

export function costRange(low: number, high: number): string {
  const dollars = (n: number) => `$${n.toLocaleString("en-US")}`;
  return low === high || low === 0 ? dollars(high) : `${dollars(low)}–${dollars(high)}`;
}

/** How many findings of each kind a visit turned up, for the list on Maintenance. */
export function countFindings(reviews: Array<PhotoReview | null>): Record<Severity, number> {
  const counts: Record<Severity, number> = { fix_now: 0, this_season: 0, watch: 0 };
  for (const review of reviews) for (const finding of review?.findings ?? []) counts[finding.severity] += 1;
  return counts;
}

// ── daily allowances (in memory, like the other paid features) ────────────────

/** Paid model calls a day: per household and for the whole server. A restart clears them. */
export const HOME_CHECK_CALLS = {
  /** One per photo reviewed. */
  photo: { perHousehold: 160, server: 600 },
  /** First looks (the questions) and reports. */
  pass: { perHousehold: 16, server: 80 },
  /** A home's own photo list from a walk-through: one call with every still, the dearest single call here. */
  plan: { perHousehold: 4, server: 30 },
} as const;

const DAY_MS = 24 * 60 * 60_000;
const used: Record<string, number[]> = {};

/** Counts one paid call; false when the household or the server is over today's allowance. */
export function takeHomeCheckCall(kind: keyof typeof HOME_CHECK_CALLS, householdId: number, now = Date.now()): boolean {
  const mine = `${kind}:${householdId}`;
  const all = `${kind}:*`;
  for (const key of [mine, all]) used[key] = (used[key] ?? []).filter(at => now - at < DAY_MS);
  if (used[mine].length >= HOME_CHECK_CALLS[kind].perHousehold || used[all].length >= HOME_CHECK_CALLS[kind].server) return false;
  used[mine].push(now);
  used[all].push(now);
  return true;
}

/** Tests only. */
export function resetHomeCheckCalls(): void {
  for (const key of Object.keys(used)) delete used[key];
  uploads.clear();
  frameUploads.clear();
}

const HOUR_MS = 60 * 60_000;
const uploads = new Map<number, number[]>();
/** Photo uploads an hour per household: three full visits' worth. */
export const UPLOADS_PER_HOUR = 150;
export function takeUpload(householdId: number, now = Date.now()): boolean {
  const recent = (uploads.get(householdId) ?? []).filter(at => now - at < HOUR_MS);
  if (recent.length >= UPLOADS_PER_HOUR) return false;
  recent.push(now);
  uploads.set(householdId, recent);
  return true;
}

const frameUploads = new Map<number, number[]>();
/** Walk-through stills an hour per household: six walk-throughs' worth. */
export const FRAMES_PER_HOUR = 240;
export function takeFrameUpload(householdId: number, now = Date.now()): boolean {
  const recent = (frameUploads.get(householdId) ?? []).filter(at => now - at < HOUR_MS);
  if (recent.length >= FRAMES_PER_HOUR) return false;
  recent.push(now);
  frameUploads.set(householdId, recent);
  return true;
}

// ── a home's own photo list, from a walk-through ──────────────────────────────

export const SPOT_AREAS = ["Mechanical", "Water", "Building", "Outside", "Cabin"] as const;
export type SpotArea = typeof SPOT_AREAS[number];

/** One spot on a home's own photo list. */
export interface PlanSpot {
  key: string;
  area: SpotArea;
  title: string;
  /** For the person holding the phone. */
  how: string;
  /** For the model, when it reviews a photo of this spot. */
  look: string;
  /** Where it is in this home, from the walk-through ("Utility room, left of the furnace"). */
  where: string;
  /** The still that shows it: the model's frame number (from 1) in tidyPlan, that still's id once stored. */
  frame: number | null;
  /** It was in the walk-through. */
  seen: boolean;
  /** Only at this home: not one of the built-in spots. */
  custom: boolean;
}

/** A built-in spot this home doesn't have, and what in the walk-through showed it. */
export interface LeftOut { key: string; reason: string }

export interface TidyPlan { summary: string; spots: PlanSpot[]; leftOut: LeftOut[] }

const VERDICTS = ["seen", "not_seen", "not_here"] as const;

/**
 * Words a model wrote about a still, kept for later: one plain line with no
 * link and no phone-like number. A note left in view of the camera could
 * otherwise ride along into the app, and into what a later review is told.
 */
export function spotText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return plain(value.replace(/\b(?:https?:\/\/|www\.)\S+/gi, " ").replace(/\+?\(?\d(?:[\s().-]{0,2}\d){6,}/g, " "), max);
}
const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

/**
 * The model's answer about a walk-through, made into a photo list. Built-in
 * spots keep the server's own words (only where it is comes from the model)
 * and stay on the list unless the model says the home doesn't have one AND
 * says why; a spot it never mentions stays. Spots it adds are plain text
 * (no links or phone numbers), capped, and get keys of their own. Null when
 * the answer isn't usable, which includes one that names none of the spots.
 */
export function tidyPlan(
  json: unknown, shots: ReadonlyArray<{ key: string; area: SpotArea; title: string; how: string; look: string }>,
  frames: number, isCabin: boolean, newKey: () => string,
): TidyPlan | null {
  const answer = record(json);
  if (!answer) return null;
  const frameOf = (value: unknown): number | null =>
    typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= frames ? value : null;
  const said = new Map<string, Record<string, unknown>>();
  for (const entry of Array.isArray(answer.standard) ? answer.standard : []) {
    const row = record(entry);
    if (row && typeof row.key === "string" && !said.has(row.key)) said.set(row.key, row);
  }
  // An answer that speaks to none of the spots it was asked about isn't a list: the one in use stays.
  if (!shots.some(shot => said.has(shot.key))) return null;
  const spots: PlanSpot[] = [];
  const leftOut: LeftOut[] = [];
  for (const shot of shots) {
    const row = said.get(shot.key);
    const verdict = oneOf(row?.verdict, VERDICTS, "not_seen");
    const reason = spotText(row?.reason, 200);
    if (verdict === "not_here" && reason) {
      leftOut.push({ key: shot.key, reason });
      continue;
    }
    const seen = verdict === "seen";
    spots.push({
      key: shot.key, area: shot.area, title: shot.title, how: shot.how, look: shot.look,
      where: seen ? spotText(row?.where, 160) : "", frame: seen ? frameOf(row?.frame) : null, seen, custom: false,
    });
  }
  const titles = new Set(shots.map(shot => shot.title.toLowerCase()));
  const keys = new Set(shots.map(shot => shot.key));
  for (const entry of Array.isArray(answer.extra) ? answer.extra : []) {
    if (spots.filter(spot => spot.custom).length >= HOME_CHECK_LIMITS.walkExtraSpots) break;
    const row = record(entry);
    const title = spotText(row?.title, 70);
    const how = spotText(row?.how, 200);
    const look = spotText(row?.look, 300);
    if (!row || !title || !how || !look || titles.has(title.toLowerCase())) continue;
    titles.add(title.toLowerCase());
    let key = newKey();
    for (let tries = 0; keys.has(key) && tries < 5; tries++) key = newKey();
    if (keys.has(key) || !/^c-[a-z0-9]{6,20}$/.test(key)) continue;
    keys.add(key);
    const area = oneOf(row.area, SPOT_AREAS, "Building");
    spots.push({
      key, area: area === "Cabin" && !isCabin ? "Building" : area, title, how, look,
      where: spotText(row.where, 160), frame: frameOf(row.frame), seen: true, custom: true,
    });
  }
  if (!spots.length) return null;
  // Walking order: by area, built-in spots first within each.
  const order = (spot: PlanSpot) => SPOT_AREAS.indexOf(spot.area);
  spots.sort((a, b) => order(a) - order(b));
  return { summary: spotText(answer.summary, 300), spots, leftOut };
}

/** A stored list read back: only rows of the right shape, so one odd row can't break a visit. */
export function storedSpots(value: unknown): PlanSpot[] | null {
  if (!Array.isArray(value)) return null;
  const spots: PlanSpot[] = [];
  for (const entry of value) {
    const row = record(entry);
    if (!row || typeof row.key !== "string" || !/^[a-z0-9-]{1,40}$/.test(row.key) || typeof row.title !== "string" || !row.title) continue;
    spots.push({
      key: row.key, area: oneOf(row.area, SPOT_AREAS, "Building"), title: row.title,
      how: typeof row.how === "string" ? row.how : "", look: typeof row.look === "string" ? row.look : "",
      where: typeof row.where === "string" ? row.where : "",
      frame: typeof row.frame === "number" && Number.isInteger(row.frame) && row.frame > 0 ? row.frame : null,
      seen: row.seen === true, custom: row.custom === true,
    });
  }
  return spots.length ? spots : null;
}

export function storedLeftOut(value: unknown): LeftOut[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(entry => {
    const row = record(entry);
    return row && typeof row.key === "string" && typeof row.reason === "string" ? [{ key: row.key, reason: row.reason }] : [];
  });
}

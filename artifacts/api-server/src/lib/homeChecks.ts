// Home check (Maintenance → a home → Home check, migration 0133): a parent
// photographs set spots around a home, answers a few quick questions the
// model asks after a first look, and gets findings that each rest on
// something in a photo. A finding can become a one-off maintenance task.
//
// Signed-in app only, parents only (routes/homeChecks.ts): never the wall
// screen, voice or a cleaner. Photos are of the inside of the home, so they
// are stored in the database (the repo is public), sent only to Anthropic for
// the review, and never logged. Nothing here logs a finding, a question, an
// answer or a title either: outcomes, counts and milliseconds only.
//
// The model works in the background of the server (a visit's photos take a
// minute or two); the page asks how it's going. A restart loses that work in
// progress, not what's finished: every photo's review is saved as it lands,
// and asking again picks up the photos still missing.
import { and, asc, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import {
  db,
  homeCheckMarksTable,
  homeCheckPhotosTable,
  homeChecksTable,
  maintenanceTasksTable,
  type HomeCheck,
} from "@workspace/db";
import { HomeCheckError, HomeChecksNeedMigration, findProperty, migrated, type CheckLog, type CheckScope } from "./homeCheckBase";
import { dateOnly, homeFacts } from "./homeCheckFacts";
import { canonicalizeMaintenanceTitle } from "./maintenanceCanonicalization";
import { askHomeCheckModel, homeCheckModel, homeCheckReady, type AskModel, type AskPart, type AskProblem } from "./homeCheckModel";
import { PHOTO_SCHEMA, QUESTIONS_SCHEMA, SUMMARY_SCHEMA, homeData, photoSystem, questionsSystem, summarySystem, type Answered, type HomeFacts } from "./homeCheckPrompts";
import {
  HOME_CHECK_LIMITS, MARKS, cleanAnswers, countFindings, parsePhoto, plain, takeHomeCheckCall, takeUpload, taskFromFinding,
  tidyQuestions, tidyReview, tidySummary,
  type Mark, type PhotoReview, type Question, type Summary,
} from "./homeCheckRules";
import { homeCheckPlanView, homeSpots } from "./homeCheckPlans";
import { homeReminderView } from "./homeCheckReminders";
import { OTHER_SHOT, shotByKey } from "./homeCheckShots";

export { HomeCheckError, HomeChecksNeedMigration, type CheckLog, type CheckScope } from "./homeCheckBase";

const UNFINISHED = ["taking", "asking", "questions", "reviewing"];
/** A visit whose model work hasn't reported for this long was interrupted (a deploy, a crash). */
const STALE_MS = 3 * 60_000;
const AT_ONCE = 4;

// ── finding things, scoped to the household ───────────────────────────────────

async function findCheck(scope: CheckScope, checkId: number): Promise<HomeCheck> {
  const [check] = await migrated(db.select().from(homeChecksTable)
    .where(and(eq(homeChecksTable.id, checkId), eq(homeChecksTable.householdId, scope.householdId))));
  if (!check || !scope.propertyIds.includes(check.propertyId)) throw new HomeCheckError(404, "That home check is gone.");
  return check;
}

const PHOTO_COLUMNS = {
  id: homeCheckPhotosTable.id,
  shot: homeCheckPhotosTable.shot,
  width: homeCheckPhotosTable.width,
  height: homeCheckPhotosTable.height,
  review: homeCheckPhotosTable.review,
  reviewProblem: homeCheckPhotosTable.reviewProblem,
};

async function reminderOrNull(home: { id: number; householdId: number }, zone: string) {
  const { available, ...reminder } = await homeReminderView(home, zone);
  return available ? reminder : null;
}

/** A visit's photos without their pictures. */
const photosOf = (checkId: number) => db.select(PHOTO_COLUMNS).from(homeCheckPhotosTable)
  .where(eq(homeCheckPhotosTable.checkId, checkId)).orderBy(asc(homeCheckPhotosTable.id));

// ── the Maintenance card ──────────────────────────────────────────────────────

export async function homeCheckOverview(scope: CheckScope, propertyId: number, zone = "UTC") {
  const home = await findProperty(scope, propertyId);
  let checks: HomeCheck[];
  try {
    checks = await migrated(db.select().from(homeChecksTable)
      .where(and(eq(homeChecksTable.householdId, scope.householdId), eq(homeChecksTable.propertyId, home.id)))
      .orderBy(desc(homeChecksTable.createdAt)).limit(HOME_CHECK_LIMITS.keptPerProperty + 1));
  } catch (err) {
    if (err instanceof HomeChecksNeedMigration) return { ready: false, modelReady: false, checks: [], activeId: null, plan: "off", reminder: null };
    throw err;
  }
  const photos = checks.length
    ? await db.select({ checkId: homeCheckPhotosTable.checkId, review: homeCheckPhotosTable.review })
      .from(homeCheckPhotosTable).where(inArray(homeCheckPhotosTable.checkId, checks.map(check => check.id)))
    : [];
  return {
    ready: true,
    modelReady: homeCheckReady(),
    /** Where this home's walk-through stands: the card offers one until it's filmed or skipped. */
    plan: (await homeCheckPlanView(home.id, home.type === "cabin")).status,
    /** How often this home is due for a check, and when next (null before migration 0136). */
    reminder: await reminderOrNull({ id: home.id, householdId: scope.householdId }, zone),
    activeId: checks.find(check => UNFINISHED.includes(check.status))?.id ?? null,
    checks: checks.map(check => {
      const mine = photos.filter(photo => photo.checkId === check.id);
      return {
        id: check.id,
        status: check.status,
        createdAt: check.createdAt.toISOString(),
        finishedAt: check.finishedAt?.toISOString() ?? null,
        photoCount: mine.length,
        counts: countFindings(mine.map(photo => photo.review as PhotoReview | null)),
      };
    }),
  };
}

/** Starts a visit, or hands back the one already under way for this home. */
export async function startHomeCheck(scope: CheckScope, propertyId: number): Promise<{ id: number; resumed: boolean }> {
  const home = await findProperty(scope, propertyId);
  return migrated(db.transaction(async tx => {
    // One visit under way per home, even if two taps land together.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('home_check'), ${home.id})`);
    const [open] = await tx.select({ id: homeChecksTable.id }).from(homeChecksTable)
      .where(and(eq(homeChecksTable.householdId, scope.householdId), eq(homeChecksTable.propertyId, home.id), inArray(homeChecksTable.status, UNFINISHED)))
      .orderBy(desc(homeChecksTable.id)).limit(1);
    if (open) return { id: open.id, resumed: true };
    // Older finished visits go, photos and all: the newest few are what a comparison needs.
    const kept = await tx.select({ id: homeChecksTable.id }).from(homeChecksTable)
      .where(and(eq(homeChecksTable.householdId, scope.householdId), eq(homeChecksTable.propertyId, home.id)))
      .orderBy(desc(homeChecksTable.id)).offset(HOME_CHECK_LIMITS.keptPerProperty - 1);
    if (kept.length) await tx.delete(homeChecksTable).where(inArray(homeChecksTable.id, kept.map(row => row.id)));
    const [made] = await tx.insert(homeChecksTable)
      .values({ householdId: scope.householdId, propertyId: home.id, startedBy: scope.clerkId })
      .returning({ id: homeChecksTable.id });
    return { id: made.id, resumed: false };
  }));
}

// ── one visit, as the page shows it ───────────────────────────────────────────

export async function loadHomeCheck(scope: CheckScope, checkId: number) {
  const check = await findCheck(scope, checkId);
  const home = await findProperty(scope, check.propertyId);
  const photos = await photosOf(check.id);
  const marks = photos.length
    ? await db.select().from(homeCheckMarksTable).where(inArray(homeCheckMarksTable.photoId, photos.map(photo => photo.id)))
    : [];
  const [earlier] = check.comparedToId
    ? await db.select({ createdAt: homeChecksTable.createdAt }).from(homeChecksTable).where(eq(homeChecksTable.id, check.comparedToId))
    : [];
  const working = check.status === "asking" || check.status === "reviewing";
  const done = check.status === "done";
  const isCabin = home.type === "cabin";
  const spots = await homeSpots(home.id, isCabin);
  // A photo taken for a built-in spot the list has since dropped still gets its row.
  const listed = new Set(spots.list.map(spot => spot.key));
  const strays = [...new Set(photos.map(photo => photo.shot))].flatMap(key => {
    const shot = listed.has(key) ? undefined : shotByKey(key);
    return shot ? [{ ...shot, where: "", frameId: null as number | null, seen: false, custom: false }] : [];
  });
  return {
    id: check.id,
    status: check.status,
    problem: check.problem,
    /** The model's work was interrupted: the page asks for it again. */
    stalled: working && !jobs.has(check.id) && (!check.workAt || Date.now() - check.workAt.getTime() > STALE_MS),
    createdAt: check.createdAt.toISOString(),
    finishedAt: check.finishedAt?.toISOString() ?? null,
    comparedTo: earlier?.createdAt.toISOString() ?? null,
    modelReady: homeCheckReady(),
    property: { id: String(home.id), name: home.name, isCabin },
    shots: [...spots.list, ...strays].map(({ key, area, title, how, where, frameId, seen, custom }) => ({ key, area, title, how, where, frameId, seen, custom })),
    plan: await homeCheckPlanView(home.id, isCabin),
    limits: { photos: HOME_CHECK_LIMITS.photosPerCheck, perShot: HOME_CHECK_LIMITS.perShot, perOther: HOME_CHECK_LIMITS.perOther },
    photos: photos.map(photo => ({
      id: photo.id,
      shot: photo.shot,
      width: photo.width,
      height: photo.height,
      reviewed: photo.review !== null,
      problem: photo.reviewProblem,
      // Findings are shown once the whole visit is in, so the report doesn't shift under a thumb.
      review: done ? photo.review as PhotoReview | null : null,
      marks: Object.fromEntries(marks.filter(mark => mark.photoId === photo.id)
        .map(mark => [mark.finding, { mark: mark.mark as Mark, taskId: mark.taskId }])),
    })),
    questions: check.status === "taking" || check.status === "asking" ? [] : check.questions as Question[],
    answers: check.answers as Record<string, string>,
    progress: { done: photos.filter(photo => photo.review !== null || photo.reviewProblem !== null).length, total: photos.length },
    summary: done ? check.summary as Summary | null : null,
  };
}

// ── photos ────────────────────────────────────────────────────────────────────

export async function addHomeCheckPhoto(scope: CheckScope, checkId: number, body: { shot?: unknown; image?: unknown; small?: unknown }) {
  const check = await findCheck(scope, checkId);
  if (check.status !== "taking") throw new HomeCheckError(409, "This home check is already being looked at.");
  const home = await findProperty(scope, check.propertyId);
  if (body.shot !== OTHER_SHOT && !(await homeSpots(home.id, home.type === "cabin")).takes(body.shot)) throw new HomeCheckError(400, "That isn't one of this home's photos.");
  const full = parsePhoto(body.image, "full");
  if (!full.ok) throw new HomeCheckError(full.status, full.error);
  const small = parsePhoto(body.small, "small");
  if (!small.ok) throw new HomeCheckError(small.status, small.error);
  if (!takeUpload(scope.householdId)) throw new HomeCheckError(429, "That's a lot of photos. Try again in a while.");
  const shot = body.shot as string;
  return db.transaction(async tx => {
    // Counted under a lock, so photos sent together can't slip past the limits.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('home_check_photos'), ${check.id})`);
    // Read again under the lock: "Done" may have been tapped while this photo was on its way.
    const [now] = await tx.select({ status: homeChecksTable.status }).from(homeChecksTable).where(eq(homeChecksTable.id, check.id)).for("share");
    if (now?.status !== "taking") throw new HomeCheckError(409, "This home check is already being looked at.");
    const existing = await tx.select({ shot: homeCheckPhotosTable.shot }).from(homeCheckPhotosTable).where(eq(homeCheckPhotosTable.checkId, check.id));
    if (existing.length >= HOME_CHECK_LIMITS.photosPerCheck) throw new HomeCheckError(409, `A home check holds ${HOME_CHECK_LIMITS.photosPerCheck} photos. Remove one to add another.`);
    const ofShot = existing.filter(photo => photo.shot === shot).length;
    if (ofShot >= (shot === OTHER_SHOT ? HOME_CHECK_LIMITS.perOther : HOME_CHECK_LIMITS.perShot)) throw new HomeCheckError(409, "That spot has enough photos. Remove one to add another.");
    const [saved] = await tx.insert(homeCheckPhotosTable)
      .values({ checkId: check.id, shot, width: full.width, height: full.height, image: full.bytes, small: small.bytes })
      .returning({ id: homeCheckPhotosTable.id });
    return { id: saved.id, shot, width: full.width, height: full.height };
  });
}

export async function removeHomeCheckPhoto(scope: CheckScope, checkId: number, photoId: number): Promise<void> {
  const check = await findCheck(scope, checkId);
  if (check.status !== "taking") throw new HomeCheckError(409, "This home check is already being looked at.");
  await db.delete(homeCheckPhotosTable).where(and(eq(homeCheckPhotosTable.id, photoId), eq(homeCheckPhotosTable.checkId, check.id)));
}

export async function homeCheckPhotoBytes(scope: CheckScope, checkId: number, photoId: number, size: "full" | "small"): Promise<Buffer | null> {
  const check = await findCheck(scope, checkId);
  const [photo] = await db.select({ bytes: size === "full" ? homeCheckPhotosTable.image : homeCheckPhotosTable.small })
    .from(homeCheckPhotosTable).where(and(eq(homeCheckPhotosTable.id, photoId), eq(homeCheckPhotosTable.checkId, check.id)));
  return photo?.bytes ?? null;
}

export async function deleteHomeCheck(scope: CheckScope, checkId: number): Promise<void> {
  const check = await findCheck(scope, checkId);
  // Photos and marks go with it. Tasks made from its findings stay in Maintenance.
  await db.delete(homeChecksTable).where(eq(homeChecksTable.id, check.id));
}

// ── the model's work, in the background ───────────────────────────────────────

const jobs = new Map<number, Promise<void>>();

/** Resolves when this visit's background work (if any) has finished. For tests. */
export const homeCheckSettled = (checkId: number): Promise<void> => jobs.get(checkId) ?? Promise.resolve();

function launch(checkId: number, log: CheckLog, job: () => Promise<void>): void {
  if (jobs.has(checkId)) return;
  const run = job()
    .catch(err => {
      // Name only: an error's message can hold what it tried to save.
      log.warn({ errName: (err as Error)?.name }, "Home check work stopped");
      // Back a step, where "try again" is offered, so nothing is asked for (and paid for) again by itself.
      const back = (from: string, to: string) => db.update(homeChecksTable).set({ status: to, problem: "failed", workAt: null })
        .where(and(eq(homeChecksTable.id, checkId), eq(homeChecksTable.status, from)));
      return back("asking", "taking").then(() => back("reviewing", "questions")).then(() => undefined, () => undefined);
    })
    .finally(() => jobs.delete(checkId));
  jobs.set(checkId, run);
}

const beat = (checkId: number) => db.update(homeChecksTable).set({ workAt: new Date() }).where(eq(homeChecksTable.id, checkId)).then(() => undefined, () => undefined);

/** The row exactly as it was read: same step, same heartbeat. Two servers taking over stale work can't both win. */
const asRead = (check: HomeCheck) => and(
  eq(homeChecksTable.id, check.id), eq(homeChecksTable.status, check.status),
  check.workAt ? eq(homeChecksTable.workAt, check.workAt) : isNull(homeChecksTable.workAt),
);

const isStale = (check: HomeCheck) => !jobs.has(check.id) && (!check.workAt || Date.now() - check.workAt.getTime() > STALE_MS);

/**
 * "Done taking photos": the model takes a first look and writes its quick
 * questions. Asking twice is safe: the second ask finds it already working.
 */
export async function beginQuestions(scope: CheckScope, checkId: number, today: string, log: CheckLog, ask: AskModel = askHomeCheckModel): Promise<void> {
  const check = await findCheck(scope, checkId);
  if (check.status !== "taking" && !(check.status === "asking" && isStale(check))) return;
  if (!homeCheckReady()) throw new HomeCheckError(503, "Home check isn't switched on yet.");
  const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(homeCheckPhotosTable).where(eq(homeCheckPhotosTable.checkId, check.id));
  if (!count) throw new HomeCheckError(400, "Take at least one photo first.");
  const claimed = await db.update(homeChecksTable).set({ status: "asking", problem: null, workAt: new Date() })
    .where(asRead(check))
    .returning({ id: homeChecksTable.id });
  if (!claimed.length) return;
  launch(check.id, log, () => runQuestions(check, today, log, ask));
}

async function runQuestions(check: HomeCheck, today: string, log: CheckLog, ask: AskModel): Promise<void> {
  const back = (problem: string) => db.update(homeChecksTable).set({ status: "taking", problem, workAt: null })
    .where(and(eq(homeChecksTable.id, check.id), eq(homeChecksTable.status, "asking")));
  if (!takeHomeCheckCall("pass", check.householdId)) {
    await back("limit");
    return;
  }
  const photos = await db.select({ id: homeCheckPhotosTable.id, shot: homeCheckPhotosTable.shot, small: homeCheckPhotosTable.small })
    .from(homeCheckPhotosTable).where(eq(homeCheckPhotosTable.checkId, check.id)).orderBy(asc(homeCheckPhotosTable.id));
  const earlier = await earlierVisit(check);
  const home = await homeFacts(check, today, earlier?.createdAt ?? null);
  const spots = await homeSpots(check.propertyId, home.isCabin);
  const parts: AskPart[] = [];
  for (const photo of photos) {
    parts.push({ text: `Photo ${photo.id}. Taken for: ${spots.title(photo.shot) ?? "something else they wanted looked at"}.` }, { image: photo.small });
  }
  parts.push({ text: "Those are this visit's photos. Ask your quick questions." });
  const asked = await ask({
    kind: "questions", system: questionsSystem(HOME_CHECK_LIMITS.questions),
    data: homeData(home), parts, schema: QUESTIONS_SCHEMA,
  });
  log.info({ event: "home_check_questions", ok: asked.ok, problem: asked.ok ? undefined : asked.problem, photos: photos.length, ms: asked.ms }, "Home check");
  if (!asked.ok) {
    await back(asked.problem);
    return;
  }
  const questions = tidyQuestions(asked.json, photos.map(photo => photo.id));
  await db.update(homeChecksTable).set({ status: "questions", questions, answers: {}, problem: null, workAt: null })
    .where(and(eq(homeChecksTable.id, check.id), eq(homeChecksTable.status, "asking")));
}

/** The latest finished visit to the same home before this one: what this visit's photos are compared with. */
async function earlierVisit(check: HomeCheck) {
  const [earlier] = await db.select({ id: homeChecksTable.id, createdAt: homeChecksTable.createdAt }).from(homeChecksTable)
    .where(and(
      eq(homeChecksTable.householdId, check.householdId), eq(homeChecksTable.propertyId, check.propertyId),
      eq(homeChecksTable.status, "done"), lt(homeChecksTable.id, check.id),
    ))
    .orderBy(desc(homeChecksTable.id)).limit(1);
  return earlier ?? null;
}

/**
 * The answers are in (or there were no questions): review every photo, then
 * write the report. Also "try again" for a visit that was interrupted or had
 * photos that failed: only photos without a review are sent again.
 */
export async function beginReview(scope: CheckScope, checkId: number, answers: unknown, today: string, log: CheckLog, ask: AskModel = askHomeCheckModel): Promise<void> {
  const check = await findCheck(scope, checkId);
  const retry = check.status === "done" && check.problem !== null;
  if (check.status !== "questions" && !retry && !(check.status === "reviewing" && isStale(check))) return;
  if (!homeCheckReady()) throw new HomeCheckError(503, "Home check isn't switched on yet.");
  // Answers are taken once, from the questions screen. "Try again" sends none and keeps the ones given.
  const given = check.status === "questions" && !!answers && typeof answers === "object" && !Array.isArray(answers);
  const saved = given
    ? cleanAnswers(answers, check.questions as Question[])
    : check.answers as Record<string, string>;
  const claimed = await db.update(homeChecksTable).set({ status: "reviewing", answers: saved, problem: null, workAt: new Date() })
    .where(asRead(check))
    .returning({ id: homeChecksTable.id });
  if (!claimed.length) return;
  if (retry) {
    await db.update(homeCheckPhotosTable).set({ reviewProblem: null })
      .where(and(eq(homeCheckPhotosTable.checkId, check.id), isNull(homeCheckPhotosTable.review)));
  }
  launch(check.id, log, () => runReview({ ...check, answers: saved }, today, log, ask));
}

async function runReview(check: HomeCheck, today: string, log: CheckLog, ask: AskModel): Promise<void> {
  const started = Date.now();
  const earlier = await earlierVisit(check);
  const home = await homeFacts(check, today, earlier?.createdAt ?? null);
  const spots = await homeSpots(check.propertyId, home.isCabin);
  const questions = check.questions as Question[];
  const given = check.answers as Record<string, string>;
  const answered: Answered[] = questions.filter(question => given[question.id]).map(question => ({ question, answer: given[question.id] }));
  const system = photoSystem();
  const data = homeData(home, answered);

  // Last visit's photo of each spot (the first one), for comparing. "Other" photos have no spot to match.
  const before = new Map<string, { id: number; width: number; height: number; found: string[] }>();
  if (earlier) {
    for (const photo of await photosOf(earlier.id)) {
      if (photo.shot === OTHER_SHOT || before.has(photo.shot)) continue;
      before.set(photo.shot, { id: photo.id, width: photo.width, height: photo.height, found: ((photo.review as PhotoReview | null)?.findings ?? []).map(finding => finding.title) });
    }
  }

  const waiting = (await photosOf(check.id)).filter(photo => photo.review === null);
  let failed = 0;
  const lookAt = async (photo: typeof waiting[number]): Promise<AskProblem | "limit" | "gone" | null> => {
    const [mine] = await db.select({ image: homeCheckPhotosTable.image }).from(homeCheckPhotosTable).where(eq(homeCheckPhotosTable.id, photo.id));
    if (!mine) return "gone"; // the visit was deleted meanwhile
    if (!takeHomeCheckCall("photo", check.householdId)) return "limit";
    const parts: AskPart[] = [
      { text: `Photo ${photo.id}, ${photo.width}×${photo.height} pixels. Taken for: ${spots.forModel(photo.shot)}` },
      { image: mine.image },
    ];
    const then = before.get(photo.shot);
    const [old] = then ? await db.select({ image: homeCheckPhotosTable.image }).from(homeCheckPhotosTable).where(eq(homeCheckPhotosTable.id, then.id)) : [];
    if (then && old && earlier) {
      parts.push(
        { text: `The same spot at their last visit on ${dateOnly(earlier.createdAt)} (${then.width}×${then.height} pixels), for comparison only. Found then: ${then.found.length ? then.found.join("; ") : "nothing"}.` },
        { image: old.image },
      );
    }
    const asked = await ask({ kind: "photo", system, data, parts, schema: PHOTO_SCHEMA });
    const review = asked.ok ? tidyReview(asked.json, photo.width, photo.height, !!(then && old)) : null;
    if (!review) return asked.ok ? "unreadable" : asked.problem;
    await db.update(homeCheckPhotosTable).set({ review, reviewProblem: null }).where(eq(homeCheckPhotosTable.id, photo.id));
    return null;
  };
  // Never throws: one photo that can't be read or saved must not stop the
  // others, or leave them running after this job has been given up on.
  const reviewOne = async (photo: typeof waiting[number]): Promise<void> => {
    const problem = await lookAt(photo).catch((err): "failed" => {
      log.warn({ errName: (err as Error)?.name }, "Home check photo stopped");
      return "failed";
    });
    if (problem === "gone") return;
    if (problem) {
      failed += 1;
      await db.update(homeCheckPhotosTable).set({ reviewProblem: problem }).where(eq(homeCheckPhotosTable.id, photo.id)).then(() => undefined, () => undefined);
    }
    await beat(check.id);
  };
  // The first photo goes alone, so the ones after it reuse the cached instructions.
  const queue = [...waiting];
  const first = queue.shift();
  if (first) await reviewOne(first);
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) await reviewOne(next);
  }));

  const all = await photosOf(check.id);
  const reviewed = all.filter(photo => photo.review !== null);
  if (!reviewed.length) {
    // Nothing came back at all: back to where "try again" is offered.
    const why = all.find(photo => photo.reviewProblem)?.reviewProblem ?? "failed";
    await db.update(homeChecksTable).set({ status: "questions", problem: why, workAt: null })
      .where(and(eq(homeChecksTable.id, check.id), eq(homeChecksTable.status, "reviewing")));
    log.info({ event: "home_check_review", outcome: "nothing", problem: why, photos: all.length, ms: Date.now() - started }, "Home check");
    return;
  }

  let summary: Summary | null = null;
  if (takeHomeCheckCall("pass", check.householdId)) {
    const asked = await ask({
      kind: "summary",
      system: summarySystem(),
      data,
      parts: [{
        text: JSON.stringify(reviewed.map(photo => ({ photo: photo.id, taken_for: spots.title(photo.shot) ?? "something else", review: photo.review }))),
      }],
      schema: SUMMARY_SCHEMA,
    });
    summary = asked.ok ? tidySummary(asked.json, reviewed.map(photo => photo.id)) : null;
  }
  const missing = all.length - reviewed.length;
  await db.update(homeChecksTable)
    .set({
      status: "done", summary, model: homeCheckModel(), comparedToId: earlier?.id ?? null,
      problem: missing ? "some_photos" : summary ? null : "no_summary", workAt: null, finishedAt: new Date(),
    })
    .where(and(eq(homeChecksTable.id, check.id), eq(homeChecksTable.status, "reviewing")));
  log.info({ event: "home_check_review", outcome: "done", photos: all.length, reviewedNow: waiting.length - failed, failed: missing, summary: !!summary, compared: !!earlier, ms: Date.now() - started }, "Home check");
}

// ── what the parent says about a finding ──────────────────────────────────────

/**
 * Marks one finding useful, already known or wrong (null clears it), or adds
 * it to Maintenance as a one-off task. A finding makes at most one task, and
 * a task with the same name at that home is linked instead of doubled.
 */
export async function markHomeCheckFinding(
  scope: CheckScope, checkId: number, photoId: number, index: number,
  body: { mark?: unknown; addTask?: unknown }, today: string,
): Promise<{ mark: Mark | null; taskId: number | null; taskAdded: boolean }> {
  const check = await findCheck(scope, checkId);
  if (check.status !== "done") throw new HomeCheckError(409, "The home check isn't finished yet.");
  const [photo] = await db.select({ review: homeCheckPhotosTable.review }).from(homeCheckPhotosTable)
    .where(and(eq(homeCheckPhotosTable.id, photoId), eq(homeCheckPhotosTable.checkId, check.id)));
  const finding = Number.isInteger(index) ? (photo?.review as PhotoReview | null)?.findings[index] : undefined;
  if (!finding) throw new HomeCheckError(404, "That finding is gone.");
  const at = and(eq(homeCheckMarksTable.photoId, photoId), eq(homeCheckMarksTable.finding, index));

  if (body.addTask === true) {
    return db.transaction(async tx => {
      // The same lock task creation takes, so two taps can't make two tasks.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${check.propertyId})`);
      const [existing] = await tx.select().from(homeCheckMarksTable).where(at);
      if (existing?.taskId) return { mark: "useful" as const, taskId: existing.taskId, taskAdded: false };
      const task = taskFromFinding(finding, today, check.createdAt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }));
      const wanted = canonicalizeMaintenanceTitle(task.title);
      const same = (await tx.select({ id: maintenanceTasksTable.id, title: maintenanceTasksTable.title }).from(maintenanceTasksTable)
        .where(eq(maintenanceTasksTable.propertyId, check.propertyId)))
        .find(candidate => canonicalizeMaintenanceTitle(candidate.title) === wanted);
      const taskId = same?.id ?? (await tx.insert(maintenanceTasksTable).values({
        title: task.title, description: task.description, propertyId: check.propertyId, category: task.category,
        frequencyDays: null, scheduleType: "one-time", isCompleted: false, isCleanerTask: false, nextDueDate: task.nextDueDate,
      }).returning({ id: maintenanceTasksTable.id }))[0].id;
      await tx.insert(homeCheckMarksTable).values({ photoId, finding: index, mark: "useful", taskId })
        .onConflictDoUpdate({ target: [homeCheckMarksTable.photoId, homeCheckMarksTable.finding], set: { mark: "useful", taskId, markedAt: new Date() } });
      return { mark: "useful" as const, taskId, taskAdded: !same };
    });
  }

  if (body.mark === null) {
    // A finding that became a task keeps its link; only the opinion is cleared.
    await db.delete(homeCheckMarksTable).where(and(at, isNull(homeCheckMarksTable.taskId)));
    const [left] = await db.select().from(homeCheckMarksTable).where(at);
    return { mark: left ? left.mark as Mark : null, taskId: left?.taskId ?? null, taskAdded: false };
  }
  if (!(MARKS as readonly unknown[]).includes(body.mark)) throw new HomeCheckError(400, "Pick useful, already knew or not right.");
  const mark = body.mark as Mark;
  const [saved] = await db.insert(homeCheckMarksTable).values({ photoId, finding: index, mark })
    .onConflictDoUpdate({ target: [homeCheckMarksTable.photoId, homeCheckMarksTable.finding], set: { mark, markedAt: new Date() } })
    .returning();
  return { mark, taskId: saved.taskId, taskAdded: false };
}

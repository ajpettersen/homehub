import { Router, type Response } from "express";
import { db, peopleTable } from "@workspace/db";
import { and, inArray } from "drizzle-orm";
import { resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { householdZones } from "../lib/parentAlerts";
import { getApprovedHouseholdScope, isApprovedLinkedAdultScope } from "../middlewares/requireApprovedHousehold";
import {
  BABYSITTER_SECTIONS, BabysitterInputError, CONTACT_LABEL_MAX, MAX_CONTACTS, POISON_CONTROL_PHONE, SECTION_MAX_CHARS,
  isMissingTable, isShown, loadBabysitterInfo, parseContacts, parseSections, parseShown, saveBabysitterInfo,
  type BabysitterInfo,
} from "../lib/babysitterInfo";
import {
  EMPTY_TONIGHT, SCREEN_CHOICES, TONIGHT_TEXT_MAX, clearTonight, loadKids, loadTonight, parseTonight, saveTonight,
  type SitterTonight, type TonightState,
} from "../lib/babysitterTonight";

// Babysitter info in the signed-in app (People → Babysitter info, and the
// switch in Settings → Wall screen). Family accounts can read it; only an
// approved adult linked to a family record changes it or turns it on.
// Tonight's check-in notes (lib/babysitterTonight.ts) ride along: set with
// PUT /babysitter/tonight, wiped whenever sitter mode goes off or starts
// afresh. Never log their text.

const router = Router();

function familyScope(res: Response) {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family") {
    res.status(403).json({ error: "Babysitter info is for family accounts." });
    return null;
  }
  return scope;
}

function parentScope(res: Response) {
  const scope = getApprovedHouseholdScope(res);
  if (!isApprovedLinkedAdultScope(scope)) {
    res.status(403).json({ error: "Only a parent can change babysitter info." });
    return null;
  }
  return scope;
}

function tonightJson(tonight: SitterTonight | null) {
  if (!tonight) return null;
  return { ...tonight, bedtimes: tonight.bedtimes.map(bedtime => ({ ...bedtime, memberId: String(bedtime.memberId) })) };
}

function toJson(info: BabysitterInfo, canEdit: boolean, tonight: TonightState, kids: Array<{ id: number; name: string }>) {
  return {
    sections: info.sections,
    contacts: info.contacts.map(contact => ({ personId: String(contact.personId), label: contact.label })),
    show911: info.show911,
    showPoisonControl: info.showPoisonControl,
    shownMode: info.shownMode,
    shownUntil: info.shownUntil?.toISOString() ?? null,
    shownNow: isShown(info),
    canEdit,
    limits: { sectionChars: SECTION_MAX_CHARS, contacts: MAX_CONTACTS, labelChars: CONTACT_LABEL_MAX },
    sectionDefs: BABYSITTER_SECTIONS,
    poisonControlPhone: POISON_CONTROL_PHONE,
    // Tonight's notes: null when there are none or sitter mode is off.
    tonight: isShown(info) ? tonightJson(tonight.tonight) : null,
    // The last notes used, only to prefill the next check-in (parents only).
    tonightDefaults: canEdit ? tonightJson(tonight.defaults) : null,
    // False until migration 0125: the app then turns sitter mode on without asking.
    tonightReady: tonight.ready,
    kids: kids.map(kid => ({ id: String(kid.id), name: kid.name })),
    tonightLimits: { textChars: TONIGHT_TEXT_MAX },
    screenChoices: SCREEN_CHOICES,
  };
}

/** Everything GET /babysitter answers, read fresh (which also wipes notes left from a sitter mode that ran out). */
async function fullJson(householdId: number, canEdit: boolean, loaded?: BabysitterInfo) {
  const info = loaded ?? await loadBabysitterInfo(householdId);
  const [tonight, kids] = await Promise.all([loadTonight(householdId, info), loadKids(householdId)]);
  return toJson(info, canEdit, tonight, kids);
}

function sendError(req: { log: { error: (obj: object, msg: string) => void } }, res: Response, err: unknown, what: string) {
  if (err instanceof BabysitterInputError) {
    res.status(400).json({ error: err.message });
    return;
  }
  if (isMissingTable(err)) {
    res.status(503).json({ error: "Babysitter info needs a database update first (migration 0069)." });
    return;
  }
  // Never log `err` itself: Drizzle puts the saved values (phone numbers, instructions) in its message.
  const code = (err as { cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code ?? (err as Error)?.name;
  req.log.error({ code }, what);
  res.status(500).json({ error: "Internal server error" });
}

router.get("/babysitter", async (req, res) => {
  try {
    const scope = familyScope(res);
    if (!scope) return;
    res.set("Cache-Control", "no-store");
    res.json(await fullJson(scope.householdId, isApprovedLinkedAdultScope(scope)));
  } catch (err) {
    sendError(req, res, err, "Failed to load babysitter info");
  }
});

/** PUT /api/babysitter {sections, contacts, show911, showPoisonControl} — what the Babysitter tab shows. */
router.put("/babysitter", async (req, res) => {
  try {
    const scope = parentScope(res);
    if (!scope) return;
    const body = req.body ?? {};
    const values: Partial<BabysitterInfo> = {};
    if (body.sections !== undefined) values.sections = parseSections(body.sections);
    if (body.contacts !== undefined) {
      const contacts = parseContacts(body.contacts);
      // Only people from this household's own properties.
      const ids = contacts.map(contact => contact.personId);
      const allowed = ids.length === 0 || scope.propertyIds.length === 0 ? [] : await db
        .select({ id: peopleTable.id }).from(peopleTable)
        .where(and(inArray(peopleTable.id, ids), inArray(peopleTable.propertyId, scope.propertyIds)));
      const allowedIds = new Set(allowed.map(row => row.id));
      if (contacts.some(contact => !allowedIds.has(contact.personId))) {
        res.status(400).json({ error: "One of those people isn't in your People list anymore. Reload and try again." });
        return;
      }
      values.contacts = contacts;
    }
    for (const key of ["show911", "showPoisonControl"] as const) {
      if (body[key] === undefined) continue;
      if (typeof body[key] !== "boolean") throw new BabysitterInputError(`${key} must be true or false`);
      values[key] = body[key];
    }
    res.json(await fullJson(scope.householdId, true, await saveBabysitterInfo(scope.householdId, values)));
  } catch (err) {
    sendError(req, res, err, "Failed to save babysitter info");
  }
});

/** The clock "on" ends by (10 PM): the browser's zone, else the household's (Notifications, then Workouts), else UTC. */
async function sitterZone(householdId: number, body: unknown): Promise<string> {
  const asked = resolveMaintenanceTimeZone((body as { timezone?: unknown } | null)?.timezone);
  if (asked) return asked;
  return (await householdZones([householdId]).catch(() => new Map<number, string>())).get(householdId) ?? "UTC";
}

/** PUT /api/babysitter/shown {mode: "off" | "on" | "until", until?} — whether the wall screen shows it. */
router.put("/babysitter/shown", async (req, res) => {
  try {
    const scope = parentScope(res);
    if (!scope) return;
    const shown = parseShown(req.body ?? {}, Date.now(), await sitterZone(scope.householdId, req.body));
    const before = await loadBabysitterInfo(scope.householdId);
    // Off, or on afresh: tonight's notes are from an evening that's over.
    if (shown.shownMode === "off" || !isShown(before)) await clearTonight(scope.householdId);
    res.json(await fullJson(scope.householdId, true, await saveBabysitterInfo(scope.householdId, shown)));
  } catch (err) {
    sendError(req, res, err, "Failed to switch the babysitter tab");
  }
});

/**
 * PUT /api/babysitter/tonight {bedtimes?, screenChoice?, screenNote?, food?,
 * where?, homeAt?, notes?, shown?: {mode, until?}} — tonight's check-in notes.
 * Fields left out keep their value; "" or null clears one. With `shown`, sitter
 * mode is switched in the same call (the app's "Save & turn on sitter mode");
 * without it, sitter mode must already be on. `shown.mode` "off" isn't allowed
 * here: turning it off is PUT /babysitter/shown, which wipes the notes.
 */
router.put("/babysitter/tonight", async (req, res) => {
  try {
    const scope = parentScope(res);
    if (!scope) return;
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const shownBody = body.shown;
    let shown: ReturnType<typeof parseShown> | null = null;
    if (shownBody !== undefined && shownBody !== null) {
      if (typeof shownBody !== "object") throw new BabysitterInputError("shown must be {mode, until}");
      shown = parseShown(shownBody as { mode?: unknown; until?: unknown }, Date.now(), await sitterZone(scope.householdId, body));
      if (shown.shownMode === "off") throw new BabysitterInputError("To turn sitter mode off, use PUT /api/babysitter/shown.");
    }
    const info = await loadBabysitterInfo(scope.householdId);
    const wasOn = isShown(info);
    if (!wasOn && !shown) {
      res.status(409).json({ error: "Sitter mode is off. Turn it on first (or send shown with the notes)." });
      return;
    }
    // loadTonight already wiped notes left from a sitter mode that ran out.
    const state = await loadTonight(scope.householdId, info);
    if (!state.ready) {
      res.status(503).json({ error: "Tonight's notes need a database update first (migration 0125)." });
      return;
    }
    const kids = await loadKids(scope.householdId);
    const base = wasOn ? state.tonight ?? EMPTY_TONIGHT : EMPTY_TONIGHT;
    const tonight = parseTonight(body, new Set(kids.map(kid => kid.id)), base);
    // Notes first: if switching on then fails, notes saved while it's off are wiped on the next read.
    await saveTonight(scope.householdId, tonight);
    const saved = shown ? await saveBabysitterInfo(scope.householdId, shown) : info;
    res.json(await fullJson(scope.householdId, true, saved));
  } catch (err) {
    sendError(req, res, err, "Failed to save tonight's babysitter notes");
  }
});

export default router;

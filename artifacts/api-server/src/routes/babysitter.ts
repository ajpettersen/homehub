import { Router, type Response } from "express";
import { db, peopleTable } from "@workspace/db";
import { and, inArray } from "drizzle-orm";
import { getApprovedHouseholdScope, isApprovedLinkedAdultScope } from "../middlewares/requireApprovedHousehold";
import {
  BABYSITTER_SECTIONS, BabysitterInputError, CONTACT_LABEL_MAX, MAX_CONTACTS, POISON_CONTROL_PHONE, SECTION_MAX_CHARS,
  isMissingTable, isShown, loadBabysitterInfo, parseContacts, parseSections, parseShown, saveBabysitterInfo,
  type BabysitterInfo,
} from "../lib/babysitterInfo";

// Babysitter info in the signed-in app (People → Babysitter info, and the
// switch in Settings → Wall screen). Family accounts can read it; only an
// approved adult linked to a family record changes it or turns it on.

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

function toJson(info: BabysitterInfo, canEdit: boolean) {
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
  };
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
    res.json(toJson(await loadBabysitterInfo(scope.householdId), isApprovedLinkedAdultScope(scope)));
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
    res.json(toJson(await saveBabysitterInfo(scope.householdId, values), true));
  } catch (err) {
    sendError(req, res, err, "Failed to save babysitter info");
  }
});

/** PUT /api/babysitter/shown {mode: "off" | "on" | "until", until?} — whether the wall screen shows it. */
router.put("/babysitter/shown", async (req, res) => {
  try {
    const scope = parentScope(res);
    if (!scope) return;
    const shown = parseShown(req.body ?? {});
    res.json(toJson(await saveBabysitterInfo(scope.householdId, shown), true));
  } catch (err) {
    sendError(req, res, err, "Failed to switch the babysitter tab");
  }
});

export default router;

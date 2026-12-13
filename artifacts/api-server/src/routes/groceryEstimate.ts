import { Router, type Response } from "express";
import { db, groceryPricesTable, householdStoresTable } from "@workspace/db";
import { and, desc, eq } from "drizzle-orm";
import { requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import {
  GroceryEstimateNeedsMigration,
  readEstimate,
  refreshEstimate,
  savePrice,
} from "../lib/groceryEstimate";
import { RECEIPT_LIMITS, askModelAboutReceipt } from "../lib/groceryReceipt";
import { cleanConfirmedLines, cleanReceipt, cleanReceiptDate } from "../lib/groceryReceiptRules";
import { takeVoiceSlot } from "../lib/voiceLimits";
import { localToday } from "../lib/maintenanceDates";
import { parseRecipeImage } from "./ai";

// The shopping list's cost estimate and the prices it learns from. Adults
// only (what a family spends is not for a cleaner's or a kid's login).
const router = Router();

function fail(res: Response, err: unknown, log: (name: string) => void) {
  if (err instanceof GroceryEstimateNeedsMigration) {
    res.status(503).json({ error: "Cost estimates aren't switched on yet." });
    return;
  }
  // Names only: an error's message can hold what was on the list.
  log((err as Error)?.name ?? "Error");
  res.status(500).json({ error: "Couldn't work out an estimate. Please try again." });
}

function parseId(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// The saved estimate and whether the list changed since. Never calls the model.
router.get("/grocery-estimate", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const listId = parseId(req.query.listId);
  if (!listId) {
    res.status(400).json({ error: "listId is required" });
    return;
  }
  try {
    const view = await readEstimate(listId, scope.propertyIds);
    if (!view) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.json(view);
  } catch (err) {
    fail(res, err, name => req.log.error({ err: { name } }, "Failed to read grocery estimate"));
  }
});

// Work it out again (one model call at most; free when nothing changed).
router.post("/grocery-estimate/refresh", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const listId = parseId(req.body?.listId);
  if (!listId) {
    res.status(400).json({ error: "listId is required" });
    return;
  }
  try {
    const outcome = await refreshEstimate(listId, scope.propertyIds);
    if (outcome.kind === "missing") {
      res.status(404).json({ error: "Not found" });
      return;
    }
    if (outcome.kind === "limited") {
      res.status(429).json({ error: "That's enough estimates for today. Try again tomorrow.", ...outcome.view });
      return;
    }
    res.json(outcome.view);
  } catch (err) {
    fail(res, err, name => req.log.error({ err: { name } }, "Failed to refresh grocery estimate"));
  }
});

async function householdStoreIds(householdId: number): Promise<Map<number, string>> {
  const stores = await db.select({ id: householdStoresTable.id, name: householdStoresTable.name })
    .from(householdStoresTable).where(eq(householdStoresTable.householdId, householdId));
  return new Map(stores.map(store => [store.id, store.name]));
}

router.get("/grocery-prices", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  try {
    const [rows, stores] = await Promise.all([
      db.select().from(groceryPricesTable)
        .where(eq(groceryPricesTable.householdId, scope.householdId))
        .orderBy(desc(groceryPricesTable.boughtOn), desc(groceryPricesTable.id))
        .limit(300),
      householdStoreIds(scope.householdId),
    ]);
    res.json(rows.map(row => ({
      id: String(row.id),
      item: row.itemKey,
      storeId: row.storeId === null ? null : String(row.storeId),
      storeName: row.storeId === null ? null : stores.get(row.storeId) ?? null,
      priceCents: row.priceCents,
      sizeText: row.sizeText,
      source: row.source,
      boughtOn: row.boughtOn,
    })));
  } catch (err) {
    if ((err as { code?: string; cause?: { code?: string } })?.code === "42P01" || (err as { cause?: { code?: string } })?.cause?.code === "42P01") {
      res.json([]);
      return;
    }
    fail(res, err, name => req.log.error({ err: { name } }, "Failed to list grocery prices"));
  }
});

// A price typed by hand ("Takis are $3.49 at Trader Joe's").
router.post("/grocery-prices", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const priceCents = Number(req.body?.priceCents);
  const rawStore = req.body?.storeId;
  if (!name || name.length > 120 || !Number.isInteger(priceCents) || priceCents < 1 || priceCents > 100_000) {
    res.status(400).json({ error: "An item name and a price between 1 cent and $1,000 are required" });
    return;
  }
  try {
    let storeId: number | null = null;
    if (rawStore !== undefined && rawStore !== null && rawStore !== "") {
      storeId = parseId(rawStore);
      if (!storeId || !(await householdStoreIds(scope.householdId)).has(storeId)) {
        res.status(404).json({ error: "Store not found" });
        return;
      }
    }
    const saved = await savePrice({
      householdId: scope.householdId,
      name,
      storeId,
      priceCents,
      sizeText: typeof req.body?.sizeText === "string" ? req.body.sizeText : null,
      source: "typed",
      createdBy: scope.clerkId,
    });
    if (!saved) {
      res.status(400).json({ error: "That item name can't be saved" });
      return;
    }
    res.status(201).json({ ok: true });
  } catch (err) {
    fail(res, err, errName => req.log.error({ err: { name: errName } }, "Failed to save a grocery price"));
  }
});

// Read a receipt photo into item + price lines for a parent to check. The
// photo goes to the model and is dropped; nothing is saved by this call.
router.post("/grocery-receipt/read", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const image = parseRecipeImage(req.body?.image);
  if (image.error || !image.dataUrl) {
    res.status(400).json({ error: "Please send one photo (JPEG, PNG or WebP, up to 8 MB)." });
    return;
  }
  if (!takeVoiceSlot(RECEIPT_LIMITS, scope.householdId)) {
    res.status(429).json({ error: "That's enough receipts for today. Try again tomorrow." });
    return;
  }
  try {
    const stores = await householdStoreIds(scope.householdId);
    const raw = await askModelAboutReceipt(image.dataUrl);
    const reading = cleanReceipt(raw, [...stores].map(([id, name]) => ({ id, name })), localToday(req.body?.timezone));
    if (!reading) {
      res.status(422).json({ error: "We couldn't read prices from that picture. Try a flatter, closer photo of the receipt." });
      return;
    }
    res.json({
      storeId: reading.storeId === null ? null : String(reading.storeId),
      storeName: reading.storeName,
      boughtOn: reading.boughtOn,
      lines: reading.lines,
    });
  } catch (err) {
    // Names only: the error can hold what the receipt said.
    req.log.error({ err: { name: (err as Error)?.name ?? "Error" } }, "Failed to read a receipt");
    res.status(502).json({ error: "We couldn't read that receipt just now. Please try again." });
  }
});

// Save the lines a parent confirmed from a receipt. Prices only: no photo,
// no totals, nothing else from the receipt.
router.post("/grocery-prices/receipt", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const lines = cleanConfirmedLines(req.body?.lines);
  if (!lines) {
    res.status(400).json({ error: "Each line needs an item name and a price between 1 cent and $1,000 (80 lines at most)." });
    return;
  }
  const rawStore = req.body?.storeId;
  const rawDate = req.body?.boughtOn;
  const boughtOn = rawDate === undefined || rawDate === null || rawDate === "" ? null : cleanReceiptDate(rawDate, localToday(req.body?.timezone));
  if (rawDate && !boughtOn) {
    res.status(400).json({ error: "That date doesn't look right." });
    return;
  }
  try {
    let storeId: number | null = null;
    if (rawStore !== undefined && rawStore !== null && rawStore !== "") {
      storeId = parseId(rawStore);
      if (!storeId || !(await householdStoreIds(scope.householdId)).has(storeId)) {
        res.status(404).json({ error: "Store not found" });
        return;
      }
    }
    await db.transaction(async tx => {
      for (const line of lines) {
        await savePrice({
          householdId: scope.householdId,
          name: line.name,
          storeId,
          priceCents: line.priceCents,
          source: "receipt",
          boughtOn,
          createdBy: scope.clerkId,
        }, tx);
      }
    });
    res.status(201).json({ saved: lines.length });
  } catch (err) {
    fail(res, err, name => req.log.error({ err: { name } }, "Failed to save receipt prices"));
  }
});

router.delete("/grocery-prices/:id", async (req, res) => {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return;
  const id = parseId(req.params.id);
  if (!id) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  try {
    await db.delete(groceryPricesTable).where(and(
      eq(groceryPricesTable.id, id),
      eq(groceryPricesTable.householdId, scope.householdId),
    ));
    res.status(204).send();
  } catch (err) {
    fail(res, err, name => req.log.error({ err: { name } }, "Failed to delete a grocery price"));
  }
});

export default router;

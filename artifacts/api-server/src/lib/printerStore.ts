// The 3D printer's stored access code and latest status (migration 0158), and
// what parents' phones hear about it. The rules are in lib/printerRules.ts.
// The code is sealed with the household inside it, so a row copied to another
// household won't open, and it leaves the server only for that household's own
// wall tablet app (routes/printerRelayDevice.ts).
import { randomBytes } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db, printerConnectionsTable, printerStatusTable } from "@workspace/db";
import { isMissingTable, nullIfMissingTable } from "./dbErrors";
import { PRINTER_ACCESS_PURPOSE, decryptSecret, encryptSecret } from "./hatchCrypto";
import { printerAlert, type ParentAlert } from "./parentAlertRules";
import { PRINTER_SERIAL, cleanAccessCode, cleanPrinterAddress, nextPrinterStatus, printerNews, type PrinterReport, type PrinterStatus } from "./printerRules";

export interface PrinterAccess {
  code: string;
  /** The printer's own serial number, from the certificate the tablet checked the first time. */
  serial: string | null;
  /** Typed by a parent when the tablet can't find the printer. */
  address: string | null;
}

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret) throw new Error("SESSION_SECRET is required to store the 3D printer's access code");
  return secret;
}

function seal(householdId: number, access: PrinterAccess): string {
  return encryptSecret(JSON.stringify({ householdId, ...access }), sessionSecret(), PRINTER_ACCESS_PURPOSE);
}

function open(householdId: number, sealed: string): PrinterAccess | null {
  const text = decryptSecret(sealed, sessionSecret(), PRINTER_ACCESS_PURPOSE);
  if (!text) return null;
  try {
    const value = JSON.parse(text) as { householdId?: unknown; code?: unknown; serial?: unknown; address?: unknown };
    const code = cleanAccessCode(value.code);
    if (value.householdId !== householdId || !code || code === "zeros") return null;
    return {
      code,
      serial: typeof value.serial === "string" && PRINTER_SERIAL.test(value.serial) ? value.serial : null,
      address: cleanPrinterAddress(value.address),
    };
  } catch {
    return null;
  }
}

/** False until migration 0158 is applied. */
export async function printerReady(): Promise<boolean> {
  try {
    await db.select({ householdId: printerConnectionsTable.householdId }).from(printerConnectionsTable).limit(1);
    return true;
  } catch (err) {
    if (isMissingTable(err)) return false;
    throw err;
  }
}

/** A new code (or address): everything known about the printer before it starts over. */
export async function savePrinter(householdId: number, code: string, address: string | null, connectedBy: string): Promise<void> {
  const values = {
    encryptedLogin: seal(householdId, { code, serial: null, address }),
    version: randomBytes(9).toString("base64url"),
    codeRefused: false,
    connectedBy,
    updatedAt: new Date(),
  };
  await db.transaction(async tx => {
    await tx.insert(printerConnectionsTable).values({ householdId, ...values })
      .onConflictDoUpdate({ target: printerConnectionsTable.householdId, set: values });
    await tx.delete(printerStatusTable).where(eq(printerStatusTable.householdId, householdId));
  });
}

/** The status goes with it. */
export async function deletePrinter(householdId: number): Promise<void> {
  await db.delete(printerConnectionsTable).where(eq(printerConnectionsTable.householdId, householdId));
}

export interface StoredPrinter {
  version: string;
  /** null when it won't open (SESSION_SECRET changed): as good as refused. */
  access: PrinterAccess | null;
  codeRefused: boolean;
}

/** For the household's own tablet app only (routes/printerRelayDevice.ts). null = nothing connected, or before 0158. */
export async function loadPrinter(householdId: number): Promise<StoredPrinter | null> {
  const [row] = (await nullIfMissingTable(db.select().from(printerConnectionsTable)
    .where(eq(printerConnectionsTable.householdId, householdId)).limit(1))) ?? [];
  return row ? { version: row.version, access: open(householdId, row.encryptedLogin), codeRefused: row.codeRefused } : null;
}

export interface PrinterInfo { codeRefused: boolean; hasAddress: boolean; status: PrinterStatus | null }

/** For Settings: never the code, the serial number or the address. */
export async function printerInfo(householdId: number): Promise<PrinterInfo | null> {
  const stored = await loadPrinter(householdId);
  if (!stored) return null;
  return { codeRefused: stored.codeRefused || !stored.access, hasAddress: !!stored.access?.address, status: await printerStatus(householdId) };
}

export async function printerStatus(householdId: number): Promise<PrinterStatus | null> {
  const [row] = (await nullIfMissingTable(db.select().from(printerStatusTable)
    .where(eq(printerStatusTable.householdId, householdId)).limit(1))) ?? [];
  if (!row) return null;
  const { householdId: _household, ...status } = row;
  return status;
}

/**
 * Keeps a report from the tablet, if it's still about the code that's stored.
 * A refused code is marked, so it isn't handed out or tried again until a
 * parent enters a new one. "stale" = the parent changed or removed it.
 */
export async function keepPrinterReport(householdId: number, version: string, report: PrinterReport, now = new Date()): Promise<"kept" | "stale"> {
  return db.transaction(async tx => {
    const [row] = await tx.select().from(printerConnectionsTable)
      .where(eq(printerConnectionsTable.householdId, householdId)).limit(1).for("update");
    if (!row || row.version !== version || row.codeRefused) return "stale";
    const mine = and(eq(printerConnectionsTable.householdId, householdId), eq(printerConnectionsTable.version, version));
    if (report.link === "code_refused") {
      await tx.update(printerConnectionsTable).set({ codeRefused: true, updatedAt: now }).where(mine);
    } else if (report.serial) {
      const access = open(householdId, row.encryptedLogin);
      // Pinned the first time; after that only this printer's certificate counts.
      if (access && !access.serial) {
        await tx.update(printerConnectionsTable).set({ encryptedLogin: seal(householdId, { ...access, serial: report.serial }) }).where(mine);
      } else if (access && access.serial !== report.serial) {
        report = { link: "certificate", serial: null, reading: null };
      }
    }
    const [before] = await tx.select().from(printerStatusTable).where(eq(printerStatusTable.householdId, householdId)).limit(1);
    const next = nextPrinterStatus(before ?? null, report, now);
    await tx.insert(printerStatusTable).values({ householdId, ...next })
      .onConflictDoUpdate({ target: printerStatusTable.householdId, set: next });
    return "kept";
  });
}

/** Finished, failed and needs help, for parents' phones (lib/parentAlerts.ts). */
export async function printerAlerts(householdIds: number[], now: number): Promise<ParentAlert[]> {
  if (householdIds.length === 0) return [];
  const rows = (await nullIfMissingTable(db.select().from(printerStatusTable).where(inArray(printerStatusTable.householdId, householdIds)))) ?? [];
  return rows.flatMap(row => printerNews(row, now).map(news => printerAlert({ householdId: row.householdId, ...news })));
}

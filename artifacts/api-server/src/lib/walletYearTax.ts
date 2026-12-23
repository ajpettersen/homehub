/**
 * Taxes on kids' wallets (migration 0146; the owner, 2026-12-23: "25% cap
 * gains, donations are a write off"). Money is a record only: a tax takes
 * money out of the kid's wallet and pays nobody.
 *
 * - The growth tax (opened Invest money moving to Spend) lives with the move
 *   in lib/walletBuckets.ts.
 * - The yearly tax lives here: from INCOME_TAX_FIRST_YEAR, once the
 *   household's Dec 31 has ended, each kid pays the household's
 *   `income_tax_pct` of what they earned that year (an approved paid chore,
 *   stars turned into money: EARNED_TYPES) less their own donations out of
 *   Give that year (not the parents' match), never below zero. Taken from
 *   Spend, which may go below zero (the kid owes it). One bill per kid per
 *   year: the kid's row is locked while it's worked out, and
 *   wallet_tax_bills is unique on (household, kid, year).
 * - "Taxes so far" is the same sum for this year up to now, for the wall
 *   screen and Kids → Wallet to plan with.
 *
 * Never logs an amount, a name or a year's figures: ids, counts and error
 * names only.
 */
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { findChild, type Executor } from "./chorePoints";
import {
  BUCKET_DEFAULTS,
  EARNED_TYPES,
  INCOME_TAX_FIRST_YEAR,
  ownDonations,
  yearIn,
  yearTax,
  yearTaxText,
  type GiveChange,
  type YearTax,
} from "./walletBucketMath";

/**
 * Whether migration 0146 is in (the tax rates, each move's growth, the
 * bills). Asks the catalog, so it's safe inside a transaction. Before it no
 * tax is taken, the rates read as 0, and moving Invest money to Give answers 503.
 */
export async function taxReady(ex: Executor = db): Promise<boolean> {
  try {
    const result = await ex.execute(sql`
      SELECT EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'wallet_bucket_settings' AND column_name = 'income_tax_pct')
        AND EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'wallet_bucket_entries' AND column_name = 'growth_cents')
        AND EXISTS (SELECT 1 FROM information_schema.tables
          WHERE table_schema = current_schema() AND table_name = 'wallet_tax_bills') AS ready`);
    return (result.rows[0] as { ready?: boolean } | undefined)?.ready === true;
  } catch {
    return false;
  }
}

/** Time zones Postgres was asked about (true = it knows the name), so each is looked up once. */
const knownZones = new Map<string, boolean>();

/**
 * A zone to hand Postgres: a plain Region/City name it knows
 * ("America/Chicago"), else UTC. A zone Node accepts but Postgres doesn't
 * would fail the query, and an offset like "+05:30" means the opposite
 * offset to Postgres (POSIX), so neither is passed on.
 */
export async function historyTimeZone(ex: Executor, timeZone: string): Promise<string> {
  if (timeZone === "UTC" || !/^[A-Za-z]+(?:\/[A-Za-z0-9_+-]+){1,2}$/.test(timeZone)) return "UTC";
  let known = knownZones.get(timeZone);
  if (known === undefined) {
    const result = await ex.execute(sql`SELECT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = ${timeZone}) AS known`);
    known = (result.rows[0] as { known?: boolean } | undefined)?.known === true;
    if (knownZones.size >= 500) knownZones.clear();
    knownZones.set(timeZone, known);
  }
  return known ? timeZone : "UTC";
}

/** Midnight starting Jan 1 of `year` on `zone`'s clock (a zone historyTimeZone passed). */
function yearStart(year: number, zone: string) {
  return sql`make_timestamptz(${year}::int, 1, 1, 0, 0, 0, ${zone}::text)`;
}

/** The household's yearly tax rate (no row: the default; before 0146 the caller doesn't ask). */
async function incomeTaxPct(ex: Executor, householdId: number): Promise<number> {
  const result = await ex.execute(sql`SELECT income_tax_pct AS pct FROM wallet_bucket_settings WHERE household_id = ${householdId}`);
  const pct = (result.rows[0] as { pct?: number | null } | undefined)?.pct;
  return typeof pct === "number" ? pct : BUCKET_DEFAULTS.incomeTaxPct;
}

/**
 * Each kid's earnings and own donations in `year` on `zone`'s clock (a zone
 * historyTimeZone passed). Earnings are EARNED_TYPES wallet rows; donations
 * are worked out from all of Give's history up to the year's end (ownDonations).
 */
async function yearFigures(ex: Executor, householdId: number, memberIds: number[], year: number, zone: string):
  Promise<Map<number, { earned: number; donated: number }>> {
  const found = new Map<number, { earned: number; donated: number }>(memberIds.map(id => [id, { earned: 0, donated: 0 }]));
  if (!memberIds.length) return found;
  const ids = sql.join(memberIds.map(id => sql`${id}`), sql`, `);
  const start = yearStart(year, zone);
  const end = yearStart(year + 1, zone);
  const [earned, give, bounds] = await Promise.all([
    ex.execute(sql`
      SELECT member_id AS "memberId", coalesce(sum(amount_cents), 0)::bigint AS cents
      FROM wallet_transactions
      WHERE household_id = ${householdId} AND member_id IN (${ids})
        AND type IN (${sql.join(EARNED_TYPES.map(type => sql`${type}`), sql`, `)})
        AND created_at >= ${start} AND created_at < ${end}
      GROUP BY member_id`),
    ex.execute(sql`
      SELECT member_id AS "memberId", kind, amount_cents AS cents, created_at AS at
      FROM wallet_bucket_entries
      WHERE household_id = ${householdId} AND member_id IN (${ids}) AND bucket = 'give' AND created_at < ${end}
      ORDER BY created_at, id`),
    ex.execute(sql`SELECT ${start} AS "from", ${end} AS "to"`),
  ]);
  for (const row of earned.rows as Array<{ memberId: number; cents: string | number }>) {
    const entry = found.get(Number(row.memberId));
    if (entry) entry.earned = Number(row.cents);
  }
  const range = bounds.rows[0] as { from: unknown; to: unknown };
  const asDate = (value: unknown) => (value instanceof Date ? value : new Date(String(value)));
  const changes = new Map<number, GiveChange[]>();
  for (const row of give.rows as Array<{ memberId: number; kind: string; cents: number; at: unknown }>) {
    const list = changes.get(Number(row.memberId)) ?? [];
    // The parents' match, a donation, or the kid's own money (put in, or an undo taking it back).
    list.push({ at: asDate(row.at), kind: row.kind === "match" ? "match" : row.kind === "donation" ? "out" : "own", cents: Number(row.cents) });
    changes.set(Number(row.memberId), list);
  }
  for (const [memberId, list] of changes) {
    const entry = found.get(memberId);
    if (entry) entry.donated = ownDonations(list, asDate(range.from), asDate(range.to));
  }
  return found;
}

export interface TaxesSoFar extends YearTax { year: number }

/**
 * Each kid's yearly tax so far this year (the household's clock): what it
 * would be if the year ended now. Nothing before INCOME_TAX_FIRST_YEAR or
 * migration 0146; `ratePct` 0 still says what was earned (cents 0).
 */
export async function taxesSoFarFor(
  ex: Executor, householdId: number, memberIds: number[], timeZone: string, now = new Date(),
): Promise<Map<number, TaxesSoFar>> {
  const found = new Map<number, TaxesSoFar>();
  if (!memberIds.length || !(await taxReady(ex))) return found;
  const zone = await historyTimeZone(ex, timeZone);
  const year = yearIn(now, zone);
  if (year < INCOME_TAX_FIRST_YEAR) return found;
  const [pct, figures] = await Promise.all([incomeTaxPct(ex, householdId), yearFigures(ex, householdId, memberIds, year, zone)]);
  for (const [memberId, figure] of figures) found.set(memberId, { year, ...yearTax(year, figure.earned, figure.donated, pct) });
  return found;
}

export type BillResult =
  | { kind: "billed"; year: number; tax: YearTax }
  | { kind: "exists" }
  | { kind: "notDue" }
  | { kind: "missing" };

/**
 * Bills one kid's `year`, once the household's Dec 31 of it has ended
 * (`now` on `timeZone`'s clock is in a later year): a wallet_tax_bills row,
 * and for a bill over 0 a wallet 'tax' row and its 'year_tax' entry taking
 * it from Spend. With the kid's row locked, so two servers (or two runs at
 * once) bill a year once; the unique index refuses a second bill anyway.
 */
export async function billYear(
  ex: Executor,
  args: { householdId: number; memberId: number; year: number; timeZone: string; now?: Date },
): Promise<BillResult> {
  const now = args.now ?? new Date();
  if (args.year < INCOME_TAX_FIRST_YEAR) return { kind: "notDue" };
  try {
    return await ex.transaction(async tx => {
      const zone = await historyTimeZone(tx, args.timeZone);
      if (yearIn(now, zone) <= args.year) return { kind: "notDue" } as const;
      const child = await findChild(tx, args.householdId, args.memberId, true);
      if (!child) return { kind: "missing" } as const;
      const existing = await tx.execute(sql`
        SELECT 1 FROM wallet_tax_bills WHERE household_id = ${args.householdId} AND member_id = ${child.id} AND tax_year = ${args.year}`);
      if (existing.rows.length) return { kind: "exists" } as const;
      const [pct, figures] = await Promise.all([
        incomeTaxPct(tx, args.householdId),
        yearFigures(tx, args.householdId, [child.id], args.year, zone),
      ]);
      const figure = figures.get(child.id) ?? { earned: 0, donated: 0 };
      const tax = yearTax(args.year, figure.earned, figure.donated, pct);
      let walletId: number | null = null;
      if (tax.cents > 0) {
        const wallet = await tx.execute(sql`
          INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by)
          VALUES (${args.householdId}, ${child.id}, ${-tax.cents}, 'tax', ${yearTaxText(args.year, tax)}, 'taxes')
          RETURNING id`);
        walletId = Number((wallet.rows[0] as { id: number }).id);
      }
      await tx.execute(sql`
        INSERT INTO wallet_tax_bills (household_id, member_id, tax_year, earned_cents, donated_cents, taxable_cents, rate_pct, bill_cents, wallet_transaction_id)
        VALUES (${args.householdId}, ${child.id}, ${args.year}, ${tax.earned}, ${tax.donated}, ${tax.taxable}, ${tax.ratePct}, ${tax.cents}, ${walletId})`);
      if (walletId !== null) {
        // From Spend, even below zero: then the kid owes it (the entry guard lets only this one through).
        await tx.execute(sql`
          INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, wallet_transaction_id, created_by)
          VALUES (${args.householdId}, ${child.id}, 'spend', ${-tax.cents}, 'year_tax', ${walletId}, 'taxes')`);
      }
      return { kind: "billed", year: args.year, tax } as const;
    });
  } catch (err) {
    // Another server billed it between our look and our write: the unique index says so.
    const code = (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
    if (code === "23505") return { kind: "exists" };
    throw err;
  }
}

export interface YearBilled { householdId: number; memberId: number; year: number; cents: number }

/**
 * The job's part (lib/walletBucketJob.ts): every kid with earnings in the
 * last few years whose household's last finished year isn't billed yet.
 * `zones` gives each household's clock (parentAlerts' householdZones).
 */
export async function billFinishedYears(
  ex: Executor,
  zonesFor: (householdIds: number[]) => Promise<Map<number, string>>,
  now = new Date(),
  log?: { warn: (data: object, message: string) => void },
): Promise<YearBilled[]> {
  if (!(await taxReady(ex))) return [];
  const thisYear = now.getUTCFullYear();
  // Last year on any clock is this UTC year or the one before (a day either side for the zones).
  if (thisYear < INCOME_TAX_FIRST_YEAR) return [];
  const kids = await ex.execute(sql`
    SELECT DISTINCT household_id AS "householdId", member_id AS "memberId"
    FROM wallet_transactions
    WHERE type IN (${sql.join(EARNED_TYPES.map(type => sql`${type}`), sql`, `)})
      AND created_at >= make_timestamptz(${thisYear - 2}::int, 12, 30, 0, 0, 0, 'UTC')
      AND created_at < make_timestamptz(${thisYear + 1}::int, 1, 2, 0, 0, 0, 'UTC')
    LIMIT 5000`);
  const rows = kids.rows as Array<{ householdId: number; memberId: number }>;
  if (!rows.length) return [];
  const zones = await zonesFor([...new Set(rows.map(row => Number(row.householdId)))]);
  const billed: YearBilled[] = [];
  for (const row of rows) {
    const householdId = Number(row.householdId);
    const memberId = Number(row.memberId);
    const timeZone = zones.get(householdId) ?? "UTC";
    try {
      const zone = await historyTimeZone(ex, timeZone);
      const year = yearIn(now, zone) - 1;
      if (year < INCOME_TAX_FIRST_YEAR) continue;
      const done = await ex.execute(sql`
        SELECT 1 FROM wallet_tax_bills WHERE household_id = ${householdId} AND member_id = ${memberId} AND tax_year = ${year}`);
      if (done.rows.length) continue;
      const result = await billYear(ex, { householdId, memberId, year, timeZone: zone, now });
      if (result.kind === "billed") billed.push({ householdId, memberId, year, cents: result.tax.cents });
    } catch (err) {
      log?.warn({ reason: (err as Error)?.name ?? "unknown", householdId, memberId }, "Yearly wallet tax failed for a kid");
    }
  }
  return billed;
}

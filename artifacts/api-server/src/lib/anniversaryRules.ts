// The couple's anniversary (People → Your family): input rules, no database,
// so test/occasions.test.ts can run them on their own.

export class AnniversaryInputError extends Error {}

function isDateOnly(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

/**
 * {date, partnerIds}: date YYYY-MM-DD (not in the future, not before 1900)
 * or null to clear; partnerIds the two parents it belongs to, different.
 */
export function parseAnniversary(body: unknown, today: string): { date: string | null; partnerIds: [number, number] | null } {
  const value = (body ?? {}) as { date?: unknown; partnerIds?: unknown };
  if (value.date === null) return { date: null, partnerIds: null };
  if (!isDateOnly(value.date)) throw new AnniversaryInputError("Pick the wedding date.");
  if (value.date > today) throw new AnniversaryInputError("That date hasn't happened yet.");
  if (value.date < "1900-01-01") throw new AnniversaryInputError("Pick a date after 1900.");
  const ids = Array.isArray(value.partnerIds) ? value.partnerIds.map(Number) : [];
  if (ids.length !== 2 || !ids.every(id => Number.isInteger(id) && id > 0) || ids[0] === ids[1]) {
    throw new AnniversaryInputError("Pick the two parents it belongs to.");
  }
  return { date: value.date, partnerIds: [ids[0], ids[1]] };
}

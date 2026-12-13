// Telling HomeHub's own database problems apart from a provider's.
//
// node-postgres puts the SQLSTATE on the error's `code`; Drizzle may wrap it,
// leaving it on `cause`. A provider (ecobee, SimpliSafe, Resideo) failing is
// never one of these, so "isn't answering" must never be said for them.

/** The Postgres SQLSTATE of a database error (five characters), or null for anything else. */
export function sqlState(err: unknown): string | null {
  for (let current: unknown = err, depth = 0; current && depth < 3; current = (current as { cause?: unknown }).cause, depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
  }
  return null;
}

/** The table isn't there yet: its migration hasn't been applied. Features treat that as "nothing set up". */
export function isMissingTable(err: unknown): boolean {
  return sqlState(err) === "42P01";
}

/** null instead of throwing while the table's migration hasn't been applied. */
export async function nullIfMissingTable<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read;
  } catch (err) {
    if (isMissingTable(err)) return null;
    throw err;
  }
}

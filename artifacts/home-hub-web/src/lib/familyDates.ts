// Birthdays and the anniversary on People → Your family. Self-contained so
// test/family-dates.test.mjs runs it in Node.

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "June 14" from "2010-06-14" (never the year); null for anything else. */
export function monthDay(date: string | null | undefined): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? "");
  if (!match) return null;
  const month = Number(match[2]), day = Number(match[3]);
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 ? `${MONTHS[month - 1]} ${day}` : null;
}

/** The two parents an anniversary starts with: the saved pair, else the first two parents. */
export function defaultPartners(saved: string[], parentIds: string[]): [string, string] {
  const kept = saved.filter(id => parentIds.includes(id));
  const rest = parentIds.filter(id => !kept.includes(id));
  const pair = [...kept, ...rest].slice(0, 2);
  return [pair[0] ?? "", pair[1] ?? ""];
}

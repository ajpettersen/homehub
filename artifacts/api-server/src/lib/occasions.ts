// Birthdays, the anniversary and holidays within the next few days, for the
// wall screen summary (`occasions`, a coming Home tile: "Holden's birthday is
// tomorrow!"). The same sources as the ticker's old countdowns
// (lib/kioskTicker.ts: built-in holidays, family_members.birth_date) plus the
// couple's anniversary (household_anniversaries, migration 0122).
//
// Privacy: first names and the occasion only. Never a birth year, a date with
// a year, or an age, except a kid's own birthday ("Daphne turns 6 tomorrow!").
// No database here, so test/occasions.test.ts runs it on its own.
import { daysBetween, firstName, holidaysIn, nextBirthday } from "./kioskTicker";

export const OCCASION_DAYS_AHEAD = 3;

export type OccasionKind = "birthday" | "anniversary" | "holiday";
export interface Occasion {
  id: string;
  kind: OccasionKind;
  /** One line, ready to show: "Holden's birthday is tomorrow!". */
  text: string;
  /** 0 = today. */
  daysAway: number;
  /** First names it's about (none for a holiday). */
  names: string[];
}

export interface OccasionInput {
  today: string;
  members: Array<{ id: number; name: string; role: string; birthDate: string | null }>;
  anniversary: { date: string; partnerNames: string[] } | null;
}

function when(days: number): string {
  return days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
}

function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

/** "Holden" / "Holden and Daphne" / "A, B and C". */
function joinNames(names: string[]): string {
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function upcomingOccasions(input: OccasionInput, daysAhead = OCCASION_DAYS_AHEAD): Occasion[] {
  const { today } = input;
  const out: Occasion[] = [];
  const year = Number(today.slice(0, 4));
  for (const holiday of [...holidaysIn(year), ...holidaysIn(year + 1)]) {
    const days = daysBetween(today, holiday.date);
    if (days < 0 || days > daysAhead) continue;
    const name = holiday.name.charAt(0).toUpperCase() + holiday.name.slice(1);
    out.push({ id: `holiday:${holiday.date}`, kind: "holiday", daysAway: days, names: [],
      text: days === 0 ? `Happy ${holiday.name.replace(/^the /, "")}!` : `${name} is ${when(days)}!` });
  }
  for (const member of input.members) {
    if (!member.birthDate) continue;
    const date = nextBirthday(member.birthDate, today);
    const name = firstName(member.name);
    if (!date || !name) continue;
    const days = daysBetween(today, date);
    if (days < 0 || days > daysAhead) continue;
    // Only a kid's own birthday says how old: "Daphne turns 6 tomorrow!".
    const age = member.role === "child" ? Number(date.slice(0, 4)) - Number(member.birthDate.slice(0, 4)) : null;
    const text = age !== null && age > 0 && age < 30
      ? days === 0 ? `Happy ${ordinal(age)} birthday, ${name}!` : `${name} turns ${age} ${when(days)}!`
      : days === 0 ? `Happy birthday, ${name}!` : `${name}'s birthday is ${when(days)}!`;
    out.push({ id: `birthday:${member.id}:${date.slice(5)}`, kind: "birthday", daysAway: days, names: [name], text });
  }
  if (input.anniversary) {
    const date = nextBirthday(input.anniversary.date, today);
    const names = input.anniversary.partnerNames.map(firstName).filter(Boolean);
    if (date) {
      const days = daysBetween(today, date);
      if (days >= 0 && days <= daysAhead) {
        // Never which anniversary it is: that's the wedding year.
        const whose = names.length === 2 ? `${joinNames(names)}'s anniversary` : "The anniversary";
        out.push({ id: `anniversary:${date.slice(5)}`, kind: "anniversary", daysAway: days, names,
          text: days === 0 ? (names.length === 2 ? `Happy anniversary, ${joinNames(names)}!` : "Happy anniversary!") : `${whose} is ${when(days)}!` });
      }
    }
  }
  const order: Record<OccasionKind, number> = { birthday: 0, anniversary: 1, holiday: 2 };
  return out.sort((a, b) => a.daysAway - b.daysAway || order[a.kind] - order[b.kind] || a.text.localeCompare(b.text));
}

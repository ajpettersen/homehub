import { createContext, useContext } from "react";

// The letters in a person's dot on the wall screen. Initials alone can
// collide ("Kate" and "Kai" are both "K"), so people who'd share their
// letters get the first rule below that tells them apart: two letters of the
// first name ("Ka"/"Be"), first and last initials ("KS"/"KJ"), the first
// name's first and last letters ("Ke"/"Ki"), else its first three letters.
// Kiosk provides the map for everyone it knows; a dot for a name it doesn't
// know uses its own initials.

export interface DotPerson { name: string; initials: string | null }

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? "";
}

function cap(letters: string): string {
  return letters.charAt(0).toUpperCase() + letters.slice(1).toLowerCase();
}

function base(person: DotPerson): string {
  const initials = person.initials?.trim();
  return (initials || person.name.trim().charAt(0) || "?").toUpperCase();
}

const RULES: Array<(name: string) => string> = [
  name => cap(firstName(name).slice(0, 2)),
  name => {
    const words = name.trim().split(/\s+/);
    return words.length > 1 ? (words[0].charAt(0) + words[words.length - 1].charAt(0)).toUpperCase() : "";
  },
  name => { const first = firstName(name); return first.length > 1 ? cap(first.charAt(0) + first.charAt(first.length - 1)) : ""; },
  name => cap(firstName(name).slice(0, 3)),
];

/** Each person's dot letters by name, distinct wherever the names are. */
export function dotLabels(people: DotPerson[]): Map<string, string> {
  const unique = [...new Map(people.filter(person => person.name.trim()).map(person => [person.name, person])).values()];
  const labels = new Map(unique.map(person => [person.name, base(person)]));
  const groups = new Map<string, DotPerson[]>();
  for (const person of unique) groups.set(labels.get(person.name)!, [...(groups.get(labels.get(person.name)!) ?? []), person]);
  for (const [shared, group] of groups) {
    if (group.length < 2) continue;
    const taken = new Set([...labels.values()].filter(label => label !== shared));
    // Each rule settles whoever it tells apart; the rest try the next rule
    // ("Mary Walsh"/"Mary Moore" get "MW"/"MM" even when "Mia"/"Mila" share
    // their "M" and need the last rule).
    let left = group;
    for (const rule of RULES) {
      const tried = left.map(person => rule(person.name));
      const settled = left.filter((_, index) => tried[index] && tried.indexOf(tried[index]) === tried.lastIndexOf(tried[index]) && !taken.has(tried[index]));
      for (const person of settled) { const label = tried[left.indexOf(person)]; labels.set(person.name, label); taken.add(label); }
      left = left.filter(person => !settled.includes(person));
      if (left.length < 2) break;
    }
    // Anyone still left keeps the shared letters (their names differ only
    // past what any rule looks at, e.g. two "Max"es with the same last initial).
  }
  return labels;
}

export const DotLabels = createContext<Map<string, string>>(new Map());

/** The letters for one person's dot. */
export function useDotLabel(name: string, initials: string | null): string {
  return useContext(DotLabels).get(name) ?? base({ name, initials });
}

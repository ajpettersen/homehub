// Who a calendar event is for, chosen in the app's event details sheet
// (components/calendar/EventWho.tsx). The same parent's choice as Settings →
// Calendar & weather: kept for the event series, wins over HomeHub's own
// guess. Self-contained so test/calendar-who.test.mjs can load it in plain Node.

/** Stands for the whole family (the server's FAMILY_ID). */
export const FAMILY_ID = 0;

/** A person to pick, as /api/app/calendar's `who` lists them (kids first). */
export interface WhoPerson { id: number; name: string; color: string; initials: string; role: "parent" | "child" }

/** Sent only to someone who may choose (a household admin). */
export interface WhoChoices { people: WhoPerson[]; familyColor: string }

/** The event's people as ids to pick: [FAMILY_ID] when it shows as the whole family. */
export function selectionOf(people: Array<{ id: string }> | undefined): number[] {
  const list = people ?? [];
  if (list.some(person => person.id === "family")) return [FAMILY_ID];
  return [...new Set(list.map(person => Number(person.id)).filter(id => Number.isInteger(id) && id > 0))];
}

/**
 * One tap on a chip. The whole family is a choice of its own: picking it
 * replaces the people, picking a person replaces it. The first person picked
 * is the main one (the event wears their colour).
 */
export function toggleWho(selection: number[], id: number): number[] {
  if (id === FAMILY_ID) return selection.includes(FAMILY_ID) ? [] : [FAMILY_ID];
  const people = selection.filter(other => other !== FAMILY_ID);
  return people.includes(id) ? people.filter(other => other !== id) : [...people, id];
}

/** Same people in the same order (the first is the main one). */
export function sameWho(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/** The line beside Save: what saving does, or how the people were picked. */
export function whoStatus(selection: number[], saved: number[], chosen: boolean): string {
  if (!sameWho(selection, saved)) {
    if (selection.includes(FAMILY_ID)) return "Save to make it a whole-family event.";
    return selection.length === 0 ? "Save to make it nobody's in particular." : "Save to change who it's for.";
  }
  if (chosen) return "A parent chose this.";
  return saved.length === 0 ? "HomeHub didn't pick anyone." : "Picked by HomeHub.";
}

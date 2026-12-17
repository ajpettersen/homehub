// What the wall screen says when reminders come due (components/kiosk/KioskReminders.tsx).
//
// Parents often give several kids the same reminder at the same time ("Pack
// your swim bag" at 3:00 for Holden, Brody and Daphne): three reminders on the
// server, one per kid. The screen says them once, together (owner, 2026-12-17:
// "if there is a reminder that's the same for everyone just make one voice
// announcement"): "Holden, Brody and Daphne, pack your swim bag." One that's
// for nobody in particular (the whole family) with the same words and time
// covers everyone: "Reminder: Pack your swim bag." The "already said" memory
// stays per reminder, so a reload repeats none of them.
//
// Pure, for test/kiosk-reminder-speech.test.mjs.

export interface SpeakableReminder {
  id: string;
  title: string;
  /** "HH:MM" on the screen's clock. */
  time: string;
  personName: string | null;
}

/** Only speak a reminder this fresh, so reloading the page at 9 PM doesn't replay 7:30. */
export const SPEAK_WITHIN_MIN = 3;
/** Say it again this long after the first time if it's still up. */
export const NAG_AFTER_MIN = 10;

/** Minutes since "HH:MM" today; negative if it's still to come. */
function minutesSince(time: string, now: Date): number {
  const [hour, minute] = time.split(":").map(Number);
  return now.getHours() * 60 + now.getMinutes() - (hour * 60 + minute);
}

/** The same words, whatever the case, spacing or end punctuation. */
export function sameReminderKey(reminder: { title: string; time: string }): string {
  return `${reminder.time}|${reminder.title.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.!?]+$/, "")}`;
}

/** "Holden", "Holden and Brody", "Holden, Brody and Daphne". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** One line for reminders with the same words and time (the first one's wording). */
export function spokenGroup(group: SpeakableReminder[], again: boolean): string {
  const title = group[0].title.trim();
  // Anyone's (no person) covers everyone: no names.
  const forEveryone = group.some(reminder => !reminder.personName);
  const names = forEveryone ? [] : [...new Set(group.map(reminder => reminder.personName!.trim()))];
  const lead = names.length ? `${joinNames(names)}, ` : again ? "" : "Reminder: ";
  return again ? `${lead}don't forget: ${title}` : `${lead}${title}`;
}

/** Same words and time together, in the order they first appear. */
function groups(reminders: SpeakableReminder[]): SpeakableReminder[][] {
  const byKey = new Map<string, SpeakableReminder[]>();
  for (const reminder of reminders) {
    const key = sameReminderKey(reminder);
    byKey.set(key, [...(byKey.get(key) ?? []), reminder]);
  }
  return [...byKey.values()];
}

/**
 * What to say now about the reminders that are up: each new one once (if it's
 * fresh), and once more ten minutes later if it's still up and was said the
 * first time. `announced` holds `${id}:first` / `${id}:nag` keys already
 * said today; the result's `said` are the keys to add (one per reminder, so
 * each is remembered on its own).
 */
export function reminderAnnouncements(active: SpeakableReminder[], now: Date, announced: ReadonlySet<string>): { lines: string[]; said: string[] } {
  const first: SpeakableReminder[] = [];
  const nag: SpeakableReminder[] = [];
  for (const reminder of active) {
    const since = minutesSince(reminder.time, now);
    const firstKey = `${reminder.id}:first`;
    if (!announced.has(firstKey) && since >= 0 && since <= SPEAK_WITHIN_MIN) first.push(reminder);
    else if (announced.has(firstKey) && !announced.has(`${reminder.id}:nag`) && since >= NAG_AFTER_MIN && since <= NAG_AFTER_MIN + SPEAK_WITHIN_MIN) nag.push(reminder);
  }
  const lines: string[] = [];
  const said: string[] = [];
  for (const group of groups(first)) {
    lines.push(spokenGroup(group, false));
    said.push(...group.map(reminder => `${reminder.id}:first`));
  }
  for (const group of groups(nag)) {
    lines.push(spokenGroup(group, true));
    said.push(...group.map(reminder => `${reminder.id}:nag`));
  }
  return { lines, said };
}

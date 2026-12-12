// Which wall-screen tab shows what a voice command just did, so the screen
// can switch there once the Talk sheet has closed. Only things that worked
// count; chit-chat, the time and the date go nowhere.

export type VoiceTab = "home" | "calendar" | "chores" | "meals" | "teams" | "music";

type Action = { type: string; done?: unknown; topic?: unknown; [key: string]: unknown };

const READ_TABS: Record<string, VoiceTab> = {
  calendar: "calendar",
  today: "home",
  weather: "home",
  reminders: "home",
  chores: "chores",
  points: "chores",
  meals: "meals",
  fantasy: "teams",
};

/** The tab for one action that worked, or null. */
function tabFor(action: Action): VoiceTab | null {
  if (action.done === false) return null;
  const type = action.type;
  if (type.startsWith("music.") || type.startsWith("rooms.")) return "music";
  // Timers and reminders show on Home (big countdowns, today's reminders).
  if (type.startsWith("timer.") || type === "reminder.add") return "home";
  // A grocery ask waits on the Chores tab ("Grocery ask") until a parent decides.
  if (type === "chore.complete" || type === "grocery.ask") return "chores";
  if (type === "read" && typeof action.topic === "string") return READ_TABS[action.topic] ?? null;
  return null;
}

/** Where to go after a turn: the last action that has a tab. */
export function voiceTab(actions: readonly Action[]): VoiceTab | null {
  let tab: VoiceTab | null = null;
  for (const action of actions) tab = tabFor(action) ?? tab;
  return tab;
}

/** Whether a turn's actions leave music playing (true), stopped (false), or say nothing about it (null). */
export function musicAfter(actions: readonly Action[]): boolean | null {
  let playing: boolean | null = null;
  for (const action of actions) {
    if (action.done === false) continue;
    if (action.type === "music.playlist" || action.type === "music.more") playing = true;
    else if (action.type === "music.control") playing = action.command === "pause" ? false : action.command === "play" ? true : playing;
  }
  return playing;
}

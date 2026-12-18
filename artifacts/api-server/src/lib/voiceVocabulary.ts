// Words the transcription should expect: the household's room, speaker and
// playlist names and the family's first names, passed as the transcription
// call's prompt so "Sport Court" isn't heard as "Sporkord".
//
// Room, speaker and playlist names are remembered whenever the Music tab's
// own polling reads them (lib/kioskMusic.ts, lib/kioskSonos.ts), so the
// transcribe call never waits on Sonos or Spotify. Kept in memory only; never
// logged. Names come from the Sonos and Spotify apps (anyone at home can
// rename a speaker), so each is cleaned and the whole prompt capped. A bad
// name can only nudge what the screen thinks it heard, which the person
// sees, and which still goes through every command check.

const BASE_PROMPT = "A family talking to their kitchen wall screen: timers, reminders, chores, meals, weather, calendar, music.";
const KEEP_MS = 24 * 60 * 60_000;
const MAX_NAMES_PER_KIND = 20;
const MAX_NAME_CHARS = 40;
/** The model reads only so much of a prompt; keep the whole thing short. */
const MAX_PROMPT_CHARS = 700;

export type VocabularyKind = "rooms" | "speakers" | "playlists" | "favorites" | "people";

const remembered = new Map<number, Map<VocabularyKind, { at: number; names: string[] }>>();

function clean(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f<>"{}[\]\\]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_NAME_CHARS);
}

/** Remembers the names of one kind for a household (replacing the last list). */
export function noteVoiceNames(householdId: number, kind: VocabularyKind, names: string[]): void {
  const cleaned = [...new Set(names.map(clean).filter(name => name.length >= 2))].slice(0, MAX_NAMES_PER_KIND);
  let kinds = remembered.get(householdId);
  if (!kinds) remembered.set(householdId, kinds = new Map());
  kinds.set(kind, { at: Date.now(), names: cleaned });
}

/** The names of these kinds remembered for a household (a day at most), e.g. rooms and speakers. Never logged. */
export function voiceNamesOf(householdId: number, kinds: VocabularyKind[], now = Date.now()): string[] {
  const remembers = remembered.get(householdId);
  if (!remembers) return [];
  return kinds.flatMap(kind => {
    const entry = remembers.get(kind);
    return entry && now - entry.at <= KEEP_MS ? entry.names : [];
  });
}

export function forgetVoiceNames(householdId: number): void {
  remembered.delete(householdId);
}

const LABELS: Record<VocabularyKind, string> = { people: "Names", rooms: "Rooms", speakers: "Speakers", playlists: "Playlists", favorites: "Sonos Favorites" };

/** The transcription prompt: the fixed description, then the household's names. */
export function transcriptionPrompt(householdId: number, now = Date.now()): string {
  const kinds = remembered.get(householdId);
  let prompt = BASE_PROMPT;
  if (!kinds) return prompt;
  for (const kind of ["people", "rooms", "speakers", "playlists", "favorites"] as VocabularyKind[]) {
    const entry = kinds.get(kind);
    if (!entry || now - entry.at > KEEP_MS || entry.names.length === 0) continue;
    // Speakers that are also rooms only need saying once.
    const names = kind === "speakers"
      ? entry.names.filter(name => !(kinds.get("rooms")?.names ?? []).some(room => room.toLowerCase() === name.replace(/\s*\+\s*\d+\s*$/, "").toLowerCase()))
      : entry.names;
    if (names.length === 0) continue;
    const line = ` ${LABELS[kind]}: ${names.join(", ")}.`;
    if (prompt.length + line.length > MAX_PROMPT_CHARS) {
      // Fit as many names of this kind as there's room for.
      let partial = ` ${LABELS[kind]}:`;
      for (const name of names) {
        if (prompt.length + partial.length + name.length + 3 > MAX_PROMPT_CHARS) break;
        partial += `${partial.endsWith(":") ? " " : ", "}${name}`;
      }
      if (!partial.endsWith(":")) prompt += `${partial}.`;
      break;
    }
    prompt += line;
  }
  return prompt;
}

// What the wall screen's amber wake dot means, in plain words
// (components/kiosk/KioskWake.tsx draws it above the Talk button).

/** "12 minutes", "40 seconds": how long until `at`, rounded up. */
export function timeLeft(at: number, now: number): string {
  const seconds = Math.max(1, Math.ceil((at - now) / 1000));
  if (seconds < 60) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

/** The parts of a wake status the note reads. */
interface NoteStatus {
  kind: string;
  name?: string;
  message?: string;
  resumesAt?: number;
  retryAt?: number;
}

/** The amber dot's reason, with when it comes back by itself; null when the dot isn't amber. */
export function wakeNote(status: NoteStatus, now: number): string | null {
  if (status.kind !== "error") return null;
  if (status.resumesAt) return `Not listening for “${status.name}” for ${timeLeft(status.resumesAt, now)}: it woke too often. Tap Talk instead.`;
  if (status.retryAt && status.retryAt > now) return `${status.message} Trying again in ${timeLeft(status.retryAt, now)}.`;
  return status.message ?? null;
}

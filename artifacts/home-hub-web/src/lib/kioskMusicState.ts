// Whether the household's music is (probably) playing, as far as the wall
// screen knows: the Music tab's own polling, what voice just started or
// stopped, and what lowering the music for Talk found. It goes in the
// anonymous numbers each voice command logs (`musicOn`), to see whether music
// in the room is why the wake name gets missed: echo cancellation only removes
// the tablet's own sound, not the speakers'.

/** Without a fresh sighting, "playing" is believed for this long. */
const BELIEVE_MS = 30 * 60_000;

let playingSince: number | null = null;
let seenAt = 0;

export function noteMusicPlaying(on: boolean): void {
  if (on) {
    seenAt = Date.now();
    playingSince ??= seenAt;
  } else {
    playingSince = null;
  }
}

export function musicLikelyPlaying(): boolean {
  return playingSince !== null && Date.now() - seenAt < BELIEVE_MS;
}

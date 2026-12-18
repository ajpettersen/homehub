// The server's own fixed confirmations ("Paused.", "Timer set for 10
// minutes.", "It's 5:30 PM."), a copy of api-server lib/voiceOwnLines.ts that
// test/wall-app-speech.test.mjs keeps identical. Wholly the server's wording
// plus numbers, so the tablet's own voice may say one without asking the
// server first; anything else is checked (/api/kiosk/voice/speak-check).

const DURATION = String.raw`\d{1,3} (?:hours?|minutes?|seconds?)(?:(?:, | and )\d{1,3} (?:hours?|minutes?|seconds?)){0,2}`;
const CLOCK = String.raw`(?:\d{1,2}(?::\d{2})? (?:AM|PM)|noon|midnight)`;

const OWN_LINES: RegExp[] = [
  /^(?:Playing|Paused|Skipping|Going back|Muted|Done|Okay|Resumed|Stopped|Stopping the timer|Cancelling all timers|Nothing is playing right now)\.$/,
  /^Volume (?:[0-9]|10)\.$/,
  new RegExp(String.raw`^Timer set for ${DURATION}\.$`),
  new RegExp(String.raw`^It's ${CLOCK}\.$`),
  /^Today is (?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (?:January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}(?:st|nd|rd|th)\.$/,
];

/** True for a line the server wrote entirely itself (see above). */
export function isOwnLine(text: string): boolean {
  const line = text.trim();
  return line.length > 0 && line.length <= 80 && OWN_LINES.some(shape => shape.test(line));
}


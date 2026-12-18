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
  // The robot vacuum, only as "the vacuum": its own name or a room makes a line moderated.
  /^Okay, (?:starting|pausing) the vacuum\.$/,
  /^Okay, sending the vacuum home\.$/,
  /^(?:I don't start the vacuum at night|The vacuum needs a parent to reconnect it in HomeHub|The vacuum can't do that right now|There's no vacuum connected\. A parent can connect one in the HomeHub app|I can't reach the vacuum right now\. Try again in a little while|The vacuum isn't answering\. It may be off or out of Wi-Fi)\.$/,
  // …plus, when Roborock didn't answer just now, how old that reading is.
  /^The vacuum is (?:on the dock|paused|cleaning|stopped, off the dock|going back to the dock|emptying its bin|washing its mop|locked|updating|shutting down|busy)(?:, with \d{1,3}% battery)?\.(?: That was (?:a minute|\d{1,4} minutes|an hour|\d{1,3} hours|\d{1,4} days) ago\.)?$/,
  /^The vacuum is charging on the dock(?:, at \d{1,3}%)?\.(?: That was (?:a minute|\d{1,4} minutes|an hour|\d{1,3} hours|\d{1,4} days) ago\.)?$/,
];

/** True for a line the server wrote entirely itself (see above). */
export function isOwnLine(text: string): boolean {
  const line = text.trim();
  return line.length > 0 && line.length <= 80 && OWN_LINES.some(shape => shape.test(line));
}


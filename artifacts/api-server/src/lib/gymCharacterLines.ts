/**
 * What Penny Playbook, Big Walt and Bo Biscuit may say on the gym screen when a
 * kid finishes a workout: fixed, original lines, with the kid's first name as
 * the only gap, and the lines for the day every kid has finished. The same file
 * on both sides (api-server and home-hub-web, src/lib/gymCharacterLines.ts;
 * test:gym-characters fails when they differ): the screen picks a line, and the
 * server says one only when it is exactly one of these with a child of the
 * household's name in the gap. Like the cheers (voiceCheers.ts), that is why
 * they need no moderation. Whose line it is comes from the line itself, so a
 * request never names a voice.
 *
 * A new line: our own words, kind, about the finish only. Nothing about a
 * number, an exercise, a body, food, another kid or a parent; no real person's
 * catchphrase, no song; none of the words the wake listener acts on. Pure.
 */

/** As the pregame show's roles: Penny Playbook, Big Walt, Bo Biscuit. */
export type GymCharacter = "host" | "cohost" | "rookie";
export const GYM_CHARACTERS: readonly GymCharacter[] = ["host", "cohost", "rookie"];

const GAP = "{kid}";

/** When one of them comes by for one kid. */
export const CHARACTER_LINES: Readonly<Record<GymCharacter, readonly string[]>> = {
  host: [
    "{kid} did it! I ran out of confetti, so I'm throwing my notes!",
    "Breaking news! {kid} finished, and my headset is doing cartwheels!",
    "Wow, {kid}! I cheered so loud, my pencil fell off the desk!",
    "This just in: {kid} is all done! Somebody ring a cowbell!",
    "Hold the cameras, {kid}! I have to do my happy dance first!",
    "{kid}, that was so fun to watch, I forgot to blink!",
  ],
  cohost: [
    "Well done, {kid}! I clapped so hard, my mustache clapped too!",
    "{kid}, I'm so proud, my tie is standing up straight!",
    "Nice work, {kid}! I tried to whistle, and a duck showed up!",
    "{kid}, I'd give you my lucky socks, but trust me, you don't want them!",
    "Take a bow, {kid}! I'll hold the curtain. Did anybody bring a curtain?",
    "That was a beauty, {kid}! I'm telling everybody on my bus!",
  ],
  rookie: [
    "Whoa, {kid}! I jumped for joy and landed in the laundry basket!",
    "I went to high-five you, {kid}, and I high-fived the wall!",
    "{kid}, you finished! I'm still looking for my other shoe!",
    "Go, {kid}! I made you a trophy! It's a sock on a stick!",
    "That was awesome, {kid}! I'm telling my goldfish all about it!",
    "{kid}, can I have your autograph? Quick, sign my elbow!",
  ],
};

/** When every kid with a workout today has finished: all three come, and one of them says this. */
export const ALL_DONE_LINES: Readonly<Record<GymCharacter, readonly string[]>> = {
  host: [
    "That's every workout done! Cue the confetti! Cue the kazoo!",
    "All done for today! This is my favorite part of the whole show!",
  ],
  cohost: [
    "Every workout is finished! Group hug! Mind the mustache!",
    "Everything's done, and this old announcer can't quit smiling!",
  ],
  rookie: [
    "Every workout is done! Happy dance! Nobody look at my feet!",
    "All finished! Quick, everybody make a silly face! Mine's stuck!",
  ],
};

/** The line with `first` (a first name, already tidied by cheerName) in its gap. */
export function characterLine(template: string, first: string): string {
  return template.split(GAP).join(first);
}

const tidy = (text: string) => text.replace(/\s+/g, " ").trim();

/** Whether it starts and ends like one of them, before the household's children are read. */
export function mightBeCharacterLine(text: string): boolean {
  const line = tidy(text);
  return GYM_CHARACTERS.some(who => ALL_DONE_LINES[who].includes(line) || CHARACTER_LINES[who].some(template => {
    const [before, after] = template.split(GAP);
    return line.length > before.length + after.length && line.startsWith(before) && line.endsWith(after);
  }));
}

/** Whose line this is: exactly one of theirs, naming nobody but one of `firstNames`. Null for anything else. */
export function characterSaying(text: string, firstNames: readonly string[]): GymCharacter | null {
  const line = tidy(text);
  return GYM_CHARACTERS.find(who => ALL_DONE_LINES[who].includes(line)
    || CHARACTER_LINES[who].some(template => firstNames.some(first => first !== "" && characterLine(template, first) === line))) ?? null;
}

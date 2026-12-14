// Fun for the kids on the wall screen's ticker: a joke of the day and a fun
// fact of the day from HomeHub's own hand-picked lists, plus "on this day"
// from Wikipedia's on-this-day feed (en.wikipedia.org/api/rest_v1/feed/
// onthisday/selected/MM/DD). Wikipedia's picks are mostly wars and
// disasters, so a line is used only if it has none of the words below, is
// short, and passes OpenAI moderation (failing closed: no answer, no line).
// One fetch and one moderation call a day for the whole server.

import { RANK, cleanLine, firstSentence, type RankedItem } from "./kioskTicker";
import { moderateScreenText, type Moderator } from "./kidScreenRequests";

/** A joke's setup shows in the ticker; the punchline is the tap. */
export const JOKES: Array<[string, string]> = [
  ["Why did the scarecrow win an award?", "Because he was outstanding in his field."],
  ["What do you call a sleeping dinosaur?", "A dino-snore."],
  ["Why don't eggs tell jokes?", "They'd crack each other up."],
  ["What do you call a bear with no teeth?", "A gummy bear."],
  ["Why did the cookie go to the doctor?", "It was feeling crummy."],
  ["What has ears but can't hear?", "A cornfield."],
  ["Why can't a bicycle stand up by itself?", "It's two tired."],
  ["What do you call a fish with no eyes?", "A fsh."],
  ["How does a penguin build its house?", "Igloos it together."],
  ["What did the snowman say to the other snowman?", "Do you smell carrots?"],
  ["Why was the math book sad?", "It had too many problems."],
  ["What do you call cheese that isn't yours?", "Nacho cheese."],
  ["Why did the banana go to the doctor?", "It wasn't peeling well."],
  ["What kind of tree fits in your hand?", "A palm tree."],
  ["Why are ghosts bad at lying?", "You can see right through them."],
  ["What do you call a dog magician?", "A labracadabrador."],
  ["What did one wall say to the other?", "I'll meet you at the corner."],
  ["Why did the kid bring a ladder to school?", "To go to high school."],
  ["What do you call a pig that does karate?", "A pork chop."],
  ["How do you make a tissue dance?", "Put a little boogie in it."],
  ["What's orange and sounds like a parrot?", "A carrot."],
  ["Why do bees have sticky hair?", "Because they use honeycombs."],
  ["What did the ocean say to the beach?", "Nothing, it just waved."],
  ["What do you call a train carrying bubblegum?", "A chew-chew train."],
  ["Why don't skeletons go trick-or-treating?", "They have no body to go with."],
  ["What did the left eye say to the right eye?", "Between you and me, something smells."],
  ["What do you call a cow with no legs?", "Ground beef."],
  ["Why did the golfer bring two pairs of pants?", "In case he got a hole in one."],
  ["What's a cat's favorite color?", "Purr-ple."],
  ["How do you talk to a giant?", "Use big words."],
  ["What did the zero say to the eight?", "Nice belt!"],
  ["Why did the tomato blush?", "It saw the salad dressing."],
  ["What do elves learn in school?", "The elf-abet."],
  ["What do you call a snowman in July?", "A puddle."],
  ["Why do hockey players stay cool?", "They have lots of fans."],
  ["What's a frog's favorite drink?", "Croak-a-cola."],
  ["Why was the broom late?", "It over-swept."],
  ["What animal is always at a baseball game?", "A bat."],
  ["What do you get when you cross a snowman and a vampire?", "Frostbite."],
  ["Why did the computer go to the doctor?", "It had a virus."],
];

export const FACTS: string[] = [
  "Octopuses have three hearts and blue blood.",
  "A group of flamingos is called a flamboyance.",
  "Honey never spoils. Jars thousands of years old were still good to eat.",
  "Sea otters hold hands while they sleep so they don't drift apart.",
  "A day on Venus is longer than a year on Venus.",
  "Bananas are berries, but strawberries aren't.",
  "Cows have best friends and get stressed when they're apart.",
  "A bolt of lightning is about five times hotter than the surface of the sun.",
  "Butterflies taste with their feet.",
  "Minnesota has more than 11,000 lakes.",
  "A snail can sleep for three years.",
  "Koalas sleep up to 22 hours a day.",
  "The Eiffel Tower grows about 6 inches taller in summer heat.",
  "Wombat poop is shaped like little cubes.",
  "No two snowflakes have been found exactly alike.",
  "Sharks were around before trees were.",
  "A hummingbird's heart can beat over 1,000 times a minute.",
  "The moon is slowly moving away from Earth, about an inch and a half each year.",
  "Penguins can jump up to 6 feet out of the water.",
  "Your nose can remember about 50,000 different smells.",
  "A giraffe's tongue can be 20 inches long.",
  "Saturn would float if you could find a bathtub big enough.",
  "Elephants can't jump.",
  "Some turtles can breathe through their bottoms.",
  "There are more stars in the universe than grains of sand on all of Earth's beaches.",
  "Dolphins give each other names using special whistles.",
  "Polar bears have black skin under their white fur.",
  "A cloud can weigh more than a million pounds.",
  "Owls can turn their heads almost all the way around.",
  "The first snowboard was called a Snurfer.",
  "Kangaroos can't walk backwards.",
  "Hot water can freeze faster than cold water in some conditions.",
  "A shrimp's heart is in its head.",
  "Rubber ducks were first made in the 1940s.",
  "The Mall of America is big enough to fit seven Yankee Stadiums.",
  "Frogs drink water through their skin.",
  "An ostrich's eye is bigger than its brain.",
  "Astronauts grow up to 2 inches taller in space.",
  "Pineapples take about two years to grow.",
  "The loon is Minnesota's state bird.",
];

function dayNumber(date: string): number {
  return Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
}

export function jokeOfTheDay(date: string): [string, string] {
  return JOKES[dayNumber(date) % JOKES.length];
}

export function factOfTheDay(date: string): string {
  // A different stride from the jokes, so the two don't line up the same way every cycle.
  return FACTS[(dayNumber(date) * 7 + 3) % FACTS.length];
}

// ---------------------------------------------------------------------------
// On this day

/** Lines with any of these words aren't for a kitchen wall with kids in front of it. */
const NOT_FOR_KIDS = new RegExp(`\\b(${[
  "wars?", "warfare", "battles?", "battlecruiser", "warship", "killed", "kills?", "killing", "deaths?", "dead", "die[sd]?", "dying",
  "murder\\w*", "stab\\w*", "shot", "shoot\\w*", "guns?", "gunm[ae]n", "bomb\\w*", "attack\\w*", "massacre\\w*", "assassin\\w*",
  "execut\\w*", "hang(ed|ing)?", "terror\\w*", "genocide", "slave\\w*", "disasters?", "crash\\w*", "floods?", "flooding",
  "earthquakes?", "hurricanes?", "tornado\\w*", "fires?", "burn\\w*", "sank", "sinks?", "sinking", "invasion", "invad\\w*",
  "army", "armies", "military", "militants?", "weapons?", "siege", "riots?", "prison\\w*", "arrest\\w*", "sex\\w*", "rape\\w*",
  "abuse\\w*", "drugs?", "plague", "epidemic", "pandemic", "coup", "revolt", "rebel\\w*", "infanticide", "conspir\\w*",
  "nazis?", "holocaust", "suicide", "injur\\w*", "wound\\w*", "explo(sion|ded|des)", "collapse\\w*", "protests?", "troops?",
  "navy", "naval", "soldiers?", "fight\\w*", "conflict", "violen\\w*", "hostage\\w*", "kidnap\\w*", "torture\\w*", "victims?",
  "casualt\\w*", "famine", "crime\\w*", "criminal", "trial", "sentenced", "police", "riot", "nuclear", "missiles?",
  "occupation", "occupied", "independence", "deposed", "overthr\\w*", "dictator\\w*", "empire",
].join("|")})\\b`, "i");

/** Likely kid-friendly: firsts, discoveries, space, inventions, shows. Tried before the rest. */
const NICE = /\b(first|discover\w*|invent\w*|patent\w*|explor\w*|reached|moon|space|astronaut\w*|launch\w*|premiere\w*|opened|record|telescope|satellite|zoo|museum|film|song|album|toy|game|video game|olympic\w*|world record)\b/i;

export const ON_THIS_DAY_MAX = 200;

export interface OnThisDayCandidate { year: number; text: string }

/** Wikipedia's picks as candidates: tidy text, nothing on the word list, nice ones first. */
export function kidSafeCandidates(raw: unknown): OnThisDayCandidate[] {
  const selected = (raw as { selected?: unknown } | null)?.selected;
  if (!Array.isArray(selected)) return [];
  const found: OnThisDayCandidate[] = [];
  for (const entry of selected.slice(0, 60)) {
    const year = (entry as { year?: unknown })?.year;
    const text = cleanLine(String((entry as { text?: unknown })?.text ?? "").replace(/\s*\([^)]*\b(pictured|shown)\b[^)]*\)/gi, ""), ON_THIS_DAY_MAX + 1);
    if (typeof year !== "number" || !Number.isInteger(year) || year < 1 || !text || text.length > ON_THIS_DAY_MAX) continue;
    if (NOT_FOR_KIDS.test(text) || text.includes(":")) continue;
    found.push({ year, text });
  }
  return [...found.filter(item => NICE.test(item.text)), ...found.filter(item => !NICE.test(item.text))];
}

const PRODUCTION_URL = "https://en.wikipedia.org/api/rest_v1/feed/onthisday/selected";
/** TICKER_WIKI_URL points at a fake for local work; ignored in production. */
function wikiBase(env: NodeJS.ProcessEnv = process.env): string {
  if (env.NODE_ENV !== "production" && env.TICKER_WIKI_URL) return env.TICKER_WIKI_URL.replace(/\/+$/, "");
  return PRODUCTION_URL;
}

const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 8_000;
const RETRY_MS = 30 * 60_000;
const onThisDay = new Map<string, { at: number; item: OnThisDayCandidate | null; final: boolean }>();
const inFlight = new Map<string, Promise<OnThisDayCandidate | null>>();

async function fetchSelected(monthDay: string): Promise<unknown> {
  const response = await fetch(`${wikiBase()}/${monthDay}`, {
    headers: { Accept: "application/json", "User-Agent": "HomeHub wall screen (family home dashboard)" },
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status !== 200 || !(response.headers.get("content-type") ?? "").includes("json")) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`Wikipedia answered ${response.status}`);
  }
  if (Number(response.headers.get("content-length")) > MAX_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new Error("Too large");
  }
  // Read with a cap as it arrives, so a huge answer is never held whole.
  const reader = response.body?.getReader();
  if (!reader) throw new Error("No body");
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error("Too large");
    }
    chunks.push(part.value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/**
 * Today's on-this-day line: the first kid-safe candidate (at most 4 sent to
 * moderation, together) that moderation passes. Null when there's none, or
 * when Wikipedia or moderation can't answer (tried again in half an hour).
 */
export async function onThisDayFor(date: string, moderate: Moderator = moderateScreenText, fetchDay: (monthDay: string) => Promise<unknown> = fetchSelected): Promise<OnThisDayCandidate | null> {
  const monthDay = `${date.slice(5, 7)}/${date.slice(8, 10)}`;
  const cached = onThisDay.get(date);
  if (cached && (cached.final || Date.now() - cached.at < RETRY_MS)) return cached.item;
  const running = inFlight.get(date);
  if (running) return running;
  const work = (async () => {
    try {
      const candidates = kidSafeCandidates(await fetchDay(monthDay)).slice(0, 4);
      let item: OnThisDayCandidate | null = null;
      for (const candidate of candidates) {
        // Moderation flags or can't answer: skip it. A throw ends the day's try (fails closed).
        if (!(await moderate([candidate.text]))) { item = candidate; break; }
      }
      onThisDay.set(date, { at: Date.now(), item, final: true });
      // Keep only a couple of days.
      for (const key of onThisDay.keys()) if (key < date && onThisDay.size > 3) onThisDay.delete(key);
      return item;
    } catch {
      onThisDay.set(date, { at: Date.now(), item: null, final: false });
      return null;
    } finally {
      inFlight.delete(date);
    }
  })();
  inFlight.set(date, work);
  return work;
}

/** For tests. */
export function resetOnThisDay(): void {
  onThisDay.clear();
  inFlight.clear();
}

/**
 * The day's joke and one fact. Odd days try "on this day" (moderated, failing
 * closed), even days and any failure use the hand-picked fact, so the line
 * holds for the day rather than changing on each refresh.
 */
export async function funItems(date: string, options: { onThisDay?: typeof onThisDayFor; kinds?: { fun?: boolean; joke?: boolean } } = {}): Promise<RankedItem[]> {
  const items: RankedItem[] = [];
  if (options.kinds?.joke !== false) {
    const [setup, punchline] = jokeOfTheDay(date);
    items.push({ id: `joke:${date}`, kind: "joke", icon: "joke", text: setup, detail: punchline, rank: RANK.joke, at: 0 });
  }
  if (options.kinds?.fun === false) return items;
  const history = dayNumber(date) % 2 === 1 ? await (options.onThisDay ?? onThisDayFor)(date).catch(() => null) : null;
  items.push(history
    ? {
      id: `history:${date}`, kind: "fun", icon: "history",
      // The first sentence on the strip; the whole entry in the detail card.
      text: `On this day in ${history.year}: ${firstSentence(history.text)}`,
      detail: `${history.year}: ${history.text}`,
      rank: RANK.fun, at: 0,
    }
    : { id: `fact:${date}`, kind: "fun", icon: "fact", text: `Fun fact: ${factOfTheDay(date)}`, detail: null, rank: RANK.fun, at: 0 });
  return items;
}

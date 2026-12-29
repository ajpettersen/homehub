// The picture a routine step or a kid's gym exercise gets from its words, when
// nobody picked one (owner, 2026-12-24: "10 bodyweight squats" had come out as
// Jump, "15-sec plank" as Anything). Plain word rules, never AI. A parent's (or
// the assistant's) own pick always wins; this only fills one in.
//
// Two identical copies: api-server/src/lib/routineIconGuess.ts and
// home-hub-web/src/lib/routineIconGuess.ts. test:kid-routines fails unless they
// are byte for byte the same, so change both together. No imports, so both
// packages can use it as is; every key here must be in ROUTINE_ICONS (the test
// checks that too).
//
// Order matters, first match wins:
//   1. household things a kitchen routine names ("jump in the shower" is the
//      shower, "hang up your coat" the coat);
//   2. movement words, so they beat a time or a stretch ("10-sec bear crawl" is
//      a crawl, "10 squat jumps" a jump, "8 reverse lunges" a lunge);
//   3. other household things, then stretches, cardio, a time, then Anything.
// Words match whole (plurals and -ing too), after hyphens become spaces, and a
// compound may be written apart or together ("push ups", "pushups", "push-up"),
// so "run" is never found inside "crunch".

const RULES: Array<[string, string]> = [
  // 1. Household things a routine step names.
  ["shower", "showers?"],
  ["bath", "baths?|bathtub"],
  ["toothbrush", "teeth|tooth|floss|flossing|toothbrush"],
  ["hair", "hair|comb"],
  ["breakfast", "breakfast"],
  ["dinner", "dinner|lunch"],
  ["snack", "snacks?"],
  ["shirt", "dressed|pajamas|pjs|clothes|outfit|coat|jacket|uniform"],
  ["shoes", "shoes?|boots?|socks?"],
  ["backpack", "backpack|lunchbox|lunch box|folder"],
  ["homework", "homework|spelling|math|worksheet"],
  ["book", "read|reading|books?|library"],
  ["bed", "bed|beds|lights out|nap"],
  ["medicine", "medicine|vitamins?|inhaler"],
  ["pet", "dogs?|cats?|puppy|fish|pets?|hamster"],
  ["plant", "plants?|garden"],
  ["dishes", "dishes|dishwasher|set the table|clear the table"],
  ["laundry", "laundry|hamper"],
  ["tidy", "tidy|toys?|clean your room|pick up your"],
  ["trash", "trash|garbage|recycling"],
  // 2. Movement words.
  ["jump-rope", "jump ?ropes?|jumping ?ropes?|skip ?ropes?|skipping ?ropes?"],
  ["pull-up", "pull ?ups?|chin ?ups?|dead ?hangs?|hang|hangs|hanging|monkey bars?"],
  ["push-up", "push ?ups?|press ?ups?"],
  ["sit-up", "sit ?ups?|crunch|crunches|v ?ups?"],
  ["plank", "planks?|planking|mountain climbers?"],
  ["jump", "jump|jumps|jumping|jumped|hop|hops|hopping|leaps?|leaping|jacks?|burpees?|skips?|skipping"],
  ["lunge", "lunges?|lunging|split squats?"],
  ["squat", "squats?|squatting|wall sits?"],
  ["crawl", "crawls?|crawling|crab walks?|bear walks?|inchworms?"],
  ["baseball", "baseballs?|softballs?|tee ?balls?|batting|bats?|bat swings?|dry swings?|pitch|pitches|pitching|grounders?|ground balls?|fly balls?|pop flies|home runs?|bunts?|bunting|strikes?|bases|innings?|bull ?pen"],
  ["hoop", "shoot|shoots|shooting|shots?|free throws?|lay ?ups?|hoops?|baskets?|dunks?"],
  ["ball", "balls?|dribble|dribbles|dribbling|throw|throws|throwing|catch|catches|catching|kick|kicks|kicking|soccer|basketball|football|volleyball|tennis"],
  ["run", "run|runs|running|sprints?|sprinting|jog|jogs|jogging|laps?|high knees|shuffle|shuffles|shuffling|butt kicks?|dash|race"],
  ["balance", "balance|balances|balancing|one leg|one foot|flamingo"],
  ["bike", "bikes?|biking|bicycle|cycling|scooter"],
  ["dumbbell", "weights?|dumbbells?|kettlebells?|curls?|bench press|lifting"],
  // 3. The rest.
  ["water", "water|water bottle"],
  ["practice", "practice|piano|guitar|violin|drums|instrument"],
  ["music", "sing|song|music"],
  ["outside", "outside|yard|walk"],
  ["screen-off", "screens?|ipad|tablet|tv"],
  ["hug", "hugs?|kind"],
  ["stretch", "stretch|stretches|stretching|yoga|toe touch|toe touches|touch your toes|cool down|warm up|superman|bridges?"],
  ["heart", "cardio|swim|swimming|dance|dancing"],
  ["timer", "\\d+ ?(?:sec|secs|second|seconds|min|mins|minute|minutes)|hold|holds|timer"],
];

const PATTERNS: Array<[string, RegExp]> = RULES.map(([icon, words]) => [icon, new RegExp(`(?:^|[^a-z0-9])(?:${words})(?=$|[^a-z0-9])`)]);

/** The words as matched: lowercase, hyphens, slashes and underscores as spaces, spaces squeezed. */
export function iconGuessText(text: string): string {
  return text.toLowerCase().replace(/['’]/g, "").replace(/[-_/]+/g, " ").replace(/\s+/g, " ").trim();
}

/** The picture these words suggest, else "star" (Anything). */
export function guessRoutineIcon(text: string): string {
  const words = iconGuessText(text);
  for (const [icon, pattern] of PATTERNS) if (pattern.test(words)) return icon;
  return "star";
}

/** Every key the guess can give, for tests. */
export const GUESSED_ICONS: readonly string[] = [...new Set([...RULES.map(([icon]) => icon), "star"])];

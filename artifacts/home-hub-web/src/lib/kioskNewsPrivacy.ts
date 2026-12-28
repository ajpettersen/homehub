// ── What the family news never says (the owner's rule: "anything medical is left out") ──
//
// The news is read aloud in the kitchen by a voice made outside the house, so
// a calendar title that looks medical, legal, about money, about work, or
// otherwise one adult's own business is left out whole: never softened,
// shortened or hinted at. A fixed list of words, no AI, and it errs toward
// leaving out ("Food bank" goes with the bank, "Sam's checkup game" with the
// checkup). Leaving something out costs one line of a cartoon; saying it can't
// be taken back. It can only know the words it's given ("Appt w/ K" is caught
// by "appt", "See Karen at 2" isn't): kioskNewsFacts.ts also says only events
// for a kid or the whole family, or that plainly sound like one.
//
// The same file is on the server (api-server/src/lib/kioskNewsPrivacy.ts), which
// checks news a parent or the assistant sends in (lib/newsItemRules.ts).
//
// Pure; test/kiosk-news.test.mjs holds the examples. When in doubt, add a word.

const GROUPS: Readonly<Record<string, readonly string[]>> = {
  medical: [
    "doctors?", "dr", "docs?", "dentists?", "dental", "teeth", "tooth", "ortho\\p{L}*", "braces", "retainer", "appointments?", "appts?", "apt", "check-?\\s?ups?", "physicals?", "clinics?", "hospitals?",
    "surger\\p{L}*", "surgical", "surgeons?", "operation", "procedures?", "post-?op", "pre-?op", "therap\\p{L}*", "counsel\\p{L}*", "psych\\p{L}*", "psychiatr\\p{L}*", "shrink", "mental", "pa?ediatr\\p{L}*", "peds?",
    "derm\\p{L}*", "gyn\\p{L}*", "obgyn", "prenatal", "postpartum", "pregnan\\p{L}*", "midwife", "doula", "ultrasounds?", "due date", "fertility", "ivf", "iui", "miscarr\\p{L}*", "vasectom\\p{L}*", "period", "birth control",
    "cardi\\p{L}*", "neuro\\p{L}*", "uro\\p{L}*", "onco\\p{L}*", "gastro\\p{L}*", "endo\\p{L}*", "allerg\\p{L}*", "asthma", "podiat\\p{L}*", "chiro\\p{L}*", "acupunct\\p{L}*", "optom\\p{L}*", "ophthal\\p{L}*", "optical", "eye exam", "eye", "vision", "glasses", "contacts", "hearing", "audiolog\\p{L}*", "ent",
    "vaccin\\p{L}*", "immuni[sz]\\p{L}*", "shots?", "boosters?", "flu", "covid", "strep", "sick", "ill", "illness", "infection", "injur\\p{L}*", "concussion", "acl", "x-?\\s?rays?", "mri", "ct", "scans?", "mammo\\p{L}*", "colonosc\\p{L}*", "endosc\\p{L}*", "biops\\p{L}*", "labs?", "blood\\p{L}*", "bloodwork", "urine", "test", "tests", "testing", "results?", "screening",
    "cancer", "chemo\\p{L}*", "radiation", "dialysis", "infusion", "diagnos\\p{L}*", "treatments?", "specialist", "consult\\p{L}*", "nurse", "urgent care", "emergency", "ambulance", "pharmac\\p{L}*", "prescri\\p{L}*", "rx", "refills?", "meds?", "medic\\p{L}*", "pills?", "dos(?:e|es|age)", "inhaler", "epi-?pen", "insulin", "diabet\\p{L}*",
    "rehab\\p{L}*", "detox", "sober", "sobriety", "recovery", "support group", "hospice", "disab\\p{L}*", "adhd", "autis\\p{L}*", "anxiety", "depress\\p{L}*", "evaluations?", "eval", "assessments?", "iep", "504", "speech", "occupational", "weigh-?\\s?in", "vet", "veterin\\p{L}*", "spay\\p{L}*", "neuter\\p{L}*",
    "m[eé]dic\\p{L}*", "cita", "dentista", "hospitaliz\\p{L}*", "antibiotics?", "amoxicillin", "fever\\p{L}*", "cough\\p{L}*", "vomit\\p{L}*", "puk(?:e|ed|ing)", "rash", "lice", "stitches", "sprain\\p{L}*", "fractur\\p{L}*", "crutches", "brok(?:e|en) (?:an? |his |her )?(?:arm|leg|wrist|ankle|bone|finger|toe|nose)",
  ],
  // Grief is a family's own to tell.
  loss: ["funerals?", "memorials?", "visitation", "burial", "wake", "celebration of life", "cemetery", "ashes", "passed away", "died", "death", "dying", "euthan\\p{L}*"],
  legal: [
    "lawyers?", "attorneys?", "legal\\p{L}*", "law", "lawsuit", "sue", "suing", "judge", "jury", "trial", "custody", "divorc\\p{L}*", "separation", "mediat\\p{L}*", "arbitrat\\p{L}*", "deposition", "subpoena", "probation", "parole", "police", "sheriff", "arrest\\p{L}*", "jail", "prison", "bail", "ticket hearing", "dui", "dwi",
    "wills?", "estate", "probate", "trust", "notar\\p{L}*", "power of attorney", "poa", "immigration", "visa", "uscis", "adoption", "foster", "guardian\\p{L}*", "cps", "social worker", "settlement", "contracts?", "affidavit", "background check",
  ],
  money: [
    "banks?", "banking", "loans?", "mortgages?", "refi\\p{L}*", "tax\\p{L}*", "cpa", "irs", "accountants?", "accounting", "bookkeep\\p{L}*", "financ\\p{L}*", "financial", "money", "cash", "budgets?", "invoices?", "bills?", "pay", "payday", "paycheck", "paid", "payments?", "payroll", "salary", "bonus", "raise", "rent", "lease", "deposit", "insurance", "audit\\p{L}*",
    "credit", "debts?", "collections?", "bankrupt\\p{L}*", "invest\\p{L}*", "stocks?", "401k", "ira", "retirement", "pension", "appraisal", "apprais\\p{L}*", "closing", "escrow", "realtor", "offer", "donat\\p{L}*", "afford", "owe", "owed", "fees?", "dues",
  ],
  work: [
    "work", "working", "office", "job", "jobs", "interviews?", "resume", "hr", "boss", "manager", "clients?", "customers?", "meetings?", "mtg", "conf(?:erence)?s?", "calls?", "zoom", "webinar", "stand-?ups?", "sync", "1\\s*[:-]\\s*1", "1-on-1", "one[- ]on[- ]one", "all[- ]hands", "retro(?:spective)?", "qbr", "quarterly", "deadline", "shift", "on-?call", "ooo", "out of office", "pto", "focus time", "pipeline", "reviews?", "fired", "layoffs?", "resign\\p{L}*", "severance", "unemploy\\p{L}*", "presentation", "pitch deck", "training",
  ],
  // One adult's own business, or a secret a kid shouldn't hear from a cartoon.
  personal: [
    "date night", "dates?", "counselor", "couples?", "private", "confidential", "personal", "secrets?", "surprises?", "surprise party", "don'?t tell", "do not tell", "shh+", "gifts?", "presents?", "santa", "elf", "easter bunny", "tooth fairy", "wrap(?:ping)?", "hide", "bikini", "wax(?:ing)?", "botox", "filler", "laser", "facial", "tattoo", "lingerie", "weight", "diet", "aa", "al-?anon", "na meeting",
    "drinks?", "drinking", "happy hour", "bar crawl", "bars?", "brewery", "wine", "beers?", "cocktails?", "casino", "poker", "gambl\\p{L}*", "betting", "strip", "bachelor\\p{L}*", "hangover", "fight", "argument", "breakup", "protest", "vote", "voting", "election", "campaign",
  ],
  // Parents out for the evening, or away without the kids: nobody listening needs to know.
  out: [
    "parents?", "adults?", "grown-?ups?", "kid-?free", "no kids", "without (?:the )?kids", "mom (?:and|&) dad", "mom's night", "dad's night", "(?:girls|guys|ladies|boys|mens|men's|womens|women's|moms|dads)'? (?:night|trip|weekend|getaway)", "night out", "getaway", "out of town", "babysit\\p{L}*", "sitters?", "gala", "fundraiser", "anniversary (?:dinner|trip|weekend)", "dinner reservations?", "reservations?", "cruise",
  ],
  // The house itself: who's away, how to get in.
  house: ["codes?", "pin", "passwords?", "passcode", "lock-?box", "alarm", "wi-?fi", "key", "keys", "guests?", "renters?", "tenants?", "airbnb", "vrbo", "check-?\\s?in", "check-?\\s?out", "cleaners?", "cleaning", "sitter", "babysitter", "nanny", "house ?sitter", "address"],
};

const word = (parts: readonly string[]) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${parts.join("|")})(?![\\p{L}\\p{N}])`, "iu");
const PRIVATE = Object.entries(GROUPS).map(([group, parts]) => ({ group, test: word(parts) }));
/** A court a kid plays on ("Sport Court", "basketball court", "Court 3") is fine; any other court isn't. */
const LAW_COURT = /(?<!(?:sports?|basketball|tennis|volleyball|pickleball|badminton|food|gym)\s)(?<![\p{L}\p{N}])court(?:house)?(?![\p{L}\p{N}])(?!\s*#?\d)/iu;
/** Kinds of get-together the work words would take with them. */
const FINE = /(?<![\p{L}\p{N}])(?:(?:cub |boy |girl )?scouts?|pack|troop|den|4-?h|robotics|chess club|student council) (?:meetings?|mtg)(?![\p{L}\p{N}])/giu;
/** A phone number, a door code, an account, a street address, an email or a price. */
const NUMBERS = /\d{4,}|\d{3}[-. ]\d{3,4}|[$€£]\s*\d|\S@\S+\.\S|(?<!\p{L})\d{1,5}\s+(?:\p{L}+\s+){1,3}(?:st|street|ave|avenue|rd|road|dr|drive|ln|lane|blvd|ct|way|cir|circle|pkwy|hwy)(?!\p{L})/iu;

/** Which rule leaves this title out of the news, or null when none does. Judged on the whole title, before anything is tidied away. */
export function privateReason(title: string): string | null {
  // Accents and invisible characters don't hide a word (look-alike letters are refused by plainText, lib/showWords.ts).
  const text = title.normalize("NFKD").replace(/\p{M}+/gu, "").replace(/\p{Cf}/gu, "").replace(/[‘’]/g, "'").replace(/[_*~|/\\]+/g, " ").replace(/\s+/g, " ");
  if (NUMBERS.test(text)) return "numbers";
  if (LAW_COURT.test(text)) return "legal";
  const rest = text.replace(FINE, " ");
  return PRIVATE.find(rule => rule.test.test(rest))?.group ?? null;
}

/**
 * A sentence that says who's away or where a grown-up is, or a child's trouble. Sentences are free text, so this errs
 * toward refusing ("an away win" is sent in another way); a word list can't catch every wording.
 */
const AWAY = word([
  "away", "gone", "nobody", "no ?one", "empty house", "house (?:is|will be|sits) empty", "(?:the |our )?(?:whole|entire) family", "family'?s? (?:is|are|will|leaves?|left|heads?|headed)", "everyone (?:is|will be|leaves|left)", "we(?:'re| are|'ll| will) (?:at|in|on|out|off|leaving|heading|staying|visiting)",
  "moms?", "mom's", "mommy", "dads?", "dad's", "daddy", "mother'?s?", "father'?s?", "grandma'?s?", "grandpa'?s?", "grandparents?", "flies", "flying", "flew", "flights?", "airports?", "on vacation", "stay(?:s|ing)? (?:with|at|over|overnight)", "leav(?:es|ing) for", "picked up by", "alone",
  "suspended", "suspension", "expelled", "detention", "hurt", "bullied", "bully\\p{L}*",
]);

/** The same for a whole sentence sent in for the news, where "will" is a verb or a name, not somebody's will. */
export function sentencePrivateReason(text: string): string | null {
  const plain = text.normalize("NFKD").replace(/\p{M}+/gu, "").replace(/[‘’]/g, "'");
  if (/(?:'s|s'|\b(?:his|her|their|the|a)) will\b(?! (?:be|play|have|start|open|close|host|win|need|get|go|come|meet|begin|end|run|bring|see|take|make|not|also|then)\b)|\bwill (?:was|were|is)\b/i.test(plain)) return "legal";
  if (AWAY.test(plain)) return "away";
  return privateReason(text.replace(/(?<!\p{L})will(?!\p{L})/giu, " "));
}

// ── Only what it knows ──────────────────────────────────────────────────────
//
// The words above can't list every medicine, or every way to write that the
// parents are away. So an event, a reminder, a meal, a departure, a countdown, a bonus chore or a goal is said only when
// every word in it is on its list below (kids' first names aside), and is left
// out otherwise. Add a word only when it's harmless next to every other one.

const LITTLE = "a an and at by for from in is it my of on our the this to with your".split(" ");
const SPORTS = "basketball hockey soccer football baseball softball volleyball lacrosse wrestling gymnastics tennis track swim swimming skating skate karate taekwondo dance ballet piano violin guitar drum choir band robotics chess art theater cheer".split(" ");
// Grandma and Grandpa are on this list only (the owner, 2026-12-28: "Kids at Grandma's" may be said). Nothing that says who is
// watching the kids, staying over or away may ever join them, nor a grown-up's name.
const EVENT_WORDS = new Set([...LITTLE, ...SPORTS, ..."practice game games match meet tournament tryouts scrimmage recital lesson lessons class concert rehearsal club team performance play show camp cub boy girl scout scouts pack troop den meeting council school field trip picture day days library book books fair science spirit week pajama gym crazy hair tell sport court rink pool field family kids cousins friends movie night birthday party playdate sleepover zoo museum park sledding ice bowling church sunday youth group bike beach grandma grandma's grandpa grandpa's cousin sing musical assembly carnival festival pancake breakfast ski lego coding graduation open tubing fishing".split(" ")]);
const REMINDER_WORDS = new Set([...LITTLE, ...SPORTS, ..."bring pack wear grab get take return put practice read feed charge finish remember don't forget library book books backpack bag gym shoes sneakers boots snow pants mittens gloves hat scarf coat jacket water bottle lunch box lunchbox homework folder planner project permission slip show tell instrument trumpet flute clarinet recorder music swimsuit goggles towel cleats skates helmet stick ball jersey uniform shin guards racket door sweatshirt pajama day picture spelling math reading science fish dog cat hamster ipad tablet chromebook".split(" ")]);
const DEPARTURE_WORDS = new Set([...LITTLE, ...SPORTS, ..."school bus carpool car pool drop drop-off dropoff leave leaving walk bike practice morning elementary middle high preschool kindergarten daycare".split(" ")]);
const COUNTDOWN_WORDS = new Set([...LITTLE, ..."beach lake cabin ski camping family trip vacation birthday party christmas eve new year years day halloween thanksgiving easter valentine's hanukkah fourth july summer winter spring fall break first last school camp zoo water park disney disneyland disneyworld field season opener opening sledding snow".split(" ")]);
const MEAL_WORDS = new Set([..."a and with of the on in or style homemade".split(" "), ..."taco tacos bowl bowls pizza pizzas pasta spaghetti meatball meatballs lasagna ravioli tortellini alfredo mac cheese cheesy macaroni noodle noodles ramen soup stew chili chicken turkey beef steak pork ham bacon sausage sausages brat brats hot dog dogs burger burgers cheeseburger cheeseburgers sloppy joe joes meatloaf roast ribs wings nuggets tenders strips fish salmon shrimp tuna cod tilapia sticks rice beans bean corn potato potatoes mashed baked fries tots salad caesar vegetables veggies veggie broccoli carrots green peas peppers pepper onion onions mushroom mushrooms tomato tomatoes spinach zucchini squash cauliflower asparagus cucumber avocado guacamole salsa quesadilla quesadillas burrito burritos enchilada enchiladas fajita fajitas nachos wrap wraps sandwich sandwiches grilled blt sub subs panini bread garlic toast biscuit biscuits rolls roll bun buns stir fry fried teriyaki orange curry lo mein dumplings egg eggs scrambled omelet omelets quiche casserole hotdish tater pot pie shepherd's kabobs skewers barbecue bbq pulled sheet pan slow cooker crockpot instant grill smoked honey lemon herb ranch buffalo parmesan parm italian mexican greek asian white red black brown sweet sour sauce gravy pesto marinara butter pancake pancakes waffle waffles french oatmeal cereal granola yogurt parfait parfaits fruit berries blueberry strawberry banana apple apples cinnamon chocolate chip muffin muffins bagel bagels hash browns smoothie smoothies milk cream crispy loaded stuffed mini make-your-own diy breakfast leftovers cake cookies cornbread crackers applesauce syrup tot crock frozen gnocchi tuesday".split(" ")]);
// A bonus chore's title, and a reward's or goal's. Work around the house and treats only: nothing about who's away, what
// something costs, or anyone's name.
const CHORE_WORDS = new Set([...LITTLE, ..."all and out up under off wash dry fold sort hang rinse scrub sweep mop vacuum dust wipe polish clean tidy organize straighten rake shovel water weed plant pick take put make empty load unload set clear feed brush walk help car truck van bike bikes garage shelves shelf driveway sidewalk steps deck patio porch yard front back garden plants flowers leaves sticks snow grass lawn windows window mirrors mirror doors floor floors stairs rug rugs table counter counters sink dishes dishwasher kitchen pantry fridge microwave bathroom bathrooms tub toilet bedroom playroom basement mudroom closet drawer drawers toys books lego legos games shoes boots coats laundry clothes socks towels blankets bed beds sheets trash garbage recycling compost bins dog cat fish chickens".split(" ")]);
const REWARD_WORDS = new Set([...LITTLE, ..."and or out up ice cream cone trip treat candy cookies donut donuts smoothie popcorn pizza pancakes breakfast lunch dinner dessert bed movie movies theater night game games board video screen time extra tablet ipad new book books toy lego legos set pick choose stay late play playdate friend friends sleepover trampoline park zoo museum aquarium arcade bowling swimming pool beach skating sledding water mini golf weekend outing adventure picnic bike scooter skateboard ball basketball soccer football hockey baseball stickers art supplies craft bake cook music song dance party".split(" ")]);
const LISTS = { event: EVENT_WORDS, reminder: REMINDER_WORDS, countdown: COUNTDOWN_WORDS, meal: MEAL_WORDS, departure: DEPARTURE_WORDS, chore: CHORE_WORDS, reward: REWARD_WORDS } as const;

const wordsOf = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[‘’]/g, "'").match(/[\p{L}\p{N}']+/gu) ?? [];
const nameWords = (names: readonly string[]) => new Set(names.flatMap(name => { const first = wordsOf(name)[0]; return first ? [first, `${first}'s`] : []; }));

/** Whether every word is on that list, a kid's first name or a single digit ("Court 3"), with at least one real word. */
export function onlyKnownWords(text: string, list: keyof typeof LISTS, kids: readonly string[]): boolean {
  const names = nameWords(kids);
  const rest = wordsOf(text).filter(part => !names.has(part) && !/^\d$/.test(part));
  return rest.some(part => !LITTLE.includes(part)) && rest.every(part => LISTS[list].has(part));
}

/** A kid's sport with who or where it's against ("Basketball vs Eagles", "Hockey game at Lincoln"): just the sport, or null. */
export function sportOnly(title: string): string | null {
  const match = new RegExp(`^((?:${SPORTS.join("|")})(?: (?:practice|game|match|meet|tournament|scrimmage))?)\\s*(?:vs?\\.?|@|at|against)\\s+(.+)$`, "iu").exec(title.trim());
  return match ? match[1]! : null;
}

/** Whether a planned meal or a school breakfast is only food: every word on the list, no names, no numbers. */
export function mealIsFood(meal: string): boolean {
  return !privateReason(meal) && !/\d/.test(meal) && onlyKnownWords(meal.replace(/make-your-own/gi, "diy").replace(/(?<!\p{L})w\//giu, "with "), "meal", []);
}

/** A title that says it isn't on, or not as written ("Hockey practice (cancelled)"). Judged on the whole title, brackets too. */
export const NOT_ON = /cancel|postpone|resched|rained out|snowed out|called off|\b(?:moved|maybe|tentative|tbd|tba|skip|skipping|no|not|off|if|instead|won't|can't)\b/iu;

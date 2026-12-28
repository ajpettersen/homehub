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
// Pure; test/kiosk-news.test.mjs holds the examples. When in doubt, add a word.

const GROUPS: Readonly<Record<string, readonly string[]>> = {
  medical: [
    "doctors?", "dr", "docs?", "dentists?", "dental", "teeth", "tooth", "ortho\\p{L}*", "braces", "retainer", "appointments?", "appts?", "apt", "check-?\\s?ups?", "physicals?", "clinics?", "hospitals?",
    "surger\\p{L}*", "surgical", "surgeons?", "operation", "procedures?", "post-?op", "pre-?op", "therap\\p{L}*", "counsel\\p{L}*", "psych\\p{L}*", "psychiatr\\p{L}*", "shrink", "mental", "pa?ediatr\\p{L}*", "peds?",
    "derm\\p{L}*", "gyn\\p{L}*", "obgyn", "prenatal", "postpartum", "pregnan\\p{L}*", "midwife", "doula", "ultrasounds?", "due date", "fertility", "ivf", "iui", "miscarr\\p{L}*", "vasectom\\p{L}*", "period", "birth control",
    "cardi\\p{L}*", "neuro\\p{L}*", "uro\\p{L}*", "onco\\p{L}*", "gastro\\p{L}*", "endo\\p{L}*", "allerg\\p{L}*", "asthma", "podiat\\p{L}*", "chiro\\p{L}*", "acupunct\\p{L}*", "optom\\p{L}*", "ophthal\\p{L}*", "optical", "eye exam", "eye", "vision", "glasses", "contacts", "hearing", "audiolog\\p{L}*", "ent",
    "vaccin\\p{L}*", "immuni[sz]\\p{L}*", "shots?", "boosters?", "flu", "covid", "strep", "sick", "ill", "illness", "infection", "injur\\p{L}*", "concussion", "x-?\\s?rays?", "mri", "ct", "scans?", "mammo\\p{L}*", "colonosc\\p{L}*", "endosc\\p{L}*", "biops\\p{L}*", "labs?", "blood\\p{L}*", "bloodwork", "urine", "test", "tests", "testing", "results?", "screening",
    "cancer", "chemo\\p{L}*", "radiation", "dialysis", "infusion", "diagnos\\p{L}*", "treatments?", "specialist", "consult\\p{L}*", "nurse", "urgent care", "emergency", "ambulance", "pharmac\\p{L}*", "prescri\\p{L}*", "rx", "refills?", "meds?", "medic\\p{L}*", "pills?", "dos(?:e|es|age)", "inhaler", "epi-?pen", "insulin", "diabet\\p{L}*",
    "rehab\\p{L}*", "detox", "sober", "sobriety", "recovery", "support group", "hospice", "disab\\p{L}*", "adhd", "autis\\p{L}*", "anxiety", "depress\\p{L}*", "evaluations?", "eval", "assessments?", "iep", "504", "speech", "occupational", "weigh-?\\s?in", "vet", "veterin\\p{L}*", "spay\\p{L}*", "neuter\\p{L}*",
    "m[eé]dic\\p{L}*", "cita", "dentista", "hospitaliz\\p{L}*",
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
    "parents?", "adults?", "grown-?ups?", "kid-?free", "no kids", "without (?:the )?kids", "mom (?:and|&) dad", "mom's night", "dad's night", "(?:girls|guys|ladies|boys|mens|men's|womens|women's|moms|dads)'? (?:night|trip|weekend|getaway)", "night out", "getaway", "babysit\\p{L}*", "sitters?", "gala", "fundraiser", "anniversary (?:dinner|trip|weekend)", "dinner reservations?", "reservations?", "cruise",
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

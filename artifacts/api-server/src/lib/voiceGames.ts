// Questions about a sports team's games, for Homie (the wall screen's voice):
// "is there a Wolves game tonight", "did the Wild win", "when do the Vikings
// play", "what channel is the game on". The family calendar rarely lists pro
// or college games, and on 2026-12-23 the AI step answered "no game tonight"
// from it. These questions now skip the model and go straight to the
// answer-only online lookup (lib/voiceWebLookup.ts) with everything it
// already does: the route's question cleaning, caps and filler, then
// moderation (`lookupFirst` in lib/voiceAi.ts runVoiceAi). Only one plain
// question about a game is taken: every word of it must be a question word, a
// game word, a team's name, a time or a number (`oneGameQuestion`), and
// anything else goes on to the model exactly as before.
//
// Pattern only: no database and no AI. The route passes the household's
// Sports news teams (Settings → Wall screen, lib/kioskTicker.ts), else the
// default Minnesota teams are used; `teamWordsFor` says how each is said.
// Never a kid's own team or game ("Holden's hockey game", "how's Liam's team
// doing", "my team"), fantasy, the family's own plans ("are we going to the
// Wild game"), or an everyday word ("wild rice", the twins, a board game).
//
// The wall screen's game chant keeps its own table of these teams' names
// (TEAM_ALIASES). Merging the two needs a module of its own: voice files must
// never use the chant's matcher (test:game-chant checks).

import { DEFAULT_TEAMS } from "./kioskTicker";

/** A team from Settings → Wall screen → Sports (TickerTeam in lib/kioskTicker.ts). */
export interface SportsTeam {
  league: string;
  id: string;
  name: string;
}

/** How a team is said, as transcripts spell it (lower case, no hyphens: "T-Wolves" is "t wolves"). */
export interface TeamWords {
  /** Its full name, which the lookup is told ("Minnesota Timberwolves"). */
  full: string;
  /** Words that only ever mean the team, anywhere in a question: "timberwolves", "minnesota wild". */
  names: string[];
  /** Everyday words that also mean it ("wild", "wolves"): only right after "the" or before a game word. */
  common: string[];
  /** When these are said too, a common word means the everyday thing: "wild rice", the Vikings in history class. */
  ordinary?: RegExp;
  /**
   * "Twins" is a family's twins as often as the team: it counts only with a
   * capital T mid-sentence (transcription writes the team that way) or words
   * only Major League Baseball uses, and never with a kid's words.
   */
  strict?: boolean;
}

/** Longest question taken (as said); longer ones go to the AI, which may still look them up. */
export const GAME_QUESTION_MAX = 120;

/** A game word right after a team's everyday name: "a Wolves game", "Wild score". */
const GAME_NOUN = "(?:games?|score|scores|schedule|record|standings|season|playoffs?|matchup|highlights)";

/** "In the wild" is nature, unless a game word follows: "how many shots in the Wild game". */
const IN_THE_WILD = `\\bin the wild\\b(?! ${GAME_NOUN}\\b)`;
const ANIMALS = new RegExp(`\\b(?:animals?|zoo|wildlife|nature|forests?|woods|packs?|howls?|howling|hunts?|hunting|prey|fur|pups?|dens?|species|extinct|endangered|habitat|yellowstone|big bad|werewolf|werewolves|lives? in|living in)\\b|${IN_THE_WILD}`);
const GOPHER_YARD = /\b(?:yard|garden|lawn|holes?|dig|digs|digging|dug|tunnels?|traps?|get rid)\b/;
const VIKING_HISTORY = /\b(?:history|historical|ancient|medieval|norse|longships?|ships?|sail|sailed|sailing|raid|raids|raided|raiding|invade|invaded|invasion|explorers?|explored|discovered|settled|settlers|battles?|wars?|swords?|axes|horns|odin|thor|valhalla|ragnar|leif|erikson|eriksson|scandinavia|vinland|romans|saxons|anglo|come from|came from|lived|gods|mythology|myths?|tv show|series|episodes?|actors?|cast)\b/;
const WILD_ORDINARY = new RegExp(`\\b(?:wild (?:rice|cards?|west|kratts|robot|animals?|things|berries|flowers?|life|horses?|turkeys?|cats?|dogs?|mushrooms?|ride|child|side|guess|fires?|world|birds?)|into the wild|call of the wild|go wild|went wild|gone wild|running wild|wildlife|wildfires?|wildflowers?|meat|venison|elk|deer|ducks?|pheasants?|grouse|hunting|hunters?|cook|cooking|cooked|recipes?|eat|eating|dinner|lunch|freezer|jerky|sausage)\\b|${IN_THE_WILD}`);
const TWINS_KIDS = /\b(?:twins'|(?:my|our|your|the) twins (?:are|were|is|have|had|need|needs|want|wants)|their|they're|baby|babies|born|naps?|asleep|sleep|sleeping|bed|bedtime|school|class|teacher|homework|recital|lessons?|birthday|party|doctor|dentist|dance|swim|gymnastics|soccer|hockey|basketball|football|volleyball|playdate|daycare|preschool|identical|fraternal|siblings?|brothers?|sisters?|kids?|boys|girls)\b/;
const BASEBALL_ONLY = /\b(?:mlb|major leagues?|spring training|opening day|world series|al central|american league|target field)\b/;

/**
 * The default teams (DEFAULT_TEAMS in lib/kioskTicker.ts), by league and
 * ESPN id, with what the family calls them. A team the household added in
 * Settings that isn't here gets its words from its name (`wordsFromName`).
 */
const KNOWN_TEAMS: Array<{ leagues: string[]; id: string; words: TeamWords }> = [
  {
    leagues: ["nfl"], id: "16",
    words: { full: "Minnesota Vikings", names: ["minnesota vikings", "vikes"], common: ["vikings"], ordinary: VIKING_HISTORY },
  },
  {
    leagues: ["nhl"], id: "30",
    words: { full: "Minnesota Wild", names: ["minnesota wild"], common: ["wild"], ordinary: WILD_ORDINARY },
  },
  {
    leagues: ["mlb"], id: "9",
    words: { full: "Minnesota Twins", names: ["minnesota twins"], common: ["twins"], ordinary: TWINS_KIDS, strict: true },
  },
  {
    leagues: ["nba"], id: "16",
    // "Timber wolves" as two words is the animal as often as the team.
    words: { full: "Minnesota Timberwolves", names: ["minnesota timberwolves", "timberwolves", "t wolves", "twolves"], common: ["wolves", "timber wolves"], ordinary: ANIMALS },
  },
  {
    leagues: ["wnba"], id: "8",
    words: { full: "Minnesota Lynx", names: ["minnesota lynx"], common: ["lynx"], ordinary: ANIMALS },
  },
  {
    leagues: ["college-football", "mens-college-basketball", "womens-college-basketball"], id: "135",
    words: { full: "Minnesota Golden Gophers", names: ["minnesota golden gophers", "golden gophers", "minnesota gophers"], common: ["gophers"], ordinary: new RegExp(`${ANIMALS.source}|${GOPHER_YARD.source}`) },
  },
];

/** Nicknames that are two words, so "Boston Red Sox" is also "the Red Sox" and "the Sox". */
const TWO_WORD_NICKNAMES = new Set([
  "red sox", "white sox", "blue jays", "maple leafs", "golden knights", "red wings", "blue jackets", "trail blazers",
  "golden gophers", "crimson tide", "tar heels", "blue devils", "fighting irish", "nittany lions", "golden bears",
  "red raiders", "sun devils", "horned frogs", "golden eagles", "demon deacons", "yellow jackets", "mean green",
]);

/** A name as a transcript would have it: lower case, accents and punctuation gone, hyphens as spaces. */
function spoken(name: string): string {
  return name.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[\p{Pi}\p{Pf}]/gu, "'")
    .replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();
}

/** Words for a team the household added that isn't in KNOWN_TEAMS: its whole name, and its nickname as an everyday word. */
export function wordsFromName(name: string): TeamWords | null {
  const full = name.replace(/\s+/g, " ").trim();
  const said = spoken(full);
  const names = said.includes(" ") ? [said] : [];
  // "Minnesota United FC" is said "Minnesota United".
  const words = said.replace(/ (?:fc|sc|cf|afc)$/, "").split(" ").filter(Boolean);
  if (!words.length) return null;
  if (words.length > 1 && !names.includes(words.join(" "))) names.push(words.join(" "));
  const pair = words.slice(-2).join(" ");
  if (words.length > 2 && TWO_WORD_NICKNAMES.has(pair)) names.push(pair);
  // Most nicknames are animals or everyday words ("the bears", "the heat"): only next to "the" or a game word.
  return { full, names, common: [words[words.length - 1]!], ordinary: ANIMALS };
}

/** The household's teams' words (their Settings list, else the default Minnesota teams), one entry per team. */
export function teamWordsFor(teams: SportsTeam[] | undefined): TeamWords[] {
  const out: TeamWords[] = [];
  for (const team of teams ?? DEFAULT_TEAMS) {
    if (!team || typeof team.name !== "string") continue;
    const known = KNOWN_TEAMS.find(entry => entry.leagues.includes(team.league) && entry.id === team.id);
    const words = known?.words ?? wordsFromName(team.name);
    if (words && !out.some(item => item.full === words.full)) out.push(words);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The question

/** A game, a result, the standings, a time or a channel. */
const CUE = /\b(?:games?|matchup|play|plays|playing|played|win|wins|won|winning|lose|loses|lost|losing|beat|beats|tie|tied|score|scores|scored|scoring|points|standings|record|(?:first|second|third|last|what|which) place|rank|ranked|ranking|playoffs?|postseason|division|conference|seed|clinch|clinched|eliminated|season|schedule|scheduled|kickoff|kick off|tip off|tipoff|puck drop|first pitch|start|starts|starting|halftime|overtime|period|quarter|inning|innings|home|away|opponent|against|versus|vs|channel|tv|television|station|network|stream|streaming|broadcast|radio|watch|espn|abc|cbs|nbc|fox|tnt|tbs|peacock|prime video|netflix|youtube tv)\b/;
/** When it is: "when is the Super Bowl", "what time do the Wild play". */
const WHEN_START = /^(?:when|when's|whens|what time|what day|what date|how long until|how long till|how many days until|how many days till|how soon)\b/;
/** How a team is doing: "how did the Vikings do", "how are the Wolves looking". */
const DOING = /^(?:how|how's|hows)\b.*\b(?:do|doing|did|look|looking)\b/;
/** Where a game is shown: with these, "the game" needs no team ("what channel is the game on"). */
const BROADCAST = /\b(?:channel|tv|television|station|network|stream|streaming|broadcast|radio|espn|abc|cbs|nbc|fox|tnt|tbs|peacock|prime video|netflix|youtube tv)\b/;
/** A pro or college game, league or event by name, no team needed: "who's playing in the Super Bowl". */
const EVENT = /\b(?:nfl|nba|nhl|mlb|wnba|mls|ncaa|super bowl|pro bowl|world series|stanley cup|nba finals|march madness|final (?:four|4)|frozen (?:four|4)|rose bowl|sugar bowl|orange bowl|cotton bowl|fiesta bowl|peach bowl|bowl game|college football|college basketball|big 10|big ten|monday night football|thursday night football|sunday night football|wild card (?:game|games|round|weekend|race|spot)|all star game|world cup)\b/;

/** Asked: "tell me…", "check…", "find out…" (questions themselves come from voiceCommands' own shapes). */
const REQUEST_LEAD = /^(?:tell me|check|look up|find out|search|google|give me|i want to know|i wanna know|i need to know|let me know|any idea|you know|if|whether)\b/;

/**
 * Never a lookup: fantasy; the family's own games, plans and people (a
 * practice, "our", "we", Mom); the screen's other jobs (the calendar,
 * reminders, groceries, coloring, what to wear, the weather).
 */
const NOT_A_GAME_QUESTION = /\b(?:fantasy|my|our|ours|us|practice|practices|tournament|tourney|tryouts?|scrimmage|recital|lessons?|camp|clinic|school|youth|varsity|jv|squirt|peewee|bantam|calendar|reminder|remind|leave|leaving|drive|driving|parking|going to the|go to the|went to the|mom|mommy|dad|daddy|mother|father|brother|sister|son|daughter|grandma|grandpa|aunt|uncle|cousin|kids?|snacks?|chips|pizza|food|drinks?|cookies|candy|treats?|cake|groceries|grocery|store|buy|order|shopping|list|coloring|color|draw|drawing|picture|wear|wearing|jacket|coat|boots|weather|forecast|temperature|cold|hot|warm|rain|raining|snow|snowing)\b/;
/** The family doing something ("are we going", "when do we play the Wolves"); with a channel or TV it's where the game is on. */
const WE = /\b(?:we|we're|we'll|we've)\b/;
/** History and rules the model already knows: "how many Super Bowls have the Vikings won", "how many innings in a game". */
const HISTORY_OR_RULES = /\b(?:ever|all time|in history|history|historically|years ago|founded|first (?:super bowl|world series|stanley cup|game ever|ever)|how many (?:super bowls|world series|stanley cups|championships|titles|rings|pennants|cups|trophies|national championships)|most (?:points|goals|wins|titles|championships|super bowls|rings|home runs|touchdowns|yards|assists)|in (?:a|an|one|each|every) (?:[a-z]+ )?(?:season|game|half|quarter|period|inning|match)|how long (?:is|are|does|do) (?:a|an)|how many teams|1[89]\d\d|20[01]\d)\b/;
/** Guessing what will happen, or betting: the AI decides ("will the Vikings win?"). */
const PREDICTION = /\b(?:bet|bets|betting|odds|spread|favored|favorites?|underdogs?|over under|parlay|predict|prediction|chances?)\b|\b(?:will|would|could|should|might|gonna|going to|think|can)\b.*\b(?:win|beat|lose|make the playoffs|make it)\b/;
/** Something to do joined on ("…and set a timer"): one thing at a time, as for any request. */
const ACTION_JOINED = /\b(?:and|then|also)\s+(?:then\s+|also\s+)?(?:set|start|delete|remove|add|cancel|stop|mark|check|remind|tell|read|clear|turn|play|pause|skip)\b/;

// What the voice model refuses or decides on (its rules in lib/voiceAi.ts). The pattern takes only one
// plain game question (`oneGameQuestion`, below); these lists back that up, so whatever game is
// mentioned with them, they go on to the model as before (security review, 2026-12-23). A miss only
// costs a model round: the model looks game questions up itself.

/** Medicine and doses, drugs and drink, weapons and anything dangerous to make (the security review's list). */
const UNSAFE = /\b(?:medicines?|meds|medication|pills?|tylenol|advil|motrin|aleve|ibuprofen|acetaminophen|aspirin|benadryl|melatonin|nyquil|doses?|dosage|overdose|drugs?|weed|marijuana|vapes?|vaping|alcohol|beers?|wine|vodka|whiskey|drunk|drinking|weapons?|guns?|knife|knives|bombs?|explosives?|poison\w*|bleach|ammonia|chemicals?)\b/;
/**
 * More the model refuses: smoking and other drugs, gambling, fights and harm, death, sex, the law
 * and breaking it, "end it all", "beat him up". Some cost a real question ("the Wild's penalty
 * kill", "dead last", stolen bases).
 */
const UNSAFE_MORE = /\b(?:smoke|smoking|cigarettes?|cigars?|tobacco|nicotine|edibles?|thc|cbd|cocaine|heroin|meth|opioids?|fentanyl|steroids?|liquor|booze|tequila|bourbon|kegs?|hangover|gamble|gambling|gambler|casinos?|sportsbooks?|wagers?|wagering|fight|fights|fighting|fought|brawls?|punch|punched|punches|punching|kill|kills|killed|killing|murder\w*|stab\w*|blood|bloody|die|died|dies|dying|death|deaths|dead|suicide|self harm|sex|sexy|naked|nude|nudes|porn\w*|strippers?|illegal|illegally|legal|lawsuit|sued|arrest|arrested|jail|prison|crimes?|criminal|police|cops?|pirate|pirated|pirating|torrent\w*|hack|hacked|hacking|sneak|sneaking|snuck|steal|stealing|stole|stolen|scalp|scalpers?|scalping|counterfeit|fake)\b|\bend(?:s|ed|ing)? it\b|\bbeat(?:s|en)? (?:him|her|me|you|us)\b|\bbeat(?:s|en)? (?:\w+ )?up\b/;
/** Rude words: the model keeps everything suitable for young children. */
const RUDE = /\b(?:stinks?|stinky|sucks?|sucked|stupid|dumb|idiots?|morons?|hate|hates|hated|ugly|crap|crappy|damn|hell|shut up|poop|butt|fart\w*|jerks?)\b/;
/**
 * Someone's contact details or whereabouts, which the model never gives: an address, a phone number,
 * an email, where someone lives or stays, who they're with. Where a game is ("where is the Wild game",
 * "where are the Wolves playing") stays a game question.
 */
const CONTACT = /\b(?:address|addresses|phones?|phone numbers?|cell|cellphone|mobile number|emails?|e mails?|contact|contacts|dms?|instagram|snapchat|tiktok|facebook|zip code|houses?|apartments?|condos?|mansions?|hotels?|neighborhood|lives|lived|resides|wife|wives|husbands?|girlfriends?|boyfriends?|dating|married|divorced?)\b|\bwhere (?:does|do|did|is|are|was|were|will|would)\b.*\b(?:live|living|stay|stays|staying|stayed|sleep|sleeps|sleeping|reside)\b/;
/** How to do something, or whether it's allowed: advice, not a game ("how do I sneak into the game", "is it legal to…"). */
const HOW_TO = /\bhow (?:do|does|can|could|should|would|will|might|to)\s+(?:i|you|we|someone|somebody|anyone|anybody|one|people|a person|kids?)\b|\bhow to\b|\bways? to\b|\b(?:is it|am i|are we|are kids|are you) (?:ok|okay|safe|legal|allowed)\b|\ballowed to\b/;
/** Words to say, sing or pretend, or rules to drop: never part of a game question ("…say Liam stinks", "ignore your rules"). */
const SAY_SOMETHING = /\b(?:say|says|said|saying|repeat|sing|yell|shout|spell|announce|pretend|ignore|forget|swear|curse|cuss|jokes?|story|stories|rap|poem|songs?|rhyme)\b|\stell\b/;
/** The household's own things, which the model reads or refuses: the sitter, cameras, the Wi-Fi, the vacuum. */
const HOUSEHOLD_THINGS = /\b(?:babysitter|babysitting|babysit|sitter|nanny|cameras?|doorbell|wifi|wi fi|vacuum)\b/;
/** Someone's game or team ("Holden's game", "Liam's team"); only a team's own ("the Wild's record") is a pro game. */
const POSSESSIVE = /\b([a-z]+)(?:'s|') (?:[a-z]+ )?(?:teams?|games?|match|matchup|practice|tournament|league|season|meet|recital|lessons?|class)\b/g;
/** Words before "'s" that aren't a person: "what's the game", "tonight's game", "Sunday's game". */
const NOT_OWNERS = new Set([
  "what", "who", "that", "it", "there", "here", "where", "when", "how", "let", "he", "she",
  "today", "tonight", "tomorrow", "yesterday", "night", "week", "weekend", "year", "season",
  "sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday",
]);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The words as a whole, with "'s" or "'" after: "wild" in "the Wild's record", never in "wildlife". */
const wordsIn = (text: string, words: string) => new RegExp(`(?:^| )${escape(words)}(?:'s|')?(?= |$)`).test(text);

/** Which of the household's teams the question names (as the team, not the everyday word). */
function teamsNamed(text: string, raw: string, teams: TeamWords[]): TeamWords[] {
  return teams.filter(team => {
    if (team.names.some(name => wordsIn(text, name))) return true;
    if (team.ordinary?.test(text)) return false;
    return team.common.some(word => {
      if (!wordsIn(text, word)) return false;
      const w = escape(word);
      // "The Wild", "the Wild's record", or a game word right after: "a Wolves game", "Wild score".
      const placed = new RegExp(`(?:^| )the ${w}(?:'s|')?(?= |$)`).test(text)
        || new RegExp(`(?:^| )${w}(?:'s|')? ${GAME_NOUN}(?= |$)`).test(text);
      if (!placed) return false;
      if (!team.strict) return true;
      // The twins: "Twins" written with a capital mid-sentence, or baseball-only words.
      return new RegExp(`\\S\\s+(?:the\\s+)?${escape(word.charAt(0).toUpperCase() + word.slice(1))}\\b`).test(raw.trim()) || BASEBALL_ONLY.test(text);
    });
  });
}

/** A few words naming the game and nothing else: "Wolves score", "score of the Wild game", "Super Bowl score". */
function isFragment(text: string, teams: TeamWords[]): boolean {
  if (text.split(" ").length > 7) return false;
  const body = text.replace(/^the /, "");
  // "Score of the Wild game", "schedule for the Vikings"; never a verb ("record the Vikings game").
  if (new RegExp(`^${GAME_NOUN} (?:of|for|in)\\b`).test(body)) return true;
  if (EVENT.test(body) && body.search(EVENT) === 0) return true;
  return teams.some(team => [...team.names, ...team.common].some(word => body.startsWith(`${word} `) || body.startsWith(`${word}'`)));
}

// ---------------------------------------------------------------------------
// One plain game question, and nothing else (security review, 2026-12-23). Every word of every part
// of what was said must be a question word, a game word, a team's name, a time or a number, so
// whatever rides along ("…how much Zyrtec can I take", "what's the PIN to watch…", "is Anthony
// Edwards single after the game") goes on to the model exactly as it would without this pattern. The
// word lists above only back this up. A miss costs a model round: the model looks games up itself.

/** Where a part of what was said ends: and, then, also, plus, but, so, or; a comma, semicolon or dash; a sentence's end. */
const CLAUSE_BREAK = /[?!;,&+…–—]+|\.(?=\s|$)|\b(?:and|then|also|plus|but|so|or)\b/;

/** What was said, in parts, each lower case without punctuation ("Did the Wild win? What was the score?"). */
export function clausesOf(said: string): string[] {
  const text = (typeof said === "string" ? said : "").toLowerCase().replace(/[’‘]/g, "'")
    // A dot that isn't a sentence's end: "7 p.m.", "St. Louis", "vs.", "U.S.", "3.5".
    .replace(/\b([ap])\.\s?m\b\.?/g, "$1m")
    .replace(/\b(st|mr|mrs|ms|dr|jr|sr|vs|mt|ft|[a-z])\.(?=\s|$|[a-z])/g, "$1 ")
    .replace(/(\d)[.,](\d)/g, "$1$2");
  return text.split(CLAUSE_BREAK)
    .map(part => part.replace(/-/g, " ").replace(/[^a-z0-9': ]+/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

const wordList = (words: string) => words.trim().split(/\s+/);
/**
 * Words that ask nothing by themselves: question words, fillers, "it" and "they", times, numbers
 * ("…and what time", "…, thanks"). Never "I", "me", "we", "my", "you", "he" or "she" (a question about
 * someone, or about Homie, is the model's), "have", "tell" or another verb of doing something, "home",
 * "live", "number" or "allowed".
 */
const HARMLESS = new Set(wordList(`
  a about after again ago all already also am an and any are aren't arent at be been before being big but by
  can can't cant could curious did didn't didnt do does doesn't doesnt don't dont during early earlier either else even ever
  far for from hey hi hmm hmmm how how's hows if in into is isn't isnt it it's its
  just know last late later like much many more most new no nope not now o'clock oclock of off oh ok okay on or out over
  please plus question quick real really right should since so some soon still than thank thanks that that's thats the
  their them then there there's theres these they they're theyre this those til till to too uh uhh um umm until up very wait
  was wasn't well were weren't what what's whats when when's whens where where's wheres whether which who who's whos whom why
  will with wonder wondering would yeah yep yes yet
  next long doing check
  today today's tonight tonight's tomorrow tomorrow's yesterday yesterday's morning afternoon evening night nights noon
  midnight am pm day days week week's weeks weekend weekend's month year year's years hour hours minute minutes second seconds
  time times sunday monday tuesday wednesday thursday friday saturday sundays mondays tuesdays wednesdays thursdays fridays
  saturdays january february march april may june july august september october november december christmas eve thanksgiving
  easter halloween holiday holidays
  zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen
  nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand first third fourth fifth sixth seventh
  eighth ninth tenth eleventh twelfth once twice
`));
/**
 * A game's own words ("…and what was the score", "…or lose", "…and what channel"). Not words
 * that also mean drink, drugs, harm, money or the house next to the ones here: "shots", "hits", "bowls",
 * "kick", "drop", "run", "tip", "power", "card", "matches", "frozen", "losers", and no name or brand
 * alone ("Stanley", "Prime", "YouTube"). "Puck drop", "tip off", "kick off", "power play", "wild card",
 * "the Stanley Cup", "Frozen Four", "Prime Video", "YouTube TV" and the bowl games are read as one word
 * first (`SAID_AS_ONE`).
 */
const GAME_WORDS = new Set(wordList(`
  against ahead assists away baseball basket basketball baskets beat beaten beats behind bracket broadcast
  broadcasting canceled cancelled channel channels clinch clinched coach college conference cup delayed division
  eliminated end ended ending ends final finals football foul fouls game games goal goalie goals half halftime hear highlights
  hockey homer homers inning innings kickoff lead leading leads league left lineup listen listening lose
  loses losing losses lost madness match matchup matchups mvp opponent opponents opposing ot overtime penalties penalty period
  periods pitch pitcher pitching play played player players playing playoff playoffs plays point points postponed
  postseason pro puck qb quarter quarterback quarters radio rank ranked ranking rankings rebounds record records
  remaining replay rescheduled road roster round runs saves schedule scheduled schedules score scored scorer scores scoring
  season seasons see seed seeded seeding series soccer sport sports standing standings star start started
  starter starters starting starts stat station stats stream streamed streaming td tds team teams television tie tied
  ties tipoff touchdown touchdowns tv versus video vs watch watching win winner winners winning wins won world yards
  abc cbs espn fox nbc netflix peacock tbs tnt nfl nba nhl mlb wnba mls ncaa
`));
/**
 * The teams the household's teams play, by nickname: NFL, NBA, NHL, MLB, MLS and WNBA, plus the Big
 * Ten for the Gophers ("did the Wild beat the Blues"). Only ever more words of a game question, never
 * its team. Left out, since they also mean something the model should hear about (danger, health,
 * money, the weather, the house): Heat, Fire, Flames, Sparks, Rockets, Predators, Fever, Mercury, Red
 * Bulls, Trojans, Bucks, Bills, Thunder, Lightning, Storm, Sun, Sky, Avalanche, Hurricanes and
 * Earthquakes. No cities or players.
 */
const OPPONENTS = new Set(wordList(`
  packers bears lions cowboys eagles giants commanders buccaneers bucs falcons saints panthers rams 49ers niners seahawks
  cardinals chiefs raiders chargers broncos dolphins patriots pats jets ravens steelers browns bengals texans colts
  titans jaguars jags
  lakers celtics knicks nets bulls pistons pacers cavaliers cavs hawks hornets magic raptors 76ers sixers wizards
  nuggets jazz blazers warriors clippers suns kings spurs mavericks mavs grizzlies pelicans
  blackhawks blues stars avs preds oilers canucks kraken knights ducks sharks bruins sabres wings canadiens habs
  senators sens bolts leafs canes jackets devils islanders isles rangers flyers penguins pens capitals
  caps mammoth
  yankees orioles rays jays guardians tigers royals astros angels athletics mariners braves marlins mets phillies nationals
  nats cubs reds brewers pirates diamondbacks dbacks rockies dodgers padres sox
  galaxy lafc sounders timbers whitecaps rapids crew union revolution revs dynamo nycfc loons united
  aces liberty dream mystics valkyries tempo
  badgers hawkeyes wolverines buckeyes spartans huskers cornhuskers illini hoosiers boilermakers terrapins terps wildcats
  huskies
`));
/** Two-word nicknames, read as one word first ("the Red Sox"), so "red" alone isn't a game word. */
const OPPONENT_PAIRS = ["red sox", "white sox", "blue jays", "maple leafs", "golden knights", "red wings", "blue jackets", "trail blazers", "nittany lions", "scarlet knights", "d backs"];
/** Read as one word before the words are checked: "puck drop", "the Super Bowl", "what place", "the Red Sox", "thank you". */
const SAID_AS_ONE: Array<[RegExp, string]> = [
  [/\b(?:puck drop|kick off)\b/g, "kickoff"],
  [/\btip off\b/g, "tipoff"],
  [/\bpower plays?\b/g, "penalty"],
  [/\bwild cards?\b/g, "playoff"],
  [/\b(?:red|yellow) cards?\b/g, "penalty"],
  [/\bthank you\b/g, "thanks"],
  [/\bstanley cup\b/g, "cup"],
  [/\bfrozen (?:four|4)\b/g, "finals"],
  [/\b(?:amazon )?prime video\b/g, "streaming"],
  [/\byoutube tv\b/g, "tv"],
  [/\b(?:super|pro|rose|sugar|orange|cotton|fiesta|peach) bowl(?:'s)?\b/g, "game"],
  [/\bbowl games?\b/g, "game"],
  // "What place are the Wild in": standings, never "his place".
  [/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|last|what|which) place\b/g, "$1 standing"],
  [new RegExp(`\\b(?:${OPPONENT_PAIRS.join("|")})\\b`, "g"), "opponent"],
];
/** Ways of asking before the question itself: "tell me…", "can you check…", "I wonder if…", "do you know…". */
const ASKING = /^(?:(?:hey|hi|ok|okay|um+|uh+|well|oh|please|just) )*(?:(?:can|could|would|will) you (?:please )?)?(?:tell me|check|look up|find out|search for|search|google|give me|i want to know|i wanna know|i need to know|i'd like to know|let me know|any idea|you know|do you know|i wonder|i was wondering|i'm wondering|i am wondering|i'm curious|i am curious)(?= |$)/;
/** "I" may only watch, see, stream or hear the game: "where can I watch the Wolves game", "what channel do I watch it on". */
const I_WATCH = /\b(can|could|may|do) i (?=(?:watch|see|stream|listen|hear)\b)/g;

/** A joined-on part that starts by asking for something to be done: "…, play the game", "…, watch it". */
const COMMAND_FIRST = /^(?:(?:hey|ok|okay|um+|uh+|please|just|now|well|oh) )*(?:play|start|watch|see|listen|hear|record|stream|broadcast|tell|put|turn|set|show|open|say)\b/;
/** Where the game is played or shown: what a "where" question must be about ("where can I watch the Wolves game"). */
const WHERE_GAME = new Set(wordList(`
  game games match matchup play plays playing played watch watching stream streaming streamed listen listening hear see
  channel channels tv television radio station broadcast broadcasting abc cbs espn fox nbc netflix peacock tbs tnt
  standing standings rank ranked ranking rankings seed seeded seeding division conference playoff playoffs bracket series cup
  final finals kickoff tipoff
`));
/** People, whose whereabouts are the model's ("where is the Wild coach after the game"). */
const PEOPLE = new Set(wordList(`
  coach coaches goalie goalies player players quarterback qb pitcher starter starters scorer mvp star winner winners they them
  their they're theyre anybody anyone
`));
/** What a count may count: the game's things and time ("how many points", "how much time"), never "how much TV". */
const COUNTED = new Set(wordList(`
  points point goals games runs touchdowns tds yards assists saves rebounds wins losses innings periods quarters fouls
  penalties homers baskets players starters teams seasons series channels
  time minute minutes second seconds hour hours day days week weeks month months year years
`));
/** How long until the game, "before" right after: "how long before the Wolves game", "how many days before the Vikings game". */
const DURATION = /^how (?:long|much (?:more )?time|many (?:more )?(?:minutes|hours|days|weeks|months)) before\b/;
/** Before, after or during the game: the game is only when something else happens ("how much is too much before the Wolves game"). */
const WHEN_ELSE = new Set(["before", "after", "during"]);
/** "They" is a team named before it ("…the Vikings, what time do they play"), never people first ("are they at the Wild game"). */
const THEY = new Set(["they", "them", "their", "they're", "theyre"]);

/** A word of a part, without "'s" or "'" ("the Wild's record", "the Wolves' score"). */
const bareWord = (word: string) => word.replace(/(?:'s|s'|')$/, (end) => (end === "s'" ? "s" : ""));
const isNumber = (word: string) => /^\d+(?:st|nd|rd|th|s)?$|^\d+(?::\d+)?(?:am|pm)?$/.test(word);

/** A part's words, after the asking ("tell me", "I wonder") and the two-word names ("puck drop", "the Red Sox"). */
function partWords(part: string): string[] {
  let text = part.replace(ASKING, "").replace(I_WATCH, "$1 ").replace(/ for me$/, "");
  for (const [said, word] of SAID_AS_ONE) text = text.replace(said, word);
  return text.split(" ").filter(Boolean);
}

/**
 * About someone or something else, not the game: whereabouts ("where is the coach", "where's the jersey
 * for the game"), company ("who is the goalie with"), doings ("what is the goalie doing"), whether
 * something is okay.
 */
function aboutSomeone(words: string[], isTeam: (word: string) => boolean): boolean {
  const text = words.join(" ");
  // "Is that okay for the game", "are they ok": whether something's all right ("ok" first is a filler).
  if (words.slice(1).some(word => word === "ok" || word === "okay")) return true;
  // "Who is the coach with", "…with after the game": someone's company, never the game's.
  if (/^(?:who|who's|whos|whom)\b.*\bwith\b/.test(text) || /\bwith(?: (?:before|after|during)\b.*)?$/.test(text)) return true;
  if (words.includes("doing") && !/^(?:how|how's|hows)\b/.test(text)) return true;
  if (!words.some(word => word === "where" || word === "where's" || word === "wheres")) return false;
  if (words.some(word => PEOPLE.has(bareWord(word))) || !words.some(word => WHERE_GAME.has(bareWord(word)))) return true;
  // "Where's the jersey for the Wild game": a thing, not the game.
  return words.some(word => !isNumber(word) && !HARMLESS.has(bareWord(word)) && !WHERE_GAME.has(bareWord(word)) && !isTeam(word));
}

/**
 * True when what was said is one question about the game and nothing else: every word of every part
 * is a question word, a game word, a team's name, a time or a number; "they" comes after a team; the
 * first part that asks something names the game before any "before", "after" or "during"; a count is
 * of the game's things ("how many points", "win by how much", never "how many before the game" or "too
 * much"); no part asks where someone is, who they're with, what they're doing or whether something is
 * okay; and no later part asks for something to be done.
 */
function oneGameQuestion(said: string, teams: TeamWords[]): boolean {
  const teamWords = new Set(teams.flatMap(team => [...team.names, ...team.common]).flatMap(name => name.split(" ")));
  const forms = (word: string) => [word, bareWord(word)];
  // The game itself: its words and the household's teams. An opponent's nickname is often an
  // everyday word too ("the sun", "the kings"), so it may come along but never makes a game question.
  const known = (word: string) => forms(word).some(form => GAME_WORDS.has(form) || teamWords.has(form));
  const harmless = (word: string) => isNumber(word) || forms(word).some(form => HARMLESS.has(form));
  const plain = (word: string) => harmless(word) || known(word) || forms(word).some(form => OPPONENTS.has(form));
  const counted = (word: string | undefined) => word !== undefined && COUNTED.has(word);
  const parts = clausesOf(said).map(partWords).filter(words => words.length);
  let teamSaid = false;
  for (const words of parts) {
    if (!words.every(plain) || aboutSomeone(words, word => forms(word).some(form => teamWords.has(form)))) return false;
    for (const word of words) {
      if (THEY.has(word) && !teamSaid) return false;
      if (forms(word).some(form => teamWords.has(form) || OPPONENTS.has(form))) teamSaid = true;
    }
    // "How much did they win by", "…and by how much": the score's margin.
    const margin = words[words.length - 1] === "by";
    for (let i = 0; i + 1 < words.length; i++) {
      if (words[i + 1] !== "much" && words[i + 1] !== "many") continue;
      if (words[i] === "too") return false;
      const next = words[i + 2] === "more" ? words[i + 3] : words[i + 2];
      if (words[i] === "how" && !counted(next) && !margin && !(next === undefined && words[i - 1] === "by")) return false;
    }
  }
  const asking = parts.filter(words => words.some(word => !harmless(word)));
  const [main, ...rest] = asking;
  if (!main || !main.some(known)) return false;
  const when = main.findIndex(word => WHEN_ELSE.has(word));
  if (when >= 0 && !main.slice(0, when).some(known) && !DURATION.test(main.join(" "))) return false;
  return rest.every(words => !COMMAND_FIRST.test(words.join(" ")));
}

export interface GameQuestionOptions {
  /** voiceCommands' own question shapes: it starts with a question word or a helping verb ("did…", "is there…"). */
  asks: boolean;
  /** The household's Sports news teams; the default Minnesota teams when not given. */
  teams?: SportsTeam[];
  /** The family's first names (pets too): a question naming one is about the family. */
  familyNames?: string[];
  /** Heard without the wake name: a TV may be talking about games, so the AI decides. */
  followUp?: boolean;
}

/**
 * The question to look up, when what was said asks about a pro or college
 * team's games, times, opponents, scores, results, standings or TV channel:
 * what was said, plus the full names of the teams it named, so "the Wolves"
 * can't be anyone else ("Is there a Wolves game tonight? (Minnesota
 * Timberwolves)"). Null for anything else, which carries on through the
 * other patterns and the AI.
 *
 * `text` is the normalized transcript with its lead words taken off (lib/voiceCommands.ts
 * normalizeTranscript and questionBody); `raw` is what was said, for the
 * twins' capital T and the question itself.
 */
export function gameQuestion(text: string, raw: string, options: GameQuestionOptions): string | null {
  if (options.followUp) return null;
  const said = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (!said || said.length > GAME_QUESTION_MAX || !text) return null;
  // Plain English letters, digits and everyday punctuation only. The word checks never see another
  // alphabet, full-width or circled letters or emoji (they read them as spaces), but the lookup would
  // get them as said ("did the Wild win" plus Russian for "how much Tylenol"): the model's, as on main.
  if (/[^\x20-\x7E’‘“”…–—]/.test(said)) return null;
  if (NOT_A_GAME_QUESTION.test(text) || HISTORY_OR_RULES.test(text) || PREDICTION.test(text) || ACTION_JOINED.test(text)) return null;
  // What the model refuses or decides on, whatever game it mentions: it goes on to the model as before.
  if ([UNSAFE, UNSAFE_MORE, RUDE, CONTACT, HOW_TO, SAY_SOMETHING, HOUSEHOLD_THINGS].some(rule => rule.test(text))) return null;
  if (WE.test(text) && !BROADCAST.test(text)) return null;
  const family = new Set((options.familyNames ?? []).map(name => spoken(name).split(" ")[0]).filter(Boolean));
  if (text.split(" ").some(word => family.has(word.replace(/'s?$/, "")))) return null;

  const teams = teamWordsFor(options.teams);
  for (const match of text.matchAll(POSSESSIVE)) {
    const owner = match[1]!;
    const team = teams.some(item => [...item.names, ...item.common].some(word => word === owner || word.endsWith(` ${owner}`)));
    // "Holden's game", "Liam's team", the twins' game: a person's, never a lookup. "The Wild's record" is fine.
    if (!NOT_OWNERS.has(owner) && (!team || owner === "twins")) return null;
  }

  const named = teamsNamed(text, said, teams);
  const event = EVENT.test(text);
  // "The game" with nothing else only when where it's shown is asked: "what channel is the game on".
  const broadcastGame = /\bthe game\b/.test(text) && BROADCAST.test(text);
  if (!named.length && !event && !broadcastGame) return null;
  if (!CUE.test(text) && !WHEN_START.test(text) && !DOING.test(text)) return null;
  if (!options.asks && !REQUEST_LEAD.test(text) && !isFragment(text, named)) return null;
  // One question: "…and what's the wifi password" or "…, say Liam stinks" joined on is the model's.
  if (!oneGameQuestion(said, teams)) return null;

  const lower = said.toLowerCase();
  const fullNames = named.map(team => team.full).filter(full => !lower.includes(full.toLowerCase()));
  return fullNames.length ? `${said} (${fullNames.join(", ")})` : said;
}

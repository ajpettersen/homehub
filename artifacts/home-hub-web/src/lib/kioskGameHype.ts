import { CHANT_KEEP_MS, START_WORD, chantKey, chantedLately, gamePopup, showEnd, startClock, startWhen, type ChantGame, type ChantSport, type ShowRole } from "./kioskGameChant.ts";
import { GAME_SOUND_MS, SKOL_CLAP_AT_MS, type GameSoundCue } from "./kioskGameSounds.ts";
import { samplePill } from "./kioskHypeSample.ts";
import { newsPill } from "./kioskNewsShow.ts";
import { isQuietHour, type HomePill, type PopupItem } from "./kioskPopups.ts";

// ── The game hype (AJ, 2026-12-23) ──────────────────────────────────────────
//
// "I want the hype voice to do a 1 minute hype that is activated by a button
// between 15 minutes prior to a game and tip off." The game pop-up (the
// game-time chant's, lib/kioskGameChant.ts) now arrives when that window
// opens and carries a "Hype us up!" button; a tap plays about a minute of
// hype in Homie's voice and the household's style, with claps (or the team's
// sound set, below) at the start and the end (components/kiosk/kioskGameHypePlayer.ts). The pop-up arrives
// once per game, by the chant's own guard (never twice for a team within two
// hours, at most three a day: strangers' calendar invitations can't make it
// pop up more), never 10 PM–6 AM; a pill on Home brings it back until the
// start. A game at 7 PM or later (or one sent with a show time) opens early
// instead (ChantGame.early): the same button and pill from then for up to 45
// minutes, the show over by the end of them, and nothing at the start itself.
// At most three plays per game on this screen; the server caps hype
// speech per household a day too (api-server lib/voiceLimits.ts). The
// five-minute chant is skipped for a game that was hyped, and while any hype
// played in the last ten minutes.
//
// The scripts are our own, fixed here: only the team's short name goes in
// (never a calendar title, the opponent or a player), no real broadcaster's,
// team's or player's catchphrases, no song lyrics, kid-friendly. "Skol!" ends
// a football script only when the server says the Vikings rule holds
// (summary.game.skol). They never say "stop" (or words like it: "spot",
// "top", "drop"), "turn" or "home": the wake listener hears the room while
// the hype plays, and "stop" ends it.
//
// A pregame show supplied for a game (AJ, 2026-12-26: "homie talking with
// someone else like a pregame show", "Harper could add the games in";
// summary.game.show, api-server lib/gameShows.ts) plays instead of the script:
// two announcers with their own voices and a made-up rookie player they may
// interview, up to a few minutes with the lineup. A full-screen cartoon stage
// shows while any hype plays (lib/kioskGameStage.ts). However
// long it is, the hype is over when the game starts (nextShowLine).
//
// Pure (no React or browser), so test/kiosk-game-hype.test.mjs runs it as is.

/** The button is there from this long before the start until the start. */
export const HYPE_LEAD_MS = 15 * 60_000;
/** Plays of one game's hype on this screen. */
export const HYPE_PLAYS_PER_GAME = 3;
/** The five-minute chant is skipped when a hype played this recently. */
export const HYPE_QUIETS_CHANT_MS = 10 * 60_000;
/** localStorage: which games' pop-ups arrived, and when each was hyped. */
export const GAME_HYPE_KEY = "homehub.kiosk.gameHype";
/** Longest line handed to speak() at a time (it splits it again: first sentence, then the rest). */
export const HYPE_LINE_MAX = 200;
/**
 * The game pop-up's own time up: the window, with room to spare. (A hype ends
 * by the start: nextShowLine, and the player's own check. The summary drops a
 * game once it starts, and that would stop it too: hypeLostItsGame.)
 */
export const HYPE_POPUP_SHOW_MS = HYPE_LEAD_MS + 3 * 60_000;

/** When its pop-up and button come. */
export function hypeOpens(game: ChantGame): number {
  return game.early?.from ?? game.at - HYPE_LEAD_MS;
}

/** Before its time (the fifteen minutes before the start, or an early show's), in it, or over. */
export function hypeWindow(game: ChantGame, now: number): "before" | "open" | "over" {
  if (now >= showEnd(game)) return "over";
  return now >= hypeOpens(game) ? "open" : "before";
}

/**
 * Whether a playing hype (`playing`: its game's key) has lost its game: the
 * summary no longer has it, or has another. That happens when the game started
 * (the server sends only games still ahead, and the screen reads the summary
 * every minute), it moved, the Sports switch went off, or the summary went
 * (`enabled` false). The pop-up, its Stop and Home's pill go with the game, so
 * the hype stops then too: nothing talks on with no way to stop it (security
 * review of #301).
 */
export function hypeLostItsGame(playing: string | null, gameKey: string | null, enabled: boolean): boolean {
  return playing !== null && (!enabled || playing !== gameKey);
}

/**
 * Whether a playing hype's card (its game's pop-up, which holds Stop) is
 * missing from the pop-ups on screen (`shownKeys`). At most two show at once,
 * and someone at the door, a thermostat alert and "leave by" come before the
 * game, so two of those arriving mid-hype push its card out: the hype stops
 * then, like any other time its Stop goes.
 */
export function hypeCardHidden(playing: string | null, shownKeys: readonly string[]): boolean {
  return playing !== null && !shownKeys.includes(playing);
}

/**
 * Whether something urgent (urgentPopupKeys, a weather warning) came up since
 * the hype began (`before`: what was already up then, which someone saw and
 * tapped past). The cartoon stage covers pop-ups, so the hype stops for it.
 */
export function hypeInterrupted(before: ReadonlySet<string> | null, urgent: readonly string[]): boolean {
  return before !== null && urgent.some(key => !before.has(key));
}

/**
 * Whether something now covers a playing hype's Stop, so it stops at once: a
 * full-screen overlay (`data-kiosk-overlay`: a ringing timer, the bus
 * countdown, a PIN pad; never the show's own stage, see overlayOverShow), a camera view, or the night clock, which takes the
 * screen from 10 PM (quiet hours; a hype started at 9:59 stops at 10:00).
 */
export function hypeCovered(now: Date, overlay: boolean, camera: boolean): boolean {
  return overlay || camera || isQuietHour(now);
}

// ── The scripts ─────────────────────────────────────────────────────────────

/**
 * About a minute each (150 to 180 words with the team's name), two per sport,
 * picked by the game's date so games on back-to-back days differ. {team} is
 * the team's short name; {skol} is " Skol!" or nothing (football only).
 */
export const HYPE_SCRIPTS: Readonly<Record<ChantSport, readonly string[]>> = {
  basketball: [
    "Hello, everybody in this kitchen! It is game time, and the {team} are getting ready to play! Find a seat, grab a snack, and warm up your loudest cheering voice. Tip-off is almost here! Let's hear it for the {team}! Now clap with me. Clap, clap, clap! Louder! The players are stretching, the sneakers are squeaking, and the ball is ready to bounce. This game is all about teamwork. Share the ball, find the open player, and hustle back on defense. Every player has a job, and so do we. When the {team} make a great pass, we cheer. When they grab a big rebound, we cheer even louder. And when that ball swishes through the net, this whole kitchen is going to shake! Are you ready? I said, are you ready? That's what I like to hear! Everybody give me your best cheer on three. One, two, three! Let's go, {team}! Tip-off is moments away. Get comfy, get loud, and let's have a great game!",
    "Attention, all fans in the kitchen! The {team} play soon, and it is almost time for tip-off! Let's get this room buzzing. First, everybody take a deep breath. Now let it out with a big cheer! Wow, that was loud! I bet the neighbors heard that one. Here is the game plan. The {team} run the floor, share the ball, and never give up on a play. Our job is just as important. We cheer for every rebound, every steal, and every smart pass. If a shot misses, we cheer anyway, because great fans never quit. Let me hear a drumroll on the table. Faster, faster! Nice rhythm! Now clap along with me. Clap, clap, clap! Who are we cheering for? The {team}! I can't hear you! The {team}! That's more like it! The best fans cheer from the very first basket to the final buzzer. Tip-off is right around the corner, so find your favorite seat and get comfy. Let's go, {team}!",
  ],
  football: [
    "Hello, football fans! The {team} take the field soon, and kickoff is almost here! Grab your snacks, find your seat, and get those cheering voices ready. Let me hear some noise! Oh, you can do better than that. Let me hear some real noise! Now that's a football crowd! The {team} are going to block, run, catch, and play with everything they've got. The offense is going to move down the field, one first down at a time. The defense is going to hold the line and make every play count. Great fans cheer on every down, whether the team is ahead or behind. And when the {team} reach the end zone, I want to hear the loudest touchdown cheer this kitchen has ever heard. Let's practice it right now. Touchdown! Wonderful! I think they heard that at the stadium! Now everybody wave your arms like a big team flag. Higher! Wave it proud! Kickoff is just moments away. Settle in, cheer loud, and let's go, {team}!{skol}",
    "Calling all football fans! It is game day for the {team}, and kickoff is coming up fast! Everybody find a seat, because this is going to be a big one. Let's warm up those voices. Say {team}! Louder! Say {team}! There it is! Here is what we want to see. We want long runs, great catches, and a defense that never gives up. Every time the {team} make a big play, we jump up and cheer. Every time they need a lift, we cheer even louder. Real fans cheer the whole game, win or lose. Now pat your knees twice and clap. Pat, pat, clap! Pat, pat, clap! You sound like a whole stadium! Let's practice the first down cheer. Point down the field and say, first down! Perfect! The players are lacing up their cleats and buckling their chin straps right now. Kickoff is almost here, so grab one more snack and get comfortable. Let's go, {team}!{skol}",
  ],
  hockey: [
    "Hello, hockey fans! The {team} hit the ice soon, and the opening faceoff is almost here! Grab a blanket, grab a snack, and get ready to cheer. The ice is fresh, the skates are sharp, and the players are ready to fly. Let me hear you! Louder! That's the spirit! Here is what we want to see. Quick passes, fast skating, and great saves in goal. Hockey is fast, so keep your eyes on the puck and your voice ready. When the {team} race up the ice, we cheer. When the goalie makes a big save, we cheer twice as loud. And when the puck lands in the back of the net, this kitchen is going to sound like a packed arena! Let's practice our goal cheer together. Goal! Fantastic! Now everybody tap your feet like skates on the ice. Faster, faster! You're quick! Remember, real fans cheer every shift and every period. The faceoff is moments away. Let's go, {team}! Let's go, {team}!",
    "It's hockey time for the {team}! Everybody gather round, because the opening faceoff is coming up soon! Let's get loud and get this kitchen ready. First, let me hear the whole family cheer. Wow, that rattled the windows! Here is our game plan. The {team} skate hard, pass the puck, and work together on every shift. Hockey players get tired fast, so they swap lines every minute or so. That means fresh legs and fresh cheers! We bring the noise from right here in the kitchen. When they win a faceoff, we clap. When they block a shot, we cheer. When they score, we celebrate like champions! Let me hear the goal horn. Honk, honk! That's perfect! Now let's try a chant. Clap, clap, {team}! Clap, clap, {team}! Excellent! Great fans keep cheering even when the game gets tough, because that's what teammates do. The faceoff is almost here. Find a seat, get comfy, and let's go, {team}!",
  ],
  baseball: [
    "Welcome, baseball fans! The {team} play soon, and the first pitch is almost here! Grab your glove, grab a snack, and find a good seat. The ballpark is buzzing, and so is this kitchen. Let me hear a cheer for the {team}! Great! Now even louder! Fantastic! Here is what we want to see. Strong pitching, smart base running, and big swings. When the pitcher throws a strike, we cheer. When the {team} get a hit, we cheer louder. And when somebody hits one way back, over the fence and out of the park, this kitchen is going to roar! Let's practice our big hit cheer. Out of the park! Wonderful! Every pitch is a new chance, so stay ready and keep watching. Now everybody stretch like a ballplayer, even though it's early. Reach up high! Now wiggle! Great job! Baseball is a long game, so great fans cheer every inning. The first pitch is just moments away. Let's go, {team}! Let's go, {team}!",
    "Batter up, everybody! It's baseball time for the {team}, and the first pitch is coming up soon! Let's get this kitchen ready for nine great innings. Everybody stand up and stretch like a ballplayer. Reach for the sky! Touch your toes! Now give me your loudest cheer for the {team}! Wow, I think they heard that at the ballpark! Here's the plan. The {team} play great defense, make smart throws, and swing for the fences. We cheer for every strike, every catch, and every runner who rounds the bases. If they make an out, we clap anyway, because good fans stay positive. Let's practice our rally cheer. Clap, clap, clap! Let's go, {team}! Clap, clap, clap! Let's go, {team}! You've got the rhythm! In baseball, one big swing can change everything, so keep cheering. Anything can happen until the very last out. The first pitch is moments away. Grab your snack, get comfy, and let's go, {team}!",
  ],
  soccer: [
    "Hello, soccer fans! The {team} are about to take the field, and kickoff is almost here! Grab a seat, grab a snack, and get your cheering voice ready. Let's hear it for the {team}! That was good! Now even louder! Excellent! Here's what we want to see. Quick passes, smart runs, and a goalkeeper who saves everything. When the {team} move the ball up the field, we cheer. When they win the ball back, we cheer louder. And when they score a goal, this whole kitchen celebrates together! Let's practice our goal celebration. Everybody throw your arms up high and shout, goal! Amazing! Now let's make some stadium noise. Clap your hands over your head. Clap, clap, clap! Keep it going! A soccer match is a long run for the players, so they need our energy the whole way. Great fans cheer from the first minute to the last. Kickoff is moments away. Find your seat, stay loud, and let's go, {team}!",
    "Soccer time, everybody! The {team} play soon, and kickoff is coming up fast! Let's get the whole family ready to cheer. First, everybody wave like you're holding a team scarf. Higher! Wave it proud! Now give me a cheer for the {team}! Brilliant! Here's the game plan. The {team} pass the ball, move as a team, and never give up on a chase. Our job is to bring the noise from right here in the kitchen. We cheer for every great pass, every big save, and every corner kick. If they get tired, we cheer extra loud to lift them up. Let's try a chant together. Clap, clap, {team}! Clap, clap, {team}! Beautiful! Remember, a soccer match can change in one second, so great fans never look away. Keep your eyes on the ball and your voices ready. Kickoff is moments away. Get comfortable, keep cheering, and let's go, {team}! This is going to be fun!",
  ],
  other: [
    "Hello, sports fans! The {team} play soon, and game time is almost here! Grab a seat, grab a snack, and get your cheering voice ready. Let me hear some noise for the {team}! Great! Now let's make it even louder! Fantastic! Here's what this game is all about. Hard work, great teamwork, and never giving up. When the {team} make a great play, we cheer. When they need a lift, we cheer even louder. And when they score, this whole kitchen celebrates together! Let's practice our biggest cheer. On the count of three, everybody shout, go, {team}! One, two, three! Go, {team}! Wonderful! Now give me a clap and a cheer. Clap, clap, hooray! Clap, clap, hooray! You sound amazing! The players are warming up, and so are we. Remember, the best fans cheer for the whole game, win or lose. Game time is just moments away. Find your favorite seat, get comfy, and let's go, {team}!",
    "Calling all fans in the kitchen! It's game day for the {team}, and the start is almost here! Let's get this room ready. Everybody take a big breath, and let it out with a cheer! Wow, that was terrific! Here's our game plan. The {team} work hard, think fast, and play as one. We bring the energy from right here. Every great play gets a cheer. Every tough moment gets an even bigger cheer, because that's what great fans do. Let's warm up with a wave. Everybody raise your arms, one after another, all the way around the table. Beautiful wave! Now let me hear your best team chant. Let's go, {team}! Let's go, {team}! That gave me goosebumps! The players are ready, the fans are ready, and this kitchen is definitely ready. Win or lose, we're proud of our team and proud of each other. The game starts in just a few moments. Get comfy, cheer loud, and let's go, {team}!",
  ],
};

/**
 * The scripts are written for the last fifteen minutes. For a show that opens
 * early, "moments away" becomes the real start ("tonight at 9:30"), and what
 * the players are doing now becomes what they'll do later. {when} is
 * startWhen's. test:kiosk-game-hype checks that nothing says "soon" after it.
 */
const EARLY_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/It is game time, and the \{team\} are getting ready to play!/g, "It is game day, and the {team} play later!"],
  [/it is almost time for tip-off!/g, "tip-off is {when}!"],
  [/\b((?:tip-off|kickoff|faceoff|first pitch|game time|the start) is) (?:just )?(?:moments away|almost here|right around the corner|coming up (?:fast|soon))/gi, "$1 {when}"],
  [/The game starts in just a few moments\./g, "The game starts {when}."],
  [/are about to take the field,/g, "take the field later,"],
  [/ (play|take the field|hit the ice) soon,/g, " $1 later,"],
  [/The players are stretching, the sneakers are squeaking, and the ball is ready to bounce\./g, "Later on, the players will stretch, the sneakers will squeak, and the ball will bounce."],
  [/The players are lacing up their cleats and buckling their chin straps right now\./g, "Later on, the players will lace up their cleats and buckle their chin straps."],
  [/The ballpark is buzzing, and so is this kitchen\./g, "The ballpark will be buzzing later, and this kitchen is buzzing already."],
  [/The players are warming up, and so are we\./g, "The players warm up later, and we are warming up now."],
];

/** Days since 1970 by the game's local date: the same game always gets the same script. */
function localDay(at: number): number {
  const start = new Date(at);
  return Math.floor(Date.UTC(start.getFullYear(), start.getMonth(), start.getDate()) / 86_400_000);
}

/** The whole script for this game: picked by its date, the team's short name in, "Skol!" only when the server said so. */
export function hypeScript(game: ChantGame): string {
  const scripts = HYPE_SCRIPTS[game.sport];
  const usual = scripts[((localDay(game.at) % scripts.length) + scripts.length) % scripts.length];
  const script = game.early ? EARLY_WORDS.reduce((text, [now, later]) => text.replace(now, later), usual).replace(/\{when\}/g, startWhen(game)) : usual;
  const skol = game.sport === "football" && game.skol === true ? " Skol!" : "";
  return script.replace(/\{team\}/g, game.teamShort).replace(/\{skol\}/g, skol);
}

// ── The family's starting lineup (AJ, 2026-12-26) ───────────────────────────

/** Kids called by name; a seventh is left out. */
export const LINEUP_KIDS_MAX = 6;
/** What a kid can "play". Our own, and none of the words the wake listener acts on, nor any that sound like them ("sock" for "stop", "foam" for "Homie"). */
export const LINEUP_POSITIONS = [
  "left couch", "right couch", "popcorn patrol", "victory dance", "snack defense", "loudest cheer",
  "high fives", "pillow defense", "blanket fort", "silly dance", "cheer captain", "nacho patrol",
  "dance floor", "air guitar", "lucky hat", "happy dance", "cookie defense", "drum solo",
] as const;
/** How the lineup can begin and end: right at any time of day. */
export const LINEUP_OPENERS = [
  "Welcome to the family pregame show! It's time to meet your starting lineup!",
  "Hello, sports fans! Let's meet the best family in the league!",
  "Make some noise! Here comes your family starting lineup!",
  "The crowd is ready! Let's meet the starters!",
  "Ladies and gentlemen, boys and girls! Please welcome your starting lineup!",
] as const;
export const LINEUP_CLOSERS = [
  "Give them all a great big cheer!",
  "What a team! Let's hear it for them!",
  "High fives all around!",
  "That is one tough family to beat!",
] as const;

export interface HypeFamily { kids: string[]; parents: string[]; /** The family's name (summary.familyName), for networkLine. */ name?: string }

/**
 * How every show begins (AJ, 2026-12-27): the name on the stage's desk, said
 * like any lineup line, moderated. Null without a plain family name, or with
 * one the wake listener might act on.
 */
export function networkLine(name: string | undefined, show: "Sports" | "News" = "Sports"): string | null {
  if (!name || !/^\p{L}[\p{L}'’-]{1,30}$/u.test(name) || /stop|spot|top|drop|shop|stomp|turn|hom/i.test(name)) return null;
  return `Live from the ${name} ${show} Network!`;
}

/** First names only, plain letters, each once ("AJ" and "AJ Pettersen" are one), at most `max`. */
function lineupNames(names: readonly string[], max: number): string[] {
  const out: string[] = [];
  for (const name of names) {
    const first = name.trim().split(/\s+/)[0] ?? "";
    if (!/^\p{L}[\p{L}'’-]{0,23}$/u.test(first)) continue;
    if (!out.some(kept => kept.toLowerCase() === first.toLowerCase())) out.push(first);
  }
  return out.slice(0, max);
}

/** The household's kids and parents from the summary's `kids` and `people` (parents and kids, never pets). */
export function hypeFamily(kids: ReadonlyArray<{ id: string; name: string }> = [], people: ReadonlyArray<{ id: string; name: string }> = [], name?: string | null): HypeFamily {
  const kidIds = new Set(kids.map(kid => kid.id));
  return {
    kids: lineupNames(kids.map(kid => kid.name), LINEUP_KIDS_MAX),
    parents: lineupNames(people.filter(person => !kidIds.has(person.id)).map(person => person.name), 2),
    ...(name?.trim() ? { name: name.trim() } : {}),
  };
}

/** A new order for each call; `random` gives 0 up to 1, like Math.random. */
function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * "At popcorn patrol, Holden! … And your coaches, Emily and AJ!", or "" with
 * no kids. With `random` it's mixed up (AJ, 2026-12-27: "mixed up each
 * time"): who comes first, what each one plays, and the first and last
 * words. Without it, always the same: oldest first.
 */
export function hypeLineup(family: HypeFamily, random?: () => number): string {
  if (family.kids.length === 0) return "";
  const mix = <T,>(items: readonly T[]): readonly T[] => random ? shuffled(items, random) : items;
  const positions = mix(LINEUP_POSITIONS);
  const kids = mix(family.kids.slice(0, LINEUP_KIDS_MAX)).map((name, i) => `At ${positions[i]}, ${name}!`);
  const parents = mix(family.parents);
  const coaches = parents.length === 0 ? [] : [`And your ${parents.length > 1 ? "coaches" : "coach"}, ${parents.join(" and ")}!`];
  return [mix(LINEUP_OPENERS)[0], ...kids, ...coaches, mix(LINEUP_CLOSERS)[0]].join(" ");
}

/**
 * Speeches written for one real game (AJ, 2026-12-26: "more specific to the actual game tonight"),
 * by team and the game's local date; any other game has its usual script. Fixed text, facts checked
 * against that day's previews; public facts only, kind to the other team.
 */
export const GAME_SPEECHES: Readonly<Record<string, string>> = {
  "Vikings:2026-12-26": "Now, football fans, it's Saturday night in Minneapolis, and the whole country is watching! The Washington Commanders are in town to take on your Minnesota Vikings! And this one is big. Win tonight, and the Vikings are in the playoffs! Let me hear you make some noise for that! Our Vikings have ten wins and only four losses. Last week was a tough one. They lost to Detroit by just three points. But great teams get back up, and tonight they get to show it! Here is what to watch. Number one, that Vikings defense! Nobody in the league gives up fewer points, and nobody blitzes more. So when Washington has the ball, get loud! Their quarterback, Jayden Daniels, is quick on his feet, so everybody help chase him down! Number two, our quarterback, Kirk Cousins. He used to play for Washington, and tonight he faces his old team! So let's give him time to throw, and hang on to that football! Are you ready, kitchen? I said, are you ready? Let's go get that playoff ticket! Let's go, Vikings! Now everybody on your feet for the Skol chant. Arms up high, clap with me, and shout it out!",
};

/** The speech written for this very game, or null. */
export function gameSpeech(game: ChantGame): string | null {
  const start = new Date(game.at);
  const two = (n: number) => String(n).padStart(2, "0");
  return GAME_SPEECHES[`${game.teamShort}:${start.getFullYear()}-${two(start.getMonth() + 1)}-${two(start.getDate())}`] ?? null;
}

// ── The sound of it (lib/kioskGameSounds.ts) ────────────────────────────────
//
// Basketball has an arena set, a Vikings football game (summary.game.skol) a
// horn-and-drums set; every other sport keeps the claps. Every length comes
// from the sounds themselves, so a changed cue changes the timing with it.

export type HypeCue = Exclude<GameSoundCue, "crowd-bed">;
/** Talk begins this long before an opener or a sting is quite over, over its tail. */
export const TALK_OVER_MS = 700;
/** Into the drum beat, when the spoken "Skol!" starts: a little early, so its vowel (not its "sk") lands on the clap. */
export const SKOL_SAY_AT_MS = SKOL_CLAP_AT_MS - 230;

/** `crowd`: a quiet crowd under the talk. */
export interface HypeSounds { set: "basketball" | "viking" | "news"; open: HypeCue; sting?: HypeCue; close: HypeCue; crowd?: true }
export function hypeSounds(game: ChantGame): HypeSounds | null {
  // The news: a short, soft jingle at each end, and no crowd.
  if (game.news) return { set: "news", open: "news-open", close: "news-close" };
  if (skolRounds(game) > 0) return { set: "viking", open: "viking-open", sting: "viking-skol-beat", close: "viking-close", crowd: true };
  return game.sport === "basketball" ? { set: "basketball", open: "basketball-open", sting: "basketball-sting", close: "basketball-close", crowd: true } : null;
}

/**
 * One line for speak(): a supplied show's line says whose it is (and is asked
 * for whole); the scripts have no role (Homie's own voice). `cue`: played just
 * before it. `lineup`: part of the family's lineup (everyone on stage jumps).
 */
export interface HypeLine { text: string; role?: ShowRole; cue?: HypeCue; lineup?: true; pauseMs?: number; holdMs?: number }

/**
 * What the button plays, line by line: the lineup, then the show supplied for
 * this game (its host calls the lineup too, so the whole show is the two
 * announcers'), else its speech or script. With a sound set, a sting comes
 * where a show would break: between the lineup and the show, and (basketball)
 * once more past the middle, before the host picks it up again; a script gets
 * one halfway. The lineup and the script are cut into lines apart: the lineup is
 * mixed up on each play, and packed together it would move the script's lines
 * too, so a replay would pay for all of it again instead of the lineup alone.
 */
export function hypeShowLines(game: ChantGame, family: HypeFamily, random?: () => number): HypeLine[] {
  // The news has its own opening and no lineup, stings or shuffling: the same show all day, so a second play is free.
  if (game.news) return game.show ?? [];
  // A line of its own, the same on each play, so only the first one is paid for.
  const network = networkLine(family.name);
  const lineup: HypeLine[] = [...(network ? [network] : []), ...hypeLines(hypeLineup(family, random))].map(text => ({ text, ...(game.show ? { role: "host" as const } : {}), lineup: true as const }));
  const rest: HypeLine[] = game.show ?? hypeLines(gameSpeech(game) ?? hypeScript(game)).map(text => ({ text }));
  const lines = [...lineup, ...rest];
  const sounds = hypeSounds(game);
  if (!sounds) return lines;
  const breaks = new Set<number>();
  if (game.show) {
    if (lineup.length > 0) breaks.add(lineup.length);
    if (sounds.set === "basketball" || lineup.length === 0) {
      const middle = lineup.length + Math.round(rest.length * 0.6);
      // The host's line nearest past the middle, never the last line (it's always said, right before the ending).
      const at = lines.findIndex((line, i) => i >= middle && i > lineup.length + 1 && i < lines.length - 1 && line.role === "host");
      if (at > 0) breaks.add(at);
    }
  } else if (lines.length > 3) breaks.add(Math.ceil(lines.length / 2));
  return lines.map((line, i) => (breaks.has(i) ? { ...line, cue: sounds.sting } : line));
}

/** About how long a line takes to say, a little on the long side, with the breath after it. */
export function hypeLineMs(text: string): number {
  return 700 + text.length * 75;
}
/** The same with the sting or the pause before it, and never less than it's held for. */
export function hypeStepMs(line: HypeLine): number {
  return Math.max(hypeLineMs(line.text), line.holdMs ?? 0) + (line.pauseMs ?? 0) + (line.cue ? GAME_SOUND_MS[line.cue] : 0);
}
/** How much longer the line shown at `shownAt` has to stay up before the next one may take its place (nothing for one never shown). */
export function holdLeftMs(line: HypeLine | undefined, shownAt: number | null, now: number): number {
  return shownAt === null ? 0 : Math.max(0, shownAt + (line?.holdMs ?? 0) - now);
}
/** The claps before the first line. */
export const CLAPS_MS = 2_000;
/** The two rounds of claps that end a show without a sound set. */
export const CLOSING_CLAPS_MS = 3_500;

/** What plays before the first line. */
export function openingMs(game: ChantGame): number {
  const sounds = hypeSounds(game);
  return sounds ? GAME_SOUND_MS[sounds.open] : CLAPS_MS;
}
/** What plays after the last line: the Vikings' drum rounds, then the big close. */
export function closingMs(game: ChantGame): number {
  const sounds = hypeSounds(game);
  return sounds ? skolRounds(game) * GAME_SOUND_MS["viking-skol-beat"] + GAME_SOUND_MS[sounds.close] : CLOSING_CLAPS_MS;
}

/**
 * Which line to queue at `index`, with `msLeft` until the show's time is over (showEnd: the start, or sooner) and
 * `ahead` until everything already queued is over: that one while it, the
 * last line and the closing (`closing`) still fit; else straight to the last
 * line, so a show started late still ends properly; null when even that
 * doesn't fit.
 */
export function nextShowLine(lines: readonly HypeLine[], index: number, msLeft: number, closing: number, ahead: number): number | null {
  if (index >= lines.length) return null;
  const last = lines.length - 1;
  const left = msLeft - ahead;
  const ending = hypeStepMs(lines[last]);
  if (index < last && hypeStepMs(lines[index]) + ending + closing <= left) return index;
  return ending <= left ? last : null;
}

/** How many times the show's closing chant goes (drums, clap, "Skol!"): only where the server allows "Skol!". */
export const SKOL_ROUNDS = 4;
export function skolRounds(game: ChantGame): number {
  return game.sport === "football" && game.skol === true ? SKOL_ROUNDS : 0;
}

/** Words, as a person counts them ("tip-off" is one). */
export function hypeWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/** The sentences, each with its end mark. */
export function hypeSentences(script: string): string[] {
  return script.match(/[^.!?]+[.!?]+/g)?.map(sentence => sentence.trim()).filter(Boolean) ?? [];
}

/** The script in lines of whole sentences, each at most HYPE_LINE_MAX characters (a longer sentence alone). */
export function hypeLines(script: string): string[] {
  const lines: string[] = [];
  let line = "";
  for (const sentence of hypeSentences(script)) {
    if (line && line.length + 1 + sentence.length > HYPE_LINE_MAX) {
      lines.push(line);
      line = sentence;
    } else {
      line = line ? `${line} ${sentence}` : sentence;
    }
  }
  if (line) lines.push(line);
  return lines;
}

// ── The pop-up and the pill ─────────────────────────────────────────────────

/** The game pop-up, up from its arrival until its time is over (unless closed): silent, like the chant's. */
export function hypePopup(game: ChantGame): PopupItem {
  return { ...gamePopup(game), showMs: HYPE_POPUP_SHOW_MS - HYPE_LEAD_MS + showEnd(game) - hypeOpens(game) };
}

/** Home's pill once the pop-up was closed: "Wolves 7:00"; a tap brings the pop-up back. */
export function gamePill(game: ChantGame): HomePill {
  if (game.sample) return samplePill(chantKey(game));
  if (game.news) return newsPill(game.news);
  const clock = startClock(game);
  return {
    key: "game",
    kind: "game",
    tone: "primary",
    text: `${game.teamShort} ${clock}`,
    label: `${game.teamShort}, ${START_WORD[game.sport]} ${game.early ? startWhen(game) : `at ${clock}`}. Open the Hype us up button.`,
    popupKey: chantKey(game),
  };
}

// ── What the screen remembers ───────────────────────────────────────────────

export interface HypeMemory {
  /** Games whose pop-up arrived, and when. */
  arrived: Record<string, number>;
  /** Each game's hype plays on this screen (start times). */
  plays: Record<string, number[]>;
}

export function readHypeMemory(raw: string | null | undefined): HypeMemory {
  const memory: HypeMemory = { arrived: {}, plays: {} };
  try {
    const value = JSON.parse(raw ?? "null") as { arrived?: unknown; plays?: unknown } | null;
    if (!value || typeof value !== "object") return memory;
    if (value.arrived && typeof value.arrived === "object" && !Array.isArray(value.arrived)) {
      for (const [key, at] of Object.entries(value.arrived as Record<string, unknown>)) {
        if (key.startsWith("game:") && typeof at === "number" && Number.isFinite(at) && at > 0) memory.arrived[key] = at;
      }
    }
    if (value.plays && typeof value.plays === "object" && !Array.isArray(value.plays)) {
      for (const [key, list] of Object.entries(value.plays as Record<string, unknown>)) {
        if (!key.startsWith("game:") || !Array.isArray(list)) continue;
        const times = list.filter((at): at is number => typeof at === "number" && Number.isFinite(at) && at > 0);
        if (times.length) memory.plays[key] = times.slice(-HYPE_PLAYS_PER_GAME);
      }
    }
  } catch {
    // Anything odd is no memory.
  }
  return memory;
}

/** Whether this game's pop-up already arrived (so a reload shows it again rather than counting it anew). */
export function hypeArrived(memory: HypeMemory, game: ChantGame): boolean {
  return chantKey(game) in memory.arrived;
}

/**
 * The chant's guard, for the pop-up's arrival: none within two hours of the
 * same team's last one, at most three in any 24 hours (a copy of a game at
 * another time, or anyone's run of game-shaped invitations, is otherwise a
 * new game each time). The guarded game gets no pop-up, button, pill or chant.
 */
export function arrivedLately(memory: HypeMemory, game: ChantGame, now: number): boolean {
  return chantedLately({ said: memory.arrived, turn: 0 }, game, now);
}

function kept<T>(entries: Record<string, T>, newest: (value: T) => number, now: number): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [key, value] of Object.entries(entries)) if (now - newest(value) < CHANT_KEEP_MS) out[key] = value;
  return out;
}

/** The memory once this game's pop-up arrives (old games dropped). */
export function hypeMemoryAfterArrival(memory: HypeMemory, game: ChantGame, now: number): HypeMemory {
  const arrived = kept(memory.arrived, at => at, now);
  arrived[chantKey(game)] = now;
  return { arrived, plays: kept(memory.plays, times => Math.max(...times), now) };
}

/** Plays left for this game on this screen. */
export function hypePlaysLeft(memory: HypeMemory, game: ChantGame): number {
  return Math.max(0, HYPE_PLAYS_PER_GAME - (memory.plays[chantKey(game)]?.length ?? 0));
}

/** The memory once a play starts (counted at the start, so a reload or a stop mid-play still counts it). */
export function hypeMemoryAfterPlay(memory: HypeMemory, game: ChantGame, now: number): HypeMemory {
  const plays = kept(memory.plays, times => Math.max(...times), now);
  plays[chantKey(game)] = [...(plays[chantKey(game)] ?? []), now].slice(-HYPE_PLAYS_PER_GAME);
  return { arrived: kept(memory.arrived, at => at, now), plays };
}

/** A hype (any game's) started in the last ten minutes. */
export function hypedLately(memory: HypeMemory, now: number): boolean {
  return Object.values(memory.plays).some(times => times.some(at => now - at >= 0 && now - at < HYPE_QUIETS_CHANT_MS));
}

/** This game was hyped on this screen. */
export function hypedThisGame(memory: HypeMemory, game: ChantGame): boolean {
  return (memory.plays[chantKey(game)]?.length ?? 0) > 0;
}

/**
 * The five-minute chant gives way to the hype: none for a game that was
 * hyped (its hype comes in the ten minutes before the chant's window, or
 * during it), nor while any hype played in the last ten minutes.
 */
export function hypeQuietsChant(memory: HypeMemory, game: ChantGame, now: number): boolean {
  return hypedThisGame(memory, game) || hypedLately(memory, now);
}

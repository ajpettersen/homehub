import type { ShowRole } from "./kioskGameChant.ts";

// ── The family news's own phrases (lib/kioskNewsShow.ts picks and fills them) ──
//
// The owner, 2026-12-29: "don't reuse the same lines from recent days." Each
// list is walked by the date, one entry a day, so how long it is decides how
// soon a line can come back: one heard every day needs 14 entries or more, one
// heard every other day (who opens takes turns) 7. Adding a line is always
// fine; test/kiosk-news-fresh.test.mjs fails if a list gets too short.
//
// The tone (the owner, 2026-12-31: "a little more mature or sophisticated to
// keep the boys attention"): a real sports desk with a dry sense of humor, for
// a ten-year-old who'd notice being talked down to. Penny is the sharp anchor,
// Walt the deadpan old pro, Bo the rookie who is sure of himself and wrong. No
// baby talk: no toasters with feelings, crayons, tummies or wiggling.
//
// `{gaps}` are filled with checked facts. No line says "stop", "top", "spot",
// "drop", "shop", "turn" or "home" (the wake listener hears the room), uses a
// real broadcaster's catchphrase, or says anything that might not be true.
// Lines about days off are in kioskNewsDaysOff.ts, the silly bits in
// kioskNewsBits.ts.

/** Big Walt's hello, when Penny opens (every other day). */
export const HELLOS: readonly string[] = [
  "And I'm Big Walt. I've read the whole rundown, and I have opinions.",
  "Big Walt here. Coffee's black, notes are short. Let's get to work.",
  "I'm Big Walt. Fifteen seasons, two bad knees, and one good chair.",
  "Big Walt here. They told me to keep it brief, so this is me being brief.",
  "I'm Big Walt. I watched the film on today, and I like our chances.",
  "Big Walt here, ready to break it all down.",
  "I'm Big Walt. I came prepared, Penny. Don't look so surprised.",
  "Big Walt here. Big slate today, so let's not waste the clock.",
];
/** …and his on weekends and days off: no hurry. */
export const SLOW_HELLOS: readonly string[] = [
  "Big Walt here. No tie today. It's in my contract.",
  "I'm Big Walt. Rest days win championships, folks. Write that down.",
  "Big Walt here, taking it at half speed and proud of it.",
  "I'm Big Walt. No alarm this morning. That's what I call a win.",
  "Big Walt here. Light practice today, but we still watch the film.",
  "I'm Big Walt. Second cup of coffee, zero plans.",
  "Big Walt here. Load management isn't just for the pros.",
  "I'm Big Walt, and this is my bye week voice.",
];
/** Penny's, on the days Big Walt opens. */
export const PENNY_HELLOS: readonly string[] = [
  "And I'm Penny Playbook. I have the facts. Walt has the stories. Let's go.",
  "Penny Playbook here. Every story's been checked twice, including Walt's.",
  "I'm Penny Playbook. We have a full rundown, so buckle up.",
  "Penny Playbook here, with everything you need before you walk out that door.",
  "And I'm Penny Playbook. If it matters today, it's in this stack.",
  "Penny Playbook here. I've cut this show down to only the good parts.",
  "I'm Penny Playbook. Three minutes, no filler. Time me.",
  "And I'm Penny Playbook, asking the tough questions before breakfast.",
];

/** Penny's tagline, every morning (the owner, 2026-12-31): in her goodbye, or on its own just before Big Walt's. */
export const TAGLINE = "Work hard, make someone smile.";
/** Penny's goodbye, when she opened, and Big Walt's. */
export const GOODBYES: readonly string[] = [
  `That's the news. I'm Penny Playbook. ${TAGLINE} Bo, close it out.`,
  `And that's your family news. ${TAGLINE} Bo, last word.`,
  `That's everything on my rundown. ${TAGLINE} Bo?`,
  `That's our show. You're officially better informed than most grown-ups. ${TAGLINE} Bo, take it.`,
  `And that's the full report. ${TAGLINE} Bo, wrap it up.`,
  `We're out of time and out of excuses. ${TAGLINE} Over to you, Bo.`,
  `That's the last page. I'm Penny Playbook. ${TAGLINE} Bo, finish it.`,
  `The desk is clear. ${TAGLINE} Bo, any final thoughts?`,
];
export const WALT_GOODBYES: readonly string[] = [
  "That's the news, folks. I'm Big Walt. Play smart out there. Bo, bring it in.",
  "And that's the film session. Now go execute. Bo, the floor is yours.",
  "That's our show. Effort's free, so bring plenty. Bo, close us out.",
  "That's all I've got, and I had a lot. Bo, say something memorable.",
  "There's your game plan. I'm Big Walt. Bo, keep it under ten seconds.",
  "I'm Big Walt. Look after your teammates today. Bo, you're on.",
  "That's the final whistle from this desk. Bo, send them off.",
  "Well, that's the morning's news, and I was right about most of it. Bo?",
];
/** Bo's silly sign-off: always the last line, whatever else didn't fit. */
export const SIGN_OFFS: readonly string[] = [
  "This is Bo Biscuit. I have no further questions, mostly because I wasn't listening.",
  "Bo Biscuit, signing off. My agent says I should end on a pause.",
  "I'm Bo Biscuit. Remember, you miss every nap you don't take.",
  "This is Bo Biscuit, undefeated in games nobody else knew we were playing.",
  "I'm Bo Biscuit. If anybody asks, I was here on time.",
  "Bo Biscuit, reporting live from a chair I'm not allowed to spin in.",
  "That's a wrap. I'm Bo Biscuit, and I've learned very little.",
  "I'm Bo Biscuit. I had a great line for this, and it's gone.",
  "This is Bo Biscuit. Please rate my performance five stars. Penny gave me two.",
  "Bo Biscuit, out. I'd throw the microphone, but I had to pay for the last one.",
  "I'm Bo Biscuit. My lawyer has asked me to say the forecast was a guess.",
  "This is Bo Biscuit, rookie of the year, according to a trophy I bought.",
  "I'm Bo Biscuit. Stay humble, unless you're winning by a lot.",
  "Bo Biscuit here. I peaked during warmups, and I'm at peace with it.",
  "That's it from me. I'm Bo Biscuit, and I'm available for birthday parties.",
  "I'm Bo Biscuit. Go be great today. I'll be reviewing the snack table.",
  "This is Bo Biscuit. History will prove me right. Probably not this week.",
  "See you next time. I'm Bo Biscuit, still waiting on my own bobblehead.",
];

/** The sky on a day without school hours, before ", with a high of…". */
export const SKY: Readonly<Record<"sun" | "partly" | "cloud" | "fog" | "rain" | "snow" | "storm", readonly string[]>> = {
  sun: [
    "Clear skies and full sun today",
    "It's a sunny one today",
    "Sunshine from start to finish today",
    "Blue skies are in the lineup today",
    "The sun gets the start today",
    "Not much for the clouds to do today, it's sunny",
    "Sunglasses are a smart play today, with sun all day",
    "Bright and clear today",
    "The radar is clean today, just sun",
    "Expect plenty of sunshine today",
    "The sun is undefeated today",
    "A sunny day, and no notes from me",
    "High visibility and full sun today",
    "The clouds were scratched from today's lineup, so it's sunny",
    "Straightforward forecast today, sun and more sun",
  ],
  partly: [
    "Sun and clouds are splitting time today",
    "A mix of sun and clouds today",
    "Some sun, some clouds today",
    "Call it a tie between sun and clouds today",
    "The clouds move through today, with sun in between",
    "Sun and clouds trade the lead all day today",
    "Partly cloudy today, or partly sunny if you're an optimist",
    "Look for breaks of sun between the clouds today",
    "It's an even matchup up there today, sun and clouds",
    "A few clouds and a fair amount of sun today",
    "The sky keeps its options open today, sun and clouds",
    "Sun when the clouds allow it today",
    "The clouds get some minutes today, and so does the sun",
    "Changing skies today, sun one minute and clouds the next",
  ],
  cloud: [
    "Cloudy skies today",
    "It's a cloudy one today",
    "The clouds have the ball today",
    "Gray and cloudy today",
    "Clouds from one end of the field to the other today",
    "Solid cloud cover today",
    "The sun is on the bench today, so it's cloudy",
    "Expect clouds today",
    "The clouds are playing tight defense on the sun today",
    "Overcast today, clouds all the way across",
    "Plenty of clouds on the map today",
    "The clouds aren't going anywhere today",
    "Not much sun getting through the clouds today",
    "The forecast is a one-word story today, clouds",
  ],
  fog: ["It's a foggy one today", "Look for fog today", "The clouds came down for a visit, so it's foggy today", "There's fog in the forecast today", "A foggy, mysterious day today", "Fog is on the weather map today", "The world is a little blurry today, thanks to fog"],
  rain: [
    "Rain is on the way today",
    "Expect rain today",
    "There's rain in the forecast today",
    "The radar shows rain today",
    "Plan on rain today",
    "Rain makes the starting lineup today",
    "It's a rain jacket kind of day, because there's rain coming",
    "The rain has our number today",
    "Rain is moving in today",
    "Wet field conditions today, with rain",
    "If this were baseball we'd have a rain delay today",
    "The forecast is calling for rain today",
    "Rain is the lead weather story today",
    "Carry an umbrella today, there's rain in the area",
  ],
  snow: [
    "Snow is on the way today",
    "Expect snow today",
    "There's snow in the forecast today",
    "The radar shows snow today",
    "Plan on snow today",
    "Snow is the lead weather story today",
    "The plows are warming up, because there's snow today",
    "Minnesota or not, it's still snow today",
    "Snow is moving in today",
    "Winter is running up the score today, with more snow",
    "Fresh snow is expected today",
    "The forecast is calling for snow today",
    "Shovels are on standby, there's snow today",
    "Snow gets the start today",
  ],
  storm: ["Look for thunderstorms today", "Thunderstorms are in the forecast today", "The sky may get noisy today, with thunderstorms", "Thunderstorms are on the weather map today", "Plan on thunderstorms today", "It's an inside-games kind of forecast, with thunderstorms", "Rumble, rumble, there are thunderstorms in today's forecast"],
};
/** Not likely, but possible: "rain", "snow" or "a thunderstorm". */
export const MAYBE: readonly string[] = [
  "There's a small chance of {what} today",
  "A slight chance of {what} today",
  "Low odds, but {what} is possible today",
  "The models disagree, but there's an outside chance of {what} today",
  "I wouldn't bet on it, but {what} is possible today",
  "Call it a long shot, a small chance of {what} today",
  "Keep an eye on the sky for {what} today",
  "There's an underdog in the forecast, a small chance of {what} today",
  "It's no lock, but there's a chance of {what} today",
  "It could miss us, but there's a chance of {what} today",
  "Not likely, but {what} is on the table today",
  "Just a small chance of {what} in today's forecast",
  "The numbers say probably not, but maybe {what} today",
  "There's a sliver of a chance of {what} today",
];
/** School days: 8 AM to 3 PM. {range} "18 to 27 degrees", {wet} "" or ", with snow in the forecast from 11 AM". */
export const SCHOOL_HOURS: readonly string[] = [
  "During school hours: {range}{wet}.",
  "While you're in class: {range}{wet}.",
  "First bell to last bell: {range}{wet}.",
  "Your school day weather: {range}{wet}.",
  "Here's the forecast that affects recess: {range}{wet}.",
  "For the school day, expect {range}{wet}.",
  "Conditions during school: {range}{wet}.",
  "From homeroom to dismissal: {range}{wet}.",
  "The school day by the numbers: {range}{wet}.",
  "Between the first bell and dismissal: {range}{wet}.",
  "The scouting report on school weather: {range}{wet}.",
  "Playing conditions during school: {range}{wet}.",
  "The school hours forecast is in: {range}{wet}.",
  "Until school lets out: {range}{wet}.",
  "Here's what's outside the classroom: {range}{wet}.",
];
/** What to put on: {gear} is "hats and mittens", "boots", "a raincoat"… */
export const GEAR: readonly string[] = [
  "Today's equipment list: {gear}.",
  "Gear up accordingly: {gear}.",
  "You'll want {gear}. Trust me.",
  "The uniform today: {gear}.",
  "Don't leave the locker room without {gear}.",
  "Smart players wear {gear} today.",
  "Required equipment: {gear}.",
  "My advice is {gear}. Free of charge.",
  "Pack for the conditions: {gear}.",
  "Nobody ever regretted {gear}.",
  "Looking tough is overrated. Wear {gear}.",
  "The pros would bring {gear}.",
  "Check your gear before you go: {gear}.",
  "Preparation beats luck. That means {gear}.",
  "Suit up: {gear}.",
];
/** 85 and up. */
export const HOT: readonly string[] = [
  "Hydrate early and hydrate often.",
  "Fill the water bottle before you need it.",
  "Shade is a strategy today. Use it.",
  "Water breaks aren't optional today.",
  "Pace yourself out there. It's a long game in this heat.",
  "If you're thirsty, you're already behind. Drink up.",
  "Sunscreen first. Nobody looks tough with a sunburn.",
  "Take breaks. Even the pros come off the field.",
  "Cold water, light colors, common sense.",
  "Play early or play late, but watch the middle of the day.",
  "Heat like this wins if you ignore it. Drink your water.",
  "Two water bottles beats one today.",
  "Find some shade between shifts.",
  "This is ice-in-everything weather.",
  "Respect the heat, folks. Even I sat down.",
];

/** An ordinary school day; " It's Day 3." may follow. */
export const SCHOOL_ON: readonly string[] = [
  "School is in session today.",
  "It's a school day, so let's get organized.",
  "School is on today. No surprises on that front.",
  "Today is a school day. Bring your best stuff.",
  "It's a school day. Folder, check. Backpack, check.",
  "Class is in session today.",
  "School is on the schedule today, right on time.",
  "Confirmed by multiple sources: it's a school day.",
  "It's a school day. Ask one good question today.",
  "School is open, and the first bell waits for nobody.",
  "It's a school day. Show up ready.",
  "Game plan for today starts with school.",
  "School's on today. Learn something you can use against Walt in trivia.",
  "It's a school day, and attendance counts.",
  "We checked for a loophole, but it's a school day.",
];
export const BUS: readonly string[] = [
  "Departure time: {name}, at {time}.",
  "Mark the clock: {name}, at {time}.",
  "Don't cut it close. {name}, at {time}.",
  "Now boarding soon: {name}, at {time}.",
  "This one doesn't go to overtime. {name}, at {time}.",
  "Hard deadline this morning: {name}, at {time}.",
  "Shoes, bag, coat, out. {name}, at {time}.",
  "Early is on time. {name}, at {time}.",
  "Wheels up: {name}, at {time}.",
  "Here's the number that matters: {name}, at {time}.",
  "The clock is running. {name}, at {time}.",
  "Transportation report: {name}, at {time}.",
  "No timeouts left. {name}, at {time}.",
  "Set your watch: {name}, at {time}.",
  "Be the one who's ready first. {name}, at {time}.",
];
/** Before the first thing on the family calendar; only then, once a show. */
export const CALENDAR_LEADS: readonly string[] = [
  "Here's how the day lines up.",
  "On to today's schedule.",
  "Let's go to the family calendar.",
  "Now, the lead story: your day.",
  "Here's what's on the board today.",
  "Today's matchups, straight from the calendar.",
  "Time to walk through the schedule.",
  "Here's the game plan.",
  "The calendar desk has filed its report.",
  "Now to the story we know best. Yours.",
  "Let's see who's got what today.",
  "Here's today's lineup.",
  "From the family desk, today's agenda.",
  "Coming to you straight off the calendar.",
  "Pay attention, because there will be a quiz. Here's the schedule.",
  "Now for the coverage you can't get anywhere else.",
];
/** A kid's own game, around its line. */
export const GAME_DAY: readonly string[] = [
  "Game day. {line} Leave it all out there.",
  "Here's the one we've been waiting for. {line}",
  "{line} We'll be watching.",
  "{line} Play hard, play smart.",
  "The matchup of the day. {line}",
  "{line} Sleep was the warmup. Now it's real.",
  "Circle this one. {line}",
  "{line} Big games are supposed to be fun.",
  "Prime time. {line}",
  "{line} Be the best teammate out there.",
  "All eyes on this one. {line}",
  "{line} Win the next play, then the one after that.",
  "Bring your A game. {line}",
  "{line} Hustle doesn't take talent.",
  "Lace them up. {line}",
];
/** Some are said and some aren't: never which, or how many. */
export const MORE: readonly string[] = [
  "The Calendar page has the full list.",
  "For the rest of today's plans, check the Calendar page.",
  "There's more on the Calendar page.",
  "The Calendar page has the rest.",
  "See the Calendar page for full coverage.",
  "That's not the whole slate. The Calendar page has it.",
  "More details on the Calendar page.",
  "The complete schedule is on the Calendar page.",
  "We couldn't fit it all. Try the Calendar page.",
  "Continued on the Calendar page.",
  "Find the full schedule on the Calendar page.",
  "The Calendar page has what we didn't get to.",
  "There's a longer version on the Calendar page.",
  "For the extended cut, see the Calendar page.",
];

/** A kid's reminder; the next one is just "{who}: {title}." */
export const REMINDERS: readonly string[] = [
  "Don't forget, {who}: {title}.",
  "Note for {who}: {title}.",
  "Reminder for {who}: {title}.",
  "{who}, this one's on you: {title}.",
  "On the checklist for {who}: {title}.",
  "Heads up, {who}: {title}.",
  "Message for {who}: {title}.",
  "Assignment for {who}: {title}.",
  "One thing before you go, {who}: {title}.",
  "Nobody's going to remind you twice, {who}: {title}.",
  "Action item for {who}: {title}.",
  "From the equipment manager to {who}: {title}.",
  "Before the opening whistle, {who}: {title}.",
  "Consider yourself notified, {who}: {title}.",
  "Future you says thanks, {who}: {title}.",
];
export const DINNER: readonly string[] = [
  "Tonight's dinner: {meal}. I've cleared my schedule.",
  "I have an inside source on dinner. It's {meal}.",
  "Dinner report: {meal}. I give the matchup to me.",
  "Breaking food news. Tonight it's {meal}.",
  "Dinner is {meal}, and yes, I'll be taking questions.",
  "On the menu tonight: {meal}. I've been training for this.",
  "The dinner pick is in. It's {meal}.",
  "Dinner tonight is {meal}. I'd like to be traded to this family.",
  "Scouting report on dinner: {meal}. Strong finish expected.",
  "Dinner is {meal}. My prediction is seconds.",
  "I called my shot on dinner, and it's {meal}.",
  "Tonight, {meal}. Defend your plate.",
  "Dinner update: {meal}. Sources close to the stove confirm it.",
  "It's {meal} for dinner. I'm told I'm not invited, and I'm coming anyway.",
  "For dinner, {meal}. That's a first-round pick.",
];
export const BREAKFAST: readonly string[] = [
  "Breakfast is {meal}. Good call by the coaching staff.",
  "On the breakfast menu: {meal}. Eat like it's game day.",
  "Breakfast this morning: {meal}. I respect it.",
  "The breakfast pick is {meal}. No complaints from this desk.",
  "Breakfast report: {meal}. I got here early for this.",
  "This morning it's {meal}. Championship breakfast.",
  "Leading off this morning: {meal} for breakfast.",
  "Breakfast is {meal}. I'd review that play again.",
  "It's {meal} for breakfast. My first good news of the day.",
  "Confirmed for breakfast: {meal}.",
  "Pregame meal: {meal}. That's breakfast.",
  "You can't win the day on an empty tank. Breakfast is {meal}.",
  "The breakfast desk, which is me, reports {meal}.",
  "Breakfast is {meal}, and I'm calling dibs.",
];
export const COUNTDOWN: readonly string[] = [
  "Countdown clock: {name}, {days} to go.",
  "Still on the board: {name}, {days} to go.",
  "The big countdown, {name}: {days} to go.",
  "{name} is getting closer: {days} to go.",
  "We're tracking {name}: {days} to go.",
  "Update on the countdown, {name}: {days} to go.",
  "I did the math twice. {name}: {days} to go.",
  "The wait for {name} continues, with {days} to go.",
  "From the long-range desk: {name}, {days} to go.",
  "Patience, folks. {name}: {days} to go.",
  "The clock keeps running on {name}: {days} to go.",
  "On the horizon, {name}: {days} to go.",
  "Not that anybody's counting. {name}: {days} to go.",
  "Closing in on {name}: {days} to go.",
];
/** The household's team plays today. */
export const GAME: readonly string[] = [
  "To the sports desk: the {team} play {when}.",
  "The {team} play {when}. I've got thoughts, and I'll share them during the game.",
  "On the schedule, the {team} play {when}.",
  "The {team} play {when}. Watch the matchups away from the ball.",
  "Game alert: the {team} play {when}.",
  "The {team} play {when}. The first few minutes will tell you a lot.",
  "Fans, take note. The {team} play {when}.",
  "The {team} play {when}. I'm nervous, and I don't even have to play.",
  "Clear the couch. The {team} play {when}.",
  "The {team} play {when}. Defense travels, folks.",
  "I've already watched the film. The {team} play {when}.",
  "The {team} play {when}. Make your predictions now, not after.",
  "Pick your seat. The {team} play {when}.",
  "The {team} play {when}. Somebody keep Bo away from the remote.",
  "Here's the one to watch: the {team} play {when}.",
];
export const HEADLINE: readonly string[] = ["From the ESPN sports wire: {headline}.", "And from the ESPN sports page: {headline}."];

/** Kids' own results, sent in by a parent or the assistant. */
export const RESULT_LEADS: readonly string[] = [
  "Now to the highlights, featuring {kid}.",
  "Leading off in sports: {kid}.",
  "Roll the tape. This one's about {kid}.",
  "Results are in, and we've got news on {kid}.",
  "Let's go to the scoreboard, with {kid}.",
  "From our local sports desk, a report on {kid}.",
  "The highlight package today belongs to {kid}.",
  "Front page of the sports section: {kid}.",
  "We've been holding this story all morning. It's about {kid}.",
  "Here's the coverage the big networks missed: {kid}.",
  "Postgame report, starring {kid}.",
  "Quiet on the set. We've got news about {kid}.",
  "Exclusive to this network, a story about {kid}.",
  "Now, the highlight reel, with {kid}.",
];
/** One cheer after the last result: a loss is never called one, and it gets the kindest line. */
export const RESULT_CHEERS: Readonly<Record<"win" | "loss" | "tie" | "none", readonly string[]>> = {
  win: [
    "Big win, {kid}. The whole newsroom was on its feet.",
    "{kid}, that's how you close out a game.",
    "I watched the replay in my head three times. Well done, {kid}.",
    "{kid}, I'm going to need an autograph before the price goes up.",
    "Statement win, {kid}. Consider the statement heard.",
    "Great win, {kid}. I'd like to be on your side next time.",
    "{kid}, that one goes in the scrapbook. I started a scrapbook.",
    "Winners do the boring stuff well. Nice work, {kid}.",
    "I told everybody I taught {kid} that. I did not.",
    "Put it in ink. A great win for {kid}.",
    "{kid}, act like you've been there before. Then celebrate anyway.",
    "That was fun to watch, {kid}. Enjoy it, you earned it.",
    "{kid} delivered. That's the whole report.",
    "Congratulations, {kid}. The rest of the league has been notified.",
  ],
  loss: [
    "{kid}, you competed the whole way, and we're proud of you.",
    "Heads up, {kid}. Every star you've ever heard of has lost games like that one.",
    "{kid}, you never quit out there. That's the part I'm proud of.",
    "{kid}, you gave it everything. We're proud to cover your games.",
    "The score is one number, {kid}. How you played is why we're proud.",
    "I'm proud of you, {kid}. Tough games are where players get better.",
    "{kid}, being a good teammate on a hard day is star stuff.",
    "Great effort, {kid}. We're proud to be your fans, win or lose.",
    "{kid}, I'd pick you first, every time. You're a star at this desk.",
    "You kept battling, {kid}. We noticed, and we're proud.",
    "{kid}, that took heart. I'm proud to know you.",
    "Tough ones make strong players, {kid}. You're still our star.",
    "{kid}, nobody in this newsroom is prouder than I am right now.",
    "We were with you the whole way, {kid}, and we still are. So proud.",
  ],
  tie: [
    "What a battle. Great work, {kid}.",
    "Nobody could beat {kid} that day. I'm counting it.",
    "A tie means nobody blinked. Great game, {kid}.",
    "Dead even. Great work, {kid}.",
    "All square after all that. Great game, {kid}.",
    "That close, for that long. Great work, {kid}.",
    "Great game, {kid}. My nerves have filed a complaint.",
  ],
  none: [
    "Great work, {kid}. This desk is a fan.",
    "Well done, {kid}. That took real work.",
    "That's impressive, {kid}. I don't say that about many people besides me.",
    "Great work, {kid}. I'd have told everybody, and now I have.",
    "Nice job, {kid}. That one's going on the newsroom wall.",
    "Strong performance, {kid}. The judges agree, and I'm the judges.",
    "{kid}, that's news worth waking up for.",
    "Great effort, {kid}. The newsroom is proud of you.",
    "Good story, great work. That's {kid} for you.",
    "I read that one twice. Great work, {kid}.",
    "Great work, {kid}. Practice shows.",
    "Bravo, {kid}. I learned that word from Walt.",
    "Respect, {kid}. Great work.",
    "Somebody get {kid} a contract extension. Great work.",
  ],
};

/** The day's one shoutout: whose it is, then one true thing (or a line from WARM). */
export const SHOUT_OPENS: readonly string[] = [
  "Today's shoutout goes to {kid}.",
  "Time for the shoutout. This one's for {kid}.",
  "Our player of the day shoutout: {kid}.",
  "The shoutout of the day belongs to {kid}.",
  "Eyes up, {kid}. This is your shoutout.",
  "Shoutout on the board today: {kid}.",
  "Big shoutout to {kid}.",
  "The votes are counted, and the shoutout goes to {kid}.",
  "A well-earned shoutout for {kid}.",
  "Shoutout alert, and it's {kid}.",
  "Put {kid} on the big screen. It's shoutout time.",
  "I get to do the shoutout today. It's {kid}.",
  "Wall of fame shoutout: {kid}.",
  "One name on the shoutout card today: {kid}.",
  "From this desk to {kid}, a shoutout.",
];
/** Claims nothing, so it's right for anyone. */
export const WARM: readonly string[] = [
  "We're glad you're on this team.",
  "You've always got a seat at this desk.",
  "You make the people around you better.",
  "We'd put you in the starting lineup any day.",
  "You're one of our favorite people, on or off the record.",
  "No statistics needed. We're just fans.",
  "This place wouldn't be the same without you.",
  "We're lucky to have you in the audience.",
  "There's only one of you, and that's a good stat.",
  "You bring something nobody else does.",
  "Keep being exactly who you are.",
  "We'd put you on the front page any day.",
  "We believe in you, and we're rarely wrong.",
  "You matter to this team more than you know.",
  "There's a chair here with your name on it.",
];
/** On the kids' day together, after the opening with everyone's names. */
export const TEAM_SHOUTS: readonly string[] = [
  "That's a strong roster, folks.",
  "Best lineup in the league, and we've checked.",
  "You're better together, and that's coming from an old teammate.",
  "We couldn't pick one, so we didn't.",
  "Great teams look out for each other. Keep doing that.",
  "I'd take this crew over anybody.",
  "Championship chemistry, right there in that kitchen.",
];

/** Bonus chores, every third morning. */
export const CHORE_LEADS: readonly string[] = [
  "Free agent chores.",
  "Now, the bonus chore report.",
  "Saving up for something?",
  "From the overtime desk.",
  "Easy points on the board.",
  "Looking to pad your stats?",
  "Open tryouts, no experience needed.",
  "Opportunity knocks.",
];
export const JOKE_LEADS: readonly string[] = [
  "Joke of the day. Bo, make it quick.",
  "It's time for the joke of the day. Lower your expectations.",
  "Bo has the joke of the day. I want it on record that I objected.",
  "And now, our most serious segment: the joke of the day.",
  "Bo has been rehearsing this in the hallway. Joke of the day.",
  "Here's the joke of the day. Groaning is permitted.",
  "The joke of the day was reviewed by the league and somehow approved. Bo?",
  "All right, Bo, you've been patient. Joke of the day.",
  "Joke of the day. No refunds.",
  "Our lawyers looked at it and just shook their heads. Joke of the day.",
  "Somebody hold my coffee. It's the joke of the day.",
  "I can see Bo smiling, which is never good. Joke of the day.",
  "Contractually, we have to let Bo do this. Joke of the day.",
  "Joke of the day. Bo, stick the landing this time.",
  "I've read it, and I'm sorry in advance. Joke of the day.",
];
/** Before a second one, every other day off. */
export const MORE_JOKES: readonly string[] = [
  "I've got another one, and you can't cut my mic.",
  "Bonus joke. Nobody asked, and I heard them loud and clear.",
  "One more. This one's my closer.",
  "Hold on, I saved the good one.",
  "We're going to overtime. One more.",
  "Encore. The crowd in my head demanded it.",
  "Quick, before Penny finds the switch.",
  "I'm two for two after this one.",
];
export const TRIVIA_LEADS: readonly string[] = [
  "Trivia time.",
  "Here's today's trivia question. No phones.",
  "Let's see who's awake. Trivia.",
  "This one stumps plenty of grown-ups.",
  "Trivia question, for bragging rights.",
  "Lock in your answer before anybody else talks.",
  "Today's trivia question. Wrong answers will be remembered.",
  "Pop quiz.",
  "I'll give you a tough one today.",
  "Trivia, for all the marbles.",
  "Here's one worth knowing.",
  "First correct answer gets to be smug until lunch.",
  "Question of the day.",
  "Bo missed this one in rehearsal.",
  "Trivia. Show your work.",
];
export const MORE_TRIVIA: readonly string[] = [
  "Second question. The stakes are higher now.",
  "One more, and it's a harder one.",
  "Double or nothing.",
  "Round two.",
  "Tiebreaker question.",
  "You're warmed up, so try this.",
  "Extra credit.",
  "Final question, and it's for the title.",
];
/** Used in order, one each time there's a tale or a challenge: every third day or so. */
export const TALE_LEADS: readonly string[] = [
  "Walt has a story. We could not verify any of it.",
  "And now, a completely unchecked report from Big Walt.",
  "Walt, you've got that look. Go ahead.",
  "Big Walt says this really happened. I'll let you decide.",
  "Time for Big Walt's memoirs. Our lawyers have left the room.",
  "I couldn't find one witness for this. Walt?",
  "Fact-checkers, take five. Walt has the floor.",
];
export const CHALLENGE_LEADS: readonly string[] = [
  "It's the kitchen challenge.",
  "Kitchen challenge. Everybody plays, grown-ups included.",
  "Time for the kitchen challenge. Reputations are on the line.",
  "Kitchen challenge, seven seconds on the clock.",
  "Up on your feet for the kitchen challenge.",
  "Settle this once and for all. Kitchen challenge.",
  "Here's your kitchen challenge. No excuses.",
];
export const CHALLENGE_DONE: readonly string[] = [
  "Time. I'm calling it for whoever's smiling.",
  "And that's the buzzer. The replay officials are still arguing.",
  "Time's up. I did it too, and we won't be discussing my score.",
  "That's time. Somebody in that kitchen has a future.",
  "Buzzer. If you're claiming victory, I'd like to see paperwork.",
  "Time. I saw some greatness, and I saw some cheating.",
  "And we're done. Shake hands, everybody. Rematch is up to you.",
];

/** Said by Big Walt, just before the real forecast. */
export const CORRECTIONS: readonly string[] = [
  "Not even close, Bo. Here's the real forecast.",
  "Bo, that's not a thing. Here's the actual weather.",
  "I checked with real meteorologists. Here's what they say.",
  "He's never been right, folks. Now, the real forecast.",
  "Zero for the season, but I admire the confidence. Now, the true forecast.",
  "I'd fine him if he had any money. Here's the real weather.",
  "Son, that's a place mat, not a map. The real forecast, please.",
  "And that's why we have satellites. Here's the real weather.",
  "There's a window right there, Bo. Now, the real forecast.",
  "The review is in, and that call is overruled. Here's the real one.",
  "Bo made that up in the elevator. This is the forecast.",
  "I'd pay to see that. Here's what we're really getting.",
  "No, no, and I can't stress this enough, no. The real forecast, folks.",
  "Somewhere a science teacher just sat down. Here's the real weather.",
  "Bold. Wrong, but bold. Now, the real weather.",
];
/** After the punchline: a groan, from Penny or Walt. */
export const GROANS: ReadonlyArray<readonly [ShowRole, string]> = [
  ["host", "That one gets reviewed by the league."],
  ["cohost", "I laughed. I'm not proud of it."],
  ["host", "We'll be issuing an apology."],
  ["cohost", "My grandpa told that one, and he got booed too."],
  ["host", "I walked right into it. Again."],
  ["cohost", "I need a minute. And a different job."],
  ["host", "Ten out of ten for confidence."],
  ["cohost", "Son, that one belongs in a museum."],
  ["host", "The camera crew just left, Bo."],
  ["cohost", "That one's older than my knees."],
  ["host", "Fine. That was good. Don't let it go to your head."],
  ["cohost", "I've had root canals I liked better."],
  ["host", "I'm writing that down so I can never repeat it."],
  ["cohost", "You practiced that, didn't you?"],
  ["host", "That's a two-minute penalty."],
  ["cohost", "I saw that coming from midfield, and it still hurt."],
];
/** While everybody thinks (never the one asking); the answer waits a few seconds after it. */
export const THINKING: ReadonlyArray<readonly [ShowRole, string]> = [
  ["cohost", "I know it. I'm just giving everybody else a chance."],
  ["cohost", "Say it out loud. Commit to it."],
  ["cohost", "Talk it over. You've got a few seconds."],
  ["cohost", "I'd like to phone a friend, but they're all asleep."],
  ["cohost", "I knew this in nineteen something."],
  ["cohost", "Don't overthink it. That's my job."],
  ["cohost", "Clock's running."],
  ["cohost", "I'm going to look wise while you think."],
  ["rookie", "I know this one. I'm legally not allowed to say."],
  ["rookie", "I'm going with forty-two. It's always forty-two."],
  ["rookie", "Easy. Next question. Wait, no, it isn't."],
  ["rookie", "I studied for a completely different question."],
  ["rookie", "My gut says yes. It wasn't a yes or no question, was it?"],
  ["rookie", "I'd like to see the replay on that question."],
  ["rookie", "I have it narrowed down to everything."],
  ["rookie", "I'm not guessing. I'm predicting. It's different."],
];
/** After the encore's punchline and while everybody thinks about the second question: every other day off. */
export const MORE_GROANS: ReadonlyArray<readonly [ShowRole, string]> = [
  ["host", "Two in one day. There should be a rule."],
  ["cohost", "I hadn't recovered from the first one."],
  ["host", "Bo, that's a flagrant foul."],
  ["cohost", "I want it noted that I tried to leave."],
  ["host", "I asked for that, and I take responsibility."],
  ["cohost", "You know what? I'll allow it."],
  ["host", "Quick, somebody read the weather again."],
  ["cohost", "All right, I snorted. Strike that from the record."],
];
export const MORE_THINKING: ReadonlyArray<readonly [ShowRole, string]> = [
  ["cohost", "Another one? I just put my brain away."],
  ["cohost", "This is where champions are made."],
  ["cohost", "This time I'll let you go first."],
  ["cohost", "I had this answer yesterday. Yesterday was easier."],
  ["cohost", "Somebody in that kitchen knows. I can feel it."],
  ["cohost", "Trust your first instinct, unless you're Bo."],
  ["cohost", "I'm counting on this kitchen."],
  ["cohost", "Big moment. Deep breath."],
];
/** School breakfast, on school days. */
export const SCHOOL_BREAKFAST: readonly string[] = [
  "School breakfast today: {meal}. Worth getting there early.",
  "At school this morning they're serving {meal}.",
  "Cafeteria report: {meal} for breakfast.",
  "The school kitchen is going with {meal} for breakfast.",
  "On the school breakfast menu: {meal}. I'm considering enrolling.",
  "School breakfast is {meal}. Solid pick.",
  "Breakfast at school: {meal}. My sources are in the lunchroom.",
  "If you're eating at school, breakfast is {meal}.",
  "The cafeteria has announced its starter: {meal} for breakfast.",
  "School breakfast: {meal}. I've seen worse from five-star hotels.",
  "Early arrivals at school get {meal} for breakfast.",
  "I read the school menu so you don't have to. Breakfast is {meal}.",
  "Today's cafeteria special for breakfast is {meal}.",
  "Word from the cafeteria: breakfast is {meal}.",
  "For breakfast, the school is serving {meal}. Trade wisely.",
];
/** Before a birthday or a holiday, today or tomorrow. */
export const OCCASION_LEADS: Readonly<Record<"today" | "tomorrow", readonly string[]>> = {
  today: [
    "We interrupt this program for something important.",
    "This one gets the big headline.",
    "Breaking news, and it's the good kind.",
    "Stand up for this one.",
    "Circle today on the calendar.",
    "Some days are bigger than others.",
  ],
  tomorrow: [
    "Advance notice.",
    "A scoop about tomorrow.",
    "You heard it here first.",
    "Mark this one down.",
    "Big day ahead.",
    "Plan accordingly.",
  ],
};
/** One cheer when several kids had a result: it's for all of them, whatever the scores. */
export const RESULT_CHEERS_ALL: readonly string[] = [
  "{kid}, you make this whole newsroom proud.",
  "That's a deep roster. {kid}, we're proud of all of you.",
  "{kid}, we're your biggest fans, every single game.",
  "Good work, {kid}. We're proud to cover every one of you.",
  "{kid}, you all played with heart, and we're proud.",
  "One family, that much highlight film. So proud of {kid}.",
  "{kid}, the newsroom wall is running out of room. So proud.",
  "Take a bow, {kid}. We're proud of every one of you.",
];

import type { ShowRole } from "./kioskGameChant.ts";

// ── The family news's own phrases (lib/kioskNewsShow.ts picks and fills them) ──
//
// The owner, 2026-12-29: "don't reuse the same lines from recent days." Each
// list is walked by the date, one entry a day, so how long it is decides how
// soon a line can come back: one heard every day needs 14 entries or more, one
// heard every other day (who opens takes turns) 7. Adding a line is always
// fine; test/kiosk-news-fresh.test.mjs fails if a list gets too short.
//
// `{gaps}` are filled with checked facts. No line says "stop", "top", "spot",
// "drop", "shop", "turn" or "home" (the wake listener hears the room), uses a
// real broadcaster's catchphrase, or says anything that might not be true.
// Lines about days off are in kioskNewsDaysOff.ts, the silly bits in
// kioskNewsBits.ts.

/** Big Walt's hello, when Penny opens (every other day). */
export const HELLOS: readonly string[] = [
  "And I'm Big Walt, with a warm mug and a cold nose. Let's see the news!",
  "Big Walt here. I've had my oatmeal, and I'm ready for the big stories.",
  "I'm Big Walt. My tie is straight and my toast is buttered. Let's go!",
  "Big Walt here. They say the news never sleeps. I sure did!",
  "I'm Big Walt, and I read every page while my waffles were toasting.",
  "Big Walt here, in my lucky news socks. One is blue. One is not.",
  "I'm Big Walt. I polished this desk twice, so today had better be good.",
  "Big Walt here, wide awake, mostly. Tell us what you've got, Penny!",
];
/** …and his on weekends and days off: no hurry. */
export const SLOW_HELLOS: readonly string[] = [
  "Big Walt here, and I'm still in my slippers. Nobody tell the boss.",
  "I'm Big Walt. I slept in, I stretched, and I had two waffles. What a morning!",
  "Big Walt here. I'm reading the news slowly today, the way it was meant to be read.",
  "I'm Big Walt. No rush today, folks. Pull up a chair and a bowl of cereal.",
  "Big Walt here, with a blanket on my lap and a big mug of cocoa.",
  "I'm Big Walt. My alarm clock and I agreed to disagree this morning.",
  "Big Walt here. I combed my mustache and called it a day. What's new, Penny?",
  "I'm Big Walt, and this robe is my fanciest suit. Let's hear the news!",
];
/** Penny's, on the days Big Walt opens. */
export const PENNY_HELLOS: readonly string[] = [
  "And I'm Penny Playbook. My pencil is sharp and my cocoa is hot. Let's do this!",
  "Penny Playbook here. I've already checked every story twice, and they're good ones!",
  "I'm Penny Playbook, and I ran all the way to this desk. Let's see the news!",
  "Penny Playbook here, with a stack of papers and a very big smile.",
  "And I'm Penny Playbook. I heard a rumor that today is going to be a good one!",
  "Penny Playbook here. I alphabetized the news, and then I put it back in order!",
  "I'm Penny Playbook. I've got three pens and zero yawns. Let's go!",
  "And I'm Penny Playbook, coming to you from the comfy side of the desk!",
];

/** Penny's goodbye, when she opened, and Big Walt's. */
export const GOODBYES: readonly string[] = [
  "That's the news from your very own network. I'm Penny Playbook. Take it away, Bo!",
  "And that's your family news. Be kind, be brave, and brush your teeth. Bo, the last word is yours!",
  "That's all from the news desk. Go have a great day, everybody! Bo, say goodbye!",
  "That's our show! Thanks for having us in your kitchen. Bo, wrap it up!",
  "And that's everything on my clipboard. Make somebody smile today! Bo, any last words?",
  "I'm out of pages, so that's the news! Be good to each other. Over to you, Bo!",
  "That's the last headline of the morning. Go make some new ones! Bo, finish us off!",
  "The news is done, and the day is yours! Bo, see everybody out!",
];
export const WALT_GOODBYES: readonly string[] = [
  "That's all the news that fits, folks. I'm Big Walt. Bo, take us out!",
  "And that's the news. Look after each other out there. Bo, the last word is yours!",
  "That's our show, everybody. I'm off to find a waffle. Bo, say goodbye!",
  "My coffee's gone and so is the news. Have a fine day, folks! Bo, wrap it up!",
  "That's the whole newspaper, even the crossword. Be kind today! Bo, over to you!",
  "I'm Big Walt, and I'm folding up my notes. Take care, everybody! Bo, you're on!",
  "That'll do it for the news desk. Say please, say thank you! Bo, say something!",
  "Well, that's the morning's news, and I only spilled once. Bo, finish it up!",
];
/** Bo's silly sign-off: always the last line, whatever else didn't fit. */
export const SIGN_OFFS: readonly string[] = [
  "This is Bo Biscuit, reporting live from under the table. I found a crumb!",
  "I'm Bo Biscuit, and I approve this breakfast!",
  "Bo Biscuit, signing off! Now, how do I get out of this chair?",
  "I'm Bo Biscuit. If you see my other shoe, call the news!",
  "Goodbye, kitchen! Goodbye, spoons! Goodbye, very handsome toaster!",
  "This is Bo Biscuit. Stay crunchy, everybody!",
  "I'm Bo Biscuit. High five a grown-up on your way out!",
  "Bo Biscuit, over and out! Wait, is it out and over?",
  "That's the news, and I'm still hungry! Bye, everybody!",
  "I'm Bo Biscuit. Remember, every day is cookie day if you believe!",
  "This is Bo Biscuit, waving with both hands! It's hard to eat a cookie like this!",
  "Bo Biscuit here, saying bye in giraffe! It's just a very long bye!",
  "I'm Bo Biscuit. Somebody please unzip me from this sleeping bag!",
  "That's all, friends! This is Bo Biscuit, stuck in a sweater. Is this the arm?",
  "Bo Biscuit, reporting for second breakfast!",
  "I'm Bo Biscuit. Be nice to your spoon today. It works hard!",
  "This is Bo Biscuit. I waved so hard that my hat flew off!",
  "See you next time! I'm Bo Biscuit, and I'm giving my pancake a hug!",
];

/** The sky on a day without school hours, before ", with a high of…". */
export const SKY: Readonly<Record<"sun" | "partly" | "cloud" | "fog" | "rain" | "snow" | "storm", readonly string[]>> = {
  sun: [
    "Plenty of sunshine today", "Look for sunny skies today", "It's a sunny one today", "The sun has the day shift", "Blue skies are on the menu today", "Sunglasses weather today", "The sun is the star of today's forecast", "Bright skies today",
    "The clouds took the day off", "Look up for sunshine today", "Sunny side up today", "The sky is keeping it simple today, just sun", "Mister Sun is on the schedule today", "A bright and sunny day ahead", "It's sunshine from the weather desk today",
  ],
  partly: [
    "A bit of sun and a few clouds today", "Sun and clouds are sharing the sky today", "The sun is playing peekaboo with the clouds today", "Some sun, some clouds today", "A little of everything up there today, sun and clouds", "The sky can't make up its mind today, sun or clouds",
    "Look for sun between the clouds today", "The clouds are passing through today, with sun in between", "A mix of sun and clouds today", "Sun and clouds are taking it by shifts today", "It's a sunny and cloudy sandwich today", "Good cloud-watching weather today, with some sun", "Half sun, half clouds today", "Sunshine with a side of clouds today",
  ],
  cloud: [
    "Look for clouds today", "It's a cloudy one today", "The clouds have the day shift", "Clouds are in charge of the sky today", "The sky is wearing a gray sweater today", "Clouds from one side to the other today", "A blanket of clouds today", "The sun is hiding behind the clouds today",
    "Cloudy skies today", "It's clouds on the big weather map today", "A cozy, cloudy day today", "The sky is all pillows today, so it's cloudy", "Plenty of clouds to go around today", "Count on clouds today",
  ],
  fog: ["It's a foggy one today", "Look for fog today", "The clouds came down for a visit, so it's foggy today", "There's fog in the forecast today", "A foggy, mysterious day today", "Fog is on the weather map today", "The world is a little blurry today, thanks to fog"],
  rain: [
    "Rain is on the way today", "Look for rain today", "It's a puddle kind of day, with rain", "Rain is in the forecast today", "The plants get a drink today, because here comes rain", "It's umbrella weather today, with rain", "The ducks will love today's rain", "Raindrops are on the schedule today",
    "Listen for rain on the window today", "Plan on rain today", "It's a rainy one today", "The clouds are leaking today, so look for rain", "Splish, splash, there's rain today", "The weather map shows rain today",
  ],
  snow: [
    "Snow is on the way today", "Look for snow today", "Snowflakes are on the schedule today", "The weather map shows snow today", "It's a snowy one today", "There's snow in the forecast today", "The clouds packed snow today", "Here comes the fluffy stuff, snow today",
    "Winter is showing off with snow today", "Plan on snow today", "Snow is the big weather story today", "Get your snowflake catchers ready, there's snow today", "The snowmen will be pleased with today's snow", "Mark today down for snow",
  ],
  storm: ["Look for thunderstorms today", "Thunderstorms are in the forecast today", "The sky may get noisy today, with thunderstorms", "Thunderstorms are on the weather map today", "Plan on thunderstorms today", "It's an inside-games kind of forecast, with thunderstorms", "Rumble, rumble, there are thunderstorms in today's forecast"],
};
/** Not likely, but possible: "rain", "snow" or "a thunderstorm". */
export const MAYBE: readonly string[] = [
  "There's a small chance of {what} today", "Maybe, just maybe, {what} today", "A slight chance of {what} today", "The weather desk isn't sure, but {what} is possible today", "Don't bet your cookie on it, but there's a small chance of {what} today", "There's a little chance of {what} on the map today",
  "Keep one eye on the sky for {what} today", "Possibly {what} today, but probably not", "A tiny chance of {what} today", "It might skip us, but there's a chance of {what} today", "Not likely, but {what} could visit today", "Just a small chance of {what} in today's forecast", "The clouds are thinking about {what} today", "A pinch of a chance of {what} today",
];
/** School days: 8 AM to 3 PM. {range} "18 to 27 degrees", {wet} "" or ", with snow in the forecast from 11 AM". */
export const SCHOOL_HOURS: readonly string[] = [
  "During school hours: {range}{wet}.", "While you're at school: {range}{wet}.", "From the first bell to the last: {range}{wet}.", "Your school day weather: {range}{wet}.", "Outside the classroom window: {range}{wet}.", "For the school day, look for {range}{wet}.",
  "Here's the weather for the school crowd: {range}{wet}.", "By the playground thermometer: {range}{wet}.", "School weather, hot off the desk: {range}{wet}.", "For students and teachers today: {range}{wet}.", "From attendance to the last bell: {range}{wet}.", "All through the school day: {range}{wet}.",
  "In today's school forecast: {range}{wet}.", "If your teacher asks about the weather: {range}{wet}.", "Between hello, class, and goodbye, class: {range}{wet}.",
];
/** What to put on: {gear} is "hats and mittens", "boots", "a raincoat"… */
export const GEAR: readonly string[] = [
  "Bundle up with {gear}, team!", "That means {gear}, everybody!", "Heading out? Grab {gear}!", "The outdoor uniform today: {gear}!", "Don't go out without {gear}!", "Today's fashion report: {gear}!", "My advice? Wear {gear}!", "Your outdoor checklist: {gear}!",
  "A tip from my notebook: {gear}!", "Somebody round up {gear}!", "This is a job for {gear}!", "Weather heroes wear {gear}!", "Dress like an explorer: {gear}!", "The coat rack is calling: {gear}!", "Going outside? Think {gear}!",
];
/** 85 and up. */
export const HOT: readonly string[] = ["Drink plenty of water, team!", "Fill up those water bottles, everybody!", "Find some shade and a cold drink!", "It's popsicle weather, so keep cool!", "Water first, then more water, team!", "Hats on, water bottles full!", "Slow down, sip often, and find a tree!", "The shade is the best seat in town today!",
  "Sprinklers were made for a day like this!", "Your water bottle would like to come along today!", "Sunscreen first, then fun!", "It's an ice-in-everything kind of day!", "Even my mustache is sweating. Drink up, everybody!", "Play in the shade and sip like a camel!", "Hot day ahead! Take a break whenever you need one!"];

/** An ordinary school day; " It's Day 3." may follow. */
export const SCHOOL_ON: readonly string[] = [
  "School is open today!", "It's a school day, team!", "School is on, so get those backpacks ready!", "The school doors are open today!", "Today is a school day, and your desk is waiting!", "The school bells are ringing today!", "Class is in session today!", "Books, pencils, big ideas! It's a school day!",
  "Pencils up! School is on today!", "Calling all students! School is on today!", "Roll call! It's a school day!", "The hallways are waking up. It's a school day!", "Today's big assignment: have a great school day!", "Thinking caps on! It's a school day!", "Somewhere a whiteboard is squeaky clean. It's a school day!",
];
export const BUS: readonly string[] = [
  "On your marks! {name}, at {time}!", "Shoes on, zippers up! {name}, at {time}.", "Traffic report from the front door: {name}, at {time}!", "The departure board says: {name}, at {time}!", "All aboard! {name}, at {time}!", "Eyes on the clock! {name}, at {time}.", "Mission control calling! {name}, at {time}.", "Backpack, coat, smile! {name}, at {time}.",
  "Get set to go! {name}, at {time}!", "Door duty! {name}, at {time}.", "Penguins waddle, but you hustle! {name}, at {time}!", "Here's the big launch: {name}, at {time}!", "Socks first, then shoes! {name}, at {time}.", "Rolling out soon: {name}, at {time}!", "Don't let it sneak up on you! {name}, at {time}.",
];
/** Before the first thing on the family calendar; only then, once a show. */
export const CALENDAR_LEADS: readonly string[] = [
  "Now, today's family headlines!", "To the family calendar we go!", "Hold on to your cereal, here come the family headlines!", "Now for the biggest story of all: your day!", "Let's stroll over to the family calendar.", "And now, the stories you'll be living today!", "Front page news! It's all about you!", "Let's see who's doing what today.",
  "Our biggest story today? This family!", "Here's what's on the family calendar!", "I've got today's plans right here.", "Next up, the family desk!", "Flip your calendars to today, everybody!", "Your day, hot off the press!", "The family report is in!", "Big plans department, what have you got?",
];
/** A kid's own game, around its line. */
export const GAME_DAY: readonly string[] = [
  "It's game day! {line} Go get them!", "Big game alert! {line} The whole newsroom is cheering!", "{line} We'll be cheering with both hands!", "{line} Play hard and have fun!", "Somebody get the cowbell! {line}", "{line} That's my kind of headline!", "Get ready to cheer! {line}", "{line} Big smiles, big effort!",
  "The crowd is already humming! {line}", "{line} Good luck from all three of us!", "Circle this one! {line}", "Clear your throats, fans! {line}", "{line} May your shoelaces stay tied!", "{line} I've got my foam finger ready!", "This one's going on the fridge! {line}",
];
/** Some are said and some aren't: never which, or how many. */
export const MORE: readonly string[] = [
  "The Calendar page has the full list.", "For the rest of today's plans, check the Calendar page!", "And there's more on the Calendar page!", "The Calendar page knows the rest.", "See the Calendar page for everything else.", "That's not everything! Have a look at the Calendar page.", "More to read on the Calendar page!",
  "The whole list lives on the Calendar page.", "Want the rest? Try the Calendar page!", "Continued on the Calendar page!", "Find the full story on the Calendar page.", "The Calendar page has what we didn't get to.", "There's a longer list on the Calendar page.", "For the complete edition, see the Calendar page!",
];

/** A kid's reminder; the next one is just "{who}: {title}." */
export const REMINDERS: readonly string[] = [
  "Don't forget, {who}: {title}!", "A note for {who}: {title}.", "Reminder time! {who}: {title}.", "{who}, this one's for you: {title}!", "I wrote this on my hand for {who}: {title}.", "Sticky note for {who}: {title}!", "Message for {who}: {title}.", "Attention, {who}: {title}!",
  "The memo desk says, {who}: {title}.", "One quick thing, {who}: {title}!", "Ding! {who}: {title}.", "Special delivery for {who}: {title}!", "Tie a string on your finger, {who}: {title}!", "Before I forget, {who}: {title}!", "On the to-do list for {who}: {title}.",
];
export const DINNER: readonly string[] = [
  "Food news! On the dinner menu tonight: {meal}. I already have my fork!", "This just in to my tummy: {meal} for dinner!", "Dinner report: {meal}! I'll be early. Very early.", "Breaking food news! For dinner tonight: {meal}!", "I sniffed out a story! Dinner is {meal}!", "Tonight's big dinner story: {meal}! I'll cover it in person!",
  "My stomach would like to announce dinner: {meal}!", "Dinner tonight: {meal}! Save me the wobbly chair!", "I've been counting the minutes since breakfast. Dinner is {meal}!", "{meal} for dinner! I brought my own napkin!", "Drumroll on the pots and pans! Dinner is {meal}!", "Sources say dinner is {meal}! The source is the menu!",
  "On tonight's plate: {meal}! Mine is the big plate!", "Dinner forecast: {meal}, with a strong chance of seconds!", "I'm practicing my chewing! Dinner is {meal}!",
];
export const BREAKFAST: readonly string[] = [
  "Breakfast bulletin: {meal}! Save me a plate!", "I smell a story! On the breakfast menu: {meal}!", "Good morning, {meal}! That's breakfast!", "Breakfast is {meal}! This is my favorite kind of news!", "Hold everything! Breakfast is {meal}!", "Live from my empty plate: breakfast is {meal}!", "Breakfast today: {meal}! I'm wearing my good bib!",
  "The breakfast desk reports {meal}! I am the breakfast desk!", "{meal} for breakfast! Is it too early to clap?", "Guess what's for breakfast? {meal}!", "I had a dream about breakfast, and it's {meal}!", "The morning menu says {meal}! I can read that word!", "Forks up! Breakfast is {meal}!", "My nose has a news tip. Breakfast is {meal}!",
];
export const COUNTDOWN: readonly string[] = [
  "Countdown clock! {name}: {days} to go!", "Get your calendars out! {name}: only {days} to go!", "And on the big countdown: {name}, {days} to go!", "Tick, tock! {name}: {days} to go!", "Cross off another square! {name}: {days} to go!", "I did the math twice. {name}: {days} to go!", "It's getting closer! {name}: {days} to go!",
  "From the waiting room: {name}, {days} to go!", "The countdown desk reports {name}: {days} to go!", "Can you feel it? {name}: {days} to go!", "Fingers and toes, start counting! {name}: {days} to go!", "Patience, everybody! {name}: {days} to go!", "Coming up on the calendar: {name}, {days} to go!", "Wiggle if you're excited! {name}: {days} to go!",
];
/** The household's team plays today. */
export const GAME: readonly string[] = [
  "Sports desk! The {team} play {when}. Get your loudest voices ready!", "Over at the sports desk, the {team} play {when}. Let's go, {team}!", "The {team} play {when}. I've got my lucky socks on!", "Game alert! The {team} play {when}!", "The {team} play {when}. Pass the popcorn!", "On the big schedule, the {team} play {when}!", "Fans, take your seats! The {team} play {when}.",
  "The {team} play {when}. My mustache is wearing team colors!", "Pick your cheering chair! The {team} play {when}.", "The {team} play {when}. I'm already pacing!", "Sports fans, the {team} play {when}!", "The {team} play {when}. Warm up those high fives!", "Here's one for the fans: the {team} play {when}!", "The {team} play {when}. I'll bring the snacks!", "Clear the couch! The {team} play {when}!",
];
export const HEADLINE: readonly string[] = ["From the ESPN sports wire: {headline}.", "And from the ESPN sports page: {headline}."];

/** Kids' own results, sent in by a parent or the assistant. */
export const RESULT_LEADS: readonly string[] = [
  "Drumroll, please! It's highlight time for {kid}!", "Now, the biggest sports story in town, and it's about {kid}!", "Roll the highlights, starring our very own {kid}!", "Straight from the scoreboard, news about {kid}!", "Our reporters ran all the way here with news about {kid}!", "Big headline! It's about {kid}!", "Dim the kitchen lights! It's highlight time for {kid}!",
  "This one goes on page one. It's about {kid}!", "The sports desk has a story, and it stars {kid}!", "Fresh from the field of play, here's news about {kid}!", "I've been waiting all morning to read this one about {kid}!", "Quiet in the newsroom! We have news about {kid}!", "Extra, extra! Read all about {kid}!", "And now, the highlight reel, with {kid}!",
];
/** One cheer after the last result: a loss is never called one, and it gets the kindest line. */
export const RESULT_CHEERS: Readonly<Record<"win" | "loss" | "tie" | "none", readonly string[]>> = {
  win: [
    "Way to go, {kid}! The whole newsroom is on its feet!", "Hooray for {kid}! I'm throwing confetti. It's cereal, but still!", "{kid}, can I have your autograph? I brought my own crayon!", "I cheered so loud that my helmet spun around! Way to go, {kid}!", "Go, {kid}! I did a victory dance and knocked over a plant!", "{kid}, that was amazing! I told my whole sock drawer!", "High fives for {kid}! I only have two hands, so line up!",
    "Hip hip hooray for {kid}! I'm naming my sandwich after that game!", "Wow, {kid}! I'm going to need a bigger scrapbook!", "I saved you the good chair, {kid}! Champions sit there!", "That's our {kid}! I'm so proud that my buttons popped!", "Somebody call a parade for {kid}! I'll play the kazoo!", "{kid}, teach me how you did that! I'll take notes in ketchup!", "Woo-hoo, {kid}! I just high-fived the toaster!",
  ],
  loss: [
    "{kid}, you played hard, and we're so proud of you. High five from the whole team!", "Heads up high, {kid}! Trying your best is what makes a star, and you're one of ours.", "I love how you never quit, {kid}. I want to be on your team!", "{kid}, you gave it everything, and we're so proud of you!", "{kid}, you're a star in this newsroom, whatever the score says!", "I'm so proud of you, {kid}! You kept going the whole time!", "{kid}, being a good teammate is the best thing there is. I'm proud of you!",
    "Great effort, {kid}! We're proud to be your fans!", "{kid}, I'd pick you first for my team, every time. You're a star!", "You showed up and played your heart out, {kid}. We're so proud!", "{kid}, you have a giant heart, and I'm proud to know you!", "Tough games make strong players, {kid}. You're a star to us!", "{kid}, I saved you the biggest high five I have. So proud!", "We cheered for you the whole way, {kid}, and we're still cheering. So proud!",
  ],
  tie: ["What a battle! Great work, {kid}!", "Nobody could beat {kid} today! High five from the whole team!", "A tie means everybody gets a cookie, right? Great game, {kid}!", "Even Steven! Great work, {kid}!", "All tied up, like my shoelaces! Great game, {kid}!", "So close that I bit my mitten! Great work, {kid}!", "Great game, {kid}! That was a nail-biter!"],
  none: [
    "Great work, {kid}! We're your biggest fans!", "Three cheers for {kid}! Hip hip hooray!", "I'm clapping with my feet, too! Great work, {kid}!", "Can I tell everybody I know you? Great work, {kid}!", "Nice job, {kid}! I'm putting that on my fridge!", "Great work, {kid}! I waved my pom-pom until it was just a pom!", "Hooray for {kid}! That's news worth waking up for!",
    "Great effort, {kid}! The newsroom is proud of you!", "What a story! Great work, {kid}!", "I'd read that one again! Great work, {kid}!", "Great work, {kid}! I'm doing the wave all by myself!", "Bravo, {kid}! I borrowed that word from Walt!", "Look at that! Great work, {kid}!", "Give {kid} the comfy chair! Great work!",
  ],
};

/** The day's one shoutout: whose it is, then one true thing (or a line from WARM). */
export const SHOUT_OPENS: readonly string[] = [
  "Today's shoutout goes to {kid}!", "Shoutout time! This one's for {kid}!", "Three cheers and a shoutout for {kid}!", "And now, the shoutout of the day: {kid}!", "Pass the megaphone! Shoutout to {kid}!", "Our shoutout today has a name on it, and it's {kid}!", "Big shoutout to {kid}!", "The shoutout envelope, please. It says {kid}!",
  "Everybody wave at {kid}! It's shoutout time!", "Shoutout alert! It's for {kid}!", "Give a kitchen cheer for {kid}, today's shoutout!", "I get to do the shoutout today! It's {kid}!", "Clear a space on the wall of fame for {kid}! It's shoutout time!", "Today's shoutout, in my fanciest handwriting: {kid}!", "Sound the kazoo! It's a shoutout for {kid}!",
];
/** Claims nothing, so it's right for anyone. */
export const WARM: readonly string[] = [
  "This whole newsroom is happy you're here!", "We saved you a seat at the news desk!", "We think you're terrific!", "You make this kitchen a brighter place!", "You're one of our very favorite people!", "Here's a high five from all three of us!", "You make mornings more fun!", "We're lucky to have you in the audience!",
  "The world has only one of you, and we're big fans!", "Being you is a great thing to be!", "Your smile is the best thing on the news!", "We'd put you on the front page every day!", "You're a good egg, and we know our breakfasts!", "Keep being exactly you!", "There's a chair here with your name on it!",
];
/** On the kids' day together, after the opening with everyone's names. */
export const TEAM_SHOUTS: readonly string[] = [
  "What a team! We're your biggest fans!", "You make this kitchen the best studio in the world!", "Group high five! Mind the cereal!", "We couldn't pick a favorite, so we cheer for everybody!", "Team hug! Big Walt goes in the middle!", "Together you're the best show in town!", "Look out, world! Here comes a great crew!",
];

/** Bonus chores, every third morning. */
export const CHORE_LEADS: readonly string[] = ["Help wanted!", "Now, the bonus chore report!", "Calling all helpers!", "From the helper desk!", "Star hunters, listen up!", "Who wants extra stars?", "Sleeves up, everybody!", "Looking for something to do?"];
export const JOKE_LEADS: readonly string[] = [
  "Joke of the day time! Take it away, Bo.", "It's time for the joke of the day. Everybody brace yourselves.", "Bo has the joke of the day. I'm so sorry, everyone.", "And now, our most serious segment: the joke of the day!", "Bo's been giggling at his notes. Joke of the day, please!", "Cover your ears or don't. Here's the joke of the day!", "I'm told the joke of the day has been tested on a hamster. Bo?",
  "All right, Bo, you've been very patient. Joke of the day!", "Joke of the day! Bo, use your inside voice.", "Our lawyers are asleep, so here's the joke of the day!", "Somebody hold my mug. It's the joke of the day.", "Bo, I see you bouncing. Go ahead, joke of the day!", "Now for the reason Bo gets up in the morning: the joke of the day!", "Joke of the day! Aim it at the ceiling, Bo.", "I've read it already, and I can't help you. Joke of the day!",
];
/** Before a second one, every other day off. */
export const MORE_JOKES: readonly string[] = ["Wait, wait! I have one more!", "Extra joke! It was in my other pocket!", "Bonus joke, because I love you all!", "Hold on! There's one stuck to my shoe!", "One more! This one's still warm!", "Encore! I asked for it myself!", "Quick, before they take my microphone!", "Psst! I hid one behind the plant!"];
export const TRIVIA_LEADS: readonly string[] = [
  "Trivia time!", "Get your thinking caps on! It's trivia time.", "Here's the big trivia question.", "Brains, wake up! Trivia!", "Time to stump the grown-ups!", "A question for the smartest kitchen I know!", "Trivia! No peeking at your neighbor's pancake.", "Hands on your buzzers!", "I found this one in a big book.", "Question time, everybody!", "Let's see who's awake!", "Here's one to chew on.", "Trivia, coming in hot!", "Ready, set, think!", "This question is worth one million pretend points!",
];
export const MORE_TRIVIA: readonly string[] = ["Bonus trivia!", "One more question for the champions!", "Double or nothing trivia!", "Round two, everybody!", "Here's a harder one!", "You're warmed up now, so try this!", "Extra credit!", "Last question, winner gets a wink!"];
/** Used in order, one each time there's a tale or a challenge: every third day or so. */
export const TALE_LEADS: readonly string[] = ["It's story time with Big Walt! Is this one true, Walt?", "Everybody get comfy. Big Walt has a story.", "And now, a completely unchecked report from Big Walt.", "Walt, you've got that look. Tell us a story!", "Scoot in close. Walt remembers something.", "Let's check in with Big Walt's memory. Good luck, everyone!", "I couldn't find anyone to back this up. Go ahead, Walt!"];
export const CHALLENGE_LEADS: readonly string[] = ["It's the kitchen challenge!", "Everybody up for the kitchen challenge!", "Kitchen challenge time! Grown-ups, too!", "Wiggle those toes! Here's the kitchen challenge.", "Put down your spoons for the kitchen challenge!", "Who's brave enough for the kitchen challenge?", "On your feet, athletes of breakfast!"];
export const CHALLENGE_DONE: readonly string[] = [
  "Wow! I give that a ten, and I only have numbers up to nine!", "Did you see that? Somebody call the record book!", "Amazing! I tried it, too, and now I'm stuck in my helmet!", "Yes! That was the best one in kitchen history!", "Gold medals for everybody! They're cookies!", "I got dizzy just watching! Hooray!", "The judges say yes! The judges are me!",
];

/** Said by Big Walt, just before the real forecast. */
export const CORRECTIONS: readonly string[] = [
  "Not even close, Bo. Here's the real forecast.", "Bo, that is not a thing. Folks, here's the real weather.", "I checked with the actual weather people, son. Here's what they say.", "Somebody take away his crystal ball. Now, the real forecast.", "Zero for one hundred, Bo, but I admire the confidence. Here's the true forecast.",
  "That's the wrongest one yet. Here's the real weather, everybody.", "Son, you were holding the map upside down. The real forecast, please.", "Lovely idea, Bo. Now, the weather we're really getting.", "I looked out the window, Bo. You should try it. Here's the forecast.", "That's a no from the weather desk. Here's the real one.", "Bo, that was a cereal box. This is the forecast.",
  "I'd pay to see that, but here's the real weather.", "Nope, nope, and nope. The real forecast, folks.", "The weather satellite just rolled its eyes, Bo. Here's the truth.", "Put the ladle down, Bo. It isn't a microphone. Now, the real weather.",
];
/** After the punchline: a groan, from Penny or Walt. */
export const GROANS: ReadonlyArray<readonly [ShowRole, string]> = [
  ["host", "Oh, Bo. That was so bad, it was good!"], ["cohost", "I laughed. I'm not proud of it."], ["host", "Somebody take that joke's microphone away!"], ["cohost", "My grandpa told me that one, and he was groaning too."],
  ["host", "I walked right into that one."], ["cohost", "I'm going to need a minute. And a snack."], ["host", "Ten out of ten. For volume."], ["cohost", "Son, that one belongs in a museum."],
  ["host", "The camera crew is groaning, Bo!"], ["cohost", "That joke is older than my mustache."], ["host", "Okay, that one got me!"], ["cohost", "Even my coffee sighed."],
  ["host", "I'm writing that down so I can never tell it."], ["cohost", "Somewhere, a goose is laughing."], ["host", "My eyebrows left the building."], ["cohost", "I heard that one coming from two farms away."],
];
/** While everybody thinks (never the one asking); the answer waits a few seconds after it. */
export const THINKING: ReadonlyArray<readonly [ShowRole, string]> = [
  ["cohost", "Ooh, don't tell me. Think it over, everybody."], ["cohost", "Shout it out if you know it!"], ["cohost", "Talk it over with your team. You've got a few seconds."], ["cohost", "Hmm. I'm rubbing my mustache for luck."],
  ["cohost", "I knew this in nineteen something."], ["cohost", "Let me check under my hat for the answer."], ["cohost", "Take your time. Not too much time."], ["cohost", "I'm going to look wise while you think."],
  ["rookie", "I know this one! No, I don't! Help me, kitchen!"], ["rookie", "Is it cheese? I always say cheese!"], ["rookie", "Quick, somebody whisper it to me!"], ["rookie", "My brain is warming up. It's making a popcorn noise!"],
  ["rookie", "Can I phone my goldfish?"], ["rookie", "I'm guessing with my eyes closed. It's harder!"], ["rookie", "Ooh, ooh! Pick me! Wait, what was the question?"], ["rookie", "I wrote the answer on my hand, and then I washed it!"],
];
/** After the encore's punchline and while everybody thinks about the second question: every other day off. */
export const MORE_GROANS: ReadonlyArray<readonly [ShowRole, string]> = [
  ["host", "Two in one day! Is that allowed?"], ["cohost", "I was still getting over the first one."], ["host", "Bo, that one had whiskers."], ["cohost", "My mustache is hiding."],
  ["host", "I asked for that, and I'm sorry."], ["cohost", "That one was even cornier. I'm buttering it."], ["host", "Quick, somebody read the weather again!"], ["cohost", "Okay, I snorted. Don't tell anyone."],
];
export const MORE_THINKING: ReadonlyArray<readonly [ShowRole, string]> = [
  ["cohost", "Another one? I just put my brain away."], ["cohost", "I'm going to ask my coffee for a hint."], ["cohost", "This time I'll let you go first."], ["cohost", "I had this answer yesterday. Yesterday was easier."],
  ["cohost", "Think hard. I'll make the thinking face."], ["cohost", "Ask the person next to you. They look smart."], ["cohost", "I'm counting on this kitchen."], ["cohost", "Close your eyes and guess big."],
];
/** School breakfast, on school days. */
export const SCHOOL_BREAKFAST: readonly string[] = [
  "On the school breakfast menu: {meal}! May I please go to school?", "School breakfast today: {meal}! I'm getting in line!", "The lunch ladies say breakfast is {meal}!", "At school they're serving {meal} for breakfast!", "Cafeteria news! Breakfast is {meal}!", "School breakfast is {meal}! I'll carry your tray!", "The school kitchen has {meal} this morning!", "Trays ready! School breakfast is {meal}!",
  "Fresh from the cafeteria: {meal} for breakfast!", "Hungry at school? Breakfast is {meal}!", "My cafeteria spies report {meal} for breakfast!", "School breakfast: {meal}! I can smell it from here!", "I read the school menu twice. Breakfast is {meal}!", "Good news from the cafeteria! It's {meal} for breakfast!", "Early birds at school get {meal}!",
];
/** Before a birthday or a holiday, today or tomorrow. */
export const OCCASION_LEADS: Readonly<Record<"today" | "tomorrow", readonly string[]>> = {
  today: ["Stand up and cheer!", "Blow the party horn!", "Confetti, please!", "It's a red-letter day!", "Drumroll on the table, everybody!", "Hats in the air!"],
  tomorrow: ["Special bulletin!", "A scoop about tomorrow!", "Keep this under your hat!", "Get ready for this one!", "Big day ahead!", "Don't go to bed without knowing this!"],
};
/** One cheer when several kids had a result: it's for all of them, whatever the scores. */
export const RESULT_CHEERS_ALL: readonly string[] = [
  "{kid}, you make this whole newsroom proud!", "High fives all around for {kid}! You played your hearts out!", "{kid}, we're your biggest fans, every single game!", "Three cheers for {kid}! We're so proud of you!", "{kid}, I'm putting you all on my fridge! So proud!", "What a team of stars! So proud of {kid}!", "{kid}, I saved you all a seat on the comfy couch! So proud!", "Take a bow, {kid}! We're proud of every one of you!",
];

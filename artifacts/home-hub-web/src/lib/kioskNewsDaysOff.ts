import type { DayOffReason } from "../components/kiosk/kioskSchool.ts";

// ── What the family news says on a day without school ───────────────────────
//
// The owner, 2026-12-29: "The no-school-day segment sounds the same every
// time." Two lines: one that fits why there's no school and where in the break
// it is, and one of Bo's ideas that fits the weather. Lists are walked by the
// date (lib/kioskNewsShow.ts), one entry a day, so a list longer than a break
// never repeats in it: the ones a winter break uses every day have 18 or more.
//
// Every line must be true whenever it can be picked: nothing about snow
// outside the lists that need it, nothing about tomorrow outside `last` (which
// is only used when tomorrow is a school day), no reason nobody gave (`any`),
// and never that the family is away or the house is empty. No "stop", "top",
// "spot", "drop", "shop", "turn" or "home" (the wake listener hears the room).

/** Where today is in a run of days without school, weekends included; "only" when it's a single day. */
export type BreakPlace = "first" | "middle" | "last" | "only";

interface BreakLines { first: readonly string[]; middle: readonly string[]; last: readonly string[] }

/** Named breaks: by where we are in them. */
export const BREAK_LINES: Readonly<Record<"winter" | "spring" | "break", BreakLines>> = {
  winter: {
    first: [
      "Big news, everybody! It's the very first day of winter break!", "Winter break is here! Day one starts right now!", "Hold the front page! Winter break begins today!", "Ring the cowbell! It's day one of winter break!", "Backpacks, take a nap! It's the first day of winter break!",
    ],
    middle: [
      "It's still winter break, and your backpack is still snoring!", "Winter break rolls on! No school today!", "School report: the desks are quiet and the pencils are asleep. It's winter break!", "Another winter break day, fresh out of the oven!", "Good news for pajamas! Winter break continues!",
      "The school bell is on vacation, too. It's winter break!", "Nothing on the school desk but a mitten. It's winter break!", "Winter break update: still going, still great!", "No spelling test today! I checked. It's winter break!", "Somewhere a lunchbox is wondering where you are. It's winter break!",
      "The winter break forecast: a strong chance of fun!", "Today's schedule from the school office is a blank page. Winter break!", "Good morning, winter break champions! No school today!", "Your alarm clock would like to say it's sorry. It's winter break!", "It's a winter break kind of day, so the news is wearing slippers!",
      "The chalkboard is dreaming, and so was I. It's winter break!", "Winter break is still on, and I triple-checked!", "This day belongs to winter break, so use it well!", "The gym floor is having a quiet day. It's winter break!", "No bells, no lines, no hall passes. It's winter break!",
    ],
    last: [
      "It's the last day of winter break, so let's make it a good one!", "Winter break has one day left, and it's today!", "The final chapter of winter break is today! Read it slowly!", "Last call for winter break! Squeeze in something fun today!", "Winter break takes a bow today! Give it a big finish!",
    ],
  },
  spring: {
    first: ["Spring break starts today! Do a happy dance!", "It's day one of spring break!", "Extra, extra! Spring break is here!", "The calendar says it in green ink: spring break begins today!"],
    middle: [
      "Spring break is in full bloom! No school today!", "It's still spring break, and I'm still smiling!", "Spring break report: the fun is growing nicely!", "Another day of spring break, and the backpacks haven't moved!", "No school today! Spring break is still on!", "The school desks are having a spring nap. It's spring break!",
      "Good morning, spring breakers! The day is all yours!", "Spring break keeps on springing!", "The classroom fish says hello. It's spring break!", "Your pencils are resting up. It's spring break!", "Boing! That's the sound of another spring break day!",
    ],
    last: ["It's the last day of spring break, so make it count!", "Spring break has one more day in it, and here it is!", "One last helping of spring break today!", "Spring break waves goodbye today. Wave back with something fun!"],
  },
  break: {
    first: ["The break starts today! Hooray for day one!", "It's the first day of school break!", "Backpacks down, feet up! The school break begins today!", "Here it is, day one of the break!", "The big break is here, and it starts today!"],
    middle: [
      "The school break goes on! No school today!", "It's still break time, and I mean the long kind!", "Break report: going very well, thank you!", "Another day of break! The erasers are bored without you!", "No school today! The break is still on!", "The break continues, and so does breakfast!",
      "The school hallway is so quiet you could hear a crayon roll. It's still break!", "More break, coming right up! No school today!", "Good morning from the middle of the break!", "The break has plenty of fun left in the box!", "Your desk chair is taking the day off, too. It's break!",
    ],
    last: ["It's the last day of the break, so enjoy every minute!", "One more day of break, and it's this one!", "The break ends with today, so let's end it big!", "Last day of the break! What haven't you played yet?", "The break is down to its very last slice, and it's today!"],
  },
};

/** One kind of day off, wherever it falls. */
export const REASON_LINES: Readonly<Record<"holiday" | "teacher" | "snow" | "long", readonly string[]>> = {
  holiday: [
    "It's a holiday, so there's no school today!", "Happy holiday, everybody! The school doors are closed today!", "The school calendar has today marked as a holiday. No school!", "No school today! It's a holiday, and the news dressed up!", "Holiday alert! Your backpack has the day off!",
    "It's a school holiday! I put on my good bow tie!", "Schools are closed for the holiday today!", "Today's class schedule: holiday, holiday, and more holiday!", "It's a holiday, so the school bell is staying quiet!", "A holiday on the calendar means no school today!", "Good morning, and happy holiday! No school for you today!",
  ],
  teacher: [
    "No school for kids today, but the teachers are busy getting ready for you!", "It's a teacher day! They're planning, and you're playing!", "The teachers have the school to themselves today. I hope they share the swings!", "No school today! It's the teachers' day to do their work!", "Today the teachers sit at the little desks. No school for you!",
    "It's a teacher work day, so no school for students today!", "Teachers are sharpening their pencils today, and you get the day off!", "No school today! Somewhere a teacher is enjoying a very quiet hallway!", "Kids, you're off today! Teachers, thank you for all you do!", "The teachers are learning today, so you don't have to!", "A teacher day means a kid day! No school today!",
  ],
  snow: [
    "Snow day! Snow day! There's no school today!", "It's official! School is closed for a snow day!", "Those two magic words are here: snow day!", "Everybody back in your pajamas! It's a snow day!", "Breaking news, and it's the best kind! It's a snow day!", "School is closed! It's a snow day, folks!",
    "The snow day dance worked! No school today!", "Somebody wore their pajamas inside out, because it's a snow day!", "The news you were wishing for: it's a snow day!", "No school today! Winter wrote you a note, and it says snow day!", "Cancel the spelling test! It's a snow day!",
  ],
  // A Saturday or a Sunday next to a school day off.
  long: [
    "It's a long weekend, with a bonus day and everything!", "This weekend is the extra-large size!", "It's a long weekend, so there's more of it to love!", "Stretch out! This weekend is a long one!", "The weekend got an upgrade. It's a long one!", "Good news, weekend fans! This one has an extra day!", "Long weekend! That's my favorite length!", "This weekend comes with an extra scoop!",
    "It's a long weekend, and I packed extra jokes!",
  ],
};
/** No reason given: true on any weekday without school. */
export const ANY_DAY_OFF: readonly string[] = [
  "There's no school today!", "No school today, so your backpack can sleep in!", "School news! There isn't any, because there's no school!", "The school bell is quiet today. It's a day off!", "It's a no-school day, and I like how that sounds!", "Kids, the day is yours! No school today!", "Today's math problem: one day minus school equals fun!",
  "No school today! Your desk will miss you!", "The school desk has a sign on it that says: day off!", "Good news in capital letters: no school today!", "Pencils down! There's no school today!", "It's a day off from school! What will you do first?", "I checked twice, and there's no school today!", "The lunchboxes are off duty. No school today!",
  "No school today! Even the crayons are cheering!", "Here's a headline kids like: no school today!", "School is out for the day, and it hasn't even started!", "Class is not in session today, and that's official!",
];

/** Something to do, for a day off's weather. `snow`: only with snow on the ground; `wet`: only when rain is really expected. */
export const DAY_OFF_IDEAS: Readonly<Record<"snow" | "cold" | "wet" | "warm" | "any", readonly string[]>> = {
  snow: [
    "There's snow outside! I vote for a snowman with a fancy hat!", "I'm going to make a snow angel, and then a snow pancake!", "Let's build a snow fort! I'll bring the snacks for the guards!", "The snow is out there waiting for your boots!", "I drew a map to buried treasure in the snow. It's a carrot!", "Snowman tip: always give him two names!",
    "How about a tiny snowman, just the size of a cupcake?", "I left footprints in the snow, and then I followed myself!", "Snow, meet mittens! Mittens, meet snow!", "Can you make a snow animal? I made a snow snake. It was easy!", "I want to write my name in the snow in giant letters. It's only two letters!", "Let's have a snowball contest! Smallest snowball wins!",
    "The snow outside is a big blank page. Go draw on it!", "I'm teaching a snowman to tell the news. He's a little cold with the audience!", "Snow castle builders, report to the yard!", "I tried to catch some snow for later. My pocket is wet!", "Who can find the most animal tracks in the snow?", "Mix snow and imagination. You get a snow dragon!",
    "Bring a grown-up out to the snow. They remember how to play!",
  ],
  cold: [
    "It's a blanket fort kind of cold! I call the pillow door!", "It's chilly out there, so I'm racing my cocoa to the bottom of the mug!", "Brr! Let's have an indoor parade, with pots and spoons!", "It's cold outside, so I invited all my stuffed animals to a meeting!", "Cold day idea: a living room picnic! Ants not included!", "I'm wearing three sweaters and one of them is a blanket!",
    "Chilly day, warm idea: draw a comic with you as the hero!", "It's cold out, so how about a puzzle? I'll find the corners!", "Brr! Indoor bowling with paper cups, anyone?", "It's a good day to read under a blanket with a flashlight!", "It's cold, so my socks are having a dance party!", "Chilly days are for board games! I'll be the tiny hat!",
    "Let's put on a puppet show! My sock already knows its lines!", "It's cold, so I'm building a rocket out of couch cushions!", "Brr! Time to write a letter to somebody you love!", "Cold noses need warm projects! Get out the crayons!", "I'm staying warm by hopping like a rabbit. Join me!", "It's chilly, so let's see who can build the tallest block tower!",
    "Cold day challenge: teach a grown-up your favorite game!",
  ],
  wet: [
    "Rainy day plan: puddle boots first, dry socks second!", "Rain is coming, so let's build a blanket fort!", "Rain on the way! I'm inventing a hat for my hat!", "Rainy days are for board games and loud laughing!", "With rain coming, I'm making paper boats for the sink!", "Rain is a good excuse to read one more chapter!", "Let's have a rainy day dance contest in the kitchen!", "Rainy day idea: put on a play! I'll be the tree!",
    "I'm racing raindrops down the window today! Mine is named Gary!", "Rainy day, crayon day! Draw me a very dry duck!", "Rain means it's time for indoor hide and seek! Count slowly!", "The worms are having a party today, because rain is coming!",
    "Rain is coming, so I'm practicing my best duck voice!", "Rainy day recipe: one puzzle, two friends, three cookies!", "I'm knitting an umbrella. It's not going well, and rain is coming!", "Rain on the way! Let's tell stories under the kitchen table!", "Rain makes the best music on the roof! I'll dance!", "Rainy days are for making cards for people you love!",
  ],
  warm: [
    "It's nice enough to play outside! Last one out is a soggy waffle!", "Sidewalk chalk time! I'll draw a pancake!", "Go find the best stick in the yard! Report back to me!", "I'm going to run through the grass with my shoes on the wrong feet!", "Outside today, everybody! The trees asked about you!", "A good day for a bike, a ball, or a very fast walk!",
    "Let's look for shapes in the sky! I see a sandwich!", "Backyard Olympics today! I'm good at falling down!", "Take a book outside and read to a squirrel!", "Go say hello to a bug today! Use your inside voice!", "Picnic idea: lunch, but outside! I'll carry the pickles!", "Get out there and count birds! I got to four and waved!",
    "Let's play tag, but everybody has to skip!", "I want to blow a bubble as big as my head!", "Sunny plan: a race to the mailbox and back, in slow motion!", "Water a plant today and tell it a secret!", "Let's fly a kite! Mine is a pillowcase!", "Barefoot in the grass counts as a hobby! I checked!",
  ],
  any: [
    "I'm going to do absolutely everything, and then take a nap!", "My plan is a fort, a snack, and a bigger fort!", "Can we make a robot out of boxes? I'll be the batteries!", "I say we invent a brand-new holiday right after breakfast!", "Today I'm learning to juggle. Hide the eggs!", "Let's make up a secret handshake with nine steps!", "Draw a treasure map today! X marks the cookies!", "I want to write a song about toast!",
    "Try something new today! I'm trying to whistle!", "My day has three parts: play, snack, and play!", "Let's build something so tall it needs a name!", "Do one kind thing today, and don't tell anybody it was you!", "I'm starting a band! I play the oven mitt!", "Let's make a movie with no words, just eyebrows!", "I'm going to count all the spoons, for science!", "Today is perfect for a pillow obstacle course!",
    "Ask a grown-up what they played when they were small! I'll wait!", "I'm opening a pretend restaurant! The special is pretend soup!",
  ],
};

/** School tomorrow, at the end of an ordinary weekend. */
export const SCHOOL_TOMORROW: readonly string[] = [
  "School is back tomorrow, so find those backpacks!", "Heads up, team! It's a school night tonight!", "Tomorrow is a school day! Where's your other shoe?", "School is on for tomorrow, so lay out your favorite shirt!", "The school bell rings again tomorrow!", "Tomorrow it's back to school! Sharpen those pencils!", "One more weekend day, and then school tomorrow!", "Your teacher can't wait to see you tomorrow!", "School tomorrow! Pack your bag before the pillows call!",
];

/** Which list a reason has: a break's own, a reason's own, or none ("summer" is only said on its first and last day). */
export function breakLines(reason: DayOffReason | "long" | null, place: BreakPlace | null): readonly string[] | null {
  if (reason === "summer") return place === "first" ? ["It's the first day of summer vacation!"] : place === "last" ? ["It's the last day of summer vacation, so make it a great one!"] : null;
  if (reason === "winter" || reason === "spring" || reason === "break") return place ? BREAK_LINES[reason][place === "only" ? "middle" : place] : BREAK_LINES[reason].middle;
  return reason ? REASON_LINES[reason] : ANY_DAY_OFF;
}

/** On a school day, about tomorrow: only when the school calendar says so. */
export const SCHOOL_CHANGES_TOMORROW: Readonly<Record<"off" | "late" | "early", readonly string[]>> = {
  off: ["And here's a scoop: there's no school tomorrow!", "Psst! There's no school tomorrow!", "One more thing: no school tomorrow!", "Finish strong today, because there's no school tomorrow!", "Tomorrow's school schedule is empty. There's no school!", "Good news travels fast: no school tomorrow!", "Guess who's off tomorrow? You are! No school!", "The school doors stay closed tomorrow. No school!"],
  late: ["Heads up for tomorrow: school has a late start!", "Tomorrow you get a slow morning. School has a late start!", "Set tomorrow's clock a little later. School has a late start!", "A little birdie says school has a late start tomorrow!", "Extra pillow time tomorrow! School has a late start!", "School has a late start tomorrow, so there's time for pancakes!", "Tomorrow's first bell is running behind. School has a late start!", "Tomorrow, school starts late! Even the bus gets to snooze!"],
  early: ["Heads up for tomorrow: school lets out early!", "Tomorrow is a short one. School lets out early!", "School lets out early tomorrow!", "Tomorrow's school day got a haircut. School lets out early!", "Quick note about tomorrow: school lets out early!", "Tomorrow you're out of school early!", "The last bell comes early tomorrow!", "A shorter school day tomorrow! School lets out early!"],
};
/** Something further off: {what} "there's no school", {day} "on Friday". */
export const SCHOOL_AHEAD: readonly string[] = [
  "Mark your calendars: {what} {day}!", "Looking ahead: {what} {day}!", "Circle it in red: {what} {day}!", "Coming up on the school calendar: {what} {day}!", "Save the date: {what} {day}!", "I peeked at the school calendar, and {what} {day}!", "Write this one down: {what} {day}!", "Here's something to look forward to: {what} {day}!",
];

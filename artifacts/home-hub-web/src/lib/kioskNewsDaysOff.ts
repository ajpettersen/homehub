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
      "Winter break starts today. You earned it.",
      "Winter break is here, and this is day one.",
      "Leading off this morning: winter break begins today.",
      "Day one of winter break. The whole thing is still ahead of you.",
      "It's the first day of winter break. Pace yourselves.",
    ],
    middle: [
      "Winter break rolls on.",
      "Still winter break. The backpacks remain on injured reserve.",
      "It's winter break, and the alarm clocks have been benched.",
      "Winter break update: still going, still undefeated.",
      "Another day of winter break is on the board.",
      "The school parking lot is empty. It's winter break.",
      "Winter break continues. Use the ice time wisely.",
      "No bell schedule today. It's winter break.",
      "It's winter break. Bedhead is considered business casual.",
      "The streak continues. It's another winter break day.",
      "Your locker is all alone today. It's winter break.",
      "Winter break, folks. No quizzes, except the one on this show.",
      "We're still in winter break, and nobody's filed a complaint.",
      "It's a winter break day. What you do with it is up to you.",
      "Checking the school wire. Quiet as expected. It's winter break.",
      "Winter break is still in session, which is the opposite of school.",
      "It's winter break. Even the hall monitors are off duty.",
      "Winter break again today. I never get tired of saying it.",
      "Free skate, all day. It's winter break.",
      "Winter break is still on. I confirmed it with two sources.",
    ],
    last: [
      "It's the last day of winter break. Finish strong.",
      "Winter break is down to its final day. Make it count.",
      "Final period of winter break, folks. Empty the tank.",
      "This is the last day of winter break. No regrets.",
      "Winter break wraps up today. Do the thing you've been putting off.",
    ],
  },
  spring: {
    first: [
      "Spring break starts today.",
      "Day one of spring break. Nicely done getting here.",
      "Spring break is officially underway.",
      "The calendar confirms it: spring break begins today.",
    ],
    middle: [
      "Spring break continues.",
      "Still spring break. No complaints from this desk.",
      "It's another day of spring break. Get outside if you can.",
      "Spring break is in full swing.",
      "The classrooms are quiet. It's spring break.",
      "Spring break, folks. Good ideas are welcome.",
      "Another spring break day on the board.",
      "It's spring break. Your pencil is resting comfortably.",
      "Spring break update: ahead of schedule on fun.",
      "No bells today. It's spring break.",
      "We're still in spring break, and morale is high.",
    ],
    last: [
      "Last day of spring break. Finish it well.",
      "Spring break ends with today, so spend it on something good.",
      "Final day of spring break. Make it a highlight.",
      "Spring break wraps up today. Go out on a win.",
    ],
  },
  break: {
    first: [
      "The break starts today. Well earned.",
      "Day one of the school break.",
      "It's official. The school break begins today.",
      "First day of the break. Plan it like a pro.",
      "School break is underway, and this is the opening day.",
    ],
    middle: [
      "The school break continues.",
      "Still on break. The backpacks haven't been seen in days.",
      "We're in the middle of the break, right where you want to be.",
      "Another day of the break is on the board.",
      "The break is still on. No further details needed.",
      "It's a break day. Spend it on something you'll remember.",
      "Break report: going well. Very well.",
      "The hallways are empty. It's still break.",
      "The break rolls on, and the bell schedule doesn't.",
      "Your desk is holding your place. It's still break.",
      "More break today. You'll get no argument from me.",
    ],
    last: [
      "It's the last day of the break. Use all of it.",
      "The break ends with today. Finish strong.",
      "Final day of the break, folks. Make it a good one.",
      "Last day of the break. What haven't you done yet?",
      "One day of break left, and you're looking at it.",
    ],
  },
};

/** One kind of day off, wherever it falls. */
export const REASON_LINES: Readonly<Record<"holiday" | "teacher" | "snow" | "long", readonly string[]>> = {
  holiday: [
    "It's a holiday, so there's no school today.",
    "No school today for the holiday.",
    "The school calendar has today marked as a holiday. No school.",
    "Happy holiday, everybody. School is closed.",
    "Today's class schedule has been cleared for the holiday.",
    "It's a school holiday. Look up why. It'll make you interesting at dinner.",
    "Schools are closed for the holiday today.",
    "A holiday on the calendar means no school today.",
    "Holiday rules are in effect. No school.",
    "It's a holiday. The bell gets a rest, and so do you.",
    "Holiday today, no school. That's a clean win.",
  ],
  teacher: [
    "No school for students today. The teachers are in there working.",
    "It's a teacher work day, so students are off.",
    "Teachers are planning today, and you're not. No school.",
    "No school today. The teachers are having a film session.",
    "It's a teacher day. They practice, you rest.",
    "Students are off today while the teachers do their training.",
    "Teachers are at school today, and students aren't. Say thanks next time.",
    "No school for kids today. Even coaches need practice.",
    "A teacher work day means a day off for students.",
    "Your teachers are studying today. No school for you.",
    "Teachers in, students out. No school today.",
  ],
  snow: [
    "School is closed. It's a snow day.",
    "It's official. We have a snow day.",
    "Snow day. The two best words in this business.",
    "Breaking news, and it's confirmed: snow day.",
    "The snow won. It's a snow day.",
    "Cancel the quiz. It's a snow day.",
    "It's a snow day. Somebody's shovel is about to earn its keep.",
    "Weather delay, all day long. It's a snow day.",
    "Winter called the play, and it's a snow day.",
    "Snow day. I've been waiting all season to say that.",
    "No school today, courtesy of the weather. It's a snow day.",
  ],
  // A Saturday or a Sunday next to a school day off.
  long: [
    "It's a long weekend. Extra innings, basically.",
    "This weekend goes to overtime. It's a long one.",
    "Long weekend, folks. Manage the clock.",
    "It's a long weekend, which is the correct length.",
    "The weekend got a contract extension. It's a long one.",
    "Good news for the weekend fans. This one has an extra day.",
    "We've got a long weekend on our hands.",
    "It's a long weekend. No need to cram it all into one afternoon.",
    "Bonus day alert. It's a long weekend.",
  ],
};
/** No reason given: true on any weekday without school. */
export const ANY_DAY_OFF: readonly string[] = [
  "There's no school today.",
  "No school today. The day is yours to run.",
  "Checking the school schedule. There isn't one. No school today.",
  "It's a day off from school.",
  "No school today, and yes, we double-checked.",
  "School is closed today. Plan accordingly.",
  "It's a no-school day. You're the head coach of this one.",
  "The school calendar says no school today.",
  "Today's attendance: not required. No school.",
  "No bells, no hallway passes, no school today.",
  "There's no school today. Use your powers for good.",
  "Class is not in session today, and that's official.",
  "No school today. Make it worth telling somebody about.",
  "Your backpack has a bye today. No school.",
  "School's off today. What's the plan?",
  "No school on the schedule today.",
  "You heard correctly. No school today.",
  "Open ice today. There's no school.",
];

/** Something to do, for a day off's weather. `snow`: only with snow on the ground; `wet`: only when rain is really expected. */
export const DAY_OFF_IDEAS: Readonly<Record<"snow" | "cold" | "wet" | "warm" | "any", readonly string[]>> = {
  snow: [
    "There's snow on the ground, so build a fort with an actual blueprint.",
    "Snow outside. I say two teams, two forts, and a treaty by lunch.",
    "Build a snowman with a full equipment list. Mine wears shoulder pads.",
    "Go build a sledding course with a real finish line. Time every run.",
    "Snow project: a luge track. I'll be the safety inspector.",
    "Snowball accuracy contest. Pick a tree, ten throws each, keep score.",
    "Use the snow to build a chair. I built one, and it's my best work.",
    "Find animal tracks in the snow and figure out who made them.",
    "Snow football. Two-hand touch, soft landings, no excuses.",
    "Try building an igloo. Everybody thinks they can. Nobody can.",
    "Shovel the neighbor's walk before they notice. That's a legend move.",
    "Make a snow sculpture good enough that people can guess what it is.",
    "Obstacle course in the snow. I hold the record, and the record is bad.",
    "Snow archery without the bow. So, throwing. Best of ten.",
    "Design a snowball launcher on paper first. Then ask a grown-up.",
    "Build the tallest snow tower you can, then measure it.",
    "Capture the flag in the snow. I've never captured one, but I believe.",
    "Somebody get a photo of a snowflake up close. It's harder than it looks.",
    "Snow angels are fine. A snow angel hockey team is better.",
  ],
  cold: [
    "It's cold out, so it's tournament day. Pick a game, make a bracket.",
    "Cold day. Teach yourself one card trick by dinner.",
    "It's freezing, so invent a board game and make me the villain.",
    "Cold day plan: paper airplanes, distance contest, official measurements.",
    "Too cold for me. I'm writing a comic about a rookie who's always right.",
    "Chess tournament. Loser has to say good game and mean it.",
    "It's cold, so learn to cook one thing. Eggs count. Ask a grown-up.",
    "Build a marble run that takes longer than ten seconds. I'll wait.",
    "Cold day assignment: read one chapter past where you meant to quit.",
    "Domino run. One hundred pieces, no sneezing.",
    "Indoor mini golf with cups and books. Nine holes, keep a scorecard.",
    "It's cold. Draw a floor plan for your dream hideout.",
    "Shoot a short movie. My agent is standing by.",
    "Cold day. Challenge a grown-up to the game they brag about.",
    "Build the tallest tower you can out of only paper and tape.",
    "Learn the alphabet in Morse code. Then complain about chores in it.",
    "Write a sports broadcast of somebody making a sandwich.",
    "It's cold, so start a mystery and see who can finish the story.",
    "Cold hands, hot take: puzzles are a contact sport.",
  ],
  wet: [
    "Rain is coming, so it's a tournament day. Make a bracket.",
    "Rain day plan: paper airplanes, longest flight wins.",
    "Rain on the way. Good day to learn one card trick.",
    "Rainy day project: a marble run through at least two rooms.",
    "With rain coming, somebody should finally beat a grown-up at chess.",
    "Rain means film study. Pick a movie and review it like a critic.",
    "Rainy day. Invent a sport that works in a hallway.",
    "Rain coming in. Build a boat out of foil and see how many coins it holds.",
    "Rain delay activity: domino run, no sneezing.",
    "It's going to rain. Write chapter one of something.",
    "Rain in the forecast, so learn to cook one thing. Ask a grown-up.",
    "Rainy day record attempt: tallest paper tower in the state.",
    "Rain today. Broadcast the raindrops on the window like it's a race.",
    "Rain's coming. Draw your dream stadium, snack stands first.",
    "Rainy day challenge: one hour, no screens, best project wins.",
    "With this rain, I'm designing a better umbrella. Mine has cup holders.",
    "Rain is a good excuse for a book you can't put down.",
    "Rainy day. Somebody there owes somebody a rematch.",
  ],
  warm: [
    "It's nice out. Pick two teams and settle something.",
    "Get outside today. Set a personal record at anything.",
    "Good weather for a bike ride with an actual destination.",
    "Backyard Olympics. Five events, and somebody has to judge fairly.",
    "It's a good day to throw a ball until the light's gone.",
    "Outside today, everybody. The couch will still be there.",
    "Set up a cornhole league. I'll need a uniform.",
    "Good day for a hike. I'll carry the sandwiches. Only the sandwiches.",
    "Go learn a new trick on something with wheels. Helmet on.",
    "Find a hill and a timer. Beat your own time.",
    "Wiffle ball. Ghost runners allowed. Arguing limited to five minutes.",
    "Chalk a full court on the driveway and play to eleven.",
    "It's a perfect day to get good at frisbee. I'm told it's all wrist.",
    "Eat lunch outside like civilized athletes.",
    "Build an obstacle course and make a grown-up go first.",
    "Good weather for a photo safari. Three birds, one bug, no zoom.",
    "Capture the flag. I recommend a decoy. I am usually the decoy.",
    "Wash a car, charge a fair price, start an empire.",
  ],
  any: [
    "Pick one thing today and get noticeably better at it.",
    "Make a bracket for the greatest snack of all time. Defend your picks.",
    "Beat a personal record today. Any record. I'm chasing longest sit.",
    "Invent a game with exactly three rules. Two rules is chaos.",
    "Interview a grown-up like a reporter. Ask what they got in trouble for.",
    "Draft a fantasy team of family members. I'd go early.",
    "Build something that didn't exist this morning.",
    "Do somebody a favor and don't take credit. It's the hardest play there is.",
    "Learn five words in another language. I know one, and it's taco.",
    "Write a scouting report on yourself. Be honest about the weaknesses.",
    "Design a machine that solves a really small problem.",
    "Learn to do one thing with your other hand. Mine is waving.",
    "Come up with a team name, a logo, and a sport, in that order.",
    "Make a map of the neighborhood from memory. Then check it.",
    "Start a debate at lunch. Mine is that soup is a drink.",
    "Take something apart that a grown-up says you can take apart.",
    "Pick the five best movies ever and be ready to argue.",
    "Time capsule. Put in a note to yourself, and hide it well.",
  ],
};

/** School tomorrow, at the end of an ordinary weekend. */
export const SCHOOL_TOMORROW: readonly string[] = [
  "School is back tomorrow, so pack the bag tonight.",
  "Heads up, it's a school night.",
  "Tomorrow is a school day. Get ahead of it.",
  "School tomorrow. Lay the gear out tonight like a pro.",
  "The first bell rings again tomorrow. School's on.",
  "Back to school tomorrow. Finish the weekend strong.",
  "One reminder before the weekend wraps up: school tomorrow.",
  "School tomorrow. Anything due? Now's the time to find out.",
  "It's back to the regular season tomorrow. School's on.",
];

/** Which list a reason has: a break's own, a reason's own, or none ("summer" is only said on its first and last day). */
export function breakLines(reason: DayOffReason | "long" | null, place: BreakPlace | null): readonly string[] | null {
  if (reason === "summer") return place === "first" ? ["It's the first day of summer vacation. Well played."] : place === "last" ? ["It's the last day of summer vacation. Finish strong."] : null;
  if (reason === "winter" || reason === "spring" || reason === "break") return place ? BREAK_LINES[reason][place === "only" ? "middle" : place] : BREAK_LINES[reason].middle;
  return reason ? REASON_LINES[reason] : ANY_DAY_OFF;
}

/** On a school day, about tomorrow: only when the school calendar says so. */
export const SCHOOL_CHANGES_TOMORROW: Readonly<Record<"off" | "late" | "early", readonly string[]>> = {
  off: [
    "And a scoop: there's no school tomorrow.",
    "One more thing. There's no school tomorrow.",
    "Early word on tomorrow: no school.",
    "Finish strong today, because there's no school tomorrow.",
    "Tomorrow's school schedule is empty. No school.",
    "Good news travels fast: no school tomorrow.",
    "Looking one day ahead, there's no school tomorrow.",
    "School is closed tomorrow. No school, no catch.",
  ],
  late: [
    "Heads up for tomorrow: school has a late start.",
    "Tomorrow you get a slower morning. School has a late start.",
    "Schedule change tomorrow: school has a late start.",
    "School has a late start tomorrow. Adjust the alarm.",
    "You gain some sleep tomorrow. School has a late start.",
    "Late start for school tomorrow. That's found money.",
    "Tomorrow's opening whistle is delayed. School has a late start.",
    "For tomorrow, school starts late. Same effort, later clock.",
  ],
  early: [
    "Heads up for tomorrow: school lets out early.",
    "Tomorrow is a short one. School lets out early.",
    "School lets out early tomorrow.",
    "Schedule change tomorrow: school lets out early.",
    "Quick note on tomorrow: school lets out early.",
    "Tomorrow you're out of school early. Plan the afternoon.",
    "The last bell comes early tomorrow.",
    "A shorter game tomorrow. School lets out early.",
  ],
};
/** Something further off: {what} "there's no school", {day} "on Friday". */
export const SCHOOL_AHEAD: readonly string[] = [
  "Mark your calendars: {what} {day}.",
  "Looking ahead: {what} {day}.",
  "Circle it in red: {what} {day}.",
  "Coming up on the school calendar: {what} {day}.",
  "File this away: {what} {day}.",
  "Advance notice: {what} {day}.",
  "Write this one down: {what} {day}.",
  "Worth knowing now: {what} {day}.",
];

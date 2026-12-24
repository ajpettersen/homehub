// Questions about a pro or college team's games, times, scores, standings or
// TV channel go straight to the online lookup (lib/voiceGames.ts, then
// runVoiceAi's lookupFirst), never the family's own games, fantasy or an
// everyday word. On 2026-12-23 the AI answered "no Wolves game tonight" from
// the family calendar, which never lists the Wolves.
// Run: pnpm --filter @workspace/api-server run test:voice-games
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseVoiceCommand, stripWakeName, voiceNeedsAi, type VoiceAction, type VoiceContext } from "../src/lib/voiceCommands";
import { GAME_QUESTION_MAX, gameQuestion, teamWordsFor, wordsFromName, type SportsTeam } from "../src/lib/voiceGames";
import { DEFAULT_TEAMS } from "../src/lib/kioskTicker";
import { runVoiceAi, systemPrompt, type VoiceAiClient, type VoiceAiContext, type WebLookupOutcome } from "../src/lib/voiceAi";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = (file: string) => readFileSync(path.join(here, "../src", file), "utf8");

let failures = 0;
const pending: Array<Promise<void>> = [];
function check(name: string, fn: () => void | Promise<void>) {
  pending.push((async () => {
    try {
      await fn();
    } catch (err) {
      failures++;
      console.error(`✗ ${name}\n  ${(err as Error).message.split("\n").join("\n  ")}`);
    }
  })());
}

// A household like the owner's: the family's first names (a pet too), the default Minnesota teams.
const HOUSE: VoiceContext = {
  localTime: "18:40",
  weekday: 3,
  familyNames: ["AJ Pettersen", "Emily", "Holden", "Brody", "Daphne", "Biscuit"],
  petNames: ["Biscuit"],
  roomNames: ["Kitchen", "Sport Court"],
  timers: [],
};
const asked = (said: string, context: VoiceContext = HOUSE): VoiceAction => parseVoiceCommand(stripWakeName(said, "Homie"), context);
/** The question to look up, or null when it isn't a game lookup. */
const lookedUp = (said: string, context?: VoiceContext): string | null => {
  const action = asked(said, context);
  return action.type === "sports.lookup" ? action.question : null;
};

// ---------------------------------------------------------------------------
// What gets looked up

check("the asks from the task, word for word, with the team's full name added", () => {
  const expected: Array<[string, string]> = [
    ["Is there a Wolves game tonight?", "Is there a Wolves game tonight? (Minnesota Timberwolves)"],
    ["When do the Vikings play?", "When do the Vikings play? (Minnesota Vikings)"],
    ["What time is the Twins game?", "What time is the Twins game? (Minnesota Twins)"],
    ["Did the Wild win?", "Did the Wild win? (Minnesota Wild)"],
    ["Who won the Wolves game?", "Who won the Wolves game? (Minnesota Timberwolves)"],
    // No team: what was said, as is.
    ["What channel is the game on?", "What channel is the game on?"],
    ["Who won the Super Bowl?", "Who won the Super Bowl?"],
    // The wake name is off the front; a full name already said isn't added again.
    ["Homie, is there a Wolves game tonight?", "is there a Wolves game tonight? (Minnesota Timberwolves)"],
    ["What channel is the Minnesota Wild game on?", "What channel is the Minnesota Wild game on?"],
    ["Did the Golden Gophers win?", "Did the Golden Gophers win? (Minnesota Golden Gophers)"],
  ];
  for (const [said, question] of expected) assert.equal(lookedUp(said), question, said);
});

const LOOKUPS = [
  // Games, times and opponents.
  "who are the Vikings playing", "who do the Vikings play on Christmas", "who are the Wolves playing tonight",
  "do the Wolves play tonight", "are the Wild playing tonight", "when's the next Vikings game", "when is the next T-Wolves game",
  "what time does the Wild game start", "how long until the Vikings game", "when are the Vikings on", "what time are the Wolves on tonight",
  "is the Vikings game at home", "was the Vikings game cancelled", "is the Lynx game on", "Are the Twins playing tonight?",
  "who do the Gophers play Saturday",
  // Scores and results.
  "what's the score of the Wild game", "what's the Wolves score", "Wolves score", "score of the Wild game", "how did the Vikings do",
  "how did the Wolves do last night", "are the Wolves winning", "how many points did the Wolves score", "did the Timberwolves win last night",
  "did the Gophers win", "Did the Twins win?", "how much time is left in the Wolves game",
  "who won the Wolves game and what was the score", "what's the score of the Vikings game and who's winning",
  // Standings and the season.
  "what's the Wild's record", "what's the Wolves record this year", "are the Vikings in the playoffs", "are the Vikings in first place",
  "what place are the Wild in", "how are the Vikings doing", "how many games have the Wolves won this season", "how many points do the Wild have",
  "Vikings schedule", "what's the Vikings schedule",
  // Where it's on.
  "is the Vikings game on TV", "is the Vikings game on the radio", "where can I watch the Wild game", "is the game on TV",
  "when do the Wolves play next and what channel", "can we get the Wolves game on TV",
  // Asked other ways.
  "can you tell me if the Vikings won", "tell me who won the Vikings game", "check the Wolves score", "I wonder if the Vikings won",
  // Big games with no team.
  "who is playing in the Super Bowl", "what time does the Super Bowl start", "when is the Super Bowl", "what channel is the Super Bowl on",
  "who won the Stanley Cup", "who won the World Series",
];

check("games, times, opponents, scores, results, standings and channels are looked up", () => {
  for (const said of LOOKUPS) {
    const action = asked(said);
    assert.equal(action.type, "sports.lookup", `${said} → ${JSON.stringify(action)}`);
    // Always through the AI step's lookup (its caps, filler and moderation), never a fixed answer.
    assert.equal(voiceNeedsAi(action, said), true, said);
    // What was said, so the lookup answers exactly that (plus which team "the Wolves" is).
    assert.ok((action as { question: string }).question.startsWith(stripWakeName(said, "Homie")), said);
  }
});

// ---------------------------------------------------------------------------
// What never is

check("the family's own games, practices and plans are never looked up", () => {
  for (const said of [
    "what time is Holden's hockey game", "when's Daphne's practice", "is Holden's game on TV", "what time is Emily's game",
    "how's Liam's team doing", "when is Liam's game", "what time is our game", "when do we play the Wolves",
    "are we going to the Wild game", "when do we need to leave for the Wolves game", "what should I wear to the Wild game",
    "is it cold at the Vikings game", "can we watch the Vikings game", "what time is the hockey tournament",
    "when is the Wolves practice", "what time is Brody's Wild game", "is there a hockey game tonight",
  ]) assert.equal(lookedUp(said), null, said);
  // A family member's name anywhere makes it the family's.
  assert.equal(lookedUp("did Holden see the Wild win"), null);
});

check("fantasy questions stay fantasy", () => {
  for (const [said, topic] of [
    ["How's Holden's team doing?", "fantasy"], ["how many points does my team have", "fantasy"],
    ["what's the score in my fantasy league", "fantasy"], ["who's winning Daphne's game", "fantasy"],
    ["how's fantasy football going", "fantasy"],
  ] as const) {
    const action = asked(said);
    assert.equal(action.type, "read", `${said} → ${JSON.stringify(action)}`);
    assert.equal((action as { topic: string }).topic, topic, said);
  }
  assert.equal(lookedUp("did the Vikings win my fantasy matchup"), null);
});

check("everyday words: wild rice, the twins, a board game, wolves and gophers the animals, Vikings in history", () => {
  for (const said of [
    "is there wild rice in the soup", "can we have wild rice tonight", "what time is the wild robot playing", "is Wild Kratts on TV",
    "what channel is Wild Kratts on", "are the twins asleep", "what time is the twins' recital", "did the twins win their game",
    "the twins have a game at 5", "did the twins win", "how are the twins", "what game should we play", "can we play a game",
    "who won the game", "is the game over", "what time is the game", "do wolves live in Minnesota",
    "what time do the wolves at the zoo eat", "how do I get rid of gophers in the yard", "where did the Vikings come from",
    "did the Vikings win battles", "tell me about the Vikings", "what's the Vikings fight song",
  ]) assert.equal(lookedUp(said), null, said);
});

check("history, rules and predictions are the AI's (it knows them, or should say it can't know)", () => {
  for (const said of [
    "how many Super Bowls have the Vikings won", "who won the 1987 World Series", "how long is a hockey game", "how long is a Vikings game",
    "how many games do the Wolves play in a season", "will the Vikings win tonight", "do you think the Wolves will win",
    "what are the odds the Wild win", "who's the Vikings quarterback", "how many teams make the NFL playoffs",
  ]) assert.equal(lookedUp(said), null, said);
});

check("the screen's other jobs keep their phrases", () => {
  assert.equal(asked("remind me to watch the Vikings game at 7").type, "reminder.add");
  assert.equal(asked("can we get Vikings snacks for the game").type, "grocery.ask");
  // A request with something to do joined on is still one thing at a time.
  assert.equal(asked("what time is the Vikings game and set a timer for 10 minutes").type, "refused");
  // A command isn't a question.
  assert.notEqual(asked("put on the Wolves game").type, "sports.lookup");
  assert.notEqual(asked("play the Vikings fight song").type, "sports.lookup");
  assert.notEqual(asked("record the Vikings game").type, "sports.lookup");
});

check("a follow-up (heard without the name, maybe the TV) is the AI's to decide", () => {
  for (const said of ["did the Wild win", "is there a Wolves game tonight", "what channel is the game on"]) {
    assert.equal(lookedUp(said, { ...HOUSE, followUp: true }), null, said);
  }
});

check("too long to be one plain question: the AI's", () => {
  const long = `did the Wild win ${"and was it a good game ".repeat(6)}`.trim();
  assert.ok(long.length > GAME_QUESTION_MAX);
  assert.equal(lookedUp(long), null);
  assert.equal(gameQuestion("did the wild win", "did the Wild win", { asks: true }), "did the Wild win (Minnesota Wild)");
  assert.equal(gameQuestion("", "", { asks: true }), null);
});

// ---------------------------------------------------------------------------
// The teams: the household's Sports news list, else the default Minnesota teams

check("each default team has its words, and the Gophers' three leagues are one team", () => {
  const words = teamWordsFor(undefined);
  assert.deepEqual(words.map(team => team.full), [...new Set(DEFAULT_TEAMS.map(team => team.name))]);
  for (const team of DEFAULT_TEAMS) {
    const [own] = teamWordsFor([team]);
    assert.equal(own?.full, team.name, `${team.league} ${team.id}`);
    assert.ok(own!.names.length + own!.common.length > 0);
  }
  // The table's own nicknames, beyond what a name alone gives.
  assert.ok(teamWordsFor([DEFAULT_TEAMS[0]!])[0]!.names.includes("vikes"));
  assert.ok(teamWordsFor([DEFAULT_TEAMS[3]!])[0]!.names.includes("t wolves"));
  assert.ok(teamWordsFor([DEFAULT_TEAMS[2]!])[0]!.strict);
  for (const [said, full] of [
    ["did the Vikes win", "Minnesota Vikings"], ["did the Timberwolves win", "Minnesota Timberwolves"],
    ["did the T-Wolves win", "Minnesota Timberwolves"], ["did the Golden Gophers win", "Minnesota Golden Gophers"],
  ]) assert.equal(lookedUp(said), `${said} (${full})`);
});

check("a household that doesn't follow a team: its name is an everyday word", () => {
  const noWolves: SportsTeam[] = DEFAULT_TEAMS.filter(team => team.league !== "nba");
  assert.equal(lookedUp("is there a Wolves game tonight", { ...HOUSE, sportsTeams: noWolves }), null);
  assert.ok(lookedUp("did the Wild win", { ...HOUSE, sportsTeams: noWolves }));
  // No teams at all: only big games with no team.
  assert.equal(lookedUp("did the Wild win", { ...HOUSE, sportsTeams: [] }), null);
  assert.equal(lookedUp("when is the Super Bowl", { ...HOUSE, sportsTeams: [] }), "when is the Super Bowl");
});

check("teams added in Settings get words from their names", () => {
  const bears: SportsTeam = { league: "nfl", id: "3", name: "Chicago Bears" };
  const sox: SportsTeam = { league: "mlb", id: "2", name: "Boston Red Sox" };
  const united: SportsTeam = { league: "usa.1", id: "17362", name: "Minnesota United FC" };
  const theirs: VoiceContext = { ...HOUSE, sportsTeams: [bears, sox, united] };
  assert.deepEqual(wordsFromName("Chicago Bears")?.names, ["chicago bears"]);
  assert.deepEqual(wordsFromName("Chicago Bears")?.common, ["bears"]);
  assert.deepEqual(wordsFromName("Boston Red Sox")?.names, ["boston red sox", "red sox"]);
  assert.deepEqual(wordsFromName("Minnesota United FC")?.names, ["minnesota united fc", "minnesota united"]);
  assert.equal(lookedUp("Did the Bears win?", theirs), "Did the Bears win? (Chicago Bears)");
  assert.equal(lookedUp("did the Red Sox win", theirs), "did the Red Sox win (Boston Red Sox)");
  assert.equal(lookedUp("when does Minnesota United play", theirs), "when does Minnesota United play (Minnesota United FC)");
  // The animal, or a team the household doesn't follow.
  assert.equal(lookedUp("do bears hibernate", theirs), null);
  assert.equal(lookedUp("what time do the bears at the zoo eat", theirs), null);
  assert.equal(lookedUp("did the Wild win", theirs), null);
  // Odd entries are skipped.
  assert.deepEqual(teamWordsFor([{ league: "nfl", id: "1", name: "" }, null as unknown as SportsTeam]).length, 0);
});

// ---------------------------------------------------------------------------
// The AI step: looked up first, no model round

const aiContext: VoiceAiContext = {
  dateLabel: "Wednesday, December 23, 2026",
  localTime: "18:40",
  family: ["Emily", "Holden"],
  events: [{ dayLabel: "Today", title: "Holden hockey", start: "5 PM", end: "6 PM", allDay: false, calendar: "Kids" }],
  meals: [],
  chores: [],
  reminders: [],
  weather: null,
  music: { status: "ok", nowPlaying: null, speakers: [], playlists: [] },
  timers: [],
  generalQuestions: true,
  webLookups: true,
};

/** An OpenAI-style voice model that would (wrongly) answer from the calendar; records what it's asked. */
function fakeModel() {
  const seen = { requests: 0, moderation: [] as string[][] };
  const client: VoiceAiClient = {
    responses: {
      async create() {
        seen.requests++;
        return { output: [{ type: "function_call", call_id: "c1", name: "say", arguments: JSON.stringify({ kind: "household", reply: "There's no Wolves game on the calendar tonight." }) }] };
      },
    },
    moderations: {
      async create(body) {
        seen.moderation.push(body.input);
        return { results: body.input.map(() => ({ flagged: false })) };
      },
    },
  };
  return { client, seen };
}

async function lookUp(context: VoiceAiContext, lookupFirst: string | undefined, web: WebLookupOutcome = { kind: "answer", answer: "Yes, the Timberwolves play the Lakers at 7." }) {
  const { client, seen } = fakeModel();
  const questions: unknown[] = [];
  const result = await runVoiceAi(client, "is there a Wolves game tonight", context, [], async () => ({ ok: true, result: "Done." }), {
    lookUpOnline: async question => { questions.push(question); return web; },
    ...(lookupFirst !== undefined ? { lookupFirst } : {}),
  });
  return { result, seen, questions };
}

check("lookupFirst: the pattern's question goes to the lookup as is, the model is never asked", async () => {
  const question = "is there a Wolves game tonight (Minnesota Timberwolves)";
  const { result, seen, questions } = await lookUp(aiContext, question);
  assert.deepEqual(questions, [question]);
  assert.equal(seen.requests, 0);
  assert.equal(result.type, "answer");
  assert.equal(result.reply, "Yes, the Timberwolves play the Lakers at 7.");
  assert.equal(result.web, true);
  assert.equal(result.webWhy, "current");
  assert.equal(result.webResult, "answer");
  assert.equal(result.rounds, 0);
  assert.deepEqual(result.actions, []);
  // The web answer is moderated with what was heard, like any lookup.
  assert.deepEqual(seen.moderation, [["is there a Wolves game tonight", "Yes, the Timberwolves play the Lakers at 7."]]);
});

check("lookupFirst is ignored when lookups can't run: the model answers as usual", async () => {
  for (const context of [{ ...aiContext, webLookups: false }, { ...aiContext, generalQuestions: false }]) {
    const { seen, questions, result } = await lookUp(context, "did the Wild win (Minnesota Wild)");
    assert.equal(seen.requests, 1);
    assert.deepEqual(questions, []);
    assert.equal(result.web, false);
  }
  for (const blank of ["", "   "]) {
    const { seen, questions } = await lookUp(aiContext, blank);
    assert.equal(seen.requests, 1);
    assert.deepEqual(questions, []);
  }
});

check("lookupFirst: a lookup that throws is the usual 'couldn't look that up'", async () => {
  const { client, seen } = fakeModel();
  const result = await runVoiceAi(client, "did the Wild win", aiContext, [], async () => ({ ok: true, result: "Done." }), {
    lookUpOnline: async () => { throw new Error("down"); },
    lookupFirst: "did the Wild win (Minnesota Wild)",
  });
  assert.equal(seen.requests, 0);
  assert.equal(result.type, "refused");
  assert.equal(result.webResult, "failed");
});

// ---------------------------------------------------------------------------
// The prompt and the route

check("the prompt: the family calendar is no proof there's no game", () => {
  const line = "The family calendar rarely lists pro or college games, so never say a team has no game because the household data doesn't show one:";
  const on = systemPrompt(true, true).split("\n").filter(text => text.startsWith(line));
  assert.deepEqual(on, [`${line} look it up.`]);
  for (const prompt of [systemPrompt(true, false), systemPrompt(false, false)]) {
    assert.deepEqual(prompt.split("\n").filter(text => text.startsWith(line)), [`${line} say you can't check that.`]);
  }
});

check("the route: the household's teams, the lookup first, logs without the question", () => {
  const route = src("routes/kioskVoice.ts");
  // The Settings teams, read through the ticker settings and kept a minute, like the family's names.
  assert.match(route, /async function sportsTeamsFor\(scope: KioskScope\)[\s\S]*?FAMILY_FOR_PATTERNS_MS[\s\S]*?getTickerSettings\(scope\.householdId\)/);
  assert.match(route, /sportsTeams: await sportsTeams,/);
  // Only a matched game question is looked up first; its question goes only to runVoiceAi.
  assert.match(route, /const gameLookup = matched\.type === "sports\.lookup" \? matched\.question : null;/);
  const uses = route.split("\n").filter(text => text.includes("gameLookup"));
  assert.deepEqual(uses.map(text => text.trim()), [
    'const gameLookup = matched.type === "sports.lookup" ? matched.question : null;',
    "...(gameLookup !== null ? { lookupFirst: gameLookup } : {}),",
    "...(gameLookup !== null ? { lookupFirst: true } : {}),",
  ]);
  // When the AI step can't run (its cap, or its data didn't load): the usual "can't answer", never a false wake.
  assert.match(route, /case "sports\.lookup":\s*\n\s*\/\/[^\n]*\n\s*return \{ action: \{ type: "refused" \}, reply: AI_UNAVAILABLE_REPLY, ok: false \};/);
  // The pattern module is pure: no database, no AI.
  const games = src("lib/voiceGames.ts").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.deepEqual([...games.matchAll(/from "([^"]+)"/g)].map(match => match[1]), ["./kioskTicker"]);
  assert.doesNotMatch(src("lib/kioskTicker.ts"), /^import (?!type )[^\n]*@workspace\/db/m, "kioskTicker only imports types from the database package");
});

await Promise.all(pending);
if (failures > 0) {
  console.error(`\n${failures} voice game check(s) failed.`);
  process.exit(1);
}
console.log("voice game tests passed");

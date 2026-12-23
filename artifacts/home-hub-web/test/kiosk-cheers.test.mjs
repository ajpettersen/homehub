// Homie's cheers at the wall screen (lib/kioskCheers.ts); the server's side is test:voice-cheers.
import assert from "node:assert/strict";
import {
  CHEERS_A_DAY, CHEER_GAP_MS, CHEER_OPENERS, HYPE_CHEER_SETS, cheer, cheerAllowed, cheerLine, cheerName, cheerSaid, cheerTurn, onCheer, readCheerLog,
} from "../src/lib/kioskCheers.ts";

assert.equal(cheerLine([{ name: "Holden Pettersen", stars: 10 }], 0), "Nice job, Holden! Ten stars.");
assert.equal(cheerLine([{ name: "Emma", stars: 1 }], 0.2), "Great work, Emma! One star.");
assert.equal(cheerLine([{ name: "Emma", stars: 0 }], 0), "Nice job, Emma!");
// Batched: names once each, stars added up.
assert.equal(cheerLine([{ name: "Holden", stars: 10 }, { name: "Emma", stars: 15 }, { name: "Holden", stars: 0 }], 0.4), "Way to go, Holden and Emma! Twenty-five stars.");
assert.equal(cheerLine([{ name: "A", stars: 1 }, { name: "B", stars: 1 }, { name: "C", stars: 1 }], 0), "Nice job, A, B and C! Three stars.");
// Too many names, or one that isn't plain, is "everyone".
assert.equal(cheerLine(["A", "B", "C", "D", "E"].map(name => ({ name, stars: 0 })), 0), "Nice job, everyone!");
assert.equal(cheerLine([{ name: null, stars: 5 }], 0.99), "High five, everyone! Five stars.");
assert.equal(cheerLine([{ name: "<b>x</b>", stars: 0 }], 0), "Nice job, everyone!");
assert.equal(cheerLine([{ name: "Sam", stars: 150 }], 0), "Nice job, Sam! 150 stars.");
assert.equal(cheerLine([{ name: "Sam", stars: 40 }], 0), "Nice job, Sam! Forty stars.");
assert.equal(cheerLine([], 0), null);
assert.equal(cheerName("O'Brien"), "O'Brien");
assert.equal(cheerName("x.y"), null);
// Every opener is reachable.
assert.deepEqual(new Set(CHEER_OPENERS.map((_, i) => cheerLine([{ name: "Sam", stars: 0 }], (i + 0.5) / CHEER_OPENERS.length).split(",")[0])), new Set(CHEER_OPENERS));

// Hype (Homie's style "Hype announcer"): the season's sets, ending "!".
const hype = (events, turn, sets) => { const { words, pick } = cheerTurn("hype", sets, turn); return cheerLine(events, pick, words); };
assert.equal(hype([{ name: "Holden", stars: 10 }], 0, ["football-skol"]), "Skol! Touchdown, Holden! Ten stars!");
assert.equal(hype([{ name: "Daphne", stars: 1 }], 0, ["christmas"]), "Ho ho ho, Daphne! One star!");
assert.equal(hype([{ name: "Daphne", stars: 0 }], 0, ["hockey"]), "Goal, Daphne!");
assert.equal(hype([{ name: null, stars: 5 }], 0, []), "What a play, everyone! Five stars!", "no sets: the general set");
assert.equal(hype([{ name: "Sam", stars: 2 }], 0, ["nope"]), "What a play, Sam! Two stars!", "unknown ids: the general set");
// Several sports in season take turns, then each set's lines take turns.
const sets = ["football-skol", "hockey", "basketball"];
assert.deepEqual([0, 1, 2, 3].map(turn => hype([{ name: "Sam", stars: 0 }], turn, sets)),
  ["Skol! Touchdown, Sam!", "Goal, Sam!", "Swish, Sam!", "Skol! What a catch, Sam!"]);
// Every line of a set is reachable through the day.
const christmas = new Set(Array.from({ length: 12 }, (_, turn) => hype([{ name: "Sam", stars: 0 }], turn, ["christmas"]).split(",")[0]));
assert.deepEqual(christmas, new Set(HYPE_CHEER_SETS.christmas));
// Calm is unchanged by any of it.
assert.deepEqual(cheerTurn("calm", ["christmas"], 2), { words: { openers: CHEER_OPENERS, end: "." }, pick: 2.5 / CHEER_OPENERS.length });
assert.equal(cheerLine([{ name: "Holden", stars: 10 }], cheerTurn("calm", [], 0).pick, cheerTurn("calm", [], 0).words), "Nice job, Holden! Ten stars.");
assert.equal(cheerTurn("whatever", ["hockey"], 0).words.end, ".", "anything but hype is calm");

// One a minute, 30 a day, fresh each day.
const day = "2026-12-15";
assert.equal(cheerAllowed(null, day, 0), true);
let log = cheerSaid(null, day, 1_000);
assert.equal(cheerAllowed(log, day, 1_000 + CHEER_GAP_MS - 1), false);
assert.equal(cheerAllowed(log, day, 1_000 + CHEER_GAP_MS), true);
log = { day, count: CHEERS_A_DAY, lastAt: 0 };
assert.equal(cheerAllowed(log, day, 10 * CHEER_GAP_MS), false);
assert.equal(cheerAllowed(log, "2026-12-16", 0), true);
assert.equal(cheerSaid(log, "2026-12-16", 5).count, 1);
assert.deepEqual(readCheerLog(JSON.stringify({ day, count: 2, lastAt: 3 })), { day, count: 2, lastAt: 3 });
assert.equal(readCheerLog("nope"), null);
assert.equal(readCheerLog(JSON.stringify({ day: 1 })), null);

const heard = [];
const off = onCheer(event => heard.push(event));
cheer({ name: "Sam", stars: 3 });
off();
cheer({ name: "Sam", stars: 3 });
assert.deepEqual(heard, [{ name: "Sam", stars: 3 }]);
console.log("kiosk cheers: ok");

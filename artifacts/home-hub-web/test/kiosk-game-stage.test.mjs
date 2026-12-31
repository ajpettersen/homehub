// The pregame show's cartoon stage (src/lib/kioskGameStage.ts) and the one-day sample (src/lib/kioskHypeSample.ts):
// who's talking, what a mouth does, the desk's name, colours that can be read, and that the stage never ends its own
// show while everything that should still does.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    return next(specifier, context);
  },
});
const {
  STAGE_FLOORS, STAGE_NAMES, TEAM_COLOURS, gameStage, mouthFor, mouthPattern, networkName, pennyProp, stageCamera, stageColours, stageDown, stageJump, stageLine, stageQuiet, stageUp,
} = await import("../src/lib/kioskGameStage.ts");
const { overlayOverShow, overlayUp } = await import("../src/lib/kioskCelebrate.ts");
const { chantGame, chantKey, chantedLately, chantMemoryAfter, readChantMemory } = await import("../src/lib/kioskGameChant.ts");
const { arrivedLately, gamePill, hypeCovered, hypePlaysLeft, hypeQuietsChant, hypeShowLines, readHypeMemory, skolRounds, hypeSounds } = await import("../src/lib/kioskGameHype.ts");
const { HYPE_SAMPLE, SAMPLE_CARD_MS, SAMPLE_ENDS_AT, SAMPLE_PLAYS, SAMPLE_SHOW, hypeSampleOpen, readSamplePlays, samplePlaysLeft, samplePopup } = await import("../src/lib/kioskHypeSample.ts");
const { popupOrder } = await import("../src/lib/kioskPopups.ts");
const source = path => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

// ── What's on stage ──
{
  assert.equal(gameStage().up, false);
  assert.equal(stageLine({ who: "host", text: "Hi." }), 0, "nothing is shown with no show on");
  assert.equal(gameStage().line, null);
  stageUp({ teamShort: "Vikings", sport: "football" });
  assert.deepEqual(gameStage(), { up: true, teamShort: "Vikings", sport: "football", news: false, line: null, talking: false, rookieIn: false, jumps: 0 });
  const first = stageLine({ who: "host", text: "Welcome!", lineup: true });
  assert.ok(first > 0 && gameStage().talking);
  const second = stageLine({ who: "cohost", text: "Hello." });
  stageQuiet(first);
  assert.equal(gameStage().talking, true, "a line that ends late never quiets the next");
  assert.equal(gameStage().rookieIn, false);
  stageQuiet(second);
  assert.equal(gameStage().talking, false);
  assert.equal(gameStage().line.text, "Hello.", "its words stay until the next line");
  stageLine({ who: "rookie", text: "Hi, Mom!" });
  assert.equal(gameStage().rookieIn, true, "up for his first line");
  stageLine({ who: "host", text: "Bo!" });
  assert.equal(gameStage().rookieIn, true, "and he stays");
  // The drums before "Skol!": the word shows, no mouth moves until it's heard.
  stageLine({ who: "all", text: "Skol!" }, false);
  assert.equal(gameStage().talking, false);
  stageJump();
  assert.equal(gameStage().jumps, 1);
  const last = stageLine({ who: "all", text: "Skol!" });
  stageDown();
  assert.equal(gameStage().up, false);
  stageQuiet(last);
  stageJump();
  assert.equal(stageLine({ who: "host", text: "Late." }), 0);
  assert.deepEqual([gameStage().talking, gameStage().jumps, gameStage().line.text], [false, 1, "Skol!"], "nothing moves once it's over");
  stageUp({ teamShort: "Wild", sport: "hockey" });
  assert.deepEqual([gameStage().line, gameStage().rookieIn, gameStage().jumps], [null, false, 0], "a new show starts clean");
  stageDown();
}

// ── Mouths: they follow the sound, however loud the voice is ──
for (const loud of [0.05, 0.12, 0.3]) {
  let peak = 0;
  const shapes = [];
  for (const share of [1, 1, 0.4, 0.02, 0.9, 0.3, 0]) { const mouth = mouthFor(loud * share, peak); peak = mouth.peak; shapes.push(mouth.shape); }
  assert.deepEqual(shapes, [2, 2, 1, 0, 2, 1, 0], `a voice at ${loud}`);
}
assert.equal(mouthFor(0.005, 0).shape, 0, "hiss isn't talk");
assert.equal(new Set(Array.from({ length: 20 }, (_, i) => mouthPattern(i))).size, 3, "with nothing to measure it still talks");

// ── The camera never moves for the calm, the lineup or "Skol!" ──
const still = "translate(0%, 0%) scale(1)";
assert.equal(stageCamera(null, false), still);
assert.equal(stageCamera({ who: "all", text: "" }, false), still);
assert.equal(stageCamera({ who: "host", text: "", lineup: true }, false), still);
assert.equal(stageCamera({ who: "host", text: "" }, true), still);
assert.equal(new Set(["host", "cohost", "rookie"].map(who => stageCamera({ who, text: "" }, false))).size, 3);

// ── The desk: the family's name from the summary, never written in the repo ──
assert.equal(networkName(" Example "), "Example Sports Network");
for (const none of [null, undefined, "", "  "]) assert.equal(networkName(none), "Family Sports Network");

// ── Colours: words on the panel, the tag and the desk can be read ──
const luminance = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
for (const team of [...Object.keys(TEAM_COLOURS), "Nobody", "constructor", "__proto__"]) {
  const c = stageColours(team);
  for (const colour of Object.values(c)) assert.match(colour, /^#[0-9a-f]{6}$/, team);
  assert.ok(contrast(c.deep, "#ffffff") >= 4.5, `${team}: the words`);
  assert.ok(contrast(c.accent, c.ink) >= 4.5, `${team}: the name tag and the desk`);
  assert.ok(contrast(c.accent, c.deep) >= 4.5, `${team}: the sign`);
}
assert.deepEqual(stageColours("Nobody"), stageColours("constructor"), "any other team: the plain set");
assert.deepEqual(Object.keys(STAGE_FLOORS).sort(), ["baseball", "basketball", "football", "hockey", "other", "soccer"]);
assert.equal(new Set(Object.values(STAGE_NAMES)).size, 4);

// ── The stage is an overlay to everything else, and never ends its own show ──
{
  /** Just enough of a document for the two selectors: elements as lists of attributes. */
  const screen = (...elements) => ({
    querySelector: selector => {
      const parts = [...selector.matchAll(/(:not\()?\[([a-z-]+)\]/g)].map(([, not, name]) => ({ not: !!not, name }));
      return elements.find(attributes => parts.every(({ not, name }) => attributes.includes(name) !== not)) ?? null;
    },
  });
  const stage = ["data-kiosk-overlay", "data-kiosk-stage"];
  const evening = new Date(2026, 11, 28, 19);
  assert.equal(overlayUp(screen(stage)), true, "celebrations, cheers and the chant wait behind it");
  assert.equal(overlayOverShow(screen(stage)), false);
  assert.equal(hypeCovered(evening, overlayOverShow(screen(stage)), false), false, "it doesn't stop its own show");
  assert.equal(hypeCovered(evening, overlayOverShow(screen(stage, ["data-kiosk-overlay"])), false), true, "a ringing timer, the bus, a PIN pad still do");
  assert.equal(hypeCovered(evening, overlayOverShow(screen(stage)), true), true, "a camera too");
  assert.equal(hypeCovered(new Date(2026, 11, 28, 22), false, false), true, "and 10 PM");

  const player = source("components/kiosk/kioskGameHypePlayer.ts");
  assert.ok(!/\boverlayUp\b/.test(player), "the player only asks about overlays that aren't its own");
  const view = source("components/kiosk/KioskGameStageView.tsx");
  assert.match(view, /up \? \{ "data-kiosk-overlay": "", "data-kiosk-stage": "", role: "dialog", "aria-modal": true \} : \{\}/, "held back, and the resting clock stays away, only while it plays");
  // Under everything that ends a show: the bus z-[45], a ringing timer and the PIN pad z-50, a camera z-[400].
  assert.match(view, /fixed inset-0 z-\[43\]/);
  for (const [file, pattern] of [["KioskDepartures", /z-\[45\]/], ["KioskExitPinPad", /data-kiosk-overlay className="fixed inset-0 z-50/]]) assert.match(source(`components/kiosk/${file}.tsx`), pattern);
  assert.match(view, /min-h-16 min-w-36/, "Stop is at least 56 px");
  const art = source("components/kiosk/kioskGameStageArt.tsx");
  // Penny's raised hand is never one finger on its own: open with all five, or closed around a prop.
  const hand = art.slice(art.indexOf("export const PennyArm"), art.indexOf("// ── Big Walt"));
  assert.equal((hand.match(/<path data-finger /g) ?? []).length, 5);
  assert.match(hand, /prop === "wave" \? \(\s*<g data-penny-hand="open">/);
  assert.match(hand, /\{PENNY_PROPS\[prop\]\}/);
  const props = Array.from({ length: 8 }, (_, i) => pennyProp(new Date(2026, 11, 28 + i, 7)));
  assert.equal(props.filter(prop => prop === "wave").length, 4, "a prop every other day");
  assert.deepEqual([...new Set(props)].sort(), ["clipboard", "microphone", "mug", "notes", "wave"]);
  assert.equal(pennyProp(new Date(2026, 11, 28, 6)), pennyProp(new Date(2026, 11, 28, 21)), "the same all day");
  const moves = source("components/kiosk/kioskGameStage.css");
  for (const [name, text] of [["view", view], ["art", art], ["css", moves]]) {
    assert.ok(!/filter|blur|url\(|<image|<video|https?:/i.test(text.replace(/^\s*(\/\/|\*|\/\*).*$/gm, "")), `${name}: no filters, pictures or videos`);
  }
  for (const [, moves] of `${view}\n${source("components/kiosk/kioskGameStage.css")}`.matchAll(/transition:([^};`]+)/g)) for (const part of moves.split(/,(?![^(]*\))/)) assert.match(part.trim(), /^(transform|opacity|none|up \?)/, `only transforms and opacity: ${part}`);
  // Its own download: nothing on Home imports the drawings outright.
  const place = source("components/kiosk/KioskGameStage.tsx");
  assert.match(place, /import type KioskGameStageView from/);
  assert.match(place, /import\("\.\/KioskGameStageView"\)/);
  assert.match(place, /\.catch\(\(\) => \(\{ default: Nothing \}\)\)/, "a failed download never takes the wall screen down");
}

// ── The one-day sample ──
{
  assert.equal(new Date(SAMPLE_ENDS_AT).toISOString(), "2026-12-28T12:00:00.000Z", "6 AM in Chicago on December 28: taken down");
  assert.equal(hypeSampleOpen(SAMPLE_ENDS_AT), false);
  assert.equal(hypeSampleOpen(SAMPLE_ENDS_AT + 40 * 86_400_000), false, "never again");
  const at = hour => new Date(2026, 11, 27, hour).getTime();
  assert.equal(hypeSampleOpen(at(19)), true);
  for (const hour of [22, 23, 0, 5]) assert.equal(hypeSampleOpen(at(hour)), false, `not at ${hour}:00`);
  // Never a game's key, so nothing it does can count as a team's.
  const key = chantKey(HYPE_SAMPLE);
  assert.ok(!key.startsWith("game:"));
  assert.equal(chantGame({ ...HYPE_SAMPLE }).sample, undefined, "the summary can't make one");
  const vikings = chantGame({ teamShort: "Vikings", sport: "football", startsAt: new Date(at(19)).toISOString(), skol: true });
  assert.equal(hypePlaysLeft(readHypeMemory(null), vikings), 3);
  assert.equal(arrivedLately(readHypeMemory(null), vikings, at(18)), false);
  assert.equal(hypeQuietsChant(readHypeMemory(null), vikings, at(18)), false);
  assert.equal(chantedLately(readChantMemory(null), vikings, at(18)), false);
  assert.ok(chantMemoryAfter);
  // Six plays on this screen, counted apart.
  assert.equal(SAMPLE_PLAYS, 6);
  assert.equal(samplePlaysLeft([]), 6);
  assert.equal(samplePlaysLeft(Array(6).fill(1)), 0);
  for (const junk of [null, "", "{", "{}", '["x",null]']) assert.deepEqual(readSamplePlays(junk), []);
  // The whole show: the lineup, all three characters, the drums and "Skol!".
  const lines = hypeShowLines(HYPE_SAMPLE, { kids: ["Ava"], parents: ["Sam"] });
  assert.ok(lines[0].lineup);
  assert.deepEqual([...new Set(lines.map(line => line.role))].sort(), ["cohost", "host", "rookie"]);
  assert.equal(skolRounds(HYPE_SAMPLE), 4);
  assert.equal(hypeSounds(HYPE_SAMPLE).set, "viking");
  const rookieAt = SAMPLE_SHOW.findIndex(line => line.role === "rookie");
  assert.match(SAMPLE_SHOW[rookieAt - 1].text, /Bo Biscuit/, "introduced before he pops up");
  assert.ok(!/\d|tonight|today|tomorrow|sunday|monday|january/i.test(SAMPLE_SHOW.map(line => line.text).join(" ")), "no date or time for the next game");
  // The card, its Stop while it plays, and the pill that brings it back.
  assert.equal(samplePopup(key, false).showMs, SAMPLE_CARD_MS);
  assert.ok(samplePopup(key, true).showMs > 60 * 60_000);
  assert.equal(samplePopup(key, false).silent, true);
  const rain = { key: "rain", kind: "rain", tone: "sky", title: "Rain" };
  const bus = { key: "leave", kind: "leave", tone: "amber", title: "Leave" };
  assert.deepEqual(popupOrder([samplePopup(key, false), rain, bus]).map(item => item.key), ["leave", "rain", key], "never in the way of a pop-up that matters");
  assert.deepEqual(popupOrder([samplePopup(key, true), rain]).map(item => item.key), [key, "rain"], "while it plays, in a game's place");
  assert.equal(gamePill(HYPE_SAMPLE).popupKey, key);
  const hook = source("components/kiosk/useKioskGameChant.ts");
  assert.match(hook, /const gameDue = upNow \|\| !!\(parsed && hypeWindow\(parsed, Date\.now\(\)\) === "open"\);/, "a real game's card always comes first");
  assert.match(hook, /hype\.playing === chantKey\(show\) \? !upNow : !gameDue && hypePlaysLeftNow\(show\) > 0/, "but a show under way finishes");
  assert.match(hook, /const offered = shown \?\? newsNow \?\? sampleNow;\n\s*const also = !shown && newsNow \? sampleNow : null;/, "the news first, and the sample beside it");
  assert.match(hook, /if \(popupKey && playingNow\.current !== null && playingNow\.current !== popupKey\) return;/, "the other card's X doesn't end the show");
  assert.match(source("components/kiosk/kioskGameHypePlayer.ts"), /if \(state\.playing !== null\) stopGameHype\(\);\n\s*const token = \+\+run;/, "starting one ends the other");
}

console.log("kiosk game stage: ok");

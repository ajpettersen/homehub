// Penny Playbook, Big Walt and Bo Biscuit on the gym screen (src/lib/gymCharacters.ts, gymCharacterLines.ts): how
// often they come, never the same one twice in a row, all three once a day when every kid is done, nothing twice
// after a reload, and words that are kind, fixed and the same on the server. Every name here is made up.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    return next(specifier, context);
  },
});
const { ALL_DONE_LINES, CHARACTER_LINES, GYM_CHARACTERS, characterLine, characterSaying, mightBeCharacterLine } = await import("../src/lib/gymCharacterLines.ts");
const { APPEAR_MAX_MS, APPEAR_MS, chooseAppearance, everyKidDone, finishKey, sayAppearance, setCharacterVoice } = await import("../src/lib/gymCharacters.ts");
const { seeded } = await import("../src/lib/kioskCelebrate.ts");
const { listenedForWord, plainText } = await import("../src/lib/showWords.ts");
const { CONGRATS_MS, CONGRATS_WAIT_MS } = await import("../src/lib/gymKids.ts");
const source = path => readFileSync(new URL(path, import.meta.url), "utf8");
const dayOf = n => new Date(Date.UTC(2027, 0, 1 + n, 12)).toISOString().slice(0, 10);

// ── How often, and never the same one twice in a row ──
{
  const random = seeded(7);
  let raw = null, came = 0, last = null;
  const each = { host: 0, cohost: 0, rookie: 0 };
  const lines = new Set();
  const lastLine = {};
  const FINISHES = 12_000;
  for (let i = 0; i < FINISHES; i++) {
    const { appearance, memory } = chooseAppearance({ day: dayOf(Math.floor(i / 3)), name: ["Mia", "Leo", "Will"][i % 3], workout: "Wiggle workout", everyoneDone: false }, raw, random);
    raw = memory;
    if (!appearance) continue;
    came++;
    assert.equal(appearance.who, appearance.speaker);
    assert.notEqual(appearance.who, last, "never the same one twice in a row, not even the next day");
    assert.notEqual(appearance.text.replace(appearance.kid, "_"), lastLine[appearance.who], "nor their last line again");
    last = appearance.who;
    lastLine[appearance.who] = appearance.text.replace(appearance.kid, "_");
    each[appearance.who]++;
    lines.add(lastLine[appearance.who]);
    assert.ok(appearance.text.includes(appearance.kid));
    assert.equal(characterSaying(appearance.text, ["Mia", "Leo", "Will"]), appearance.speaker, "a line the server says, in that voice");
  }
  assert.ok(came / FINISHES > 0.31 && came / FINISHES < 0.36, `about one in three: ${came / FINISHES}`);
  for (const count of Object.values(each)) assert.ok(count / came > 0.3 && count / came < 0.37, JSON.stringify(each));
  assert.equal(lines.size, 18, "every line gets its turn");
}

// ── Decided once: a repeated finish, a reload ──
{
  const always = () => 0;
  const finish = { day: "2027-01-04", name: "Mia", workout: "Hockey legs", everyoneDone: false };
  const first = chooseAppearance(finish, null, always);
  assert.ok(first.appearance);
  assert.equal(chooseAppearance(finish, first.memory, always).appearance, null, "the same finish again");
  assert.equal(chooseAppearance({ ...finish, name: " mia ", workout: "hockey LEGS" }, first.memory, always).appearance, null);
  assert.equal(chooseAppearance({ ...finish, everyoneDone: true }, first.memory, always).appearance, null, "not even as the last one");
  // Nobody came: that's kept too, so trying again can't change it.
  const nobody = chooseAppearance({ ...finish, name: "Leo" }, first.memory, () => 0.99);
  assert.equal(nobody.appearance, null);
  assert.equal(chooseAppearance({ ...finish, name: "Leo" }, nobody.memory, always).appearance, null);
  assert.ok(chooseAppearance({ ...finish, day: "2027-01-05" }, nobody.memory, always).appearance, "tomorrow again");
  assert.ok(!/mia|leo|hockey|confetti/i.test(nobody.memory), "what's kept has no name, workout or line");
  for (const broken of ["", "{", "[]", "7", "{\"decided\":5,\"lines\":3,\"last\":\"mom\"}"]) assert.ok(chooseAppearance(finish, broken, always).appearance, broken);
  assert.equal(chooseAppearance({ ...finish, name: "<b>" }, null, always).appearance, null, "a name the server won't say");
  assert.equal(chooseAppearance({ ...finish, name: "Mia Example" }, null, always).appearance.kid, "Mia", "first name only");
}

// ── All three: when every kid is done, once a day ──
{
  const never = () => 0.999;
  const finish = { day: "2027-01-04", name: "Mia", workout: "A", everyoneDone: true };
  const all = chooseAppearance(finish, null, never);
  assert.equal(all.appearance.who, "all", "always, whatever the odds");
  assert.ok(ALL_DONE_LINES[all.appearance.speaker].includes(all.appearance.text));
  assert.equal(chooseAppearance({ ...finish, name: "Leo" }, all.memory, never).appearance, null, "a workout added later: not again today");
  assert.notEqual(chooseAppearance({ ...finish, name: "Leo" }, all.memory, () => 0).appearance.who, "all");
  assert.equal(chooseAppearance({ ...finish, day: "2027-01-05" }, all.memory, never).appearance.who, "all");

  const card = (kidName, name, finished) => ({ kidName, name, finished });
  const heard = (...pairs) => new Set(pairs.map(([kid, workout]) => finishKey(kid, workout)));
  assert.equal(everyKidDone([], heard(["Mia", "A"])), false, "no workouts: nobody to celebrate");
  assert.equal(everyKidDone([card("Mia", "A", false)], heard(["Mia", "A"])), true, "one kid");
  assert.equal(everyKidDone([card("Mia", "A", true), card("Leo", "A", false)], heard(["Mia", "A"])), false);
  assert.equal(everyKidDone([card("Mia", "A", true), card("Leo", "A", false)], heard(["Leo", "A"])), true, "the card shows it a moment later");
  assert.equal(everyKidDone([card("Mia", "A", true), card("Mia", "B", false)], heard(["Mia", "A"])), false, "a kid's second workout counts");
  assert.equal(everyKidDone([card("Mia", "A", false), card("Leo", "A", false)], heard(["Mia", "A"], ["Leo", "A"])), true, "two at once");
}

// ── The words ──
{
  assert.equal(source("../src/lib/gymCharacterLines.ts"), source("../../api-server/src/lib/gymCharacterLines.ts"), "the same lines on the server");
  const solo = GYM_CHARACTERS.flatMap(who => CHARACTER_LINES[who]);
  const group = GYM_CHARACTERS.flatMap(who => ALL_DONE_LINES[who]);
  assert.equal(new Set([...solo, ...group]).size, solo.length + group.length, "each line is one character's");
  for (const line of solo) assert.equal(line.split("{kid}").length, 2, `${line}: the name once`);
  for (const line of group) assert.ok(!/\{|\}/.test(line), line);
  // Not about bodies, food, amounts, winning, other kids or grown-ups; nothing sharp.
  const NOT_SAID = /\b(?:weights?|pounds?|heavy|light|thin|skinny|fat|big|strong\w*|weak|muscles?|calor\w*|burn\w*|sweat\w*|eat\w*|food|treats?|candy|cookies?|cake|ice cream|pizza|snacks?|dessert|better|best|than|faster|slow\w*|beat|won|win|lose|loser|last|first place|brother|sister|mom|dad|coach|scores?|record|reps?|sets?|lazy|stupid|dumb|hate|shut|finally|skol|homie|\d+)\b/i;
  for (const line of [...solo, ...group]) {
    const said = characterLine(line, "Mia");
    assert.equal(listenedForWord(said), null, `${said}: nothing the wake listener acts on`);
    assert.ok(plainText(said), said);
    assert.ok(!NOT_SAID.test(said), said);
    assert.match(said, /[.!?]$/);
    assert.ok(said.length <= 75, `${said}: said in about 5 seconds`);
  }
}

// ── What the server lets through ──
{
  const kids = ["Mia", "Jo-Ann", "D'Arcy"];
  for (const who of GYM_CHARACTERS) {
    for (const template of CHARACTER_LINES[who]) for (const kid of kids) assert.equal(characterSaying(characterLine(template, kid), kids), who);
    for (const line of ALL_DONE_LINES[who]) assert.equal(characterSaying(line, []), who);
  }
  const line = characterLine(CHARACTER_LINES.host[0], "Mia");
  for (const bad of [
    characterLine(CHARACTER_LINES.host[0], "Dana"), characterLine(CHARACTER_LINES.host[0], "Mia and Dana"), characterLine(CHARACTER_LINES.host[0], "everyone"), characterLine(CHARACTER_LINES.host[0], ""),
    CHARACTER_LINES.host[0], `${line} Bye.`, `Hey. ${line}`, line.toLowerCase(), line.replace("notes", "socks"), "Mia", "",
  ]) assert.equal(characterSaying(bad, kids), null, bad);
  assert.equal(characterSaying(line, []), null, "no children: no names");
  assert.equal(characterSaying(characterLine(CHARACTER_LINES.host[0], ""), [""]), null);
  assert.ok(mightBeCharacterLine(line) && !mightBeCharacterLine("Paused.") && !mightBeCharacterLine("The door code is 1234."));
}

// ── The screen ──
{
  const card = source("../src/components/kiosk/KioskGymCongrats.tsx");
  const view = source("../src/components/kiosk/KioskGymCharacter.tsx");
  assert.ok(APPEAR_MS === 5_000 && APPEAR_MAX_MS <= 8_000 && APPEAR_MS > CONGRATS_MS && APPEAR_MAX_MS + 2_000 < CONGRATS_WAIT_MS, "the next kid's card still gets its turn");
  assert.match(card, /import type KioskGymCharacter from/);
  assert.match(card, /import\("\.\/KioskGymCharacter"\)/, "its own download");
  assert.ok(!/kioskGameStageArt/.test(card));
  assert.ok(card.indexOf("setItem(GYM_CHARACTERS_KEY") < card.indexOf("return appearance;"), "kept before anything shows");
  assert.match(card, /<CongratsView key=\{showing\.id\}/);
  assert.match(card, /<CharacterBoundary key=\{`visitor-\$\{visitor\.id\}`\}/, "siblings: never the card's key, or the card stays behind, unseen, taking every tap");
  assert.match(view, /pointer-events-none fixed/, "it never blocks the screen");
  assert.match(view, /addEventListener\("click", off, true\)/, "any finished tap sends them off");
  assert.doesNotMatch(view, /addEventListener\("pointerdown"/, "never while the finger is still down: the click would land on what's under them");
  assert.match(view, /data-gym-bubble role="status" className="pointer-events-auto /, "a tap on the bubble stays with it");
  assert.match(view, /data-gym-character=\{who\} className="pointer-events-auto /, "a tap on a character stays with them");
  assert.ok(!/onKidBest|gymScreen|weight/i.test(source("../src/lib/gymCharacters.ts").replace(/\/\/.*/g, "")), "finishes only");
  assert.match(card, /setQueue\(list => \[\.\.\.list\.slice\(-3\), \{ kind: "best" as const, \.\.\.best, id, askedAt/, "a personal best brings nobody");
  assert.ok(!/console\./.test(card + view + source("../src/lib/gymCharacters.ts")));
  // Transforms and opacity only.
  for (const [frame] of view.matchAll(/\{ (?:opacity|transform)[^}]*\}/g)) assert.ok(!/(?:width|height|top|left|filter)\s*:/.test(frame), frame);
  for (const file of ["pages/GymPreview.tsx", "pages/GymPreviewFrame.tsx"]) assert.ok(!/useGymCheers|setCharacterVoice/.test(source(`../src/${file}`)), "the preview is silent");
  assert.equal(sayAppearance({ who: "host", speaker: "host", text: "x", kid: "Mia" }, () => undefined), null, "no voice: they come by without a sound");
  setCharacterVoice(() => Promise.resolve());
  assert.ok(sayAppearance({ who: "host", speaker: "host", text: "x", kid: "Mia" }, () => undefined));
  setCharacterVoice(null);
}
console.log("gym characters: ok");

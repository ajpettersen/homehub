// A saved show played back (src/lib/showReplay.ts): the stage at any moment, when each sound goes, a line with no
// sound left, and that a shared show's page is nothing but the show.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

registerHooks({ resolve: (specifier, context, next) => next(specifier.startsWith("@/") ? new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href : specifier, context) });
const { clockLength, cutClips, decodeAdpcm, placeClips, replayLength, showTitle, stageAt } = await import("../src/lib/showReplay.ts");

const show = {
  kind: "game", day: "2027-01-11", familyName: "Sample", font: "block", team: "Vikings", sport: "football", ms: 20_000, clips: [48_000, 24_000, 0, 12_000],
  lines: [
    { who: "host", lineup: true, at: 1000, ms: 3100, text: "Welcome! Here we go.", clips: [0, 1] },
    { who: "rookie", at: 5000, ms: 2000, text: "I approve this.", clips: [2] },
    { who: "all", at: 9000, ms: 600, text: "Skol!", clips: [3] },
  ],
  cues: [{ name: "viking-open", at: 0, ms: 5000 }, { name: "viking-skol-beat", at: 8000, ms: 2000 }], jumps: [9100, 11_000],
};
assert.deepEqual(stageAt(show, 0), { up: true, teamShort: "Vikings", sport: "football", news: false, line: null, talking: false, rookieIn: false, jumps: 0 });
assert.deepEqual([stageAt(show, 1500).line, stageAt(show, 1500).talking], [{ who: "host", text: "Welcome! Here we go.", lineup: true }, true]);
assert.deepEqual([stageAt(show, 4500).line.who, stageAt(show, 4500).talking], ["host", false], "the words stay until the next line");
assert.deepEqual([stageAt(show, 5500).line.text, stageAt(show, 5500).talking, stageAt(show, 5500).rookieIn], ["I approve this.", false, true], "its sound is gone: the words, and a pause");
assert.deepEqual([stageAt(show, 8200).line.text, stageAt(show, 8200).talking, stageAt(show, 9100).talking], ["Skol!", false, true], "the word comes up with the drums");
assert.deepEqual([stageAt(show, 9099).jumps, stageAt(show, 9100).jumps, stageAt(show, 12_000).jumps], [0, 1, 2]);
assert.equal(stageAt(show, 4000).rookieIn, false, "going back puts everyone where they were");
assert.deepEqual(placeClips(show), [{ clip: 0, at: 1000, ms: 2000 }, { clip: 1, at: 3050, ms: 1000 }, { clip: 3, at: 9000, ms: 500 }]);
assert.equal(replayLength(show), 20_000);
assert.equal(clockLength(145_000), "2:25");
assert.deepEqual([showTitle({ kind: "news", team: null }), showTitle(show)], ["Family news", "Vikings pregame show"]);

// The sound file: one clip after another; one cut short is quiet, never noise.
const clips = cutClips(new Uint8Array([0x77, 0x77, 0x11, 0]), [3, 0, 3, 9]);
assert.deepEqual(clips.map(clip => clip?.length ?? null), [3, null, 3, null]);
assert.ok(clips[0][2] > clips[0][0]);
assert.ok(decodeAdpcm(new Uint8Array(5000).fill(0x77), 10_000).every(sample => sample >= -1 && sample <= 1));

const source = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
// A shared show's page: no app, no accounts, nothing kept, no other site, nothing inline (the server's policy allows none).
const page = source("watch.html");
assert.match(page, /noindex/);
assert.doesNotMatch(page, /<style|style=|https?:|manifest|<script>/);
const watch = source("src/watch.tsx");
assert.doesNotMatch(watch, /AuthContext|SignedInApp|localStorage|serviceWorker|index\.css|api-client/);
assert.match(watch, /window\.location\.hash/);
assert.doesNotMatch(source("src/watch.css").replace(/\/\*[\s\S]*?\*\//g, ""), /https?:|index\.css/);
for (const file of ["src/components/kiosk/KioskGameStageView.tsx", "src/components/kiosk/kioskGameStageArt.tsx", "src/components/shows/ShowReplayView.tsx"]) assert.doesNotMatch(source(file), /<style/, `${file}: styles in a file`);
// One stage, not two; and the kitchen's keeps its own voice and Stop.
assert.match(source("src/components/shows/ShowReplayView.tsx"), /from "@\/components\/kiosk\/KioskGameStageView"/);
assert.match(source("src/components/kiosk/KioskGameStage.tsx"), /<StageView stage=\{stage\} familyName=\{familyName\} onStop=\{stopGameHype\} leaveMs=\{STAGE_LEAVE_MS\} \/>/);
// Sharing says what it gives away before there's a link.
const list = source("src/components/shows/SavedShows.tsx");
assert.match(list, /Anyone with the link can watch without signing in, and see and hear the kids' names and the family's plans/);
assert.doesNotMatch(source("src/pages/Kiosk.tsx") + source("src/components/kiosk/KioskGameStage.tsx"), /saved-shows|SavedShows/, "nothing new on the wall screen");
console.log("show replay tests passed");

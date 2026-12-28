// What the kitchen screen notes about a show for parents to watch again (src/lib/kioskShowRecord.ts): names of lines,
// times and nothing said; only for a show that played to its end; and never in the show's way.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

registerHooks({ resolve: (specifier, context, next) => next(specifier.startsWith("@/") ? new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href : specifier, context) });
const { createShowRecord, sendPlayedShow } = await import("../src/lib/kioskShowRecord.ts");
const id = letter => letter.repeat(32);
const news = { teamShort: "", sport: "other", at: Date.parse("2027-01-11T15:00:00Z"), news: "2027-01-11" };
const wolves = { teamShort: "Wolves", sport: "basketball", at: Date.parse("2027-01-12T01:00:00Z") };

let t = 1000;
const play = (game, { stopEarly = false } = {}) => {
  t = 1000;
  const record = createShowRecord(game, () => t);
  const open = record.cue("news-open", 3000);
  t += 2500; open.over();
  const first = [];
  const one = record.line(first, "host", true, t + 20);
  first[0] = id("a"); first[1] = id("b");
  t += 4000; one.over();
  record.line([null], "cohost", false).over();
  t += 1000;
  const names = [id("c")];
  record.line(names, "rookie", false);
  if (!stopEarly) record.lastLine();
  t += 2000;
  record.jump();
  return record.finish(false);
};
{
  const body = play(news);
  assert.deepEqual(body, {
    kind: "news", ms: 9500, jumps: [9500], cues: [{ name: "news-open", at: 0, ms: 2500 }],
    lines: [{ ids: [id("a"), id("b")], who: "host", lineup: true, at: 2520, ms: 3980 }, { ids: [id("c")], who: "rookie", at: 7500, ms: 2000 }],
  }, "the unnamed line isn't in it, and one cut off ends with the show");
  assert.equal(play(news, { stopEarly: true }), null, "stopped before its last line: not kept");
  const game = play(wolves);
  assert.deepEqual([game.kind, game.team, game.startsAt], ["game", "Wolves", "2027-01-12T01:00:00.000Z"]);
  assert.equal(play({ ...wolves, sample: true }), null, "the sample isn't the family's");
  const quiet = createShowRecord(news, () => t);
  quiet.line([null], "host", false); quiet.line([], "host", false);
  assert.equal(quiet.finish(true), null, "no names (shows aren't saved): nothing to send");
}
{
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push([url, JSON.parse(init.body)]); return new Response(JSON.stringify({ forget: [id("a"), 7] })); };
  assert.deepEqual(await sendPlayedShow(play(news)), [id("a")]);
  assert.equal(sent[0][0], "/api/kiosk/shows/played");
  assert.ok(sent[0][1].timezone);
  globalThis.fetch = async () => new Response(null, { status: 503 });
  assert.deepEqual(await sendPlayedShow(play(news)), [], "not switched on: nothing, and no second try");
}
{
  const source = path => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
  const player = source("components/kiosk/kioskGameHypePlayer.ts");
  assert.doesNotMatch(player, /await record\./, "a show never waits for its own notes");
  assert.match(player, /window\.setTimeout\(\(\) => void \(async \(\) => \{\s*const forget = played \? await sendPlayedShow\(played\) : \[\];/, "told only once it's over, in the background");
  assert.doesNotMatch(source("lib/kioskShowRecord.ts"), /text:/, "no words leave the screen");
}
console.log("kiosk show record tests passed");

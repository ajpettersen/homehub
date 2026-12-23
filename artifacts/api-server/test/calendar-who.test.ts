// Choosing who an event is for from the app's Calendar (src/lib/calendarWho.ts):
// opaque keys instead of series keys, and the request check.
import assert from "node:assert/strict";
import { FAMILY_ID, seriesKey } from "../src/lib/calendarPeople";
import { MAX_WHO_KEYS, WHO_KEY_PATTERN, parseWhoChoice, seriesKeysFor, whoKey, whoKeysFor } from "../src/lib/calendarWho";

const SECRET = "a-test-secret-that-is-long-enough";
const schoolLink = "https://calendar.example.com/school/private-abc.ics";
const momLink = "https://calendar.example.com/mom/private-def.ics";
const concert = seriesKey(schoolLink, "concert-1@example.com");
const concertOnMom = seriesKey(momLink, "concert-1@example.com");
const swim = seriesKey(momLink, "swim@example.com");

// Keys: opaque, fixed per household and series, nothing of the series key or link in them.
{
  const key = whoKey(1, concert, SECRET);
  assert.match(key, WHO_KEY_PATTERN);
  assert.equal(whoKey(1, concert, SECRET), key, "the same every time");
  assert.notEqual(whoKey(2, concert, SECRET), key, "another household gets another key");
  assert.notEqual(whoKey(1, concert, "another-secret-that-is-long-enough"), key, "keyed with the server's secret");
  assert.notEqual(whoKey(1, concertOnMom, SECRET), key, "another calendar's copy has its own key");
  for (const part of [concert, ...concert.split(".")]) assert.ok(!key.includes(part), "never carries the series key");
  assert.deepEqual(whoKeysFor(1, [concert, concert, concertOnMom], SECRET), [key, whoKey(1, concertOnMom, SECRET)], "each copy once, the first first");
  assert.equal(whoKeysFor(1, Array.from({ length: 12 }, (_, i) => seriesKey(schoolLink, `e${i}`)), SECRET).length, MAX_WHO_KEYS);
}

// Back to series keys: only the household's current events, and all of them or nothing.
{
  const current = [concert, concertOnMom, swim, concert];
  const keys = [whoKey(1, concert, SECRET), whoKey(1, concertOnMom, SECRET)];
  assert.deepEqual(seriesKeysFor(1, keys, current, SECRET), [concert, concertOnMom]);
  assert.deepEqual(seriesKeysFor(1, [keys[0], keys[0]], current, SECRET), [concert]);
  assert.equal(seriesKeysFor(2, keys, current, SECRET), null, "another household's keys name nothing here");
  assert.equal(seriesKeysFor(1, keys, [swim], SECRET), null, "an event that's gone");
  assert.equal(seriesKeysFor(1, [keys[0], whoKey(1, "gone", SECRET)], current, SECRET), null, "one copy gone: nothing is saved");
  assert.equal(seriesKeysFor(1, [], current, SECRET), null);
}

// The request, checked like Settings' PUT /household/kiosk-calendar-people/:key.
{
  const key = whoKey(1, concert, SECRET);
  assert.deepEqual(parseWhoChoice({ whoKeys: [key], memberIds: [FAMILY_ID] }), { ok: true, value: { whoKeys: [key], memberIds: [FAMILY_ID], family: true } });
  assert.deepEqual(parseWhoChoice({ whoKeys: [key, key], memberIds: [3, 4, 3] }), { ok: true, value: { whoKeys: [key], memberIds: [3, 4], family: false } });
  assert.deepEqual(parseWhoChoice({ whoKeys: [key], memberIds: null }), { ok: true, value: { whoKeys: [key], memberIds: null, family: false } }, "let HomeHub decide");
  assert.deepEqual(parseWhoChoice({ whoKeys: [key], memberIds: [] }), { ok: true, value: { whoKeys: [key], memberIds: [], family: false } }, "nobody in particular");
  const bad = (body: unknown, why: string) => assert.equal(parseWhoChoice(body).ok, false, why);
  bad({ whoKeys: [key], memberIds: [FAMILY_ID, 3] }, "the whole family is a choice of its own");
  bad({ whoKeys: [key], memberIds: [1, 2, 3, 4, 5, 6, 7, 8, 9] }, "at most 8 people");
  bad({ whoKeys: [key], memberIds: [-1] }, "no negative ids");
  bad({ whoKeys: [key], memberIds: [1.5] }, "whole numbers only");
  bad({ whoKeys: [key], memberIds: ["3"] }, "numbers only");
  bad({ whoKeys: [key] }, "memberIds is required (null to undo)");
  bad({ whoKeys: [], memberIds: [3] }, "at least one key");
  bad({ whoKeys: concert, memberIds: [3] }, "a list of keys");
  bad({ whoKeys: [concert], memberIds: [3] }, "a series key itself is refused");
  bad({ whoKeys: Array.from({ length: MAX_WHO_KEYS + 1 }, (_, i) => whoKey(1, `s${i}`, SECRET)), memberIds: [3] }, "at most 8 copies");
  bad(null, "no body");
}

console.log("calendar who tests passed");

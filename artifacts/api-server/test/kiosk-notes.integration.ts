// The wall screen's message board (src/lib/kioskNotes.ts), against a real
// Postgres: a throwaway schema built from migration 0091 inside a transaction
// that is rolled back, so the database the test points at is left untouched.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import { NOTES_PER_DAY, NOTES_SHOWN, addNote, clearNotes, deleteNote, listNotes, notesEnabled, setNotesEnabled } from "../src/lib/kioskNotes";
import { SlidingWindowLimiter, type LimitRule } from "../src/lib/voiceLimits";

class Rollback extends Error {}
const schemaName = `kiosk_notes_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0091_kiosk_notes.sql"), "utf8");
const pass = async () => false;
const flagAll = async () => true;
let moderated = 0;
const counting = async () => { moderated += 1; return false; };
const roomy = (): LimitRule[] => [{ limiter: new SlidingWindowLimiter(1000, 60_000), perHousehold: true }];

try {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`CREATE SCHEMA "${schemaName}"; SET LOCAL search_path TO "${schemaName}";`));
    await tx.execute(sql.raw(`
      CREATE TABLE households (id serial PRIMARY KEY);
      CREATE TABLE family_members (
        id serial PRIMARY KEY,
        household_id integer NOT NULL REFERENCES households(id),
        name text NOT NULL,
        role text NOT NULL,
        color text NOT NULL DEFAULT '#000',
        avatar_initials text,
        CONSTRAINT family_members_id_household_key UNIQUE (id, household_id)
      );
      INSERT INTO households (id) VALUES (1), (2);
      INSERT INTO family_members (id, household_id, name, role, avatar_initials) VALUES
        (1, 1, 'Sam', 'child', 'S'), (2, 1, 'Mom', 'parent', 'M'), (3, 2, 'Other kid', 'child', 'O'), (4, 1, 'Rex', 'pet', 'R');
    `));
    await tx.execute(sql.raw(migration));
    // Running it twice must be harmless.
    await tx.execute(sql.raw(migration));

    // On until someone switches it off.
    assert.equal(await notesEnabled(1, tx), true);

    // From a person, and from "Someone".
    const first = await addNote({ householdId: 1, memberId: 1, text: "  Practice moved to 5  " }, counting, roomy(), tx);
    assert.ok(first.ok);
    assert.equal(first.note.text, "Practice moved to 5");
    assert.equal(first.note.authorName, "Sam");
    assert.equal(moderated, 1);
    const anon = await addNote({ householdId: 1, memberId: null, text: "Dinner at 6:30" }, pass, roomy(), tx);
    assert.ok(anon.ok);
    assert.equal(anon.note.authorName, null);

    // Not saved: bad words for the screen, moderation saying no, a pet, another household's person, too long.
    assert.equal((await addNote({ householdId: 1, memberId: 1, text: "see https://x.com" }, pass, roomy(), tx) as { status: number }).status, 400);
    assert.equal((await addNote({ householdId: 1, memberId: 1, text: "x".repeat(81) }, pass, roomy(), tx) as { status: number }).status, 400);
    assert.equal((await addNote({ householdId: 1, memberId: 1, text: "rude words" }, flagAll, roomy(), tx) as { status: number }).status, 422);
    assert.equal((await addNote({ householdId: 1, memberId: 4, text: "Woof" }, pass, roomy(), tx) as { status: number }).status, 404);
    const beforeWrongPerson = moderated;
    assert.equal((await addNote({ householdId: 1, memberId: 3, text: "Hi" }, counting, roomy(), tx) as { status: number }).status, 404);
    assert.equal(moderated, beforeWrongPerson, "a wrong person never reaches moderation");
    // Moderation that can't answer: not saved, and the screen is told to try later.
    const down = async () => { throw new Error("moderation down"); };
    const unchecked = await addNote({ householdId: 1, memberId: 1, text: "Hello there" }, down, roomy(), tx);
    assert.equal(!unchecked.ok && unchecked.status, 503);
    assert.ok(!unchecked.ok && /try again/i.test(unchecked.error));
    // The limiter goes before moderation.
    const tight: LimitRule[] = [{ limiter: new SlidingWindowLimiter(1, 60_000), perHousehold: true }];
    assert.ok((await addNote({ householdId: 1, memberId: null, text: "One" }, pass, tight, tx)).ok);
    const before = moderated;
    assert.equal((await addNote({ householdId: 1, memberId: null, text: "Two" }, counting, tight, tx) as { status: number }).status, 429);
    assert.equal(moderated, before, "a limited note never reaches moderation");

    // Newest first; the other household sees nothing.
    let notes = await listNotes(1, tx);
    assert.deepEqual(notes.map(note => note.text), ["One", "Dinner at 6:30", "Practice moved to 5"]);
    assert.deepEqual(await listNotes(2, tx), []);

    // The day's cap counts every note from the last 24 hours.
    for (let i = notes.length; i < NOTES_PER_DAY; i++) assert.ok((await addNote({ householdId: 1, memberId: 2, text: `Note ${i}` }, pass, roomy(), tx)).ok);
    const capped = await addNote({ householdId: 1, memberId: 2, text: "One too many" }, pass, roomy(), tx);
    assert.equal(!capped.ok && capped.status, 429);
    notes = await listNotes(1, tx);
    assert.equal(notes.length, NOTES_SHOWN);
    assert.equal(notes[0].text, `Note ${NOTES_PER_DAY - 1}`);

    // Yesterday's notes off the board are tidied away on the next note; older than 7 days go too.
    await tx.execute(sql.raw(`UPDATE kiosk_notes SET created_at = now() - interval '2 days' WHERE household_id = 1`));
    await tx.execute(sql.raw(`INSERT INTO kiosk_notes (household_id, member_id, text, created_at) VALUES (1, NULL, 'Ancient', now() - interval '8 days')`));
    assert.ok((await addNote({ householdId: 1, memberId: null, text: "Fresh" }, pass, roomy(), tx)).ok);
    const [{ n }] = (await tx.execute(sql.raw(`SELECT count(*)::int AS n FROM kiosk_notes WHERE household_id = 1`))).rows as Array<{ n: number }>;
    assert.equal(n, NOTES_SHOWN, "only the board's notes are kept");
    notes = await listNotes(1, tx);
    assert.equal(notes[0].text, "Fresh");
    assert.ok(!notes.some(note => note.text === "Ancient"));
    // A note past 7 days never shows, even before tidying.
    await tx.execute(sql.raw(`INSERT INTO kiosk_notes (household_id, member_id, text, created_at) VALUES (1, NULL, 'Stale', now() - interval '7 days 1 hour')`));
    assert.ok(!(await listNotes(1, tx)).some(note => note.text === "Stale"));

    // A parent deletes one, only in their household, then clears the board.
    assert.equal(await deleteNote(2, Number(notes[0].id), tx), false);
    assert.equal(await deleteNote(1, Number(notes[0].id), tx), true);
    assert.equal(await deleteNote(1, Number(notes[0].id), tx), false);
    assert.ok((await clearNotes(1, tx)) > 0);
    assert.deepEqual(await listNotes(1, tx), []);

    // Switched off: nothing is added.
    await setNotesEnabled(1, false, tx);
    assert.equal(await notesEnabled(1, tx), false);
    const off = await addNote({ householdId: 1, memberId: 1, text: "Hello" }, pass, roomy(), tx);
    assert.equal(!off.ok && off.status, 403);
    await setNotesEnabled(1, true, tx);
    assert.equal(await notesEnabled(1, tx), true);

    // Deleting a person takes their notes.
    assert.ok((await addNote({ householdId: 1, memberId: 1, text: "Bye" }, pass, roomy(), tx)).ok);
    await tx.execute(sql.raw(`DELETE FROM family_members WHERE id = 1`));
    assert.deepEqual(await listNotes(1, tx), []);

    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
} finally {
  await pool.end();
}
console.log("kiosk notes checks passed");

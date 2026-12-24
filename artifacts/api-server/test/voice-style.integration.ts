// Homie's style in the database (lib/kioskVoiceSettings.ts): reads as calm
// before migration 0149, saving then says it needs the migration (the route
// answers 503), and after it the style is saved without touching the voice.
// A throwaway schema inside a transaction that is rolled back, so the database
// the test points at is left untouched.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import { VoiceStyleNeedsMigration, getVoiceSettings, saveVoiceSpeechStyle, speechSoundOf } from "../src/lib/kioskVoiceSettings";
import { speechSoundId } from "../src/lib/voiceSpeech";

class Rollback extends Error {}
const schemaName = `voice_style_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migrations = path.resolve(process.cwd(), "../../lib/db/migrations");
const migration = await readFile(path.join(migrations, "0149_kiosk_voice_style.sql"), "utf8");

try {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`CREATE SCHEMA "${schemaName}"; SET LOCAL search_path TO "${schemaName}";`));
    // kiosk_voice_settings as it is before 0149 (0048, 0054, 0100, 0117).
    await tx.execute(sql.raw(`
      CREATE TABLE households (id serial PRIMARY KEY);
      INSERT INTO households (id) VALUES (1), (2);
      CREATE TABLE kiosk_voice_settings (
        household_id integer PRIMARY KEY REFERENCES households(id) ON DELETE CASCADE,
        general_questions boolean NOT NULL DEFAULT true,
        speech_voice text,
        web_lookups boolean NOT NULL DEFAULT true,
        guest_arrivals boolean NOT NULL DEFAULT true,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO kiosk_voice_settings (household_id, speech_voice) VALUES (1, 'cedar');
    `));

    // Before 0149: calm, the voice still reads, and saving says it needs the migration.
    let settings = await getVoiceSettings(1, tx);
    assert.equal(settings.speechVoice, "cedar");
    assert.equal(settings.speechStyle, "calm");
    assert.equal(speechSoundId(speechSoundOf(settings)), "cedar");
    assert.equal((await getVoiceSettings(2, tx)).speechStyle, "calm", "no row: calm");
    await tx.execute(sql`SAVEPOINT before_style`);
    await assert.rejects(saveVoiceSpeechStyle(1, "hype", tx), (err: unknown) => err instanceof VoiceStyleNeedsMigration);
    await tx.execute(sql`ROLLBACK TO SAVEPOINT before_style`);

    // The migration, twice (it must be harmless to rerun).
    await tx.execute(sql.raw(migration));
    await tx.execute(sql.raw(migration));

    assert.equal((await getVoiceSettings(1, tx)).speechStyle, "calm", "null is calm");
    await saveVoiceSpeechStyle(1, "hype", tx);
    settings = await getVoiceSettings(1, tx);
    assert.equal(settings.speechStyle, "hype");
    assert.equal(settings.speechVoice, "cedar", "the voice is left alone");
    assert.equal(speechSoundId(speechSoundOf(settings)), "cedar+hype");
    // A household with no row gets one, with the default voice.
    await saveVoiceSpeechStyle(2, "hype", tx);
    settings = await getVoiceSettings(2, tx);
    assert.equal(settings.speechStyle, "hype");
    assert.equal(settings.speechVoice, "marin");
    await saveVoiceSpeechStyle(1, "calm", tx);
    assert.equal((await getVoiceSettings(1, tx)).speechStyle, "calm");
    // A stored value that isn't a style reads as calm.
    await tx.execute(sql`UPDATE kiosk_voice_settings SET speech_style = 'shouty' WHERE household_id = 2`);
    assert.equal((await getVoiceSettings(2, tx)).speechStyle, "calm");

    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
} finally {
  await pool.end();
}
console.log("voice style integration tests passed");

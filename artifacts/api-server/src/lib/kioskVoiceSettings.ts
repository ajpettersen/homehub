import { db, kioskVoiceSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";

/** Whether the wall screen's voice may answer general questions with AI. On unless a household admin turned it off. */
export async function getVoiceGeneralQuestions(householdId: number): Promise<boolean> {
  const row = await db.select({ generalQuestions: kioskVoiceSettingsTable.generalQuestions })
    .from(kioskVoiceSettingsTable).where(eq(kioskVoiceSettingsTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => {
      // Before migration 0048 the table doesn't exist yet: the default applies.
      // (Not the shared logger: importing it here would start pino's worker in unit tests.)
      const code = (err as { code?: string })?.code;
      if (code !== "42P01") console.error("Failed to read wall screen voice settings", code ?? (err as Error)?.message);
      return null;
    });
  return row?.generalQuestions ?? true;
}

export async function saveVoiceGeneralQuestions(householdId: number, generalQuestions: boolean): Promise<void> {
  const updatedAt = new Date();
  await db.insert(kioskVoiceSettingsTable)
    .values({ householdId, generalQuestions, updatedAt })
    .onConflictDoUpdate({ target: kioskVoiceSettingsTable.householdId, set: { generalQuestions, updatedAt } });
}

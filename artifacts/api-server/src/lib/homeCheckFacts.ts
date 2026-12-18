// Home check: what the model is told about the home. Only what the app
// already knows: the home's name, cabin or house, the state from its address
// (never the address), Quick setup's answers and its maintenance tasks.
import { and, asc, eq } from "drizzle-orm";
import { db, homeSetupAnswersTable, maintenanceTasksTable, propertiesTable } from "@workspace/db";
import { stateFromAddress } from "./groceryEstimateMath";
import { homePart } from "./homeSetup";
import { cleanHomeAnswers, defaultHomeAnswers, type HomeAnswers } from "./homeSetupAnswers";
import type { HomeFacts } from "./homeCheckPrompts";
import { plain } from "./homeCheckRules";

const BUILT: Record<string, string> = { before1980: "Built before 1980", "1980to2000": "Built between 1980 and 2000", after2000: "Built after 2000" };
const words = (value: string) => value.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();

/** Quick setup's answers as plain lines. Only what a parent actually saved, never the starting guesses. */
export function setupLines(answers: HomeAnswers, isCabin: boolean): string[] {
  const lines: string[] = [];
  if (answers.built && BUILT[answers.built]) lines.push(BUILT[answers.built]);
  lines.push(`Winters: ${answers.winters}`);
  if (answers.systems.length) lines.push(`Heating and cooling: ${answers.systems.map(words).join(", ")}`);
  if (answers.filterSizes.length) lines.push(`Furnace filter size: ${answers.filterSizes.join(", ")}`);
  if (answers.waterHeater && answers.waterHeater !== "none") lines.push(`Water heater: ${words(answers.waterHeater)}`);
  if (answers.water.length) lines.push(`Water: ${answers.water.map(words).join(", ")}`);
  if (answers.outside.length) lines.push(`Outside: ${answers.outside.map(words).join(", ")}`);
  if (answers.inside.length) lines.push(`Inside: ${answers.inside.map(words).join(", ")}`);
  if (isCabin) {
    lines.push(answers.cabinUse === "seasonal" ? "Closed for the winter and opened in spring" : "Used all year");
    if (answers.cabinExtras.length) lines.push(`Also: ${answers.cabinExtras.map(words).join(", ")}`);
    if (answers.rentedOut) lines.push("Rented to short-term guests at times");
  }
  return lines;
}

export const dateOnly = (value: Date) => value.toISOString().slice(0, 10);

export async function homeFacts(check: { householdId: number; propertyId: number }, today: string, lastVisit: Date | null): Promise<HomeFacts> {
  const [home] = await db.select({ name: propertiesTable.name, type: propertiesTable.type, address: propertiesTable.address })
    .from(propertiesTable).where(eq(propertiesTable.id, check.propertyId));
  const isCabin = home?.type === "cabin";
  const [saved] = await db.select({ answers: homeSetupAnswersTable.answers }).from(homeSetupAnswersTable)
    .where(and(eq(homeSetupAnswersTable.householdId, check.householdId), eq(homeSetupAnswersTable.part, homePart(check.propertyId))))
    .catch(() => []); // before Quick setup's own migration: nothing saved
  const tasks = await db.select({
    title: maintenanceTasksTable.title, lastCompletedAt: maintenanceTasksTable.lastCompletedAt,
    nextDueDate: maintenanceTasksTable.nextDueDate, isCompleted: maintenanceTasksTable.isCompleted,
  }).from(maintenanceTasksTable).where(eq(maintenanceTasksTable.propertyId, check.propertyId))
    .orderBy(asc(maintenanceTasksTable.nextDueDate)).limit(40);
  return {
    name: plain(home?.name, 60) || "Home",
    isCabin,
    today,
    // Only the state ever leaves the server, never the address.
    state: stateFromAddress(home?.address),
    setup: saved ? setupLines(cleanHomeAnswers(saved.answers, defaultHomeAnswers(home?.type ?? "house", { winters: "cold", southern: false })), isCabin) : [],
    tasks: tasks.map(task => `${plain(task.title, 80)}: ${task.lastCompletedAt ? `last done ${dateOnly(task.lastCompletedAt)}` : "not done yet"}${task.isCompleted ? "" : `, next due ${task.nextDueDate}`}`),
    lastVisit: lastVisit ? dateOnly(lastVisit) : null,
  };
}

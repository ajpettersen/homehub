// Preview of the wall screen's verse of the day: what each of the next days shows and why.
//   pnpm --filter @workspace/api-server run sim:verse-seasons
//   VERSE_FROM=2027-03-20 VERSE_DAYS=30 VERSE_TEXT=1 pnpm --filter @workspace/api-server run sim:verse-seasons
// VERSE_FROM defaults to today (UTC), VERSE_DAYS to 400; VERSE_TEXT=1 adds each verse's words. A dev tool only: the
// server never logs a verse.
import { VERSE_LABELS, dateOfDay, dayNumber, versePlan } from "../src/lib/kioskVerseCalendar";
import { verseForDate } from "../src/lib/kioskVerse";

const from = process.env.VERSE_FROM ?? new Date().toISOString().slice(0, 10);
const days = Number(process.env.VERSE_DAYS ?? 400);
const withText = process.env.VERSE_TEXT === "1";
const start = dayNumber(from);
if (!Number.isFinite(start) || !Number.isInteger(days) || days < 1 || days > 5000) {
  console.error("VERSE_FROM must be YYYY-MM-DD and VERSE_DAYS 1–5000");
  process.exit(1);
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
for (let day = start; day < start + days; day++) {
  const date = dateOfDay(day);
  const plan = versePlan(date);
  const { verse: [reference, text] } = verseForDate(date);
  const season = plan.kind === "day" ? `${VERSE_LABELS[plan.day]} (its own)`
    : plan.kind === "pool" ? `${plan.pool} #${plan.use + 1}`
    : "general";
  const weekday = WEEKDAYS[new Date(day * 86_400_000).getUTCDay()];
  console.log(`${date} ${weekday}  ${season.padEnd(28)} ${reference}${withText ? `  ${text}` : ""}`);
}

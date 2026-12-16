import { getKioskFeedConfig } from "./kioskFeedSettings";
import { getKioskWeather } from "./kioskFeeds";
import { snowOrColdDay } from "./weatherWear";

/**
 * Whether `today` is a snowy or cold day where the household's forecast is (Settings → Calendar & weather), for
 * routine steps "only on snowy or cold days" (lib/kidRoutines.ts). Uses the wall screen's cached forecast. Null
 * when there's no forecast: such a step then shows, since a snow bag packed for nothing beats one forgotten.
 */
export async function snowOrColdToday(householdId: number, today: string): Promise<boolean | null> {
  try {
    const feeds = await getKioskFeedConfig(householdId);
    if (!feeds.location) return null;
    return snowOrColdDay(await getKioskWeather(feeds.location.latitude, feeds.location.longitude), today);
  } catch {
    return null;
  }
}

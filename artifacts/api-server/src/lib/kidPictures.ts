/**
 * Pictures for chores and rewards on the wall screen, so a kid who can't read
 * yet can still find "make your bed" or "Friday movie" (family survey,
 * 2026-12-15). The same fixed set as routine steps (ROUTINE_ICONS): no
 * uploads, no URLs. A picture is guessed from the title by plain word rules
 * (never AI); a parent can pick another in the app, stored per title
 * (kid_picture_choices, migration 0118) so a recurring chore's next copy, an
 * "everyone" copy and a grabbed bonus chore all keep it.
 *
 * Kept free of the logger so tests can bundle it.
 */
import { and, count, eq } from "drizzle-orm";
import { db, kidPictureChoicesTable } from "@workspace/db";
import { ROUTINE_ICONS, type RoutineIcon } from "./kidRoutines";
import { isMissingTable } from "./dbErrors";

type Db = typeof db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Executor = Db | Tx;

export type PictureKind = "chore" | "reward";

/** A title as stored and matched: lowercased, spaces squeezed, at most 200 characters. */
export function pictureTitleKey(title: string): string {
  return title.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 200);
}

export function isPictureIcon(value: unknown): value is RoutineIcon {
  return typeof value === "string" && (ROUTINE_ICONS as readonly string[]).includes(value);
}

// First rule that matches wins, so the more specific ones come first
// ("brush the dog" is the dog, "make your bed" is the bed, not "make dinner").
// Words match whole (and their plurals, "toy" → "toys").
const CHORE_RULES: Array<[RoutineIcon, string[]]> = [
  ["pet", ["dog", "dogs", "puppy", "cat", "cats", "kitty", "litter", "fish", "hamster", "guinea pig", "bunny", "rabbit", "pet", "pets", "chickens", "walk the"]],
  ["trash", ["trash", "garbage", "recycling", "recycle", "bins", "bin", "compost"]],
  ["bed", ["bed", "beds", "sheets", "pillow"]],
  ["laundry", ["laundry", "clothes", "fold", "socks", "towels", "hamper", "washer", "dryer"]],
  ["dishes", ["dishes", "dishwasher", "dish", "set the table", "clear the table", "table", "silverware", "plates", "wipe the counter", "counters"]],
  ["dinner", ["dinner", "cook", "cooking", "help make", "lunch", "lunches", "kitchen"]],
  ["toothbrush", ["teeth", "tooth", "floss", "toothbrush"]],
  ["shower", ["shower"]],
  ["bath", ["bath"]],
  ["hair", ["hair"]],
  ["shirt", ["dressed", "pajamas", "pjs", "outfit"]],
  ["shoes", ["shoes", "boots", "shoe", "mudroom"]],
  ["backpack", ["backpack", "lunchbox", "lunch box", "folder"]],
  ["homework", ["homework", "spelling", "math", "worksheet", "study", "school work", "schoolwork"]],
  ["book", ["read", "reading", "book", "books", "library"]],
  ["practice", ["practice", "piano", "guitar", "violin", "drums", "instrument", "lesson"]],
  ["music", ["sing", "song", "music"]],
  ["plant", ["plant", "plants", "garden", "weed", "weeds", "flowers", "water the"]],
  ["outside", ["yard", "lawn", "mow", "leaves", "rake", "shovel", "snow", "driveway", "outside", "car", "garage", "sweep the porch", "porch", "deck"]],
  ["water", ["drink water", "water bottle"]],
  ["medicine", ["medicine", "vitamin", "vitamins", "pills", "inhaler"]],
  ["snack", ["snack", "fruit", "apple"]],
  ["screen-off", ["screens", "screen", "ipad", "tablet", "tv"]],
  ["hug", ["hug", "kind", "help your", "help mom", "help dad", "sibling", "brother", "sister"]],
  ["tidy", ["tidy", "clean", "pick up", "toys", "toy", "room", "vacuum", "sweep", "mop", "dust", "wipe", "organize", "put away", "declutter", "bathroom", "playroom", "basement"]],
];

const REWARD_RULES: Array<[RoutineIcon, string[]]> = [
  ["movie", ["movie", "movies", "film", "cinema", "theater", "theatre", "show", "netflix", "disney"]],
  ["game", ["game", "games", "video game", "screen time", "ipad", "tablet", "minecraft", "roblox", "fortnite", "xbox", "switch", "nintendo", "playstation", "computer"]],
  ["treat", ["ice cream", "candy", "treat", "dessert", "cookie", "cookies", "donut", "doughnut", "cake", "milkshake", "slushie", "popsicle", "chocolate", "sweets", "smoothie"]],
  ["dinner", ["pizza", "restaurant", "dinner", "lunch out", "breakfast out", "takeout", "pick dinner", "pick the dinner", "mcdonald's", "pancakes"]],
  ["moon", ["stay up", "late bedtime", "bedtime", "sleepover", "sleep over", "camp out"]],
  ["outside", ["park", "zoo", "trip", "outing", "swim", "pool", "beach", "hike", "bike", "sledding", "skate", "skating", "trampoline", "bowling", "mini golf"]],
  ["book", ["book", "books", "library", "comic"]],
  ["music", ["music", "song", "concert", "dance party"]],
  ["hug", ["date with", "one on one", "1 on 1", "special time", "mom time", "dad time", "friend", "friends", "playdate", "play date"]],
  ["gift", ["toy", "toys", "lego", "legos", "gift", "present", "store", "target", "buy", "money", "dollar", "dollars", "card", "pokemon", "surprise", "prize"]],
];

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function compile(rules: Array<[RoutineIcon, string[]]>): Array<[RoutineIcon, RegExp]> {
  return rules.map(([icon, words]) => [icon, new RegExp(`(^|[^a-z0-9$])(${words.map(word => `${escape(word)}${/[a-z]$/.test(word) ? "s?" : ""}`).join("|")})(?=$|[^a-z0-9])`, "i")]);
}
const CHORE_PATTERNS = compile(CHORE_RULES);
const REWARD_PATTERNS = compile(REWARD_RULES);

/** The picture a title suggests, else a star (chores) or a present (rewards). */
export function guessPicture(kind: PictureKind, title: string): RoutineIcon {
  const text = pictureTitleKey(title).replace(/['’]/g, "'");
  for (const [icon, pattern] of kind === "chore" ? CHORE_PATTERNS : REWARD_PATTERNS) if (pattern.test(text)) return icon;
  return kind === "chore" ? "star" : "gift";
}

/** A parent's picks for the household, by kind and title key. Empty before migration 0118. */
export async function loadPictureChoices(ex: Executor, householdId: number): Promise<Map<string, RoutineIcon>> {
  try {
    const rows = await ex.select({ kind: kidPictureChoicesTable.kind, titleKey: kidPictureChoicesTable.titleKey, icon: kidPictureChoicesTable.icon })
      .from(kidPictureChoicesTable).where(eq(kidPictureChoicesTable.householdId, householdId));
    const choices = new Map<string, RoutineIcon>();
    for (const row of rows) if (isPictureIcon(row.icon)) choices.set(`${row.kind}:${row.titleKey}`, row.icon);
    return choices;
  } catch (err) {
    if (isMissingTable(err)) return new Map();
    throw err;
  }
}

/** The picture to show: the parent's pick for this title, else the guess. */
export function pictureFor(choices: Map<string, RoutineIcon>, kind: PictureKind, title: string): RoutineIcon {
  return choices.get(`${kind}:${pictureTitleKey(title)}`) ?? guessPicture(kind, title);
}

export class PicturesNeedMigration extends Error {}

/** Saves a parent's pick (or, with null, goes back to the guess). */
/** At most this many chosen pictures per household (chores and rewards together). */
export const MAX_PICTURE_CHOICES = 500;
export class TooManyPictureChoices extends Error {}

export async function setPictureChoice(ex: Executor, householdId: number, kind: PictureKind, title: string, icon: RoutineIcon | null): Promise<void> {
  const titleKey = pictureTitleKey(title);
  try {
    if (icon === null) {
      await ex.delete(kidPictureChoicesTable).where(and(
        eq(kidPictureChoicesTable.householdId, householdId),
        eq(kidPictureChoicesTable.kind, kind),
        eq(kidPictureChoicesTable.titleKey, titleKey),
      ));
      return;
    }
    // A cap, since the wall screen's summary reads them all on every poll.
    const [existing] = await ex.select({ n: count() }).from(kidPictureChoicesTable).where(and(
      eq(kidPictureChoicesTable.householdId, householdId),
      eq(kidPictureChoicesTable.kind, kind),
      eq(kidPictureChoicesTable.titleKey, titleKey),
    ));
    if (!existing?.n) {
      const [all] = await ex.select({ n: count() }).from(kidPictureChoicesTable)
        .where(eq(kidPictureChoicesTable.householdId, householdId));
      if ((all?.n ?? 0) >= MAX_PICTURE_CHOICES) throw new TooManyPictureChoices();
    }
    await ex.insert(kidPictureChoicesTable).values({ householdId, kind, titleKey, icon })
      .onConflictDoUpdate({
        target: [kidPictureChoicesTable.householdId, kidPictureChoicesTable.kind, kidPictureChoicesTable.titleKey],
        set: { icon, updatedAt: new Date() },
      });
  } catch (err) {
    if (isMissingTable(err)) throw new PicturesNeedMigration("Migration 0118 hasn't been applied");
    throw err;
  }
}

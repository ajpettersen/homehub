// No imports, so docs and tests can read the list without the database (lib/agentDocs.ts).
/** The icons a step may use (names the web maps to pictures). Keep in step with components/kiosk/routineIcons.ts. */
export const ROUTINE_ICONS = [
  "sun", "moon", "bed", "toothbrush", "shower", "bath", "shirt", "shoes", "hair",
  "breakfast", "snack", "dinner", "water", "medicine", "backpack", "homework", "book",
  "music", "practice", "tidy", "laundry", "dishes", "pet", "plant", "outside", "screen-off", "hug", "star",
  // Added for chores and rewards (lib/kidPictures.ts); routines may use them too.
  "trash", "movie", "game", "treat", "gift",
  // Added for kids' workouts on the gym screen (migration 0151).
  "dumbbell", "run", "jump", "bike", "stretch", "timer", "heart", "ball", "trophy",
  // Movements and games, so a kid's exercise gets its own picture (owner, 2026-12-24; lib/routineIconGuess.ts).
  "squat", "lunge", "plank", "push-up", "sit-up", "crawl", "pull-up", "jump-rope", "balance", "hoop",
  // The kids' games mix sports (owner, 2026-12-29).
  "baseball",
] as const;
export type RoutineIcon = typeof ROUTINE_ICONS[number];

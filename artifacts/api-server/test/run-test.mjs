import { spawnSync } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const [testFile] = process.argv.slice(2);
const allowedTests = new Set([
  "sonos-state-limits.test.ts",
  "grocery-category-guess.test.ts",
  "sonos-household-pick.test.ts",
  "provider-status.test.ts",
  "school-morning.test.ts",
  "chore-recurrence.test.ts",
  "kid-routines.integration.ts",
  "reward-goals.integration.ts",
  "weather-wear.test.ts",
  "kiosk-radar.test.ts",
  "kiosk-screens.test.ts",
  "tablet-heat.test.ts",
  "weather-alerts.test.ts",
  "activity-feed.test.ts",
  "settings-suggestions.test.ts",
  "home-snoozes.test.ts",
  "calendar-suggestions.test.ts",
  "workout-health.test.ts",
  "workout-reminder.integration.ts",
  "parent-alerts.test.ts",
  "parent-alerts.integration.ts",
  "ai-context.integration.ts",
  "household-migration.integration.ts",
  "ipAddress.test.ts",
  "invite-token-logging.test.ts",
  "meal-memory.integration.ts",
  "notification-planner-upgrade.integration.ts",
    "memory-authorization.integration.ts",
    "property-management.test.ts",
    "recipe-validation.test.ts",
    "recipe-meal-types.test.ts",
    "recipe-short-steps.test.ts",
    "kitchen-history.test.ts",
  "maintenance-canonicalization.test.ts",
   "maintenance-dates-catalog.test.ts",
    "todo-bulk-validation.test.ts",
    "store-management.test.ts",
    "kiosk-photo.test.ts",
    "kiosk-frame.test.ts",
    "photo-metadata.test.ts",
    "kiosk-display-settings.test.ts",
    "kiosk-timer-alarm.test.ts",
    "kiosk-ticker.test.ts",
    "kiosk-night-dim.test.ts",
    "coloring-pages.test.ts",
    "school-menus.test.ts",
    "school-calendar.test.ts",
    "school-rotation.test.ts",
    "hatch-client.test.ts",
    "hatch-crypto.test.ts",
    "passwords.test.ts",
    "reminders.test.ts",
    "departures.test.ts",
    "voice-commands.test.ts",
    "voice-reminder-check.test.ts",
    "voice-reminder-who.test.ts",
    "voice-ai.test.ts",
    "voice-brain-parity.test.ts",
    "voice-brain-live.test.ts",
    "voice-lookups.test.ts",
    "voice-speech.test.ts",
    "voice-own-lines.test.ts",
    "voice-quiet-guests.test.ts",
    "voice-thermostats.test.ts",
    "voice-duck.test.ts",
    "wake-word.test.ts",
    "wake-voices.test.ts",
    "kiosk-background.test.ts",
    "kiosk-feeds.test.ts",
    "rental-calendar.test.ts",
    "kiosk-calendar-wait.test.ts",
    "kiosk-exit-pin.test.ts",
    "kiosk-client-errors.test.ts",
    "babysitter-info.test.ts",
    "babysitter-tonight.integration.ts",
    "spotify-client.test.ts",
    "spotify-player.test.ts",
    "espn-fantasy.test.ts",
    "music-search.test.ts",
    "calendar-sorting.test.ts",
    "calendar-people.test.ts",
    "sonos-client.test.ts",
    "voice-sonos.test.ts",
    "music-places.test.ts",
    "voice-sonos-rooms.test.ts",
    "play-pause-matrix.test.ts",
    "music-play-matrix.test.ts",
    "music-control.test.ts",
    "household-playlists.test.ts",
    "relay-now-playing.test.ts",
    "sonos-favorites.test.ts",
    "sonos-ready.test.ts",
    "sonos-relay.test.ts",
    "honeywell-client.test.ts",
    "ecobee-client.test.ts",
    "thermostat-control.test.ts",
    "thermostat-alerts.test.ts",
    "kiosk-clock-font.test.ts",
    "simplisafe-client.test.ts",
    "ring-client.test.ts",
  "ring-live-view.test.ts",
  "kiosk-doorbell.test.ts",
  "kiosk-tomorrow.test.ts",
  "voice-cameras.test.ts",
    "chore-points.integration.ts",
    "kiosk-chores.integration.ts",
    "kiosk-chore-undo.integration.ts",
    "kid-pictures.test.ts",
    "kids-batch.integration.ts",
    "kiosk-stars.integration.ts",
    "kiosk-notes.integration.ts",
    "household-activity.integration.ts",
    "connection-health.integration.ts",
    "espn-fantasy-settings.integration.ts",
    "chore-edit-rules.test.ts",
    "grocery-receipt.test.ts",
    "grocery-rules.test.ts",
  "grocery-estimate.integration.ts",
    "member-merge.integration.ts",
    "grocery-store-memory.integration.ts",
    "kitchen-setup.test.ts",
    "home-setup.test.ts",
    "home-setup-add.integration.ts",
    "house-projects.integration.ts",
    "maintenance-supplies.integration.ts",
    "todo-cleaners.integration.ts",
    "rental-cleaners.integration.ts",
    "anniversary.integration.ts",
    "occasions.test.ts",
    "family-greeting.test.ts",
    "voice-cheers.test.ts",
    "agent-auth.test.ts",
    "agent-api.integration.ts",
    "member-avatars.integration.ts",
    "member-avatars.test.ts",
]);
if (!allowedTests.has(testFile)) {
  throw new Error(`Unknown test file: ${testFile}`);
}

const artifactDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputDir = path.join(artifactDir, ".api-test-dist");
const outputFile = path.join(outputDir, testFile.replace(/\.ts$/, ".mjs"));

await rm(outputDir, { recursive: true, force: true });
await mkdir(outputDir, { recursive: true });

let exitStatus = 0;
try {
  await build({
    entryPoints: [path.join(artifactDir, "test", testFile)],
    outfile: outputFile,
    platform: "node",
    bundle: true,
    format: "esm",
    logLevel: "warning",
    external: ["*.node", "pg-native"],
    banner: {
      js: `import { createRequire as __testCreateRequire } from "node:module";
const require = __testCreateRequire(import.meta.url);`,
    },
  });

  const result = spawnSync(process.execPath, [outputFile], {
    cwd: artifactDir,
    env: process.env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  exitStatus = result.status ?? 1;
} finally {
  await rm(outputDir, { recursive: true, force: true });
}

if (exitStatus !== 0) process.exit(exitStatus);
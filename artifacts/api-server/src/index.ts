import app from "./app";
import { logger } from "./lib/logger";
import { fixStaleMaintenanceDates, fixStaleChoreDates } from "./seed";
import { runOneTimeProdCleanup } from "./prodDataRepair";
import { startNotificationScheduler } from "./notifications";
import { ensureWebPushSchema } from "./lib/webPush";
import { startChatAttachmentFinalizer } from "./lib/chatAttachmentFinalizer";
import { startThermostatAlertChecks } from "./lib/thermostatAlerts";
import { startParentAlerts } from "./lib/parentAlerts";
import { startCalendarSuggestions } from "./lib/calendarSuggestionsService";
import { startWalletJob } from "./lib/walletBucketJob";
import { startHomeCheckStillsTidy } from "./lib/homeCheckPlans";
import { startSavedShowsTidy } from "./lib/savedShows";
import { startGrabExpiry } from "./lib/choreGrabs";
import { attachLiveTranscribe } from "./routes/kioskLiveTranscribe";
import { startRingPushIfEnabled } from "./lib/ringPushStart";
import { ringTokenStore } from "./lib/ringConnection";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

await ensureWebPushSchema();

const server = app.listen(port, async (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
  // Note: demo data is intentionally NOT seeded on startup. A fresh database
  // stays empty so the onboarding wizard is the single source of initial data
  // (seeding defaults here caused duplicate families in new installs).
  // seedRecurringMaintenanceTasks was removed for the same reason: it
  // auto-inserted a large curated task list onto any house+cabin property
  // pair on every boot, which would re-pollute cleaned households.
  await runOneTimeProdCleanup();
  await fixStaleMaintenanceDates();
  await fixStaleChoreDates();
  startNotificationScheduler();
  startChatAttachmentFinalizer();
  // Reasons only (an error's name), never the error: it could carry provider or database text.
  startThermostatAlertChecks((what, name) => logger.warn({ reason: name ?? "unknown" }, what));
  // Parents' phone alerts: kinds and counts only in the log, never what a push said.
  startParentAlerts({ info: (data, message) => logger.info(data, message), warn: (data, message) => logger.warn(data, message) });
  startCalendarSuggestions({ info: (data, message) => logger.info(data, message), warn: (data, message) => logger.warn(data, message) });
  // Invest interest and stars into money (lib/walletBucketJob.ts): counts only in the log.
  startWalletJob({ info: (data, message) => logger.info(data, message), warn: (data, message) => logger.warn(data, message) });
  // Home check: stills from a walk-through nobody finished are deleted after a day. Counts only in the log.
  startHomeCheckStillsTidy({ info: (data, message) => logger.info(data, message), warn: (data, message) => logger.warn(data, message) });
  // Saved cartoon shows go after two weeks (lib/savedShows.ts). Counts only in the log.
  startSavedShowsTidy({ info: (data, message) => logger.info(data, message), warn: (data, message) => logger.warn(data, message) });
  // Up-for-grabs copies not done 24 hours after they were grabbed go back up for grabs (lib/choreGrabs.ts). Counts only.
  startGrabExpiry({ info: (data, message) => logger.info(data, message), warn: (data, message) => logger.warn(data, message) });
  // Ring's own push, so rings and motion arrive in seconds (lib/ringPushListener.ts). Reason codes and counts only.
  startRingPushIfEnabled({ info: (data, message) => logger.info(data, message), warn: (data, message) => logger.warn(data, message) }, ringTokenStore);
});

// The wall screen's live transcription stream (a WebSocket, so not an Express route).
attachLiveTranscribe(server);

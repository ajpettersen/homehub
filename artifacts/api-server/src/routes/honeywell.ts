import { randomBytes } from "node:crypto";
import { isMissingTable } from "../lib/dbErrors";
import { Router, type Response } from "express";
import { getApprovedHouseholdScope, isApprovedLinkedAdultScope } from "../middlewares/requireApprovedHousehold";
import type { PropertyAuthorizationScope } from "../lib/propertyAuthorization";
import {
  HoneywellError,
  buildHoneywellAuthorizeUrl,
  exchangeHoneywellCode,
  forgetHoneywellSession,
  honeywellConfig,
  honeywellRedirectUri,
} from "../lib/honeywellClient";
import { deleteHoneywellConnection, getHoneywellConnectionInfo, honeywellTokenStore, saveHoneywellConnection } from "../lib/honeywellConnection";
import { ThermostatChangeError, changeProblemMessage, changeThermostat, forgetThermostatCache, getThermostats } from "../lib/thermostats";
import { parseSetpointRequest } from "../lib/thermostatLimits";
import { cachedThermostatEntries, refreshThermostatEntries } from "../lib/thermostats";
import {
  DEFAULT_HIGH_F,
  DEFAULT_LOW_F,
  HIGH_RANGE_F,
  LOW_RANGE_F,
  MIN_SPREAD_F,
  alertView,
  liveThermostatAlerts,
  loadThermostatSettings,
  settingsOrDefaults,
} from "../lib/thermostatAlerts";
import { db, thermostatSettingsTable } from "@workspace/db";
import { and, eq, ne } from "drizzle-orm";
import { ecobeeTokenStore } from "../lib/ecobeeConnection";

// Connecting Honeywell Home (Resideo) from Settings → Thermostats, and reading
// thermostats in the signed-in app. Mounted after requireApprovedHousehold, so
// a signed-in household member is required; only a household admin can connect
// or disconnect. Nothing here is reachable from the wall screen (/api/kiosk).

const router = Router();

const PENDING_TTL_MS = 10 * 60_000;
const MAX_PENDING = 50;
/** OAuth `state` → who started connecting. Single use; lost on restart, which only means trying again. */
const pending = new Map<string, { householdId: number; clerkId: string; expiresAt: number }>();

function prunePending(now = Date.now()): void {
  for (const [state, entry] of pending) if (entry.expiresAt <= now) pending.delete(state);
  while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!);
}

function requireAdmin(res: Response): PropertyAuthorizationScope | null {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household administrator can connect a thermostat." });
    return null;
  }
  return scope;
}

/** A short, safe description of a failure for the log: never the error object, which could carry provider text. */
function reason(err: unknown): string {
  return err instanceof HoneywellError || err instanceof ThermostatChangeError ? err.problem : err instanceof Error ? err.name : "unknown";
}

/** Parents only: household admins and adults linked to a family record. Never a cleaner, never an unlinked account. */
function canChangeThermostats(scope: PropertyAuthorizationScope): boolean {
  return scope.role === "family" && (scope.isAdmin || isApprovedLinkedAdultScope(scope));
}

// Changes are limited per household and across the server, so a stuck page
// (or a stolen session) can't hammer the thermostat or the provider.
const CHANGE_WINDOW_MS = 10 * 60_000;
const CHANGES_PER_HOUSEHOLD = 20;
const CHANGES_PER_SERVER = 200;
const changeTimes = new Map<number, number[]>();
let serverChangeTimes: number[] = [];

function allowChange(householdId: number, now = Date.now()): boolean {
  const recent = (changeTimes.get(householdId) ?? []).filter(at => at > now - CHANGE_WINDOW_MS);
  serverChangeTimes = serverChangeTimes.filter(at => at > now - CHANGE_WINDOW_MS);
  if (recent.length >= CHANGES_PER_HOUSEHOLD || serverChangeTimes.length >= CHANGES_PER_SERVER) {
    changeTimes.set(householdId, recent);
    return false;
  }
  changeTimes.set(householdId, [...recent, now]);
  serverChangeTimes.push(now);
  return true;
}

router.get("/thermostats", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    res.setHeader("Cache-Control", "no-store");
    // Family only: a cleaner's account is limited to one property, and readings
    // (a vacation hold, heat turned down) can tell that a house is empty.
    if (scope.role !== "family") {
      res.json({ thermostats: [], providers: [] });
      return;
    }
    const snapshot = await getThermostats(scope.householdId, {
      honeywellStore: honeywellTokenStore,
      ecobeeStore: ecobeeTokenStore,
      viewerCanChange: canChangeThermostats(scope),
    });
    res.json(snapshot);
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to load thermostats");
    res.status(500).json({ error: "Couldn't load the thermostats." });
  }
});

// A parent changes a setpoint ({ key, heat?, cool? }) or returns a thermostat
// to its schedule ({ key, resume: true }). Never the mode. Signed-in app only:
// nothing under /api/kiosk or in voice reaches this.
router.post("/thermostats/change", async (req, res) => {
  const scope = getApprovedHouseholdScope(res);
  res.setHeader("Cache-Control", "no-store");
  if (!canChangeThermostats(scope)) {
    res.status(403).json({ error: "Only a parent can change the temperature." });
    return;
  }
  const key = typeof req.body?.key === "string" && /^[A-Za-z0-9_-]{22}$/.test(req.body.key) ? req.body.key : null;
  const request = parseSetpointRequest(req.body);
  if (!key || !request) {
    res.status(400).json({ error: "Choose a thermostat and a temperature." });
    return;
  }
  if (!allowChange(scope.householdId)) {
    res.status(429).json({ problem: "rate_limited", error: changeProblemMessage("rate_limited") });
    return;
  }
  try {
    const thermostat = await changeThermostat(scope.householdId, key, request, { honeywellStore: honeywellTokenStore, ecobeeStore: ecobeeTokenStore });
    req.log.info({ provider: thermostat.provider, resume: "resume" in request }, "Thermostat changed");
    res.json({ thermostat });
  } catch (err) {
    const problem = err instanceof ThermostatChangeError ? err.problem : "unavailable";
    req.log.warn({ reason: reason(err) }, "Thermostat change failed");
    const status = problem === "not_found" ? 404
      : problem === "not_allowed" || problem === "out_of_range" || problem === "mode_changed" || problem === "read_only" || problem === "refused" ? 422
        : problem === "rate_limited" ? 429
          : 502;
    res.status(status).json({ problem, error: changeProblemMessage(problem) });
  }
});

// Active thermostat alerts, for the signed-in app's banner: parents (admins and
// linked adults), the same people who see them in Home → Activity.
router.get("/thermostats/alerts", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    res.setHeader("Cache-Control", "no-store");
    // Parents only, like the Activity items: a cold or unwatched cabin says it's empty.
    if (!canChangeThermostats(scope)) {
      res.json({ alerts: [] });
      return;
    }
    // Stored and still happening: one back in range is gone at once (lib/thermostatAlerts.ts).
    const alerts = await liveThermostatAlerts(scope.householdId);
    res.json({
      alerts: alerts.map(alertView),
    });
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to load thermostat alerts");
    res.status(500).json({ error: "Couldn't load thermostat alerts." });
  }
});

// Settings → Thermostats: the wall screen's main thermostat and each one's
// alert limits. Family can look; only a household admin changes them.
router.get("/thermostats/settings", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    res.setHeader("Cache-Control", "no-store");
    if (scope.role !== "family") {
      res.status(403).json({ error: "Not available." });
      return;
    }
    const canManage = scope.isAdmin;
    let entries = cachedThermostatEntries(scope.householdId);
    if (entries.length === 0) {
      entries = (await refreshThermostatEntries(scope.householdId, { honeywellStore: honeywellTokenStore, ecobeeStore: ecobeeTokenStore })).entries;
    }
    const settings = await loadThermostatSettings(scope.householdId);
    res.json({
      canManage,
      defaults: { lowF: DEFAULT_LOW_F, highF: DEFAULT_HIGH_F, lowRange: LOW_RANGE_F, highRange: HIGH_RANGE_F, minSpread: MIN_SPREAD_F },
      thermostats: entries.map(entry => {
        const own = settings.get(entry.key) ?? settingsOrDefaults(undefined);
        return {
          // The key only goes to someone who can change these settings.
          key: canManage ? entry.key : undefined,
          name: entry.reading.name,
          place: entry.reading.place,
          showOnWall: own.showOnWall,
          alertsEnabled: own.alertsEnabled,
          lowF: own.lowF,
          highF: own.highF,
        };
      }),
    });
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to load thermostat settings");
    res.status(500).json({ error: "Couldn't load thermostat settings." });
  }
});

function limitIn(value: unknown, range: [number, number]): number | null | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  return rounded >= range[0] && rounded <= range[1] ? rounded : null;
}

router.put("/thermostats/settings", async (req, res) => {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household administrator can change thermostat settings." });
    return;
  }
  const key = typeof req.body?.key === "string" && /^[A-Za-z0-9_-]{22}$/.test(req.body.key) ? req.body.key : null;
  const lowF = limitIn(req.body?.lowF, LOW_RANGE_F);
  const highF = limitIn(req.body?.highF, HIGH_RANGE_F);
  const alertsEnabled = req.body?.alertsEnabled;
  const showOnWall = req.body?.showOnWall;
  if (!key || lowF === null || highF === null
    || (alertsEnabled !== undefined && typeof alertsEnabled !== "boolean")
    || (showOnWall !== undefined && typeof showOnWall !== "boolean")) {
    res.status(400).json({ error: `Limits must be whole degrees: low ${LOW_RANGE_F[0]}–${LOW_RANGE_F[1]}°F, high ${HIGH_RANGE_F[0]}–${HIGH_RANGE_F[1]}°F.` });
    return;
  }
  try {
    // Only a thermostat this household actually has.
    let entries = cachedThermostatEntries(scope.householdId);
    if (!entries.some(entry => entry.key === key)) {
      entries = (await refreshThermostatEntries(scope.householdId, { honeywellStore: honeywellTokenStore, ecobeeStore: ecobeeTokenStore })).entries;
    }
    if (!entries.some(entry => entry.key === key)) {
      res.status(404).json({ error: "That thermostat isn't available right now. Reload and try again." });
      return;
    }
    const current = (await loadThermostatSettings(scope.householdId)).get(key) ?? settingsOrDefaults(undefined);
    const next = {
      lowF: lowF ?? current.lowF,
      highF: highF ?? current.highF,
      alertsEnabled: alertsEnabled ?? current.alertsEnabled,
      showOnWall: showOnWall ?? current.showOnWall,
    };
    if (next.highF - next.lowF < MIN_SPREAD_F) {
      res.status(400).json({ error: `Keep the high limit at least ${MIN_SPREAD_F}° above the low one.` });
      return;
    }
    await db.transaction(async tx => {
      // One main thermostat for the wall screen.
      if (next.showOnWall) {
        await tx.update(thermostatSettingsTable).set({ showOnWall: false, updatedAt: new Date() })
          .where(and(eq(thermostatSettingsTable.householdId, scope.householdId), ne(thermostatSettingsTable.thermostatKey, key)));
      }
      const values = { showOnWall: next.showOnWall, alertsEnabled: next.alertsEnabled, lowLimitF: next.lowF, highLimitF: next.highF, updatedBy: scope.clerkId, updatedAt: new Date() };
      await tx.insert(thermostatSettingsTable).values({ householdId: scope.householdId, thermostatKey: key, ...values })
        .onConflictDoUpdate({ target: [thermostatSettingsTable.householdId, thermostatSettingsTable.thermostatKey], set: values });
    });
    res.json(next);
  } catch (err) {
    if (isMissingTable(err)) {
      res.status(503).json({ error: "Thermostat alerts need a database update before limits can be saved. Ask whoever runs HomeHub to apply migration 0087." });
      return;
    }
    req.log.error({ reason: reason(err) }, "Failed to save thermostat settings");
    res.status(500).json({ error: "Couldn't save the thermostat settings." });
  }
});

router.get("/honeywell/connection", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const connection = await getHoneywellConnectionInfo(scope.householdId);
    res.json({
      // False until HONEYWELL_CONSUMER_KEY / HONEYWELL_CONSUMER_SECRET are set in Railway.
      appConfigured: honeywellConfig() !== null,
      redirectUri: honeywellRedirectUri(),
      canManage: scope.role === "family" && scope.isAdmin,
      connected: connection !== null,
      needsReconnect: connection?.needsReconnect ?? false,
    });
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to load Honeywell connection");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/honeywell/connection/start", (req, res) => {
  const scope = requireAdmin(res);
  if (!scope) return;
  const config = honeywellConfig();
  if (!config) {
    res.status(503).json({ error: "Honeywell isn't set up yet. Add HONEYWELL_CONSUMER_KEY and HONEYWELL_CONSUMER_SECRET in Railway." });
    return;
  }
  prunePending();
  const state = randomBytes(24).toString("base64url");
  pending.set(state, { householdId: scope.householdId, clerkId: scope.clerkId, expiresAt: Date.now() + PENDING_TTL_MS });
  res.json({ url: buildHoneywellAuthorizeUrl(config, state) });
});

// Resideo sends the browser back here (the callback URL) after the parent says yes or no.
router.get("/honeywell/callback", async (req, res) => {
  const back = (result: string) => res.redirect(303, `/settings/connections?honeywell=${encodeURIComponent(result)}#thermostats`);
  const state = typeof req.query.state === "string" ? req.query.state : "";
  const entry = state ? pending.get(state) : undefined;
  if (state) pending.delete(state);
  const scope = getApprovedHouseholdScope(res);
  if (!entry || entry.expiresAt <= Date.now() || entry.clerkId !== scope.clerkId || entry.householdId !== scope.householdId
    || scope.role !== "family" || !scope.isAdmin) {
    back("expired");
    return;
  }
  if (typeof req.query.error === "string") {
    back(req.query.error === "access_denied" ? "denied" : "failed");
    return;
  }
  const code = typeof req.query.code === "string" ? req.query.code : "";
  const config = honeywellConfig();
  if (!code || !config) {
    back("failed");
    return;
  }
  try {
    const tokens = await exchangeHoneywellCode(config, code);
    if (!tokens.refreshToken) throw new HoneywellError("unavailable", "no refresh token");
    await saveHoneywellConnection(scope.householdId, { refreshToken: tokens.refreshToken, connectedBy: scope.clerkId });
    forgetHoneywellSession(scope.householdId);
    forgetThermostatCache(scope.householdId, "honeywell");
    back("connected");
  } catch (err) {
    req.log.warn({ reason: reason(err) }, "Honeywell connection failed");
    back("failed");
  }
});

router.delete("/honeywell/connection", async (req, res) => {
  try {
    const scope = requireAdmin(res);
    if (!scope) return;
    await deleteHoneywellConnection(scope.householdId);
    forgetHoneywellSession(scope.householdId);
    forgetThermostatCache(scope.householdId, "honeywell");
    res.status(204).send();
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to disconnect Honeywell");
    res.status(500).json({ error: "Couldn't disconnect Honeywell. Please try again." });
  }
});

export default router;

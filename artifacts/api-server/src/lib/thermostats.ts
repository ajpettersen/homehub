// Every thermostat the household has connected, for the signed-in app:
// Honeywell (Resideo) and ecobee. Each provider is read on its own and fails
// on its own, so one outage never hides the other.
//
// Readings are cached per household and provider: Resideo asks apps to poll
// no more than every five minutes (ecobee every three), and a failure is
// remembered for a minute so a broken provider isn't hammered by page loads.
//
// Changing a setpoint (parents, signed-in app only) goes through
// changeThermostat: the browser names a thermostat by an opaque key, and the
// server looks up the provider's device id (never sent to a browser), checks
// the change against HomeHub's limits (lib/thermostatLimits.ts) and the
// device's own, and only then calls the provider.

import { createHmac, randomBytes } from "node:crypto";
import { isHomeHubDataError, sqlState } from "./dbErrors";
import {
  HoneywellError,
  fetchHoneywellDevices,
  honeywellConfig,
  honeywellProblemMessage,
  setHoneywellSetpoints,
  type HoneywellTarget,
  type HoneywellTokenStore,
  type ThermostatReading,
} from "./honeywellClient";
import {
  EcobeeError,
  ecobeeProblemMessage,
  ecobeeSessionCanWrite,
  fetchEcobeeDevices,
  setEcobeeSetpoints,
  type EcobeeTarget,
  type EcobeeTokenStore,
} from "./ecobeeClient";
import { checkSetpointChange, limitsFor, toTenthsF, type SetpointRequest, type ThermostatLimits } from "./thermostatLimits";

export const READING_TTL_MS = 5 * 60_000;
export const FAILURE_TTL_MS = 60_000;

export type ThermostatProvider = "honeywell" | "ecobee";

export interface ProviderStatus {
  provider: ThermostatProvider;
  /** False when this provider isn't connected (or its app keys aren't set): nothing to show, not an error. */
  connected: boolean;
  problem: string | null;
  problemMessage: string | null;
  /** When these readings came from the provider (ISO time), for "updated 3 min ago". */
  readAt: string | null;
}

export interface ThermostatsSnapshot {
  thermostats: ThermostatReading[];
  providers: ProviderStatus[];
}

type Target = { provider: "honeywell"; honeywell: HoneywellTarget } | { provider: "ecobee"; ecobee: EcobeeTarget };
/** `key` is kept on stale readings (whose target is dropped), so alerts and the wall screen still know which is which. */
type Device = { reading: ThermostatReading; target: Target | null; key?: string };
type CacheEntry = { expiresAt: number; devices: Device[]; status: ProviderStatus };
const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<CacheEntry>>();
/** Bumped on connect/disconnect, so a read already under way can't cache the old account's readings. */
const generations = new Map<string, number>();

const keyOf = (provider: ThermostatProvider, householdId: number) => `${provider}:${householdId}`;

export function forgetThermostatCache(householdId: number, provider?: ThermostatProvider): void {
  for (const name of provider ? [provider] : (["honeywell", "ecobee"] as const)) {
    const key = keyOf(name, householdId);
    cache.delete(key);
    inFlight.delete(key);
    generations.set(key, (generations.get(key) ?? 0) + 1);
  }
}

// ── opaque keys: the browser never sees a device id (Resideo's contain the MAC address) ──

const fallbackKeySecret = randomBytes(32);
function thermostatKey(householdId: number, target: Target): string {
  const deviceId = target.provider === "honeywell" ? `${target.honeywell.locationId}/${target.honeywell.deviceId}` : target.ecobee.identifier;
  const secret = process.env.SESSION_SECRET?.trim() || fallbackKeySecret;
  return createHmac("sha256", secret).update(`thermostat-key-v1:${householdId}:${target.provider}:${deviceId}`).digest("base64url").slice(0, 22);
}

function deviceKey(householdId: number, device: Device): string | null {
  return device.target ? thermostatKey(householdId, device.target) : device.key ?? null;
}

interface ProviderReader {
  provider: ThermostatProvider;
  read: () => Promise<Device[]>;
  /** The provider's error → [problem code, message]; anything unknown is "unavailable". */
  explain: (error: unknown) => { problem: string; message: string };
}

/** Settings only: Home shows nothing for a provider that isn't connected (connected is false). */
const SERVER_ERROR_MESSAGE: Record<ThermostatProvider, string> = {
  ecobee: "HomeHub couldn't load the ecobee connection just now. Try again in a few minutes.",
  honeywell: "HomeHub couldn't load the Honeywell connection just now. Try again in a few minutes.",
};

function disconnected(provider: ThermostatProvider): ProviderStatus {
  return { provider, connected: false, problem: null, problemMessage: null, readAt: null };
}

async function readProvider(householdId: number, reader: ProviderReader, now: () => number): Promise<CacheEntry> {
  const key = keyOf(reader.provider, householdId);
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now()) return cached;
  const pending = inFlight.get(key);
  if (pending) return pending;
  const generation = generations.get(key) ?? 0;
  const work = (async (): Promise<CacheEntry> => {
    const at = now();
    try {
      const devices = await reader.read();
      return { expiresAt: at + READING_TTL_MS, devices, status: { provider: reader.provider, connected: true, problem: null, problemMessage: null, readAt: new Date(at).toISOString() } };
    } catch (error) {
      // HomeHub's own database, not the provider: never "isn't answering". A
      // table not there yet (its migration) is simply "not connected".
      const state = sqlState(error);
      if (state === "42P01") return { expiresAt: at + FAILURE_TTL_MS, devices: [], status: disconnected(reader.provider) };
      if (isHomeHubDataError(error)) {
        console.error("Couldn't read the thermostat connection", reader.provider, state ?? "no_code");
        return {
          expiresAt: at + FAILURE_TTL_MS,
          devices: [],
          status: { provider: reader.provider, connected: false, problem: "server_error", problemMessage: SERVER_ERROR_MESSAGE[reader.provider], readAt: null },
        };
      }
      const { problem, message } = reader.explain(error);
      if (problem === "not_connected") return { expiresAt: at + FAILURE_TTL_MS, devices: [], status: disconnected(reader.provider) };
      // Keep showing the last good readings (marked stale by readAt) while the provider is down.
      const last = cache.get(key);
      const keep = problem !== "reconnect";
      return {
        expiresAt: at + FAILURE_TTL_MS,
        // Stale readings stay visible but can't be changed: their targets are dropped.
        devices: keep ? (last?.devices ?? []).map(device => ({ reading: device.reading, target: null, key: deviceKey(householdId, device) ?? undefined })) : [],
        status: { provider: reader.provider, connected: true, problem, problemMessage: message, readAt: keep ? last?.status.readAt ?? null : null },
      };
    }
  })();
  inFlight.set(key, work);
  try {
    const entry = await work;
    if ((generations.get(key) ?? 0) === generation) cache.set(key, entry);
    return entry;
  } finally {
    if (inFlight.get(key) === work) inFlight.delete(key);
  }
}

export interface ThermostatDeps {
  honeywellStore: HoneywellTokenStore;
  ecobeeStore?: EcobeeTokenStore;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}

async function readAll(householdId: number, deps: ThermostatDeps): Promise<{ ecobee: CacheEntry; honeywell: CacheEntry }> {
  const now = deps.now ?? Date.now;
  const config = honeywellConfig(deps.env);
  const ecobeeStore = deps.ecobeeStore;
  const [ecobee, honeywell] = await Promise.all([
    ecobeeStore
      ? readProvider(householdId, {
        provider: "ecobee",
        read: async () => (await fetchEcobeeDevices(householdId, ecobeeStore))
          .map(({ reading, target }) => ({ reading, target: target ? { provider: "ecobee" as const, ecobee: target } : null })),
        explain: error => {
          const problem = error instanceof EcobeeError ? error.problem : "unavailable";
          return { problem, message: ecobeeProblemMessage(problem) };
        },
      }, now)
      : Promise.resolve<CacheEntry>({ expiresAt: 0, devices: [], status: disconnected("ecobee") }),
    config
      ? readProvider(householdId, {
        provider: "honeywell",
        read: async () => (await fetchHoneywellDevices(householdId, config, deps.honeywellStore))
          .map(({ reading, target }) => ({ reading, target: target ? { provider: "honeywell" as const, honeywell: target } : null })),
        explain: error => {
          const problem = error instanceof HoneywellError ? error.problem : "unavailable";
          return { problem, message: honeywellProblemMessage(problem) };
        },
      }, now)
      : Promise.resolve<CacheEntry>({ expiresAt: 0, devices: [], status: disconnected("honeywell") }),
  ]);
  return { ecobee, honeywell };
}

function deviceLimits(device: Device): ThermostatLimits | null {
  const { reading, target } = device;
  if (!target) return null;
  if (target.provider === "honeywell") return limitsFor(reading.unit, target.honeywell.heatRange, target.honeywell.coolRange, null);
  // ecobee's ranges are tenths of °F.
  const inUnit = (pair: [number, number] | null): [number, number] | null => {
    if (!pair) return null;
    const [low, high] = [pair[0] / 10, pair[1] / 10];
    return reading.unit === "F" ? [low, high] : [(low - 32) * 5 / 9, (high - 32) * 5 / 9];
  };
  const gapF = target.ecobee.minDeltaTenths / 10;
  return limitsFor(reading.unit, inUnit(target.ecobee.heatRange), inUnit(target.ecobee.coolRange), reading.unit === "F" ? gapF : gapF * 5 / 9);
}

function providerAllowsChanges(householdId: number, device: Device): boolean {
  if (!device.target || !device.reading.online) return false;
  if (!["heat", "cool", "auto"].includes(device.reading.mode)) return false;
  return device.target.provider === "honeywell" || ecobeeSessionCanWrite(householdId) === true;
}

/** What the browser gets: readings plus an opaque key, and whether (and within what) this viewer may change each. */
function present(householdId: number, device: Device, viewerCanChange: boolean): ThermostatReading {
  const changeable = viewerCanChange && providerAllowsChanges(householdId, device);
  const limits = changeable ? deviceLimits(device) : null;
  return {
    ...device.reading,
    key: viewerCanChange && device.target ? thermostatKey(householdId, device.target) : undefined,
    canChange: limits !== null,
    limits: limits ? { heat: limits.heat, cool: limits.cool, gap: limits.gap } : null,
  };
}

export async function getThermostats(
  householdId: number,
  deps: ThermostatDeps & { viewerCanChange?: boolean },
): Promise<ThermostatsSnapshot> {
  const { ecobee, honeywell } = await readAll(householdId, deps);
  const viewerCanChange = deps.viewerCanChange === true;
  // Home (ecobee) first, then the cabin.
  return {
    thermostats: [...ecobee.devices, ...honeywell.devices].map(device => present(householdId, device, viewerCanChange)),
    providers: deps.ecobeeStore ? [ecobee.status, honeywell.status] : [honeywell.status],
  };
}

// ── changing a setpoint ──────────────────────────────────────────────────────

export type ChangeProblem =
  | "not_found" // no thermostat with that key (or its readings are stale)
  | "not_allowed" // offline, off, or a mode HomeHub doesn't change
  | "out_of_range"
  | "mode_changed" // someone changed the mode at the thermostat since the app last read it
  | "read_only" // ecobee connected without "Allow changing the temperature"
  | "refused"
  | "reconnect"
  | "rate_limited"
  | "unavailable";

export class ThermostatChangeError extends Error {
  constructor(public readonly problem: ChangeProblem, message: string) {
    super(message);
    this.name = "ThermostatChangeError";
  }
}

export function changeProblemMessage(problem: ChangeProblem): string {
  switch (problem) {
    case "not_found": return "That thermostat isn't available right now. Reload and try again.";
    case "not_allowed": return "That thermostat can't be changed from HomeHub right now (it's off, offline, or in a mode HomeHub doesn't change).";
    case "out_of_range": return "That temperature is outside what HomeHub allows for this thermostat.";
    case "mode_changed": return "The thermostat's mode was changed since this page loaded. Reload and try again.";
    case "read_only": return ecobeeProblemMessage("read_only");
    case "refused": return "The thermostat didn't accept that change.";
    case "reconnect": return "The thermostat needs to be connected again. A parent can do that in Settings → Connections → Thermostats.";
    case "rate_limited": return "Too many changes. Wait a few minutes and try again.";
    case "unavailable": return "Couldn't reach the thermostat. Try again in a minute.";
  }
}

function asChangeError(error: unknown): ThermostatChangeError {
  if (error instanceof ThermostatChangeError) return error;
  const problem = error instanceof HoneywellError || error instanceof EcobeeError ? error.problem : "unavailable";
  const mapped: ChangeProblem = problem === "refused" || problem === "reconnect" || problem === "rate_limited" || problem === "read_only"
    ? problem
    : problem === "not_connected" ? "not_found" : "unavailable";
  return new ThermostatChangeError(mapped, `provider said ${problem}`);
}

/** The cached device after a change went through, so the app shows it straight away. */
function afterChange(device: Device, heat: number | null, cool: number | null): Device {
  const target = device.target!;
  const unit = device.reading.unit;
  const reading: ThermostatReading = {
    ...device.reading,
    heatSetpoint: heat ?? device.reading.heatSetpoint,
    coolSetpoint: cool ?? device.reading.coolSetpoint,
    // Honeywell keeps a permanent hold permanent; ecobee's change always holds until the next scheduled period.
    hold: target.provider === "honeywell" && device.reading.hold === "permanent" ? "permanent" : "temporary",
  };
  if (target.provider === "ecobee") {
    return {
      reading,
      target: {
        provider: "ecobee",
        ecobee: {
          ...target.ecobee,
          heatTenths: heat !== null ? toTenthsF(heat, unit) : target.ecobee.heatTenths,
          coolTenths: cool !== null ? toTenthsF(cool, unit) : target.ecobee.coolTenths,
        },
      },
    };
  }
  const status = target.honeywell.values.thermostatSetpointStatus;
  return {
    reading,
    target: {
      provider: "honeywell",
      honeywell: {
        ...target.honeywell,
        values: {
          ...target.honeywell.values,
          ...(heat !== null ? { heatSetpoint: heat } : {}),
          ...(cool !== null ? { coolSetpoint: cool } : {}),
          ...(status === "NoHold" || status === undefined ? { thermostatSetpointStatus: "TemporaryHold" } : {}),
        },
      },
    },
  };
}

/**
 * Changes one thermostat's setpoint(s), or returns it to its schedule.
 * The caller has already checked the person is a parent and the rate limit.
 * Returns the reading as it now stands.
 */
export async function changeThermostat(
  householdId: number,
  key: string,
  request: SetpointRequest,
  deps: ThermostatDeps,
): Promise<ThermostatReading> {
  const { ecobee, honeywell } = await readAll(householdId, deps);
  let entry: CacheEntry | undefined;
  let index = -1;
  for (const candidate of [ecobee, honeywell]) {
    index = candidate.devices.findIndex(device => device.target && thermostatKey(householdId, device.target) === key);
    if (index >= 0) {
      entry = candidate;
      break;
    }
  }
  if (!entry) throw new ThermostatChangeError("not_found", "no such thermostat");
  const cached = entry.devices[index];
  const provider = cached.target!.provider;

  // Read this thermostat fresh before writing: Honeywell's change sends the
  // mode back with the setpoints, and ecobee's hold sends both setpoints, so a
  // cached reading (up to 5 minutes old) could undo a change made at the
  // thermostat. If the mode moved since the app last showed it, refuse and let
  // the app reload rather than guess.
  let fresh: Device[];
  try {
    if (provider === "honeywell") {
      const config = honeywellConfig(deps.env);
      if (!config) throw new ThermostatChangeError("not_found", "honeywell not configured");
      fresh = (await fetchHoneywellDevices(householdId, config, deps.honeywellStore))
        .map(({ reading, target }) => ({ reading, target: target ? { provider: "honeywell" as const, honeywell: target } : null }));
    } else {
      if (!deps.ecobeeStore) throw new ThermostatChangeError("not_found", "ecobee not configured");
      fresh = (await fetchEcobeeDevices(householdId, deps.ecobeeStore))
        .map(({ reading, target }) => ({ reading, target: target ? { provider: "ecobee" as const, ecobee: target } : null }));
    }
  } catch (error) {
    throw asChangeError(error);
  }
  const freshIndex = fresh.findIndex(candidate => candidate.target && thermostatKey(householdId, candidate.target) === key);
  if (freshIndex < 0) {
    forgetThermostatCache(householdId, provider);
    throw new ThermostatChangeError("not_found", "thermostat gone");
  }
  const device = fresh[freshIndex];
  const target = device.target!;
  if (device.reading.mode !== cached.reading.mode) {
    forgetThermostatCache(householdId, provider);
    throw new ThermostatChangeError("mode_changed", "mode changed since the last reading");
  }
  if (!providerAllowsChanges(householdId, device)) {
    const readOnly = target.provider === "ecobee" && device.reading.online && ecobeeSessionCanWrite(householdId) === false;
    throw new ThermostatChangeError(readOnly ? "read_only" : "not_allowed", "not changeable");
  }
  const limits = deviceLimits(device);
  if (!limits) throw new ThermostatChangeError("not_allowed", "no limits");
  const checked = checkSetpointChange(device.reading, limits, request);
  if (!checked.ok) throw new ThermostatChangeError(checked.problem, checked.problem);

  try {
    if (target.provider === "honeywell") {
      const config = honeywellConfig(deps.env);
      if (!config) throw new ThermostatChangeError("not_found", "honeywell not configured");
      await setHoneywellSetpoints(householdId, config, deps.honeywellStore, target.honeywell,
        checked.resume ? { resume: true } : { heat: checked.heat, cool: checked.cool });
    } else {
      if (!deps.ecobeeStore) throw new ThermostatChangeError("not_found", "ecobee not configured");
      if (checked.resume) {
        await setEcobeeSetpoints(householdId, deps.ecobeeStore, target.ecobee, { resume: true });
      } else {
        // ecobee's hold always takes both; the one not being changed keeps its current value.
        const heatTenths = checked.heat !== null ? toTenthsF(checked.heat, device.reading.unit) : target.ecobee.heatTenths;
        const coolTenths = checked.cool !== null ? toTenthsF(checked.cool, device.reading.unit) : target.ecobee.coolTenths;
        if (heatTenths === null || coolTenths === null) throw new ThermostatChangeError("not_allowed", "current setpoints unknown");
        await setEcobeeSetpoints(householdId, deps.ecobeeStore, target.ecobee, { heatTenths, coolTenths });
      }
    }
  } catch (error) {
    throw asChangeError(error);
  }

  if (checked.resume) {
    // The schedule's setpoints aren't known until the next read; ask again on the next load.
    forgetThermostatCache(householdId, target.provider);
    return { ...present(householdId, device, true), hold: "schedule" };
  }
  const updated = afterChange(device, checked.heat, checked.cool);
  // The fresh read plus the change becomes the cache, unless a reconnect replaced it meanwhile.
  if (cache.get(keyOf(provider, householdId)) === entry) {
    entry.devices = fresh.map((existing, at) => at === freshIndex ? updated : existing);
  }
  return present(householdId, updated, true);
}

// ── for alerts and the wall screen (server-side only) ────────────────────────

/** One thermostat with its key and how fresh its reading is. Never sent to a browser as is. */
export interface ThermostatEntry {
  key: string;
  reading: ThermostatReading;
  /** When the provider last answered (ISO), even if this reading is being kept through an outage. */
  readAt: string | null;
  /** The provider's last read failed; this is the last good reading. */
  stale: boolean;
}

function entriesOf(householdId: number, entries: (CacheEntry | undefined)[]): ThermostatEntry[] {
  const list: ThermostatEntry[] = [];
  for (const entry of entries) {
    if (!entry) continue;
    for (const device of entry.devices) {
      const key = deviceKey(householdId, device);
      if (!key) continue;
      const { key: _k, canChange: _c, limits: _l, ...reading } = device.reading;
      list.push({ key, reading, readAt: entry.status.readAt, stale: entry.status.problem !== null });
    }
  }
  return list;
}

/** Reads (through the cache, so at most every 5 minutes per provider) and lists every thermostat. For the alert check. */
export async function refreshThermostatEntries(
  householdId: number,
  deps: ThermostatDeps,
): Promise<{ entries: ThermostatEntry[]; failed: boolean; needsReconnect: ThermostatProvider[] }> {
  const { ecobee, honeywell } = await readAll(householdId, deps);
  const failed = [ecobee, honeywell].some(entry => entry.status.problem !== null && entry.status.problem !== "reconnect");
  const needsReconnect = [ecobee, honeywell].filter(entry => entry.status.problem === "reconnect").map(entry => entry.status.provider);
  return { entries: entriesOf(householdId, [ecobee, honeywell]), failed, needsReconnect };
}

/** A stable 22-character key for "this provider's sign-in", so a lost login can be an alert like any thermostat. */
export function signInAlertKey(householdId: number, provider: ThermostatProvider): string {
  const secret = process.env.SESSION_SECRET?.trim() || fallbackKeySecret;
  return createHmac("sha256", secret).update(`thermostat-signin-v1:${householdId}:${provider}`).digest("base64url").slice(0, 22);
}

/**
 * Whatever is in the cache, however old, without ever calling a provider.
 * The wall screen uses only this: a paired screen polling can never cause a
 * call to ecobee or Resideo. The alert check keeps the cache warm.
 */
export function cachedThermostatEntries(householdId: number): ThermostatEntry[] {
  return entriesOf(householdId, [cache.get(keyOf("ecobee", householdId)), cache.get(keyOf("honeywell", householdId))]);
}

/** What the wall screen may change on one thermostat: HomeHub's limits narrowed by the device's, in its unit. */
export interface ThermostatControl {
  heat: [number, number] | null;
  cool: [number, number] | null;
  gap: number;
  step: number;
  /** A hold is on (not following the schedule), so "Back to schedule" makes sense. */
  held: boolean;
}

/**
 * The cached thermostats that could be changed right now, by key, without
 * ever calling a provider (the same rule as the app's canChange: online, in
 * heat/cool/auto, a fresh reading, and ecobee allowed to write). Stale
 * readings have no target, so they never get controls. For the wall screen,
 * which still sends every change through changeThermostat.
 */
export function cachedThermostatControls(householdId: number): Map<string, ThermostatControl> {
  const controls = new Map<string, ThermostatControl>();
  for (const provider of ["ecobee", "honeywell"] as const) {
    const entry = cache.get(keyOf(provider, householdId));
    if (!entry || entry.status.problem !== null) continue;
    for (const device of entry.devices) {
      if (!device.target || !providerAllowsChanges(householdId, device)) continue;
      const limits = deviceLimits(device);
      if (!limits || (!limits.heat && !limits.cool)) continue;
      controls.set(thermostatKey(householdId, device.target), {
        heat: limits.heat,
        cool: limits.cool,
        gap: limits.gap,
        step: limits.step,
        held: device.reading.hold !== null && device.reading.hold !== "schedule",
      });
    }
  }
  return controls;
}

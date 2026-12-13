/**
 * Quick setup's built-in catalogue: what a home like this needs looked after,
 * and which chores and routines suit a kid of this age. Fixed rules, no AI,
 * so the same answers always give the same list. No database here
 * (`test:home-setup`).
 */
import { addMaintenanceDays } from "./maintenanceDates";
import { findExisting } from "./homeSetupMatch";
import type { HomeAnswers, KidsAnswers, RoutineKind, Winters } from "./homeSetupAnswers";
// Types only: kidRoutines needs the database, and this file stays free of it.
import type { RoutineIcon } from "./kidRoutines";

// ── Maintenance ──────────────────────────────────────────────────────────

export const AREAS = ["cabin", "heating", "water", "kitchen", "outside", "safety", "vehicles"] as const;
export type Area = typeof AREAS[number];
export type MaintenanceCategory = "filter" | "water" | "seasonal" | "appliance" | "yard" | "other" | "cleaning";

/** A season a job belongs to; the month depends on the winters (and the hemisphere). */
export type Season = "spring" | "lateSpring" | "summer" | "earlyFall" | "fall" | "lateFall" | "winter";

const SEASON_MONTH: Record<Winters, Record<Season, number>> = {
  // Snow until April: outside spring jobs wait for May, winter prep starts in September.
  cold: { spring: 4, lateSpring: 5, summer: 7, earlyFall: 9, fall: 10, lateFall: 11, winter: 1 },
  mild: { spring: 3, lateSpring: 4, summer: 6, earlyFall: 10, fall: 11, lateFall: 11, winter: 1 },
  hot: { spring: 3, lateSpring: 4, summer: 6, earlyFall: 10, fall: 11, lateFall: 12, winter: 1 },
};

export function seasonMonth(season: Season, winters: Winters, southern: boolean): number {
  const month = SEASON_MONTH[winters][season];
  return southern ? ((month + 5) % 12) + 1 : month;
}

/**
 * The first day a job in `month` is due, from `today` ("YYYY-MM-DD"): today
 * if we're in that month, else the 1st of its next occurrence.
 */
export function nextInMonth(today: string, month: number): string {
  const [year, thisMonth] = today.split("-").map(Number);
  if (thisMonth === month) return today;
  const nextYear = month > thisMonth ? year : year + 1;
  return `${nextYear}-${String(month).padStart(2, "0")}-01`;
}

export interface MaintenanceProposal {
  /** Unique within one proposal. */
  key: string;
  area: Area;
  title: string;
  description: string | null;
  category: MaintenanceCategory;
  frequencyDays: number;
  nextDueDate: string;
  /** Pre-ticked on the review screen. */
  checked: boolean;
  /** The existing task this looks like; such items are skipped. */
  existing: string | null;
}

interface Job {
  key: string;
  area: Area;
  title: string;
  category: MaintenanceCategory;
  days: number;
  seasons?: Season[];
  description?: string;
  /** Off by default: a nice-to-have. */
  optional?: boolean;
  /** A landlord's job: off by default for renters. */
  ownerJob?: boolean;
  aliases?: string[];
}

/** Every job the answers call for, in the order they're shown. */
export function maintenanceJobs(a: HomeAnswers): Job[] {
  const jobs: Job[] = [];
  const add = (job: Job) => jobs.push(job);
  const has = <T extends string>(list: readonly T[], item: T) => list.includes(item);
  const cold = a.winters === "cold";
  const hot = a.winters === "hot";
  const detached = a.homeType === "house" || a.homeType === "cabin";
  // A cabin shut for the winter: opening and closing cover the water, and nobody clears snow.
  const closedForWinter = a.homeType === "cabin" && a.cabinUse === "seasonal";

  // The cabin: opening and closing, propane, the dock, guests. Turnover
  // cleanings come from the rental calendar, so the only cleaning here is an
  // optional deep clean.
  if (a.homeType === "cabin") {
    const extra = (item: typeof a.cabinExtras[number]) => a.cabinExtras.includes(item);
    if (a.cabinUse === "seasonal") {
      add({ key: "cabin-open", area: "cabin", category: "seasonal", title: "Open the cabin for the season", days: 365, seasons: [cold ? "lateSpring" : "spring"],
        description: "Turn the water back on, look for leaks and mice, and test the detectors.",
        aliases: ["Open cabin", "Open up the cabin", "Cabin opening", "Open the cabin"] });
      add({ key: "cabin-close", area: "cabin", category: "seasonal", title: "Close the cabin for the season", days: 365, seasons: ["fall"],
        description: "Shut off the water and drain the lines and water heater, empty the fridge, and turn the heat down or off.",
        aliases: ["Close cabin", "Close up the cabin", "Shut down the cabin", "Close the cabin", "Shut off cabin water"] });
      if (cold) {
        add({ key: "cabin-winterize", area: "cabin", category: "seasonal", title: "Winterize the cabin plumbing", days: 365, seasons: ["fall"],
          description: "Blow out the water lines and put RV antifreeze in the drains and toilets.",
          aliases: ["Winterize plumbing", "Winterize water lines", "Blow out water lines", "Winterize cabin"] });
      }
      add({ key: "cabin-deep-clean", area: "cabin", category: "cleaning", title: "Deep clean when opening", days: 365, seasons: [cold ? "lateSpring" : "spring"], optional: true,
        aliases: ["Deep clean cabin", "Spring cleaning", "Deep clean"] });
    } else {
      add({ key: "cabin-deep-clean", area: "cabin", category: "cleaning", title: "Seasonal deep clean", days: 365, seasons: ["spring"], optional: true,
        aliases: ["Deep clean cabin", "Spring cleaning", "Deep clean when opening", "Deep clean"] });
    }
    if (extra("propane")) {
      add({ key: "propane-level", area: "cabin", category: "other", title: "Check propane tank level", description: "Order a refill before it drops below 20%.",
        aliases: ["Check propane", "Propane level"],
        ...(closedForWinter ? { days: 180, seasons: [cold ? "lateSpring" : "spring", "earlyFall"] } : { days: 90 }) });
      add({ key: "propane-fill", area: "cabin", category: "seasonal", title: "Fill the propane tank before winter", days: 365, seasons: ["earlyFall"],
        aliases: ["Order propane", "Schedule propane delivery", "Propane refill"] });
      add({ key: "propane-safety", area: "cabin", category: "seasonal", title: "Check propane lines and appliances for leaks", days: 365, ownerJob: true, optional: true,
        aliases: ["Propane leak check", "Propane inspection"] });
    }
    if (extra("dock")) {
      if (cold) {
        add({ key: "dock-in", area: "cabin", category: "seasonal", title: "Put the dock in", days: 365, seasons: ["lateSpring"], aliases: ["Install dock", "Dock in"] });
        add({ key: "dock-out", area: "cabin", category: "seasonal", title: "Take the dock out", days: 365, seasons: ["fall"], aliases: ["Remove dock", "Dock out", "Pull the dock"] });
      } else {
        add({ key: "dock-check", area: "cabin", category: "seasonal", title: "Check the dock for loose boards and hardware", days: 365, seasons: ["spring"], aliases: ["Inspect dock", "Dock inspection"] });
      }
    }
    if (extra("boatLift")) {
      if (cold) {
        add({ key: "lift-in", area: "cabin", category: "seasonal", title: "Put the boat lift in", days: 365, seasons: ["lateSpring"], aliases: ["Install boat lift", "Boat lift in"] });
        add({ key: "lift-out", area: "cabin", category: "seasonal", title: "Take the boat lift out", days: 365, seasons: ["fall"], aliases: ["Remove boat lift", "Boat lift out"] });
      } else {
        add({ key: "lift-check", area: "cabin", category: "seasonal", title: "Check and grease the boat lift", days: 365, seasons: ["spring"], aliases: ["Inspect boat lift", "Boat lift service"] });
      }
    }
    if (extra("snowLoad")) {
      add({ key: "snow-load", area: "cabin", category: "seasonal", title: "Check the roof for heavy snow", days: 365, seasons: ["winter"],
        description: "After big storms, rake the roof or call someone before the snow gets deep.",
        aliases: ["Roof snow load", "Rake the roof", "Clear snow off the roof", "Snow load check"] });
    }
    if (extra("mice")) {
      add(a.cabinUse === "seasonal"
        ? { key: "mice", area: "cabin", category: "other", title: "Check for mice and reset traps", days: 180, seasons: [cold ? "lateSpring" : "spring", "fall"],
          aliases: ["Check mouse traps", "Mouse check", "Set mouse traps", "Pest check"] }
        : { key: "mice", area: "cabin", category: "other", title: "Check for mice and reset traps", days: 90,
          aliases: ["Check mouse traps", "Mouse check", "Set mouse traps", "Pest check"] });
    }
    if (a.rentedOut) {
      add({ key: "rental-locks", area: "cabin", category: "other", title: "Check locks and change the door code", days: 90,
        aliases: ["Change door code", "Check door codes", "Change lock code"] });
      add({ key: "rental-safety", area: "cabin", category: "seasonal", title: "Guest safety check", days: 365, seasons: ["lateSpring"],
        description: "Detectors work, extinguisher is charged, and the exit and emergency info is posted.",
        aliases: ["Rental safety check", "Guest safety"] });
    }
  }

  // Heating & cooling
  const forcedAir = has(a.systems, "furnace") || has(a.systems, "centralAc") || has(a.systems, "heatPump");
  if (forcedAir) {
    const sizes = a.filterSizes.length ? a.filterSizes : [null];
    for (const size of sizes) {
      const thick = size ? Number(size.split("x")[2]) >= 3 : false;
      add({
        key: `hvac-filter${size ? `:${size}` : ""}`, area: "heating", category: "filter",
        title: size ? `Replace furnace filter (${size})` : "Replace furnace filter",
        days: thick ? 180 : hot ? 60 : 90,
        description: size ? `Size ${size}. Keep a spare on hand.` : "Note the size printed on the filter's edge.",
        aliases: ["Replace HVAC filter", "Replace air filter"],
      });
    }
  }
  if (has(a.systems, "furnace")) {
    add({ key: "furnace-service", area: "heating", category: "seasonal", title: "Schedule furnace tune-up", days: 365, seasons: ["earlyFall"], ownerJob: true,
      aliases: ["Furnace service", "Schedule furnace service", "Furnace maintenance", "Schedule seasonal HVAC service"] });
  }
  if (has(a.systems, "boiler")) {
    add({ key: "boiler-service", area: "heating", category: "seasonal", title: "Schedule boiler service", days: 365, seasons: ["earlyFall"], ownerJob: true });
    add({ key: "bleed-radiators", area: "heating", category: "seasonal", title: "Bleed radiators", days: 365, seasons: ["earlyFall"] });
  }
  if (has(a.systems, "heatPump")) {
    add({ key: "heat-pump-service", area: "heating", category: "seasonal", title: "Schedule heat pump service", days: 365, seasons: ["spring"], ownerJob: true });
  }
  if (has(a.systems, "centralAc")) {
    add({ key: "ac-service", area: "heating", category: "seasonal", title: "Schedule AC tune-up", days: 365, seasons: ["spring"], ownerJob: true, optional: !hot,
      aliases: ["AC service", "Air conditioner service", "Schedule AC service"] });
  }
  if (has(a.systems, "centralAc") || has(a.systems, "heatPump")) {
    add({ key: "condenser", area: "heating", category: "seasonal", title: "Clear and hose off the outside AC unit", days: 365, seasons: ["lateSpring"],
      aliases: ["Clean AC condenser", "Clean condenser coils"] });
  }
  if (has(a.systems, "miniSplit")) {
    add({ key: "mini-split-filters", area: "heating", category: "filter", title: "Clean mini-split filters", days: 30 });
    add({ key: "mini-split-service", area: "heating", category: "seasonal", title: "Schedule mini-split service", days: 365, seasons: ["spring"], ownerJob: true, optional: true });
  }
  if (has(a.systems, "windowAc")) {
    add({ key: "window-ac-in", area: "heating", category: "seasonal", title: "Put in window AC units", days: 365, seasons: ["lateSpring"] });
    add({ key: "window-ac-out", area: "heating", category: "seasonal", title: "Take out window AC units", days: 365, seasons: ["earlyFall"] });
  }
  if (has(a.systems, "humidifier")) {
    add({ key: "humidifier-pad", area: "heating", category: "filter", title: "Replace furnace humidifier pad", days: 365, seasons: ["earlyFall"],
      aliases: ["Replace humidifier filter", "Replace humidifier pad"] });
  }
  if (has(a.inside, "woodFireplace") || has(a.inside, "woodStove")) {
    add({ key: "chimney", area: "heating", category: "seasonal", title: "Chimney sweep and inspection", days: 365, seasons: ["summer"],
      aliases: ["Sweep chimney", "Chimney sweep", "Chimney inspection"] });
  }
  if (has(a.inside, "gasFireplace")) {
    add({ key: "gas-fireplace", area: "heating", category: "seasonal", title: "Gas fireplace service", days: 365, seasons: ["earlyFall"], ownerJob: true, optional: true });
  }
  if (has(a.inside, "ceilingFans")) {
    add({ key: "ceiling-fans", area: "heating", category: "cleaning", title: "Dust ceiling fans", days: 90 });
  }

  // Water
  if (a.waterHeater === "tankGas" || a.waterHeater === "tankElectric") {
    add({ key: "water-heater-flush", area: "water", category: "water", title: "Flush water heater", days: 365, ownerJob: true });
    add({ key: "water-heater-valve", area: "water", category: "water", title: "Test water heater relief valve", days: 365, ownerJob: true, optional: true,
      aliases: ["Test temperature and pressure relief valve", "Test TPR valve"] });
  }
  if (a.waterHeater === "tankless") {
    add({ key: "tankless-descale", area: "water", category: "water", title: "Descale tankless water heater", days: 365, ownerJob: true,
      aliases: ["Flush tankless water heater"] });
  }
  if (has(a.water, "softener")) {
    add({ key: "softener-salt", area: "water", category: "water", title: "Add salt to water softener", days: 30, aliases: ["Water softener salt", "Refill softener salt"] });
    add({ key: "softener-tank", area: "water", category: "water", title: "Clean water softener brine tank", days: 365, optional: true });
  }
  if (has(a.water, "wholeHouseFilter")) {
    add({ key: "whole-house-filter", area: "water", category: "filter", title: "Replace whole-house water filter", days: 90 });
  }
  if (has(a.water, "sinkFilter")) {
    add({ key: "sink-filter", area: "water", category: "filter", title: "Replace under-sink water filter", days: 180,
      aliases: ["Replace reverse osmosis filter", "Replace RO filter", "Replace drinking water filter"] });
  }
  if (has(a.water, "well")) {
    add({ key: "well-test", area: "water", category: "water", title: "Test well water", days: 365, seasons: ["lateSpring"] });
    add({ key: "well-pump", area: "water", category: "water", title: "Check well pump and pressure tank", days: 365, optional: true });
  }
  if (has(a.water, "septic")) {
    add({ key: "septic-pump", area: "water", category: "water", title: "Pump septic tank", days: 1095, ownerJob: true,
      description: "About every 3 years. Change the date to 3 years after it was last done.", aliases: ["Septic pumping", "Septic tank pumping"] });
  }
  if (has(a.water, "sumpPump")) {
    add({ key: "sump-pump", area: "water", category: "water", title: "Test sump pump", days: 90, aliases: ["Check sump pump"] });
  }
  add({ key: "leak-check", area: "water", category: "water", title: "Look under sinks for leaks", days: 180, optional: !a.own,
    aliases: ["Check for leaks", "Check under sinks"] });
  if (cold && detached && !closedForWinter) {
    add({ key: "faucets-off", area: "water", category: "seasonal", title: "Shut off and drain outdoor faucets", days: 365, seasons: ["fall"],
      aliases: ["Winterize outdoor faucets", "Winterize hose bibs", "Shut off outside faucets", "Disconnect hoses"] });
    add({ key: "faucets-on", area: "water", category: "seasonal", title: "Turn outdoor faucets back on", days: 365, seasons: ["spring"],
      aliases: ["Turn on outside faucets", "Turn on outdoor faucets"] });
  }

  // Kitchen & laundry
  if (has(a.inside, "fridgeFilter")) {
    add({ key: "fridge-filter", area: "kitchen", category: "filter", title: "Replace refrigerator water filter", days: 180 });
  }
  add({ key: "fridge-coils", area: "kitchen", category: "appliance", title: "Clean refrigerator coils", days: 365, optional: !a.own });
  if (has(a.inside, "dishwasher")) {
    add({ key: "dishwasher-filter", area: "kitchen", category: "appliance", title: "Clean dishwasher filter", days: 30 });
  }
  if (has(a.inside, "rangeHood")) {
    add({ key: "range-hood", area: "kitchen", category: "cleaning", title: "Clean range hood filter", days: 90, aliases: ["Clean stove hood filter", "Clean vent hood filter"] });
  }
  if (has(a.inside, "disposal")) {
    add({ key: "disposal", area: "kitchen", category: "cleaning", title: "Clean garbage disposal", days: 30 });
  }
  if (has(a.inside, "washer")) {
    add({ key: "washer", area: "kitchen", category: "cleaning", title: "Clean washing machine", days: 30,
      description: "Run an empty hot cycle with cleaner and wipe the door seal.", aliases: ["Clean washer", "Run washer cleaning cycle"] });
  }
  if (has(a.inside, "dryer")) {
    add({ key: "dryer-vent", area: "kitchen", category: "cleaning", title: "Clean dryer vent", days: 365, aliases: ["Dryer vent cleaning", "Clean lint vent"] });
  }

  // Outside
  if (has(a.outside, "gutters")) {
    add({ key: "gutters", area: "outside", category: "yard", title: "Clean gutters", days: 180, seasons: ["lateSpring", "fall"], ownerJob: true,
      aliases: ["Gutter cleaning", "Clear gutters"] });
  }
  if (detached && a.own) {
    add({ key: "roof", area: "outside", category: "yard", title: "Look over the roof", days: 365, seasons: ["lateSpring"], ownerJob: true,
      optional: a.built === "after2000", aliases: ["Inspect roof", "Roof inspection", "Check roof"] });
    add({ key: "caulk", area: "outside", category: "seasonal", title: "Check window and door caulking", days: 365, seasons: ["earlyFall"], ownerJob: true,
      optional: a.built !== "before1980", aliases: ["Check caulking", "Recaulk windows", "Check weatherstripping"] });
  }
  if (has(a.outside, "lawn")) {
    add({ key: "mower", area: "outside", category: "yard", title: "Tune up the lawn mower", days: 365, seasons: ["spring"],
      description: "Oil, blade and air filter.", aliases: ["Service lawn mower", "Sharpen mower blade", "Mower tune-up"] });
    add({ key: "fertilize", area: "outside", category: "yard", title: "Fertilize the lawn", days: 180, seasons: ["lateSpring", "earlyFall"], optional: true });
    add({ key: "aerate", area: "outside", category: "yard", title: "Aerate the lawn", days: 365, seasons: ["earlyFall"], optional: true });
  }
  if (has(a.outside, "sprinklers")) {
    if (cold) {
      add({ key: "sprinklers-off", area: "outside", category: "seasonal", title: "Winterize sprinklers", days: 365, seasons: ["fall"], ownerJob: true,
        aliases: ["Blow out sprinklers", "Sprinkler blowout", "Winterize irrigation"] });
      add({ key: "sprinklers-on", area: "outside", category: "seasonal", title: "Start up sprinklers", days: 365, seasons: ["lateSpring"], ownerJob: true,
        aliases: ["Turn on sprinklers", "Sprinkler start-up"] });
    } else {
      add({ key: "sprinklers-check", area: "outside", category: "yard", title: "Check sprinkler heads and timer", days: 180, seasons: ["spring", "earlyFall"] });
    }
  }
  if (has(a.outside, "snow") && !closedForWinter) {
    add({ key: "snowblower", area: "outside", category: "seasonal", title: "Tune up the snow blower", days: 365, seasons: ["earlyFall"],
      aliases: ["Service snow blower", "Snowblower tune-up"] });
    add({ key: "snow-gear", area: "outside", category: "seasonal", title: "Get out shovels, salt and ice melt", days: 365, seasons: ["lateFall"], optional: true });
  }
  if (has(a.outside, "deck")) {
    add({ key: "deck-wash", area: "outside", category: "yard", title: "Wash the deck", days: 365, seasons: ["lateSpring"] });
    add({ key: "deck-seal", area: "outside", category: "yard", title: "Reseal the deck", days: 730, seasons: ["summer"], ownerJob: true, optional: true,
      description: "About every 2 years.", aliases: ["Stain deck", "Seal deck"] });
  }
  if (has(a.outside, "fence")) {
    add({ key: "fence", area: "outside", category: "yard", title: "Walk the fence for loose boards", days: 365, seasons: ["spring"], ownerJob: true,
      aliases: ["Inspect fence", "Check fence"] });
  }
  if (has(a.outside, "pool")) {
    if (hot) {
      add({ key: "pool-filter", area: "outside", category: "filter", title: "Clean pool filter", days: 90 });
    } else {
      add({ key: "pool-open", area: "outside", category: "seasonal", title: "Open the pool", days: 365, seasons: ["lateSpring"], aliases: ["Pool opening"] });
      add({ key: "pool-close", area: "outside", category: "seasonal", title: "Close the pool", days: 365, seasons: ["earlyFall"], aliases: ["Pool closing", "Winterize pool"] });
      add({ key: "pool-filter", area: "outside", category: "filter", title: "Clean pool filter", days: 30, seasons: ["summer"] });
    }
  }
  if (has(a.outside, "hotTub")) {
    add({ key: "hot-tub-water", area: "outside", category: "water", title: "Drain and refill the hot tub", days: 90, aliases: ["Change hot tub water"] });
    add({ key: "hot-tub-filter", area: "outside", category: "filter", title: "Rinse hot tub filter", days: 30, aliases: ["Clean hot tub filter"] });
  }
  if (has(a.outside, "garageDoor")) {
    add({ key: "garage-door", area: "outside", category: "appliance", title: "Lubricate and test the garage door", days: 180, seasons: ["spring", "earlyFall"],
      description: "Oil the rollers and hinges; check it backs up when it touches something.", aliases: ["Lubricate garage door", "Garage door maintenance"] });
  }

  // Safety
  if (a.smokeDetectors > 0 || a.coDetectors > 0) {
    const counts = [
      a.smokeDetectors ? `${a.smokeDetectors} smoke` : "",
      a.coDetectors ? `${a.coDetectors} CO` : "",
    ].filter(Boolean).join(" and ");
    const what = a.coDetectors && a.smokeDetectors ? "smoke and carbon monoxide detectors" : a.coDetectors ? "carbon monoxide detectors" : "smoke detectors";
    add({ key: "detector-test", area: "safety", category: "seasonal", title: `Test ${what}`, days: 180,
      description: `${counts}. Press each one's test button.`, aliases: ["Test smoke detectors", "Test smoke and CO detectors", "Test smoke and carbon monoxide detectors"] });
    add({ key: "detector-batteries", area: "safety", category: "seasonal", title: "Replace smoke and CO detector batteries", days: 365, seasons: ["lateFall"],
      description: "When the clocks change in the fall is an easy time to remember.", aliases: ["Change smoke detector batteries", "Replace smoke detector batteries"] });
  }
  if (a.extinguishers) {
    add({ key: "extinguishers", area: "safety", category: "seasonal", title: "Check fire extinguishers", days: 365,
      description: "The needle should be in the green.", aliases: ["Fire extinguisher inspection", "Inspect fire extinguisher"] });
  }
  if (a.own) {
    add({ key: "pest", area: "safety", category: "seasonal", title: "Schedule pest inspection", days: 365, optional: true, aliases: ["Pest inspection", "Pest control inspection"] });
  }

  // Vehicles
  for (const [index, vehicle] of a.vehicles.entries()) {
    const name = vehicle.name;
    add({ key: `oil:${index}`, area: "vehicles", category: "other", title: `${name}: oil change`, days: 180,
      description: "Or by the sticker's mileage, whichever comes first." });
    add({ key: `tires:${index}`, area: "vehicles", category: "other", title: `${name}: rotate tires`, days: 180 });
    if (vehicle.winterTires) {
      add({ key: `winter-on:${index}`, area: "vehicles", category: "seasonal", title: `${name}: winter tires on`, days: 365, seasons: ["fall"] });
      add({ key: `winter-off:${index}`, area: "vehicles", category: "seasonal", title: `${name}: winter tires off`, days: 365, seasons: ["spring"] });
    }
    add({ key: `registration:${index}`, area: "vehicles", category: "other", title: `${name}: renew registration`, days: 365, optional: true,
      description: "Set the date to when it's due." });
  }

  return jobs;
}

/** Non-seasonal jobs are spread out so they don't all come due on day one. */
const SPREAD_STEP_DAYS = 3;

/**
 * The proposed maintenance list. `existingTitles` are this home's current
 * tasks; a job that looks like one of them comes back unticked, with
 * `existing` set, and is never added.
 */
export function proposeMaintenance(a: HomeAnswers, today: string, existingTitles: readonly string[]): MaintenanceProposal[] {
  let spread = 0;
  return maintenanceJobs(a).map(job => {
    let nextDueDate: string;
    if (job.seasons?.length) {
      nextDueDate = job.seasons.map(season => nextInMonth(today, seasonMonth(season, a.winters, a.southern))).sort()[0];
    } else {
      nextDueDate = addMaintenanceDays(today, Math.min(spread * SPREAD_STEP_DAYS, job.days - 1));
      spread += 1;
    }
    const existing = findExisting(job, existingTitles);
    return {
      key: job.key,
      area: job.area,
      title: job.title,
      description: job.description ?? null,
      category: job.category,
      frequencyDays: job.days,
      nextDueDate,
      checked: !existing && !job.optional && !(job.ownerJob && !a.own),
      existing,
    };
  });
}

// ── Kids' chores ─────────────────────────────────────────────────────────

export type ChoreFrequency = "daily" | "weekly" | "biweekly" | "monthly";
type Effort = "small" | "medium" | "big";

export interface ChoreTemplate {
  key: string;
  title: string;
  frequency: ChoreFrequency;
  effort: Effort;
  /** Youngest age it's offered at. */
  minAge: number;
  /** Ages it's pre-ticked for; none = offered, never pre-ticked. */
  suggest?: [number, number];
  /** Everyone does their own (make bed) vs one kid does it for the house (trash). */
  personal?: boolean;
  needs?: "pet" | "lawn" | "snow";
  aliases?: string[];
}

export const CHORE_CATALOG: readonly ChoreTemplate[] = [
  { key: "make-bed", title: "Make bed", frequency: "daily", effort: "small", minAge: 3, suggest: [3, 18], personal: true, aliases: ["Make your bed", "Make the bed"] },
  { key: "tidy-room", title: "Tidy bedroom", frequency: "daily", effort: "small", minAge: 3, suggest: [3, 18], personal: true,
    aliases: ["Tidy room", "Clean room", "Clean your room", "Clean bedroom", "Pick up toys", "Put toys away", "Clean up toys"] },
  { key: "hamper", title: "Dirty clothes in the hamper", frequency: "daily", effort: "small", minAge: 3, suggest: [3, 9], personal: true,
    aliases: ["Put dirty clothes in hamper", "Clothes in hamper"] },
  { key: "set-table", title: "Set the table", frequency: "daily", effort: "small", minAge: 4, suggest: [4, 12] },
  { key: "clear-table", title: "Clear the table", frequency: "daily", effort: "small", minAge: 4, suggest: [5, 18], aliases: ["Clear dishes", "Clear your plate"] },
  { key: "feed-pet", title: "Feed the pet", frequency: "daily", effort: "small", minAge: 4, suggest: [5, 18], needs: "pet",
    aliases: ["Feed the dog", "Feed the cat", "Feed the fish", "Feed pets"] },
  { key: "water-plants", title: "Water the plants", frequency: "weekly", effort: "small", minAge: 5 },
  { key: "put-away-laundry", title: "Put away clean laundry", frequency: "weekly", effort: "medium", minAge: 5, suggest: [5, 18], personal: true,
    aliases: ["Put laundry away", "Put away clothes"] },
  { key: "unload-dishwasher", title: "Unload the dishwasher", frequency: "daily", effort: "medium", minAge: 6, suggest: [6, 18],
    aliases: ["Empty the dishwasher", "Empty dishwasher"] },
  { key: "wipe-counters", title: "Wipe kitchen counters", frequency: "daily", effort: "small", minAge: 6 },
  { key: "dust", title: "Dust the living room", frequency: "weekly", effort: "small", minAge: 6, suggest: [6, 12], aliases: ["Dust", "Dusting"] },
  { key: "sweep", title: "Sweep the kitchen floor", frequency: "weekly", effort: "small", minAge: 7, aliases: ["Sweep kitchen", "Sweep"] },
  { key: "vacuum-room", title: "Vacuum bedroom", frequency: "weekly", effort: "medium", minAge: 7, suggest: [8, 18], personal: true,
    aliases: ["Vacuum your room", "Vacuum room"] },
  { key: "load-dishwasher", title: "Load the dishwasher", frequency: "daily", effort: "medium", minAge: 8, aliases: ["Load dishwasher", "Do the dishes"] },
  { key: "trash", title: "Take out trash and recycling", frequency: "weekly", effort: "medium", minAge: 8, suggest: [9, 18],
    aliases: ["Take out the trash", "Take out trash", "Trash and recycling", "Take out garbage", "Take out recycling", "Trash cans to the curb"] },
  { key: "bathroom-sink", title: "Clean bathroom sink and mirror", frequency: "weekly", effort: "medium", minAge: 8, suggest: [8, 11] },
  { key: "fold-laundry", title: "Fold laundry", frequency: "weekly", effort: "medium", minAge: 8 },
  { key: "weeds", title: "Pull weeds", frequency: "weekly", effort: "medium", minAge: 8, needs: "lawn", aliases: ["Weeding"] },
  { key: "litter", title: "Scoop the litter box", frequency: "daily", effort: "small", minAge: 9, needs: "pet", aliases: ["Clean litter box", "Litter box"] },
  { key: "pack-lunch", title: "Pack school lunch", frequency: "daily", effort: "small", minAge: 9, personal: true, aliases: ["Pack lunch", "Make lunch"] },
  { key: "walk-dog", title: "Walk the dog", frequency: "daily", effort: "medium", minAge: 10, needs: "pet", aliases: ["Dog walk"] },
  { key: "help-cook", title: "Help cook dinner", frequency: "weekly", effort: "medium", minAge: 10, suggest: [10, 18], personal: true,
    aliases: ["Cook dinner", "Help with dinner", "Make dinner"] },
  { key: "clean-car", title: "Clean out the car", frequency: "monthly", effort: "medium", minAge: 10, aliases: ["Clean the car", "Vacuum the car"] },
  { key: "own-laundry", title: "Do own laundry", frequency: "weekly", effort: "big", minAge: 11, suggest: [12, 18], personal: true,
    aliases: ["Do laundry", "Do your laundry", "Wash own clothes"] },
  { key: "clean-bathroom", title: "Clean the bathroom", frequency: "weekly", effort: "big", minAge: 11, suggest: [12, 18], aliases: ["Clean bathroom", "Clean toilet"] },
  { key: "mop", title: "Mop the kitchen floor", frequency: "weekly", effort: "big", minAge: 11, aliases: ["Mop floors", "Mop"] },
  { key: "shovel", title: "Shovel the walk", frequency: "weekly", effort: "big", minAge: 11, needs: "snow", aliases: ["Shovel snow", "Shovel the driveway"] },
  { key: "wash-car", title: "Wash the car", frequency: "monthly", effort: "big", minAge: 12, aliases: ["Car wash"] },
  { key: "mow", title: "Mow the lawn", frequency: "weekly", effort: "big", minAge: 13, suggest: [14, 18], needs: "lawn", aliases: ["Mow lawn", "Mow", "Cut the grass"] },
];
export const CHORE_KEYS: ReadonlySet<string> = new Set(CHORE_CATALOG.map(chore => chore.key));
const choreByKey = new Map(CHORE_CATALOG.map(chore => [chore.key, chore]));

/** Points by effort; "big" jobs are worth about four small ones. */
export const EFFORT_POINTS: Record<Effort, number> = { small: 5, medium: 10, big: 20 };
/** Money for bigger jobs only (and never daily ones, which would need a parent's OK every day). */
export const EFFORT_CENTS: Record<Effort, number> = { small: 0, medium: 50, big: 100 };

/** When an unknown age has to stand in for a real one. */
export const ASSUMED_AGE = 8;

export interface Kid { id: number; name: string; age: number | null }
export interface HouseFacts { pets: boolean; lawn: boolean; snow: boolean }

/** Chores offered to a kid of this age in this house. */
export function choresFor(age: number | null, house: HouseFacts): ChoreTemplate[] {
  const years = age ?? ASSUMED_AGE;
  return CHORE_CATALOG.filter(chore => years >= chore.minAge && (!chore.needs ||
    (chore.needs === "pet" ? house.pets : chore.needs === "lawn" ? house.lawn : house.snow)));
}

/**
 * Each kid's chore keys: what the parent picked, else suggestions for their
 * age. A personal chore is suggested to every kid it suits; a house chore
 * (trash, dishwasher) to one kid only, handed out so each kid gets a fair
 * share (fewest so far, then the youngest who can do it), and never to a
 * second kid once a parent has given it to someone.
 */
export function choreKeysByKid(kids: readonly Kid[], answers: KidsAnswers, house: HouseFacts): Map<number, string[]> {
  const result = new Map<number, string[]>();
  const taken = new Set<string>();
  const ageOf = (kid: Kid) => answers.kids[String(kid.id)]?.age ?? kid.age;
  for (const kid of kids) {
    const picked = answers.kids[String(kid.id)]?.chores;
    if (picked) {
      result.set(kid.id, picked.filter(key => choreByKey.has(key)));
      for (const key of picked) if (!choreByKey.get(key)?.personal) taken.add(key);
    }
  }
  const open = [...kids].filter(kid => !result.has(kid.id))
    .sort((a, b) => (ageOf(a) ?? ASSUMED_AGE) - (ageOf(b) ?? ASSUMED_AGE) || a.id - b.id);
  const shared = new Map<number, number>(open.map(kid => [kid.id, 0]));
  for (const kid of open) result.set(kid.id, []);
  const suits = (chore: ChoreTemplate, kid: Kid) => {
    const age = ageOf(kid) ?? ASSUMED_AGE;
    return !!chore.suggest && age >= chore.suggest[0] && age <= chore.suggest[1] &&
      choresFor(age, house).some(offered => offered.key === chore.key);
  };
  for (const chore of CHORE_CATALOG) {
    if (chore.personal) {
      for (const kid of open) if (suits(chore, kid)) result.get(kid.id)!.push(chore.key);
      continue;
    }
    if (taken.has(chore.key)) continue;
    const candidates = open.filter(kid => suits(chore, kid));
    if (!candidates.length) continue;
    // `open` is youngest first, so the youngest of those with the fewest wins.
    const pick = candidates.reduce((best, kid) => (shared.get(kid.id)! < shared.get(best.id)! ? kid : best));
    result.get(pick.id)!.push(chore.key);
    shared.set(pick.id, shared.get(pick.id)! + 1);
  }
  // Catalogue order everywhere, so lists read the same for every kid.
  for (const [id, keys] of result) {
    result.set(id, CHORE_CATALOG.map(chore => chore.key).filter(key => keys.includes(key)));
  }
  return result;
}

export interface ChoreProposal {
  key: string;
  choreKey: string;
  memberId: number;
  title: string;
  frequency: ChoreFrequency;
  points: number;
  rewardCents: number;
  dueDate: string;
  checked: boolean;
  existing: string | null;
}

/** "YYYY-MM-DD" weekday, 0 = Sunday. */
function weekday(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

/** The next `day` (0–6) on or after `today`. */
export function nextWeekday(today: string, day: number): string {
  return addMaintenanceDays(today, (day - weekday(today) + 7) % 7);
}

export interface ExistingChore { title: string; assigneeId: number | null }

/**
 * The proposed chores. A kid's chore that looks like one they already have,
 * or one nobody is assigned (the family's shared chore), is skipped.
 */
const FREQUENCY_ORDER: Record<string, number> = { daily: 0, weekly: 1, biweekly: 2, monthly: 3 };

export function proposeChores(
  kids: readonly Kid[], answers: KidsAnswers, house: HouseFacts, today: string, existing: readonly ExistingChore[],
): ChoreProposal[] {
  const byKid = choreKeysByKid(kids, answers, house);
  const out: ChoreProposal[] = [];
  const choreDue = nextWeekday(today, answers.choreDay);
  for (const kid of kids) {
    const theirs = existing.filter(chore => chore.assigneeId === kid.id || chore.assigneeId === null).map(chore => chore.title);
    // Daily first, then weekly, then monthly; catalogue order within each.
    const keys = [...(byKid.get(kid.id) ?? [])].sort((a, b) =>
      FREQUENCY_ORDER[choreByKey.get(a)!.frequency] - FREQUENCY_ORDER[choreByKey.get(b)!.frequency]);
    for (const key of keys) {
      const chore = choreByKey.get(key)!;
      const found = findExisting(chore, theirs);
      out.push({
        key: `${key}:${kid.id}`,
        choreKey: key,
        memberId: kid.id,
        title: chore.title,
        frequency: chore.frequency,
        points: answers.reward === "none" ? 0 : EFFORT_POINTS[chore.effort],
        rewardCents: answers.reward === "pointsAndPay" && chore.frequency !== "daily" ? EFFORT_CENTS[chore.effort] : 0,
        dueDate: chore.frequency === "daily" ? today : choreDue,
        checked: !found,
        existing: found,
      });
    }
  }
  return out;
}

// ── Routines ─────────────────────────────────────────────────────────────

/** Days bit masks, Sunday = 1 (as kid_routines.days). */
export const SCHOOL_DAYS = 2 | 4 | 8 | 16 | 32;
export const EVERY_DAY = 127;
export const ROUTINE_POINTS = 5;

export interface RoutineProposal {
  key: string;
  kind: RoutineKind;
  memberId: number;
  name: string;
  days: number;
  startsAt: string;
  endsAt: string;
  points: number;
  steps: { text: string; icon: RoutineIcon }[];
  checked: boolean;
  existing: string | null;
}

const step = (text: string, icon: RoutineIcon) => ({ text, icon });

export function routineTemplate(kind: RoutineKind, age: number | null): Omit<RoutineProposal, "key" | "memberId" | "points" | "checked" | "existing"> {
  const years = age ?? ASSUMED_AGE;
  if (kind === "morning") {
    return {
      kind, name: "Morning", days: SCHOOL_DAYS, startsAt: "06:45", endsAt: "08:00",
      steps: [
        step("Get dressed", "shirt"),
        step("Eat breakfast", "breakfast"),
        step("Brush teeth", "toothbrush"),
        step("Brush hair", "hair"),
        step("Shoes and coat on", "shoes"),
        step("Grab backpack", "backpack"),
      ],
    };
  }
  if (years < 8) {
    return {
      kind, name: "Bedtime", days: EVERY_DAY, startsAt: "19:00", endsAt: "20:00",
      steps: [
        step("Bath", "bath"),
        step("Pajamas on", "bed"),
        step("Brush teeth", "toothbrush"),
        step("Story", "book"),
        step("Lights out", "moon"),
      ],
    };
  }
  const teen = years >= 12;
  return {
    kind, name: "Bedtime", days: EVERY_DAY, startsAt: teen ? "20:30" : "19:30", endsAt: teen ? "21:30" : "20:30",
    steps: [
      ...(teen ? [step("Screens off", "screen-off")] : []),
      step("Pajamas on", "bed"),
      step("Brush teeth", "toothbrush"),
      step("Pack backpack for tomorrow", "backpack"),
      step("Read", "book"),
      step("Lights out", "moon"),
    ],
  };
}

const ROUTINE_ALIASES: Record<RoutineKind, string[]> = {
  morning: ["Morning routine", "Mornings", "Before school", "Get ready for school"],
  bedtime: ["Bedtime routine", "Night routine", "Evening routine", "Bed time", "Night", "Evening"],
};

export interface ExistingRoutine { name: string; memberId: number }

export function proposeRoutines(kids: readonly Kid[], answers: KidsAnswers, existing: readonly ExistingRoutine[]): RoutineProposal[] {
  const out: RoutineProposal[] = [];
  for (const kid of kids) {
    const kidAnswers = answers.kids[String(kid.id)];
    const theirs = existing.filter(routine => routine.memberId === kid.id).map(routine => routine.name);
    for (const kind of kidAnswers?.routines ?? []) {
      const template = routineTemplate(kind, kidAnswers?.age ?? kid.age);
      const found = findExisting({ title: template.name, aliases: ROUTINE_ALIASES[kind] }, theirs);
      out.push({
        ...template,
        key: `${kind}:${kid.id}`,
        memberId: kid.id,
        points: answers.reward === "none" ? 0 : ROUTINE_POINTS,
        checked: !found,
        existing: found,
      });
    }
  }
  return out;
}

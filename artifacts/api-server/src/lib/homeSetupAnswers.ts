/**
 * Quick setup for home maintenance and kids' chores: what an answer may
 * contain, and the defaults a home starts with. No database here, so it can
 * be tested on its own (`test:home-setup`).
 */

export const HOME_TYPES = ["house", "townhouse", "condo", "cabin"] as const;
export type HomeType = typeof HOME_TYPES[number];
export const BUILT = ["before1980", "1980to2000", "after2000"] as const;
export const WINTERS = ["cold", "mild", "hot"] as const;
export type Winters = typeof WINTERS[number];

/** Heating and cooling equipment (several at once is normal). */
export const SYSTEMS = ["furnace", "boiler", "heatPump", "centralAc", "miniSplit", "windowAc", "humidifier", "electric"] as const;
export const WATER_HEATERS = ["tankGas", "tankElectric", "tankless", "none"] as const;
export const WATER = ["softener", "wholeHouseFilter", "sinkFilter", "well", "septic", "sumpPump"] as const;
export const OUTSIDE = ["gutters", "lawn", "sprinklers", "snow", "deck", "fence", "pool", "hotTub", "garageDoor"] as const;
/** A cabin or lake place: asked only when the home is a cabin. */
export const CABIN_USE = ["yearRound", "seasonal"] as const;
export const CABIN_EXTRAS = ["propane", "dock", "boatLift", "snowLoad", "mice"] as const;
export const INSIDE = ["fridgeFilter", "dishwasher", "washer", "dryer", "rangeHood", "disposal", "woodFireplace", "gasFireplace", "woodStove", "ceilingFans"] as const;

export const MAX_FILTER_SIZES = 3;
export const MAX_VEHICLES = 4;
export const MAX_DETECTORS = 30;
/** A furnace filter's size, as printed on it: width x height x depth in inches. */
const FILTER_SIZE = /^\d{1,2}(\.\d{1,2})?x\d{1,2}(\.\d{1,2})?x\d(\.\d{1,2})?$/;

export interface Vehicle { name: string; winterTires: boolean }

export interface HomeAnswers {
  homeType: HomeType;
  own: boolean;
  built: typeof BUILT[number] | null;
  winters: Winters;
  /** Below the equator: the seasons' months flip. Set from the weather place, never asked. */
  southern: boolean;
  systems: Array<typeof SYSTEMS[number]>;
  filterSizes: string[];
  waterHeater: typeof WATER_HEATERS[number] | null;
  water: Array<typeof WATER[number]>;
  outside: Array<typeof OUTSIDE[number]>;
  inside: Array<typeof INSIDE[number]>;
  /** Combination smoke and carbon monoxide detectors: one count. */
  detectors: number;
  extinguishers: boolean;
  vehicles: Vehicle[];
  /** Cabin only: lived in all year, or opened in spring and closed for winter. */
  cabinUse: typeof CABIN_USE[number];
  /** Cabin only: propane, dock, boat lift, roof snow load, mice. */
  cabinExtras: Array<typeof CABIN_EXTRAS[number]>;
  /** Cabin only: rented to guests (short-term rental). Cleanings come from the rental calendar, not here. */
  rentedOut: boolean;
}

export const REWARD_MODES = ["points", "pointsAndPay", "none"] as const;
export type RewardMode = typeof REWARD_MODES[number];
export const ROUTINE_KINDS = ["morning", "bedtime"] as const;
export type RoutineKind = typeof ROUTINE_KINDS[number];
export const MIN_KID_AGE = 2;
export const MAX_KID_AGE = 18;

export interface KidAnswers {
  age: number | null;
  /** Chore catalogue keys this kid does. Missing means "not picked yet": the suggestions are used. */
  chores?: string[];
  routines: RoutineKind[];
}

export interface KidsAnswers {
  kids: Record<string, KidAnswers>;
  reward: RewardMode;
  /** The day weekly chores are due: 0 = Sunday … 6 = Saturday. */
  choreDay: number;
}

const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? value as T : fallback;
}

function someOf<T extends string>(value: unknown, allowed: readonly T[]): T[] {
  if (!Array.isArray(value)) return [];
  return allowed.filter(item => value.includes(item));
}

function count(value: unknown, fallback: number, max: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= max ? n : fallback;
}

/** "16 x 25 x 1", "16X25X1" → "16x25x1"; anything else is dropped. */
export function cleanFilterSize(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const size = raw.toLowerCase().replace(/["”″]/g, "").replace(/\s+/g, "").replace(/[×*]/g, "x");
  return FILTER_SIZE.test(size) ? size : null;
}

/** Plain words for a name a parent typed (a car's name): no markup, at most `max` characters. */
export function cleanName(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[<>{}[\]\\`]/g, "").replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, max).trim();
}

/**
 * The combo smoke + CO detector count. Answers saved before the combo
 * question had separate smoke and CO counts: the larger of the two.
 */
function detectorCount(input: Record<string, unknown>, fallback: number): number {
  if (Object.prototype.hasOwnProperty.call(input, "detectors")) return count(input.detectors, fallback, MAX_DETECTORS);
  const older = [input.smokeDetectors, input.coDetectors]
    .map(value => count(value, -1, MAX_DETECTORS))
    .filter(value => value >= 0);
  return older.length ? Math.max(...older) : fallback;
}

/** What a home starts with before anyone answers: the common case, so most taps are "Next". */
export function defaultHomeAnswers(propertyType: string, climate: { winters: Winters; southern: boolean }): HomeAnswers {
  const homeType: HomeType = propertyType === "cabin" ? "cabin" : "house";
  const cold = climate.winters === "cold";
  return {
    homeType,
    own: true,
    built: null,
    winters: climate.winters,
    southern: climate.southern,
    systems: homeType === "cabin" ? ["furnace"] : climate.winters === "hot" ? ["centralAc", "furnace"] : ["furnace", "centralAc"],
    filterSizes: [],
    waterHeater: "tankGas",
    water: homeType === "cabin" ? ["well", "septic"] : [],
    outside: homeType === "cabin" ? (cold ? ["gutters", "snow"] : ["gutters"]) : ["gutters", "lawn", "garageDoor", ...(cold ? ["snow" as const] : [])],
    inside: homeType === "cabin" ? ["woodStove"] : ["dishwasher", "washer", "dryer", "rangeHood"],
    detectors: homeType === "cabin" ? 2 : 4,
    extinguishers: true,
    vehicles: [],
    cabinUse: "yearRound",
    cabinExtras: homeType === "cabin" ? ["mice", ...(cold ? ["snowLoad" as const] : [])] : [],
    rentedOut: false,
  };
}

export function cleanHomeAnswers(raw: unknown, fallback: HomeAnswers): HomeAnswers {
  const input = obj(raw);
  const filterSizes = Array.isArray(input.filterSizes)
    ? [...new Set(input.filterSizes.map(cleanFilterSize).filter((size): size is string => !!size))].slice(0, MAX_FILTER_SIZES)
    : fallback.filterSizes;
  const vehicles = Array.isArray(input.vehicles)
    ? input.vehicles.slice(0, MAX_VEHICLES).map((item, index) => {
      const vehicle = obj(item);
      return { name: cleanName(vehicle.name, 30) || `Car ${index + 1}`, winterTires: vehicle.winterTires === true };
    })
    : fallback.vehicles;
  const has = (key: string) => Object.prototype.hasOwnProperty.call(input, key);
  return {
    homeType: oneOf(input.homeType, HOME_TYPES, fallback.homeType),
    own: typeof input.own === "boolean" ? input.own : fallback.own,
    built: input.built === null ? null
      : (BUILT as readonly unknown[]).includes(input.built) ? input.built as HomeAnswers["built"] : fallback.built,
    winters: oneOf(input.winters, WINTERS, fallback.winters),
    southern: typeof input.southern === "boolean" ? input.southern : fallback.southern,
    systems: has("systems") ? someOf(input.systems, SYSTEMS) : fallback.systems,
    filterSizes,
    waterHeater: input.waterHeater === null ? null : oneOf(input.waterHeater, WATER_HEATERS, fallback.waterHeater ?? "tankGas"),
    water: has("water") ? someOf(input.water, WATER) : fallback.water,
    outside: has("outside") ? someOf(input.outside, OUTSIDE) : fallback.outside,
    inside: has("inside") ? someOf(input.inside, INSIDE) : fallback.inside,
    detectors: detectorCount(input, fallback.detectors),
    extinguishers: typeof input.extinguishers === "boolean" ? input.extinguishers : fallback.extinguishers,
    vehicles,
    cabinUse: oneOf(input.cabinUse, CABIN_USE, fallback.cabinUse),
    cabinExtras: has("cabinExtras") ? someOf(input.cabinExtras, CABIN_EXTRAS) : fallback.cabinExtras,
    rentedOut: typeof input.rentedOut === "boolean" ? input.rentedOut : fallback.rentedOut,
  };
}

/** Whole years old on `today` ("YYYY-MM-DD"), from a birth date. */
export function ageOn(birthDate: string | null, today: string): number | null {
  if (!birthDate || !/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) return null;
  const [by, bm, bd] = birthDate.split("-").map(Number);
  const [ty, tm, td] = today.split("-").map(Number);
  const age = ty - by - (tm < bm || (tm === bm && td < bd) ? 1 : 0);
  return age >= 0 && age < 100 ? age : null;
}

/**
 * The kids' answers, kept only for this household's children (`kidIds`).
 * `chores` stays missing unless the parent picked; only catalogue keys survive.
 */
export function cleanKidsAnswers(raw: unknown, kidIds: number[], choreKeys: ReadonlySet<string>): KidsAnswers {
  const input = obj(raw);
  const kidsIn = obj(input.kids);
  const kids: Record<string, KidAnswers> = {};
  for (const id of kidIds) {
    const kid = obj(kidsIn[String(id)]);
    const age = Number(kid.age);
    kids[String(id)] = {
      age: Number.isInteger(age) && age >= MIN_KID_AGE && age <= MAX_KID_AGE ? age : null,
      ...(Array.isArray(kid.chores)
        ? { chores: [...new Set(kid.chores.filter((key): key is string => typeof key === "string" && choreKeys.has(key)))] }
        : {}),
      routines: someOf(kid.routines, ROUTINE_KINDS),
    };
  }
  const choreDay = Number(input.choreDay);
  return {
    kids,
    reward: oneOf(input.reward, REWARD_MODES, "points"),
    choreDay: Number.isInteger(choreDay) && choreDay >= 0 && choreDay <= 6 ? choreDay : 6,
  };
}

/**
 * A first guess at the winters from the wall screen's weather place. Only a
 * starting point: the parent can change it on the first screen.
 */
export function climateFromLatitude(latitude: number | null | undefined): { winters: Winters; southern: boolean; guessed: boolean } {
  if (typeof latitude !== "number" || !Number.isFinite(latitude)) return { winters: "cold", southern: false, guessed: false };
  const abs = Math.abs(latitude);
  return { winters: abs >= 38 ? "cold" : abs >= 31 ? "mild" : "hot", southern: latitude < 0, guessed: true };
}

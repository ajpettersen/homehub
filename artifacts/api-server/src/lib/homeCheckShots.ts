// Home check: what to photograph, and what each photo is for. `how` is for the
// person holding the phone, `look` is for the model. `cabin: true` shots are
// only asked for at a cabin. Photos that fit no shot are filed under "other".

export interface HomeCheckShot {
  key: string;
  area: "Mechanical" | "Water" | "Building" | "Outside" | "Cabin";
  title: string;
  how: string;
  look: string;
  cabin?: true;
}

export const OTHER_SHOT = "other";

export const HOME_CHECK_SHOTS: HomeCheckShot[] = [
  { key: "water-heater-label", area: "Mechanical", title: "Water heater: the label", how: "The sticker with the model and serial number. Fill the frame, no glare.", look: "Read make, model, serial, capacity and fuel. Work out when it was made and what that age means." },
  { key: "water-heater-base", area: "Mechanical", title: "Water heater: the bottom", how: "Crouch down. Where the tank meets the floor, with the drain valve in the picture. Flash on.", look: "Rust, mineral trails, dampness or staining at the base, the drain valve, the pan and the floor." },
  { key: "water-heater-top", area: "Mechanical", title: "Water heater: the top", how: "The pipes going in and out, the vent, and the relief valve with its pipe.", look: "Corrosion at the fittings, the vent or draft hood, scorch marks, the relief valve and where its pipe ends." },
  { key: "furnace-label", area: "Mechanical", title: "Furnace: the label", how: "The rating sticker, usually inside the front door or on the side.", look: "Read make, model, serial. Work out when it was made." },
  { key: "furnace-filter", area: "Mechanical", title: "Furnace: the filter", how: "Slide the filter halfway out. Its face and the size printed on the edge.", look: "How loaded the filter is, its size and type, whether it fits its slot." },
  { key: "furnace-area", area: "Mechanical", title: "Furnace: the whole unit", how: "Step back. The furnace, its vent pipes, the floor around it, the humidifier if there is one.", look: "Rust or water at the base, the condensate line and pump, vent pipe joints and slope, the humidifier, anything stored against it." },
  { key: "softener", area: "Mechanical", title: "Water softener", how: "Lid off, looking down at the salt. Then the label if you can.", look: "Salt level, a salt bridge or crust, water standing above the salt, leaks at the valve." },
  { key: "sump", area: "Mechanical", title: "Sump pump", how: "Lid off, looking into the pit, with the pipe going up.", look: "Water level, the float, debris, the check valve, the outlet, a battery backup." },
  { key: "electrical-panel", area: "Mechanical", title: "Electrical panel", how: "Door open. Don't take the metal cover off.", look: "Rust, scorch or melt marks, missing knockouts, breakers doubled up or unlabelled, water marks above or below." },
  { key: "kitchen-sink-under", area: "Water", title: "Under the kitchen sink", how: "Doors open, flash on: the pipes and the cabinet floor.", look: "Drips, stains or swelling on the cabinet floor, the supply lines and shutoffs, the drain joints, the disposal, the dishwasher hose." },
  { key: "bath-sink-under", area: "Water", title: "Under a bathroom sink", how: "Same as the kitchen: pipes and the cabinet floor.", look: "Drips, stains, corroded shutoffs or supply lines, the trap." },
  { key: "toilet-base", area: "Water", title: "Toilet: base and supply line", how: "The floor around the base and the water line behind it.", look: "Staining or soft flooring at the base, caulk, the supply line and its shutoff." },
  { key: "tub-shower", area: "Water", title: "Tub or shower: the seams", how: "Close up on where the tub or shower pan meets the wall, and one corner.", look: "Cracked, missing or mouldy caulk, open grout, gaps where water gets behind." },
  { key: "washer", area: "Water", title: "Behind the washer", how: "The two water hoses, the drain hose and the floor.", look: "Hose type and condition (bulges, rust at the ends), the drain, stains on the floor or wall." },
  { key: "dryer-vent", area: "Water", title: "Behind the dryer", how: "The duct from the dryer to the wall.", look: "Duct type (foil or plastic is a fire risk), kinks, crushed sections, lint, loose joints." },
  { key: "basement-wall", area: "Building", title: "A basement wall", how: "A corner or anywhere you've wondered about, including where the wall meets the floor.", look: "Cracks and their direction and width, white mineral streaks, damp patches, peeling paint, rust on anything nearby." },
  { key: "ceiling", area: "Building", title: "A ceiling, especially under a bathroom", how: "Any stain, crack or sag. If none, the ceiling under the busiest bathroom.", look: "Stains and whether they look old or active, sagging, cracks, peeling." },
  { key: "window", area: "Building", title: "A window in winter", how: "The glass, the sill and the lower corners of one that fogs or frosts.", look: "Condensation or frost, water damage or mould on the sill, failed seals (fog between panes), gaps." },
  { key: "attic", area: "Building", title: "The attic", how: "From the hatch with a flashlight: the insulation and the underside of the roof.", look: "Frost or dark staining on the roof boards, wet or flattened insulation, bath fans venting into the attic, daylight." },
  { key: "detector", area: "Building", title: "A smoke or CO detector", how: "Twist one off and photograph the back, where the date is.", look: "Read the manufacture or replace-by date. Smoke detectors last 10 years, CO 5 to 10." },
  { key: "roof-edge", area: "Outside", title: "The roof edge", how: "From the ground: the eaves and gutters on the side that gets icicles.", look: "Ice dams, big icicles, gutters pulling away, staining on the soffit or siding below." },
  { key: "outside-vents", area: "Outside", title: "Vents on the outside wall", how: "The furnace's intake and exhaust pipes and the dryer vent hood.", look: "Snow or ice blocking them, a stuck or missing flap, lint, nests, how high they sit above the snow." },
  { key: "hose-faucet", area: "Outside", title: "An outdoor faucet", how: "The faucet and the wall around it.", look: "A hose still attached in freezing weather, drips or ice, gaps where it enters the wall." },
  { key: "steps-deck", area: "Outside", title: "Steps, railings or the deck", how: "Whatever you walk on to get in: boards, posts, where it meets the house.", look: "Rot, loose or rusted fasteners, wobbly railings, boards lifting, where it attaches to the house." },
  { key: "cabin-under", area: "Cabin", cabin: true, title: "Under the cabin", how: "The crawl space or underside: pipes, insulation, the ground.", look: "Sagging or wet insulation, exposed or unprotected pipes, heat tape, standing water, animal signs." },
  { key: "cabin-well", area: "Cabin", cabin: true, title: "Well tank and gauge", how: "The pressure tank, the gauge and the pipes at its base.", look: "The pressure reading, rust or sweating on the tank, leaks at the fittings, the pressure switch." },
  { key: "cabin-stove", area: "Cabin", cabin: true, title: "Wood stove or fireplace", how: "The stove and its pipe up to the ceiling, or the firebox.", look: "Creosote, rust, pipe joints and clearances to anything that burns, the hearth, door gaskets." },
  { key: "cabin-propane", area: "Cabin", cabin: true, title: "Propane tank", how: "The gauge and the regulator, and the tank's date stamp if you can see it.", look: "The gauge level, rust, the regulator and line, snow and ice around it." },
  { key: "cabin-mice", area: "Cabin", cabin: true, title: "Where mice would get in", how: "Under the sink, the utility corner, or where pipes come through the wall.", look: "Droppings, chewed material, gaps around pipes and wires." },
];

const BY_KEY = new Map(HOME_CHECK_SHOTS.map(shot => [shot.key, shot]));

/** The shots asked for at this kind of home, in walking order. */
export function shotsFor(isCabin: boolean): HomeCheckShot[] {
  return HOME_CHECK_SHOTS.filter(shot => isCabin || !shot.cabin);
}

/** A shot key the upload may use for this home: one of its shots, or "other". */
export function isShotKey(key: unknown, isCabin: boolean): key is string {
  if (key === OTHER_SHOT) return true;
  const shot = typeof key === "string" ? BY_KEY.get(key) : undefined;
  return !!shot && (isCabin || !shot.cabin);
}

export const shotByKey = (key: string): HomeCheckShot | undefined => BY_KEY.get(key);

/** What the photo was taken for, said to the model. */
export function shotForModel(key: string): string {
  const shot = BY_KEY.get(key);
  return shot ? `${shot.title}. Look at: ${shot.look}` : "Something else the owner wanted looked at. Work out what it shows.";
}

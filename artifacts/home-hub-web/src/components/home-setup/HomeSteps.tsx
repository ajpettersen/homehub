import { useState } from "react";
import { Plus, X } from "lucide-react";
import type { HomeAnswers, HomeSetupStatus } from "@/lib/homeSetupApi";
import { Chip, OneOf, Question, SomeOf, Stepper, inputClass, labelClass } from "./SetupControls";

// The home maintenance questions (pages/HomeSetup.tsx). Each screen edits
// `answers`; the page saves them as the parent leaves the screen.

type Props = { answers: HomeAnswers; set: (change: Partial<HomeAnswers>) => void };

export function AboutStep({ answers, set, status }: Props & { status: HomeSetupStatus }) {
  return (
    <div className="space-y-6">
      <Question label="What kind of home?">
        <OneOf value={answers.homeType} onChange={homeType => set({ homeType })} options={[
          { value: "house", label: "House" }, { value: "townhouse", label: "Townhouse" },
          { value: "condo", label: "Condo or apartment" }, { value: "cabin", label: "Cabin" },
        ]} />
      </Question>
      <Question label="Own or rent?" hint="Renting: the landlord's jobs (gutters, furnace service…) are left unticked.">
        <OneOf value={answers.own} onChange={own => set({ own })} options={[{ value: true, label: "Own" }, { value: false, label: "Rent" }]} />
      </Question>
      <Question label="Roughly when was it built?">
        <OneOf value={answers.built} onChange={built => set({ built })} options={[
          { value: "before1980", label: "Before 1980" }, { value: "1980to2000", label: "1980–2000" },
          { value: "after2000", label: "After 2000" }, { value: null, label: "Not sure" },
        ]} />
      </Question>
      <Question label="Winters there" hint={status.climateGuessed ? "Guessed from the weather place in Settings. Change it if it's off." : "Sets when seasonal jobs come up."}>
        <OneOf value={answers.winters} onChange={winters => set({ winters })} options={[
          { value: "cold", label: "Snow and freezing" }, { value: "mild", label: "Mild" }, { value: "hot", label: "Hardly any" },
        ]} />
      </Question>
    </div>
  );
}

const COMMON_FILTERS = ["16x20x1", "16x25x1", "20x20x1", "20x25x1", "16x25x4", "20x25x4", "20x25x5"];

function cleanSize(raw: string): string | null {
  const size = raw.toLowerCase().replace(/["”″\s]/g, "").replace(/[×*]/g, "x");
  return /^\d{1,2}(\.\d{1,2})?x\d{1,2}(\.\d{1,2})?x\d(\.\d{1,2})?$/.test(size) ? size : null;
}

export function HeatingStep({ answers, set }: Props) {
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState("");
  const forcedAir = ["furnace", "centralAc", "heatPump"].some(system => answers.systems.includes(system));
  const sizes = [...new Set([...COMMON_FILTERS, ...answers.filterSizes])];
  const toggleSize = (size: string) => set({
    filterSizes: answers.filterSizes.includes(size) ? answers.filterSizes.filter(s => s !== size) : [...answers.filterSizes, size].slice(-3),
  });
  const addTyped = () => {
    const size = cleanSize(typed);
    if (!size) {
      setTypedError("Type it like 16x25x1.");
      return;
    }
    setTypedError("");
    setTyped("");
    if (!answers.filterSizes.includes(size)) toggleSize(size);
  };
  return (
    <div className="space-y-6">
      <Question label="What heats and cools it?" hint="Pick all that apply.">
        <SomeOf values={answers.systems} onChange={systems => set({ systems })} options={[
          { value: "furnace", label: "Furnace" }, { value: "boiler", label: "Boiler or radiators" },
          { value: "heatPump", label: "Heat pump" }, { value: "centralAc", label: "Central AC" },
          { value: "miniSplit", label: "Mini-splits" }, { value: "windowAc", label: "Window AC" },
          { value: "humidifier", label: "Furnace humidifier" }, { value: "electric", label: "Electric baseboard" },
        ]} />
      </Question>
      {forcedAir && (
        <div className="space-y-2">
          <p className={labelClass}>Furnace filter size</p>
          <p className="-mt-1 text-xs text-muted-foreground">Printed on the filter's edge. Pick up to 3, or skip it.</p>
          <div className="flex flex-wrap gap-2">
            {sizes.map(size => <Chip key={size} selected={answers.filterSizes.includes(size)} onClick={() => toggleSize(size)}>{size}</Chip>)}
          </div>
          <div className="flex gap-2 pt-1">
            <input value={typed} onChange={event => setTyped(event.target.value)} onKeyDown={event => { if (event.key === "Enter") addTyped(); }}
              placeholder="Another size, like 14x24x1" aria-label="Another filter size" className={inputClass} inputMode="text" maxLength={20} />
            <button type="button" onClick={addTyped} className="min-h-12 shrink-0 rounded-xl border-2 border-border px-4 text-sm font-bold hover:bg-muted">Add</button>
          </div>
          {typedError && <p role="alert" className="text-sm font-semibold text-destructive">{typedError}</p>}
        </div>
      )}
    </div>
  );
}

export function WaterStep({ answers, set }: Props) {
  return (
    <div className="space-y-6">
      <Question label="Water heater">
        <OneOf value={answers.waterHeater} onChange={waterHeater => set({ waterHeater })} options={[
          { value: "tankGas", label: "Tank, gas" }, { value: "tankElectric", label: "Tank, electric" },
          { value: "tankless", label: "Tankless" }, { value: null, label: "Not sure" },
        ]} />
      </Question>
      <Question label="Anything else?" hint="Pick all that apply.">
        <SomeOf values={answers.water} onChange={water => set({ water })} options={[
          { value: "softener", label: "Water softener" }, { value: "wholeHouseFilter", label: "Whole-house filter" },
          { value: "sinkFilter", label: "Under-sink filter" }, { value: "well", label: "Well" },
          { value: "septic", label: "Septic" }, { value: "sumpPump", label: "Sump pump" },
        ]} />
      </Question>
    </div>
  );
}

export function InsideStep({ answers, set }: Props) {
  return (
    <Question label="What's inside that needs looking after?" hint="Pick all that apply.">
      <SomeOf values={answers.inside} onChange={inside => set({ inside })} options={[
        { value: "fridgeFilter", label: "Fridge with a water filter" }, { value: "dishwasher", label: "Dishwasher" },
        { value: "washer", label: "Washing machine" }, { value: "dryer", label: "Dryer" },
        { value: "rangeHood", label: "Range hood" }, { value: "disposal", label: "Garbage disposal" },
        { value: "woodFireplace", label: "Wood fireplace" }, { value: "gasFireplace", label: "Gas fireplace" },
        { value: "woodStove", label: "Wood stove" }, { value: "ceilingFans", label: "Ceiling fans" },
      ]} />
    </Question>
  );
}

export function OutsideStep({ answers, set }: Props) {
  return (
    <Question label="And outside?" hint="Pick all that apply.">
      <SomeOf values={answers.outside} onChange={outside => set({ outside })} options={[
        { value: "gutters", label: "Gutters" }, { value: "lawn", label: "Lawn" }, { value: "sprinklers", label: "Sprinklers" },
        { value: "snow", label: "Snow to clear" }, { value: "deck", label: "Deck" }, { value: "fence", label: "Fence" },
        { value: "pool", label: "Pool" }, { value: "hotTub", label: "Hot tub" }, { value: "garageDoor", label: "Garage door" },
      ]} />
    </Question>
  );
}

export function SafetyStep({ answers, set }: Props) {
  return (
    <div className="space-y-4">
      <Stepper label="Smoke detectors" value={answers.smokeDetectors} min={0} max={30} onChange={smokeDetectors => set({ smokeDetectors })} />
      <Stepper label="Carbon monoxide detectors" value={answers.coDetectors} min={0} max={30} onChange={coDetectors => set({ coDetectors })} />
      <Question label="Fire extinguishers?">
        <OneOf value={answers.extinguishers} onChange={extinguishers => set({ extinguishers })} options={[{ value: true, label: "Yes" }, { value: false, label: "No" }]} />
      </Question>
    </div>
  );
}

/** Only for a cabin or lake place. Turnover cleanings come from the rental calendar, not from here. */
export function CabinStep({ answers, set }: Props) {
  return (
    <div className="space-y-6">
      <Question label="How is it used?" hint="Seasonal adds opening in spring and closing for winter.">
        <OneOf value={answers.cabinUse} onChange={cabinUse => set({ cabinUse })} options={[
          { value: "yearRound", label: "All year" }, { value: "seasonal", label: "Opened and closed each year" },
        ]} />
      </Question>
      <Question label="Anything here?" hint="Pick all that apply.">
        <SomeOf values={answers.cabinExtras} onChange={cabinExtras => set({ cabinExtras })} options={[
          { value: "propane", label: "Propane" }, { value: "dock", label: "Dock" }, { value: "boatLift", label: "Boat lift" },
          { value: "snowLoad", label: "Heavy snow on the roof" }, { value: "mice", label: "Mice to watch for" },
        ]} />
      </Question>
      <Question label="Rented out to guests?" hint="Adds lock-code and guest safety checks. Cleanings come from the rental calendar.">
        <OneOf value={answers.rentedOut} onChange={rentedOut => set({ rentedOut })} options={[{ value: false, label: "No" }, { value: true, label: "Yes, short-term" }]} />
      </Question>
    </div>
  );
}

export function VehiclesStep({ answers, set }: Props) {
  const vehicles = answers.vehicles;
  const change = (index: number, value: Partial<HomeAnswers["vehicles"][number]>) =>
    set({ vehicles: vehicles.map((vehicle, i) => (i === index ? { ...vehicle, ...value } : vehicle)) });
  return (
    <div className="space-y-3">
      {vehicles.length === 0 && <p className="text-sm text-muted-foreground">No cars on the list. Add one for oil changes and tire reminders, or skip.</p>}
      {vehicles.map((vehicle, index) => (
        <div key={index} className="space-y-2 rounded-2xl border border-border bg-card p-3">
          <div className="flex items-center gap-2">
            <input value={vehicle.name} onChange={event => change(index, { name: event.target.value.slice(0, 30) })}
              aria-label={`Name of car ${index + 1}`} placeholder="Minivan" className={inputClass} maxLength={30} />
            <button type="button" aria-label={`Remove ${vehicle.name || "this car"}`} onClick={() => set({ vehicles: vehicles.filter((_, i) => i !== index) })}
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground">
              <X className="h-5 w-5" />
            </button>
          </div>
          <Chip selected={vehicle.winterTires} onClick={() => change(index, { winterTires: !vehicle.winterTires })}>Winter tires</Chip>
        </div>
      ))}
      {vehicles.length < 4 && (
        <button type="button" onClick={() => set({ vehicles: [...vehicles, { name: `Car ${vehicles.length + 1}`, winterTires: answers.winters === "cold" }] })}
          className="inline-flex min-h-12 items-center gap-1.5 rounded-xl border-2 border-dashed border-border px-4 text-sm font-bold text-foreground hover:bg-muted">
          <Plus className="h-4 w-4" aria-hidden="true" /> Add a car
        </button>
      )}
    </div>
  );
}

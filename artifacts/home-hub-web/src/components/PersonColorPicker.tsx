import { Check } from "lucide-react";
import { PERSON_COLORS, personStyle, sameColor, type PaletteColor } from "@/lib/personColors";
import { useHouseholdTheme } from "@/hooks/useHouseholdTheme";

function Swatches({ colors, value, onChange, label }: { colors: PaletteColor[]; value: string; onChange: (hex: string) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="grid grid-cols-6 gap-2 sm:grid-cols-8">
      {colors.map(color => {
        const selected = sameColor(value, color.hex);
        return (
          <button
            key={color.hex}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={color.name}
            title={color.name}
            onClick={() => onChange(color.hex)}
            className={`relative flex h-10 w-full min-w-10 items-center justify-center rounded-xl text-sm font-bold transition-transform ${selected ? "scale-105 ring-2 ring-foreground ring-offset-2 ring-offset-background" : "hover:scale-105"}`}
            style={personStyle(color.hex)}
          >
            {selected ? <Check className="h-4 w-4" /> : "Aa"}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Picks a person's colour: the household theme's own colours first, then
 * the rest of HomeHub's palette. Each swatch shows "Aa" in the text colour
 * it gets, so what you see is how their chips will look; every one is
 * checked to read at 4.5:1 (lib/personColors.ts, lib/themes.ts).
 */
export function PersonColorPicker({ value, onChange, name, usedFor }: { value: string; onChange: (hex: string) => void; name?: string; usedFor?: string }) {
  const { theme } = useHouseholdTheme();
  const themeColors = theme.people;
  const more = PERSON_COLORS.filter(color => !themeColors.some(own => sameColor(own.hex, color.hex)));
  const chosen = [...themeColors, ...PERSON_COLORS].find(color => sameColor(value, color.hex));
  const who = name ? `${name}'s colour` : "Colour";
  return (
    <div className="space-y-3">
      <div>
        <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-muted-foreground">{theme.name} colours</p>
        <Swatches colors={themeColors} value={value} onChange={onChange} label={`${who}, from the ${theme.name} theme`} />
      </div>
      <div>
        <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-muted-foreground">More colours</p>
        <Swatches colors={more} value={value} onChange={onChange} label={`${who}, more colours`} />
      </div>
      <p className="text-xs text-muted-foreground">
        {chosen ? <>{chosen.name}. </> : null}
        {usedFor ?? `Used for ${name ? `${name}'s` : "their"} calendar events, chores, reminders and points, here and on the wall screen.`}
      </p>
    </div>
  );
}

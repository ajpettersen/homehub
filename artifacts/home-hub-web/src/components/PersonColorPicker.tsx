import { Check } from "lucide-react";
import { PERSON_COLORS, personStyle, sameColor } from "@/lib/personColors";

/**
 * Picks a person's colour from HomeHub's palette. Each swatch shows "Aa" in
 * the text colour it gets, so what you see is how their chips will look;
 * every one is checked to read at 4.5:1 (lib/personColors.ts).
 */
export function PersonColorPicker({ value, onChange, name }: { value: string; onChange: (hex: string) => void; name?: string }) {
  const chosen = PERSON_COLORS.find(color => sameColor(value, color.hex));
  return (
    <div className="space-y-2">
      <div role="radiogroup" aria-label={name ? `${name}'s colour` : "Colour"} className="grid grid-cols-6 gap-2 sm:grid-cols-8">
        {PERSON_COLORS.map(color => {
          const selected = chosen?.hex === color.hex;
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
      <p className="text-xs text-muted-foreground">
        {chosen ? <>{chosen.name}. </> : null}
        Used for {name ? `${name}'s` : "their"} calendar events, chores, reminders and points, here and on the wall screen.
      </p>
    </div>
  );
}

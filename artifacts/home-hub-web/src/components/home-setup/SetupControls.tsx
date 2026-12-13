import { Minus, Plus } from "lucide-react";
import { Chip } from "@/components/kitchen-setup/SetupSteps";

// Small building blocks for the quick setup screens (pages/HomeSetup.tsx).

export { Chip };

export const labelClass = "mb-2 block text-sm font-bold text-foreground";
export const inputClass = "w-full rounded-xl border-2 border-border bg-background px-4 py-3 text-base font-medium text-foreground focus:border-primary focus:outline-none";

/** A question with tap-to-choose answers. */
export function Question({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <fieldset className="space-y-2">
      <legend className={labelClass}>{label}</legend>
      {hint && <p className="-mt-1 text-xs text-muted-foreground">{hint}</p>}
      <div className="flex flex-wrap gap-2">{children}</div>
    </fieldset>
  );
}

/** One answer of several. */
export function OneOf<T extends string | boolean | null>({ value, options, onChange }: {
  value: T; options: Array<{ value: T; label: string }>; onChange: (value: T) => void;
}) {
  return (
    <>
      {options.map(option => (
        <Chip key={String(option.value)} selected={value === option.value} onClick={() => onChange(option.value)}>{option.label}</Chip>
      ))}
    </>
  );
}

/** Any number of answers. */
export function SomeOf({ values, options, onChange }: {
  values: string[]; options: Array<{ value: string; label: string }>; onChange: (values: string[]) => void;
}) {
  return (
    <>
      {options.map(option => {
        const on = values.includes(option.value);
        return (
          <Chip key={option.value} selected={on} onClick={() => onChange(on ? values.filter(v => v !== option.value) : [...values, option.value])}>
            {option.label}
          </Chip>
        );
      })}
    </>
  );
}

/** − 3 + : a small number. */
export function Stepper({ label, value, min, max, onChange, unit }: {
  label: string; value: number | null; min: number; max: number; onChange: (value: number) => void; unit?: string;
}) {
  const current = value ?? min;
  return (
    <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-2">
      <span className="min-w-0 flex-1 font-bold leading-tight text-foreground">{label}</span>
      <div className="flex items-center gap-1">
        <button type="button" aria-label={`Fewer: ${label}`} disabled={current <= min} onClick={() => onChange(Math.max(min, current - 1))}
          className="flex h-11 w-11 items-center justify-center rounded-xl border border-border text-foreground hover:bg-muted disabled:opacity-40">
          <Minus className="h-4 w-4" aria-hidden="true" />
        </button>
        <span className="min-w-[3rem] text-center text-base font-bold tabular-nums text-foreground" aria-live="polite">
          {value === null ? "?" : value}{unit ? ` ${unit}` : ""}
        </span>
        <button type="button" aria-label={`More: ${label}`} disabled={current >= max} onClick={() => onChange(value === null ? current : Math.min(max, current + 1))}
          className="flex h-11 w-11 items-center justify-center rounded-xl border border-border text-foreground hover:bg-muted disabled:opacity-40">
          <Plus className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

const FREQUENCY_DAYS: Array<[number, string]> = [
  [1, "Daily"], [7, "Weekly"], [14, "Every 2 weeks"], [30, "Monthly"], [60, "Every 2 months"], [90, "Every 3 months"],
  [180, "Twice a year"], [365, "Yearly"], [730, "Every 2 years"], [1095, "Every 3 years"],
];

export function frequencyDaysLabel(days: number): string {
  return FREQUENCY_DAYS.find(([value]) => value === days)?.[1] ?? `Every ${days} days`;
}

export function frequencyDaysOptions(current: number): Array<[number, string]> {
  return FREQUENCY_DAYS.some(([value]) => value === current) ? FREQUENCY_DAYS : [...FREQUENCY_DAYS, [current, `Every ${current} days`]];
}

export const CHORE_FREQUENCY_LABEL: Record<string, string> = { daily: "Daily", weekly: "Weekly", biweekly: "Every 2 weeks", monthly: "Monthly" };

/** "Dec 13", or "May 1, 2027" when it isn't this year. */
export function dayLabel(date: string, today: string): string {
  const [year, month, day] = date.split("-").map(Number);
  const value = new Date(year, month - 1, day);
  return value.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(date.slice(0, 4) !== today.slice(0, 4) ? { year: "numeric" } : {}) });
}

/** "6:45 AM" from "06:45". */
export function timeLabel(time: string): string {
  const [hours, minutes] = time.split(":").map(Number);
  return new Date(2000, 0, 1, hours, minutes).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

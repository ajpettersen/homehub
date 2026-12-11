import { useEffect, useState } from "react";
import { addDays, format } from "date-fns";
import { Loader2 } from "lucide-react";
import type { MealPlanEntry } from "@workspace/api-client-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DAYS, MEAL_SLOTS, SLOT_LABEL, dayIndexToApi, mondayOfWeek, type MealSlot } from "./mealPlan";

/** Put a known meal (from the cookbook or a pantry idea) on a day and slot of the week being viewed. */
export function AddToPlanDialog({
  mealName,
  defaultSlot,
  monday,
  meals,
  onClose,
  onAdd,
}: {
  mealName: string | null;
  defaultSlot?: MealSlot;
  monday: Date;
  meals: MealPlanEntry[] | undefined;
  onClose: () => void;
  onAdd: (dayIndex: number, slot: MealSlot) => Promise<void>;
}) {
  const isThisWeek = mondayOfWeek(new Date()).getTime() === monday.getTime();
  const todayIndex = (new Date().getDay() + 6) % 7;
  const [day, setDay] = useState(0);
  const [slot, setSlot] = useState<MealSlot>("dinner");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!mealName) return;
    setDay(isThisWeek ? todayIndex : 0);
    setSlot(defaultSlot ?? "dinner");
    setSaving(false);
    setError("");
  }, [mealName]);

  const occupant = meals?.find(m => m.dayOfWeek === dayIndexToApi(day) && m.mealType === slot);

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      await onAdd(day, slot);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't save. Please try again.");
      setSaving(false);
    }
  };

  return (
    <Dialog open={!!mealName} onOpenChange={open => { if (!open && !saving) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="pr-10 text-left">
          <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Add to the meal plan</p>
          <DialogTitle className="text-2xl leading-tight">{mealName}</DialogTitle>
          <p className="text-sm text-muted-foreground">Week of {format(monday, "MMM d")}–{format(addDays(monday, 6), "MMM d")}</p>
        </DialogHeader>
        <div>
          <p className="mb-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">Day</p>
          <div className="grid grid-cols-7 gap-1">
            {DAYS.map((name, index) => (
              <button key={name} type="button" aria-pressed={day === index} onClick={() => setDay(index)} className={`min-h-11 rounded-lg border text-xs font-bold ${day === index ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card"}`}>
                {name.slice(0, 3)}
              </button>
            ))}
          </div>
        </div>
        <div>
          <p className="mb-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">Meal</p>
          <div className="grid grid-cols-4 gap-1">
            {MEAL_SLOTS.map(s => (
              <button key={s} type="button" aria-pressed={slot === s} onClick={() => setSlot(s)} className={`min-h-11 rounded-lg border text-xs font-bold ${slot === s ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card"}`}>
                {SLOT_LABEL[s]}
              </button>
            ))}
          </div>
        </div>
        {occupant && <p className="text-sm text-muted-foreground">This replaces <strong className="text-foreground">{occupant.meal}</strong>.</p>}
        {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
        <button type="button" disabled={saving} onClick={() => void save()} className="min-h-12 w-full rounded-xl bg-primary font-bold text-primary-foreground disabled:opacity-60">
          {saving ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : `Add to ${DAYS[day]} ${SLOT_LABEL[slot].toLowerCase()}`}
        </button>
      </DialogContent>
    </Dialog>
  );
}

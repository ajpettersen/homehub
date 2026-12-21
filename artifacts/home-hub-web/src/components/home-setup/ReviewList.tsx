import { useState } from "react";
import { Check, ChevronDown, Pencil } from "lucide-react";
import type { Area, ChoreFrequency, ChoreProposal, MaintenanceProposal, RoutineProposal, SetupKid } from "@/lib/homeSetupApi";
import { CHORE_FREQUENCY_LABEL, dayLabel, frequencyDaysLabel, frequencyDaysOptions, inputClass, timeLabel } from "./SetupControls";
import { NativeSelect } from "@/components/ui/native-select";

// The proposed list: grouped, each item can be unticked or edited. Things the
// household already has are listed apart and never added.

const AREA_TITLES: Record<Area, string> = {
  cabin: "The cabin", heating: "Heating & cooling", water: "Water & plumbing", kitchen: "Kitchen & laundry",
  outside: "Outside", safety: "Safety", vehicles: "Vehicles",
};

interface RowProps {
  title: string;
  detail: string;
  checked: boolean;
  onToggle: () => void;
  editor?: React.ReactNode;
}

function Row({ title, detail, checked, onToggle, editor }: RowProps) {
  const [editing, setEditing] = useState(false);
  return (
    <li className="px-3 py-2">
      <div className="flex items-center gap-2">
        <button type="button" role="checkbox" aria-checked={checked} onClick={onToggle}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-xl text-left">
          <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border-2 ${checked ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background"}`}>
            {checked && <Check className="h-4 w-4" aria-hidden="true" />}
          </span>
          <span className="min-w-0 flex-1">
            <span className={`block font-bold leading-snug ${checked ? "text-foreground" : "text-muted-foreground"}`}>{title}</span>
            <span className="line-clamp-2 block text-xs text-muted-foreground">{detail}</span>
          </span>
        </button>
        {editor && (
          <button type="button" aria-label={`Edit ${title}`} aria-expanded={editing} onClick={() => setEditing(!editing)}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground">
            <Pencil className="h-4 w-4" />
          </button>
        )}
      </div>
      {editing && editor && <div className="mt-2 space-y-2 pb-1 pl-9">{editor}</div>}
    </li>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-muted-foreground">{title}</h2>
      <ul className="divide-y divide-border rounded-2xl border border-border bg-card">{children}</ul>
    </section>
  );
}

function AlreadyHave({ items }: { items: Array<{ key: string; title: string; existing: string }> }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  return (
    <section className="rounded-2xl border border-border bg-muted/40">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-12 w-full items-center justify-between gap-2 px-4 text-left">
        <span className="text-sm font-bold text-foreground">Already set up: {items.length} skipped</span>
        <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
      </button>
      {open && (
        <ul className="space-y-1 px-4 pb-3 text-sm text-muted-foreground">
          {items.map(item => (
            <li key={item.key}>
              <span className="font-semibold text-foreground">{item.title}</span>
              {item.existing !== item.title && <> — you have “{item.existing}”</>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const fieldLabel = "block text-xs font-bold text-muted-foreground";
// As tall and heavy as inputClass, which it sits beside.
const reviewSelect = "mt-1 h-13 w-full border-2 border-border pl-4 text-base font-medium";

export function MaintenanceReview({ items, setItems, today }: {
  items: MaintenanceProposal[]; setItems: (items: MaintenanceProposal[]) => void; today: string;
}) {
  const change = (key: string, value: Partial<MaintenanceProposal>) => setItems(items.map(item => (item.key === key ? { ...item, ...value } : item)));
  const fresh = items.filter(item => !item.existing);
  const areas = [...new Set(fresh.map(item => item.area))];
  return (
    <div className="space-y-5">
      {areas.map(area => (
        <Group key={area} title={AREA_TITLES[area]}>
          {fresh.filter(item => item.area === area).map(item => (
            <Row key={item.key} title={item.title || "Untitled"} checked={item.checked} onToggle={() => change(item.key, { checked: !item.checked })}
              detail={`${frequencyDaysLabel(item.frequencyDays)} · first ${dayLabel(item.nextDueDate, today)}${item.description ? ` · ${item.description}` : ""}`}
              editor={(
                <>
                  <label className={fieldLabel}>Name
                    <input value={item.title} maxLength={120} onChange={event => change(item.key, { title: event.target.value })} className={`${inputClass} mt-1`} />
                  </label>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <label className={fieldLabel}>How often
                      <NativeSelect value={item.frequencyDays} onChange={event => change(item.key, { frequencyDays: Number(event.target.value) })} className={reviewSelect}>
                        {frequencyDaysOptions(item.frequencyDays).map(([days, label]) => <option key={days} value={days}>{label}</option>)}
                      </NativeSelect>
                    </label>
                    <label className={fieldLabel}>First due
                      <input type="date" value={item.nextDueDate} min={today} onChange={event => event.target.value && change(item.key, { nextDueDate: event.target.value })} className={`${inputClass} mt-1`} />
                    </label>
                  </div>
                </>
              )} />
          ))}
        </Group>
      ))}
      <AlreadyHave items={items.filter(item => item.existing).map(item => ({ key: item.key, title: item.title, existing: item.existing! }))} />
    </div>
  );
}

function money(cents: number) {
  return cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;
}

export function ChoresReview({ chores, setChores, routines, setRoutines, kids, today }: {
  chores: ChoreProposal[]; setChores: (items: ChoreProposal[]) => void;
  routines: RoutineProposal[]; setRoutines: (items: RoutineProposal[]) => void;
  kids: SetupKid[]; today: string;
}) {
  const change = (key: string, value: Partial<ChoreProposal>) => setChores(chores.map(item => (item.key === key ? { ...item, ...value } : item)));
  const name = (id: number) => kids.find(kid => kid.id === id)?.name ?? "";
  const freshRoutines = routines.filter(routine => !routine.existing);
  return (
    <div className="space-y-5">
      {kids.map(kid => {
        const theirs = chores.filter(chore => chore.memberId === kid.id && !chore.existing);
        if (!theirs.length) return null;
        return (
          <Group key={kid.id} title={kid.name}>
            {theirs.map(chore => (
              <Row key={chore.key} title={chore.title || "Untitled"} checked={chore.checked} onToggle={() => change(chore.key, { checked: !chore.checked })}
                detail={[
                  CHORE_FREQUENCY_LABEL[chore.frequency],
                  chore.frequency === "daily" ? null : `first ${dayLabel(chore.dueDate, today)}`,
                  chore.points ? `${chore.points} ★` : null,
                  chore.rewardCents ? money(chore.rewardCents) : null,
                ].filter(Boolean).join(" · ")}
                editor={(
                  <>
                    <label className={fieldLabel}>Name
                      <input value={chore.title} maxLength={120} onChange={event => change(chore.key, { title: event.target.value })} className={`${inputClass} mt-1`} />
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <label className={fieldLabel}>How often
                        <NativeSelect value={chore.frequency} onChange={event => change(chore.key, { frequency: event.target.value as ChoreFrequency })} className={reviewSelect}>
                          {Object.entries(CHORE_FREQUENCY_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                        </NativeSelect>
                      </label>
                      <label className={fieldLabel}>Stars
                        <input type="number" inputMode="numeric" min={0} max={1000} value={chore.points}
                          onChange={event => change(chore.key, { points: Math.max(0, Math.min(1000, Math.round(Number(event.target.value) || 0))) })} className={`${inputClass} mt-1`} />
                      </label>
                    </div>
                  </>
                )} />
            ))}
          </Group>
        );
      })}
      {freshRoutines.length > 0 && (
        <Group title="Routines">
          {freshRoutines.map(routine => (
            <Row key={routine.key} title={`${name(routine.memberId)}: ${routine.name}`} checked={routine.checked}
              onToggle={() => setRoutines(routines.map(item => (item.key === routine.key ? { ...item, checked: !item.checked } : item)))}
              detail={`${timeLabel(routine.startsAt)}–${timeLabel(routine.endsAt)} ${routine.kind === "morning" ? "school days" : "every day"} · ${routine.steps.map(step => step.text).join(", ")}`} />
          ))}
        </Group>
      )}
      <AlreadyHave items={[
        ...chores.filter(chore => chore.existing).map(chore => ({ key: chore.key, title: `${name(chore.memberId)}: ${chore.title}`, existing: chore.existing! })),
        ...routines.filter(routine => routine.existing).map(routine => ({ key: routine.key, title: `${name(routine.memberId)}: ${routine.name}`, existing: routine.existing! })),
      ]} />
    </div>
  );
}

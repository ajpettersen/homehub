import type { HomeSetupStatus, KidAnswers, KidsAnswers, SetupKid } from "@/lib/homeSetupApi";
import { CHORE_FREQUENCY_LABEL, Chip, OneOf, Question, SomeOf, Stepper, WEEKDAYS } from "./SetupControls";

// The kids' chores questions (pages/HomeSetup.tsx).

type Props = { answers: KidsAnswers; setKid: (id: number, change: Partial<KidAnswers>) => void };

export const ASSUMED_AGE = 8;

export function AgesStep({ kids, answers, setKid }: Props & { kids: SetupKid[] }) {
  return (
    <div className="space-y-3">
      {kids.map(kid => (
        <Stepper key={kid.id} label={kid.name} unit="yrs" min={2} max={18}
          value={answers.kids[String(kid.id)]?.age ?? null}
          onChange={age => setKid(kid.id, { age })} />
      ))}
      <p className="text-xs text-muted-foreground">Used only to suggest chores that fit. It isn't saved as a birthday.</p>
    </div>
  );
}

/** One kid's chores: what suits their age, the suggestions already ticked. */
export function KidChoresStep({ kid, status, answers, setKid }: Props & { kid: SetupKid; status: HomeSetupStatus }) {
  const mine = answers.kids[String(kid.id)];
  const age = mine?.age ?? kid.age ?? ASSUMED_AGE;
  const picked = mine?.chores ?? [];
  const offered = status.choreCatalog.filter(chore => chore.offered && chore.minAge <= age);
  const groups = (["daily", "weekly", "monthly"] as const)
    .map(frequency => ({ frequency, chores: offered.filter(chore => (chore.frequency === "biweekly" ? "weekly" : chore.frequency) === frequency) }))
    .filter(group => group.chores.length > 0);
  return (
    <div className="space-y-6">
      {groups.map(group => (
        <Question key={group.frequency} label={CHORE_FREQUENCY_LABEL[group.frequency]}>
          {group.chores.map(chore => {
            const on = picked.includes(chore.key);
            return (
              <Chip key={chore.key} selected={on}
                onClick={() => setKid(kid.id, { chores: on ? picked.filter(key => key !== chore.key) : [...picked, chore.key] })}>
                {chore.title}
              </Chip>
            );
          })}
        </Question>
      ))}
      <p className="text-xs text-muted-foreground">
        Ticked ones suit a {age}-year-old. Jobs for the whole house (trash, dishwasher) are shared out so only one kid gets each.
      </p>
    </div>
  );
}

export function RewardsStep({ answers, set }: { answers: KidsAnswers; set: (change: Partial<KidsAnswers>) => void }) {
  return (
    <div className="space-y-6">
      <Question label="What do chores earn?">
        <OneOf value={answers.reward} onChange={reward => set({ reward })} options={[
          { value: "points", label: "Points" },
          { value: "pointsAndPay", label: "Points, and money for bigger jobs" },
          { value: "none", label: "Nothing, they just do them" },
        ]} />
      </Question>
      <p className="-mt-3 text-xs text-muted-foreground">
        {answers.reward === "points" && "Small jobs 5 points, bigger ones 10, the biggest 20. Kids spend them on rewards you set up."}
        {answers.reward === "pointsAndPay" && "Points as usual, plus 50¢ or $1 for bigger weekly jobs. A paid chore waits for a parent's OK in the app before the money counts."}
        {answers.reward === "none" && "No points or money. You can add them to any chore later."}
      </p>
      <Question label="Weekly chores are due on">
        {WEEKDAYS.map((day, index) => (
          <Chip key={day} selected={answers.choreDay === index} onClick={() => set({ choreDay: index })}>{day}</Chip>
        ))}
      </Question>
    </div>
  );
}

export function RoutinesStep({ kids, answers, setKid }: Props & { kids: SetupKid[] }) {
  return (
    <div className="space-y-4">
      {kids.map(kid => (
        <Question key={kid.id} label={kid.name}>
          <SomeOf values={answers.kids[String(kid.id)]?.routines ?? []}
            onChange={routines => setKid(kid.id, { routines: routines as KidAnswers["routines"] })}
            options={[{ value: "morning", label: "Morning (school days)" }, { value: "bedtime", label: "Bedtime" }]} />
        </Question>
      ))}
      <p className="text-xs text-muted-foreground">
        A checklist on the wall screen, one step at a time: getting dressed, teeth, backpack… Steps and times fit each kid's age; change them later in Settings → Kids.
      </p>
    </div>
  );
}

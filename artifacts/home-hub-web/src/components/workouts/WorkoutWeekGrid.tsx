import { Check, Users } from "lucide-react";
import { addDays, format } from "date-fns";
import type { Workout, WorkoutParticipant } from "@workspace/api-client-react";
import { personColor } from "@/lib/personColors";

type Person = { id: string; name: string; color?: string | null };

function colorOf(person: { color?: string | null }) {
  return personColor(person.color);
}

/** Who a workout is for: "Together" with everyone's colour, or one person's name. */
function WhoLabel({ participants }: { participants: WorkoutParticipant[] }) {
  if (participants.length > 1) {
    return (
      <span className="inline-flex min-w-0 items-center gap-1 rounded-full bg-foreground/[0.06] px-1.5 py-0.5 text-[11px] font-bold text-foreground" title={participants.map(person => person.name).join(" + ")}>
        <span className="flex -space-x-1">
          {participants.map(person => (
            <span key={person.id} className="h-2.5 w-2.5 rounded-full ring-1 ring-card" style={{ backgroundColor: colorOf(person) }} />
          ))}
        </span>
        Together
      </span>
    );
  }
  const person = participants[0];
  if (!person) return null;
  return (
    <span className="inline-flex min-w-0 items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: colorOf(person) }} />
      <span className="truncate">{person.name}</span>
    </span>
  );
}

function SessionCard({
  session,
  selected,
  busy,
  onSelect,
  onToggleDone,
}: {
  session: Workout;
  selected: boolean;
  busy: boolean;
  onSelect: () => void;
  onToggleDone: () => void;
}) {
  const done = session.sessionStatus === "completed";
  const skipped = session.sessionStatus === "skipped" || session.sessionStatus === "cancelled";
  // A workout that was only logged (never on the plan) can't be unchecked.
  const canToggle = session.sessionStatus === "scheduled" || ((done || session.sessionStatus === "skipped") && Boolean(session.scheduledDate));
  const participants = session.participants ?? [];
  return (
    <div
      data-testid={`plan-session-${session.id}`}
      className={`relative overflow-hidden rounded-xl border bg-card py-1.5 pl-3 pr-1.5 shadow-sm transition-colors ${
        selected ? "border-primary ring-1 ring-primary" : "border-border"
      } ${done || skipped ? "bg-muted/40" : ""}`}
    >
      <span className="absolute inset-y-0 left-0 flex w-1.5 flex-col" aria-hidden="true">
        {participants.map(person => (
          <span key={person.id} className="flex-1" style={{ backgroundColor: colorOf(person) }} />
        ))}
      </span>
      <div className="flex items-center justify-between gap-1">
        <WhoLabel participants={participants} />
        <button
          type="button"
          data-testid={`button-check-session-${session.id}`}
          onClick={onToggleDone}
          disabled={busy || !canToggle}
          aria-pressed={done}
          aria-label={done ? `Uncheck ${session.title}` : skipped ? `Put ${session.title} back on the plan` : `Check off ${session.title}`}
          title={done ? (canToggle ? "Done. Tap to uncheck." : "Logged") : skipped ? "Put back on the plan" : "Check off"}
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full disabled:cursor-default ${busy ? "opacity-50" : ""}`}
        >
          <span className={`flex h-6 w-6 items-center justify-center rounded-full border-2 ${
            done ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40 bg-background text-transparent hover:border-primary"
          }`}>
            <Check className="h-3.5 w-3.5" strokeWidth={3} />
          </span>
        </button>
      </div>
      <button
        type="button"
        data-testid={`button-plan-session-${session.id}`}
        onClick={onSelect}
        className="block w-full pb-0.5 pr-1 text-left"
      >
        <span className={`text-sm font-bold leading-snug line-clamp-3 break-words ${done || skipped ? "text-muted-foreground line-through decoration-1" : "text-foreground"}`}>
          {session.title}
        </span>
        {(session.durationMinutes || skipped) && (
          <span className="mt-0.5 block text-[11px] text-muted-foreground">
            {skipped ? "Skipped" : `${session.durationMinutes} min`}
          </span>
        )}
      </button>
    </div>
  );
}

export function WorkoutWeekGrid({
  weekStart,
  today,
  sessions,
  people,
  selectedSessionId,
  busyId,
  onSelect,
  onToggleDone,
  status = "ready",
}: {
  /** Until the week's sessions are in, no day says "Rest". */
  status?: "ready" | "loading" | "error";
  weekStart: string;
  today: string | null;
  sessions: Workout[];
  people: Person[];
  selectedSessionId: string | null;
  busyId: string | null;
  onSelect: (session: Workout) => void;
  onToggleDone: (session: Workout) => void;
}) {
  const start = new Date(`${weekStart}T12:00:00`);
  const days = Array.from({ length: 7 }, (_, offset) => format(addDays(start, offset), "yyyy-MM-dd"));
  return (
    <div>
      {people.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-semibold text-muted-foreground" aria-label="Colour key">
          {people.map(person => (
            <span key={person.id} className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-full" style={{ backgroundColor: colorOf(person) }} />
              {person.name}
            </span>
          ))}
          {people.length > 1 && (
            <span className="inline-flex items-center gap-1.5">
              <Users className="h-3.5 w-3.5" />
              Together shows both colours
            </span>
          )}
        </div>
      )}
      <div className="grid grid-cols-1 gap-2 lg:grid-cols-7" role="list" aria-label="This week's workouts" aria-busy={status === "loading"}>
        {days.map(date => {
          const daySessions = sessions.filter(session => (session.scheduledDate || session.workoutDate) === date);
          const isToday = date === today;
          const dayDate = new Date(`${date}T12:00:00`);
          return (
            <div
              key={date}
              role="listitem"
              data-testid={`plan-day-${date}`}
              className={`flex min-w-0 gap-3 rounded-2xl border p-2 lg:min-h-44 lg:flex-col lg:gap-2 ${
                isToday ? "border-primary/50 bg-primary/5" : "border-border bg-background"
              }`}
            >
              <div className="flex w-12 shrink-0 flex-col items-center pt-1 lg:w-auto lg:flex-row lg:items-baseline lg:gap-1.5 lg:px-1 lg:pt-0">
                <span className={`text-[10px] font-bold uppercase tracking-wider ${isToday ? "text-primary" : "text-muted-foreground"}`}>{format(dayDate, "EEE")}</span>
                <strong className={`font-serif text-xl leading-none ${isToday ? "text-primary" : ""}`}>{format(dayDate, "d")}</strong>
                {isToday && <span className="hidden text-[10px] font-bold uppercase text-primary lg:inline">Today</span>}
              </div>
              <div className="min-w-0 flex-1 space-y-1.5">
                {status === "loading" ? (
                  <span className="block h-9 rounded-xl hh-bone" aria-hidden="true" />
                ) : status === "error" ? null : daySessions.length ? daySessions.map(session => (
                  <SessionCard
                    key={session.id}
                    session={session}
                    selected={selectedSessionId === session.id}
                    busy={busyId === session.id}
                    onSelect={() => onSelect(session)}
                    onToggleDone={() => onToggleDone(session)}
                  />
                )) : (
                  <span className="block py-2 text-xs text-muted-foreground lg:px-1">Rest</span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

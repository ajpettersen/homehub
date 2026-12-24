import React, { useState, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Calendar, Settings, Sparkles, Check, RefreshCw, ChevronLeft, ChevronRight, Clock3, Trash2 } from "lucide-react";
import { format, addDays, addWeeks, startOfWeek } from "date-fns";
import {
  useGetWorkoutPreferences,
  useUpdateWorkoutPreferences,
  useGenerateWorkoutWeekPlan,
  useSaveWorkoutWeekPlan,
  useGetWorkoutSessions,
  useCompleteWorkoutSession,
  useUpdateWorkoutSessionStatus,
  useRescheduleWorkoutSession,
  useDraftWorkout,
  useScheduleWorkoutSession,
  useGetWorkouts,
  useReopenWorkoutSession,
  getGetWorkoutPreferencesQueryKey,
  getGetWorkoutsQueryKey,
  getGetWorkoutSessionsQueryKey,
  getGetOverdueWorkoutSessionsQueryKey,
  WorkoutPreferencesInput,
  WorkoutWeekPlanItem,
  WorkoutDraft,
  type Workout
} from "@workspace/api-client-react";
import { EditableDraftWorkout } from "./EditableDraftWorkout";
import { WorkoutWeekGrid } from "./WorkoutWeekGrid";
import { WorkoutImportPanel } from "./WorkoutImportPanel";
import { CopyForGrokButton } from "./CopyForGrokButton";
import { ExerciseWeights, useWeightRemovals, useWorkoutWeights } from "./WorkoutWeights";
import { PushDayPicker } from "./MarkWorkout";
import { personStyle } from "@/lib/personColors";
import { useGetWorkout, getGetWorkoutQueryKey } from "@workspace/api-client-react";
import { formatDateOnly, isValidDateOnly } from "../../lib/dateOnly";

function SwapHistoryButton({ workout, onSelect }: { workout: any; onSelect: (draft: WorkoutDraft) => void }) {
  const [isFetching, setIsFetching] = useState(false);
  const { data: detail, isFetching: isLoading } = useGetWorkout(workout.id, {
    query: {
      enabled: isFetching,
      queryKey: getGetWorkoutQueryKey(workout.id)
    }
  });

  useEffect(() => {
    if (isFetching && detail) {
      setIsFetching(false);
      onSelect({
        intent: "plan",
        title: detail.title,
        durationMinutes: detail.durationMinutes || 30,
        notes: detail.notes || null,
        rationale: "Reused from your history.",
        exercises: detail.exercises.map((ex: any) => ({
          name: ex.name,
          muscleGroups: ex.muscleGroups,
          sets: ex.sets || null,
          reps: ex.reps || null,
          weightLbs: ex.weightLbs || null,
          durationSeconds: ex.durationSeconds || null,
          notes: ex.notes || null
        }))
      });
    }
  }, [isFetching, detail, onSelect]);

  return (
    <button
      type="button"
      disabled={isLoading || isFetching}
      onClick={() => setIsFetching(true)}
      className="flex justify-between items-center text-left p-3 rounded-xl border border-border hover:border-primary/50 transition-colors group bg-background disabled:opacity-50"
    >
      <div>
        <strong className="font-bold text-sm block">{workout.title}</strong>
        <span className="text-xs text-muted-foreground">{workout.exerciseCount} exercises</span>
      </div>
      <div className="w-8 h-8 rounded-full bg-primary/10 text-primary flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
        <Check className="w-4 h-4" />
      </div>
    </button>
  );
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

import { STARTER_ROUTINES } from "./starterRoutines";
import { NativeSelect } from "@/components/ui/native-select";

const currentMonday = () => format(startOfWeek(new Date(), { weekStartsOn: 1 }), "yyyy-MM-dd");

function isMondayWeekStart(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00`);
  return !Number.isNaN(date.getTime()) && format(date, "yyyy-MM-dd") === value && date.getDay() === 1;
}

type PlanPerson = { id: string; name: string; color?: string | null };

export function WorkoutWeeklyPlan({ participantIds, parents = [], importRequest = 0, plannerRequest = 0, onPlanSaved, onOpenCoach, onLogWorkout, onPlanFor }: { participantIds: string[], parents?: PlanPerson[], importRequest?: number, plannerRequest?: number, onPlanSaved: () => void, onOpenCoach?: () => void, onLogWorkout?: () => void, onPlanFor?: (personId: string, how: "ai" | "paste") => void }) {
  const queryClient = useQueryClient();
  const { data: prefData, isLoading: prefLoading } = useGetWorkoutPreferences({
    query: { queryKey: getGetWorkoutPreferencesQueryKey() }
  });
  
  const updatePref = useUpdateWorkoutPreferences();
  const generatePlan = useGenerateWorkoutWeekPlan();
  const savePlan = useSaveWorkoutWeekPlan();
  const completeSession = useCompleteWorkoutSession();
  const updateSessionStatus = useUpdateWorkoutSessionStatus();
  const rescheduleSession = useRescheduleWorkoutSession();
  const reopenSession = useReopenWorkoutSession();
  const [importOpen, setImportOpen] = useState(false);
  const draftWorkout = useDraftWorkout();
  const scheduleSession = useScheduleWorkoutSession();
  const { data: allWorkouts } = useGetWorkouts({}, { query: { queryKey: getGetWorkoutsQueryKey() } });

  const [planMode, setPlanMode] = useState<"daily" | "weekly">("weekly");
  const [plannerOpen, setPlannerOpen] = useState(false);
  useEffect(() => {
    if (importRequest > 0) {
      setImportOpen(true);
      setPlanMode("weekly");
    }
  }, [importRequest]);
  useEffect(() => {
    if (plannerRequest > 0) {
      setPlannerOpen(true);
      setPlanMode("weekly");
    }
  }, [plannerRequest]);
  const [dailyDraft, setDailyDraft] = useState<WorkoutDraft | null>(null);
  const [schedulingDaily, setSchedulingDaily] = useState(false);
  const [swapTargetIdx, setSwapTargetIdx] = useState<number | null>(null);

  const [preferences, setPreferences] = useState<WorkoutPreferencesInput>({
    daysOfWeek: [1, 3, 5],
    goals: "Build strength and stay active",
    sessionDurationMinutes: 45,
    equipment: "Dumbbells, resistance bands",
    limitations: "None",
    notes: "",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
  });
  const [showSettings, setShowSettings] = useState(false);
  const [planItems, setPlanItems] = useState<WorkoutWeekPlanItem[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [weekStart, setWeekStart] = useState("");
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (prefData) {
      if (!weekStart) setWeekStart(isMondayWeekStart(prefData.currentWeekStart) ? prefData.currentWeekStart : currentMonday());
      setPreferences({
        daysOfWeek: prefData.daysOfWeek || [],
        goals: prefData.goals || "",
        sessionDurationMinutes: prefData.sessionDurationMinutes || 45,
        equipment: prefData.equipment || "",
        limitations: prefData.limitations || "",
        notes: prefData.notes || "",
        timezone: prefData.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone
      });
    }
  }, [prefData]);
  const validWeekStart = isMondayWeekStart(weekStart) ? weekStart : currentMonday();
  const thisWeekStart = prefData && isMondayWeekStart(prefData.currentWeekStart) ? prefData.currentWeekStart : currentMonday();
  const weekLabel = `${format(new Date(`${validWeekStart}T12:00:00`), "MMM d")} – ${format(addDays(new Date(`${validWeekStart}T12:00:00`), 6), "MMM d")}`;
  const sessionsQuery = useGetWorkoutSessions(
    { weekStart: validWeekStart },
    { query: { queryKey: getGetWorkoutSessionsQueryKey({ weekStart: validWeekStart }) } }
  );
  const invalidateSessions = () => {
    queryClient.invalidateQueries({ queryKey: getGetWorkoutSessionsQueryKey() });
    queryClient.invalidateQueries({ queryKey: getGetWorkoutSessionsQueryKey({ weekStart: validWeekStart }), exact: true });
    queryClient.invalidateQueries({ queryKey: getGetWorkoutsQueryKey() });
    queryClient.invalidateQueries({ queryKey: getGetOverdueWorkoutSessionsQueryKey() });
    queryClient.invalidateQueries({ queryKey: ["workout-health"] });
    if (selectedSessionId) {
      queryClient.invalidateQueries({ queryKey: getGetWorkoutQueryKey(selectedSessionId) });
    }
  };
  // Only the people picked above: one person's view shows their own workouts
  // plus the ones done together.
  const visibleSessions = (sessionsQuery.data ?? []).filter(session =>
    participantIds.length === 0 || session.participantIds.some(id => participantIds.includes(id)));
  const selectedSession = visibleSessions.find(session => session.id === selectedSessionId);
  const toggleDone = (session: Workout) => {
    setSelectedSessionId(session.id);
    resolve(session.id, session.sessionStatus === "scheduled" ? "complete" : "reopen");
  };
  const legendPeople = parents.filter(person => participantIds.includes(person.id));
  // Never "Rest" before the week is in (a week switch starts a new query).
  const gridStatus = sessionsQuery.isError ? "error" : sessionsQuery.isLoading || !sessionsQuery.data ? "loading" : "ready";
  // A parent shown with nothing this week (others have workouts): offer to
  // make one, never make it for them.
  const unplanned = gridStatus === "ready" && visibleSessions.length > 0 && !planItems && !dailyDraft && !importOpen
    ? legendPeople.filter(person => !visibleSessions.some(session => session.participantIds.includes(person.id)))
    : [];
  const selectedSessionDetailQuery = useGetWorkout(selectedSessionId ?? "", {
    query: {
      enabled: Boolean(selectedSessionId),
      queryKey: getGetWorkoutQueryKey(selectedSessionId ?? ""),
    },
  });
  // Each person's logged weights on the open workout (null: not one of yours, so nothing shows).
  const selectedWeights = useWorkoutWeights(selectedSessionId);
  // One Undo for every weight removed here, however many exercises.
  const weightRemovals = useWeightRemovals();
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [sessionErrors, setSessionErrors] = useState<Record<string, string>>({});

  const setSessionError = (id: string, error: string | null) => {
    setSessionErrors(prev => {
      const next = { ...prev };
      if (error) next[id] = error;
      else delete next[id];
      return next;
    });
  };

  const resolve = async (id: string, action: "complete" | "reopen" | "skipped" | "cancelled" | "dismissed") => {
    if (resolvingId) return;
    setResolvingId(id);
    setSessionError(id, null);
    try {
      if (action === "complete") {
        await completeSession.mutateAsync({ id, data: {} });
      } else if (action === "reopen") {
        await reopenSession.mutateAsync({ id });
      } else {
        await updateSessionStatus.mutateAsync({ id, data: { status: action } });
      }
      invalidateSessions();
    } catch (e) {
      setSessionError(id, action === "complete" ? "Couldn't check that off. Try again." : action === "reopen" ? "Couldn't uncheck that. Try again." : `Failed to mark session as ${action}.`);
    } finally {
      setResolvingId(null);
    }
  };

  // Reschedule opens the same day picker as the reminder's "Pushed".
  const [pickingDayFor, setPickingDayFor] = useState<string | null>(null);
  const reschedule = (id: string) => {
    if (resolvingId) return;
    setSessionError(id, null);
    setPickingDayFor(id);
  };
  const rescheduleTo = async (id: string, scheduledDate: string) => {
    if (resolvingId) return;
    if (!isValidDateOnly(scheduledDate)) {
      setSessionError(id, "Invalid calendar date. Use a real date in YYYY-MM-DD format.");
      return;
    }
    setResolvingId(id);
    setSessionError(id, null);
    try {
      await rescheduleSession.mutateAsync({ id, data: { scheduledDate, scheduledTimezone: prefData?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone } });
      setPickingDayFor(null);
      invalidateSessions();
    } catch (e) {
      setSessionError(id, "Failed to reschedule session.");
    } finally {
      setResolvingId(null);
    }
  };

  const handleSavePref = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionError(null);
    try {
      await updatePref.mutateAsync({ data: preferences });
      queryClient.invalidateQueries({ queryKey: getGetWorkoutPreferencesQueryKey() });
      setShowSettings(false);
      setActionMessage("Preferences saved. You can generate the week now.");
    } catch {
      setActionError("Could not save preferences. Please try again.");
    }
  };

  const handleGenerate = async () => {
    if (participantIds.length === 0) {
      setActionError("Select at least one adult above before generating a plan.");
      return;
    }
    if (preferences.daysOfWeek.length === 0) {
      setShowSettings(true);
      setActionError("Choose at least one workout day, then save your preferences.");
      return;
    }
    setActionError(null);
    setActionMessage(null);
    try {
      const data = await generatePlan.mutateAsync({
        data: {
          weekStart: validWeekStart,
          participantIds,
          preferences
        }
      });
      setPlanItems(data.items);
    } catch (e) {
      console.error(e);
      setActionError("The plan could not be generated. Please try again.");
    }
  };

  const handleSavePlan = async () => {
    if (!planItems) return;
    setSaving(true);
    setActionError(null);
    try {
      await savePlan.mutateAsync({
        data: {
          items: planItems,
          weekStart: validWeekStart,
          timezone: preferences.timezone
        }
      });
      invalidateSessions();
      setPlanItems(null);
      setActionMessage("Your workout schedule has been saved.");
      onPlanSaved();
    } catch (e) {
      console.error(e);
      setActionError("The schedule could not be saved. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const handleGenerateDaily = async () => {
    if (participantIds.length === 0) {
      setActionError("Select at least one adult above before generating a plan.");
      return;
    }
    setActionError(null);
    setActionMessage(null);
    try {
      const draft = await draftWorkout.mutateAsync({
        data: {
          prompt: `Generate a workout for today. Goals: ${preferences.goals}. Equipment: ${preferences.equipment}. Limitations: ${preferences.limitations}. Duration: ${preferences.sessionDurationMinutes} mins.`,
          participantIds,
        }
      });
      setDailyDraft({ ...draft, intent: "plan" });
    } catch (e) {
      console.error(e);
      setActionError("The daily plan could not be generated. Please try again.");
    }
  };

  const handleScheduleDaily = async () => {
    if (!dailyDraft || participantIds.length === 0) return;
    setSchedulingDaily(true);
    setActionError(null);
    try {
      await scheduleSession.mutateAsync({
        data: {
          participantIds,
          title: dailyDraft.title,
          scheduledDate: prefData?.currentLocalDate ?? format(new Date(), "yyyy-MM-dd"),
          scheduledTimezone: preferences.timezone,
          durationMinutes: dailyDraft.durationMinutes,
          notes: dailyDraft.notes || null,
          exercises: dailyDraft.exercises.filter((ex: any) => ex.name).map((ex: any) => ({
            name: ex.name,
            muscleGroups: ex.muscleGroups,
            sets: ex.sets,
            reps: ex.reps,
            weightLbs: ex.weightLbs,
            durationSeconds: ex.durationSeconds,
            notes: ex.notes
          }))
        }
      });
      invalidateSessions();
      setDailyDraft(null);
      setActionMessage("Today's workout has been scheduled.");
      onPlanSaved();
    } catch (e) {
      console.error(e);
      setActionError("The workout could not be scheduled. Please try again.");
    } finally {
      setSchedulingDaily(false);
    }
  };

  const updateDraft = (index: number, newDraft: WorkoutDraft) => {
    if (!planItems) return;
    const newItems = [...planItems];
    newItems[index] = { ...newItems[index], workout: newDraft };
    setPlanItems(newItems);
  };

  const toggleDay = (d: number) => {
    setPreferences(prev => {
      const days = prev.daysOfWeek.includes(d) ? prev.daysOfWeek.filter(x => x !== d) : [...prev.daysOfWeek, d];
      return { ...prev, daysOfWeek: days };
    });
  };

  const handleSwapSelect = (draft: WorkoutDraft) => {
    if (swapTargetIdx !== null) {
      updateDraft(swapTargetIdx, draft);
      setSwapTargetIdx(null);
    }
  };

  if (prefLoading) {
    return <div className="hh-bone h-64 rounded-3xl" />;
  }

  return (
    <div className="space-y-6">
      <section className="bg-card border border-border rounded-3xl p-3 sm:p-5 shadow-sm" data-testid="weekly-plan-calendar">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button type="button" aria-label="Previous week" data-testid="button-previous-workout-week" onClick={() => setWeekStart(format(addWeeks(new Date(`${validWeekStart}T12:00:00`), -1), "yyyy-MM-dd"))} className="flex h-9 w-9 items-center justify-center rounded-lg border border-border hover:bg-muted"><ChevronLeft className="w-4 h-4" /></button>
            <h2 className="min-w-40 text-center font-serif text-xl font-bold" data-testid="text-workout-week">{weekLabel}</h2>
            <button type="button" aria-label="Next week" data-testid="button-next-workout-week" onClick={() => setWeekStart(format(addWeeks(new Date(`${validWeekStart}T12:00:00`), 1), "yyyy-MM-dd"))} className="flex h-9 w-9 items-center justify-center rounded-lg border border-border hover:bg-muted"><ChevronRight className="w-4 h-4" /></button>
            {validWeekStart !== thisWeekStart && (
              <button type="button" onClick={() => setWeekStart(thisWeekStart)} className="rounded-lg px-2 py-1.5 text-xs font-bold text-primary hover:bg-primary/10">This week</button>
            )}
          </div>
          <CopyForGrokButton
            className="ml-auto"
            weekStart={validWeekStart}
            today={prefData?.currentLocalDate ?? null}
            sessions={visibleSessions}
            people={legendPeople.map(person => person.name)}
          />
          <button type="button" data-testid="button-open-ai-planner" onClick={() => setPlannerOpen(open => !open)} aria-expanded={plannerOpen} className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-border px-3 text-xs font-bold hover:bg-muted">
            <Sparkles className="h-4 w-4 text-primary" />
            {plannerOpen ? "Hide AI planner" : "Plan with AI"}
          </button>
        </div>
        <WorkoutWeekGrid
          weekStart={validWeekStart}
          today={prefData?.currentLocalDate ?? null}
          sessions={visibleSessions}
          people={legendPeople}
          selectedSessionId={selectedSessionId}
          busyId={resolvingId}
          onSelect={session => { setSelectedSessionId(current => current === session.id ? null : session.id); setSessionError(session.id, null); }}
          onToggleDone={toggleDone}
          status={gridStatus}
        />
        {unplanned.map(person => (
          <div key={person.id} className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-border bg-muted/20 px-3 py-2" data-testid={`workout-unplanned-${person.id}`}>
            <p className="min-w-[12rem] flex-1 text-sm text-muted-foreground"><span className="font-semibold text-foreground">{person.name}</span> has nothing planned this week.</p>
            {onPlanFor && (
              <div className="-ml-3 flex shrink-0 flex-wrap gap-1 sm:ml-0">
                <button type="button" onClick={() => onPlanFor(person.id, "ai")} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-xs font-bold text-primary hover:bg-primary/10"><Sparkles className="h-4 w-4" /> Plan with AI</button>
                <button type="button" onClick={() => onPlanFor(person.id, "paste")} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-xs font-bold text-primary hover:bg-primary/10">Paste a plan</button>
              </div>
            )}
          </div>
        ))}
        {gridStatus === "loading" ? (
          <p className="mt-3 text-sm text-muted-foreground" role="status">Loading this week…</p>
        ) : sessionsQuery.isError ? (
          <div className="mt-3 p-4 bg-destructive/10 rounded-xl text-center">
            <p className="text-sm font-medium text-destructive mb-2" role="alert">Failed to load weekly schedule.</p>
            <button type="button" onClick={() => sessionsQuery.refetch()} className="text-xs font-bold text-destructive hover:underline">Try again</button>
          </div>
        ) : selectedSession ? (
          <div className="mt-3 rounded-xl bg-muted/50 p-4" data-testid="workout-session-detail">
            <div className="flex justify-between gap-3">
              <div>
                <span className="text-xs font-bold uppercase text-primary">{selectedSession.sessionStatus}</span>
                <h3 className="font-serif text-xl font-bold">{selectedSession.title}</h3>
                <p className="text-sm text-muted-foreground">
                  {selectedSession.participants.map(person => person.name).join(" + ")} · {selectedSession.durationMinutes ?? "—"} min
                </p>
              </div>
              <Clock3 className="h-5 w-5 shrink-0 text-muted-foreground" />
            </div>

            {selectedSessionDetailQuery.isLoading ? (
              <p className="mt-4 text-sm text-muted-foreground">Loading workout details…</p>
            ) : selectedSessionDetailQuery.isError ? (
              <div className="mt-4 rounded-lg border border-destructive/20 bg-destructive/5 p-3">
                <p className="text-sm text-destructive">The workout details could not be loaded.</p>
                <button
                  type="button"
                  onClick={() => selectedSessionDetailQuery.refetch()}
                  className="mt-2 text-xs font-bold text-primary hover:underline"
                >
                  Try again
                </button>
              </div>
            ) : selectedSessionDetailQuery.data ? (
              <div className="mt-4 space-y-3">
                {selectedSessionDetailQuery.data.notes && (
                  <p className="text-sm text-muted-foreground">{selectedSessionDetailQuery.data.notes}</p>
                )}
                {selectedSessionDetailQuery.data.exercises.length > 0 ? (
                  <div className="space-y-2">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Exercises</h4>
                    {!!selectedWeights.data?.weights.length && <p className="text-sm text-muted-foreground">Tap a weight to fix it. The plan stays the same.</p>}
                    {selectedSessionDetailQuery.data.exercises.map((exercise, index) => (
                      <div key={exercise.id} className="rounded-lg border border-border bg-background p-3">
                        <div className="flex items-start gap-3">
                          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary">
                            {index + 1}
                          </span>
                          <div className="min-w-0 flex-1 xl:flex xl:items-center xl:gap-4">
                            <div className="min-w-0 flex-1">
                            <p className="font-bold text-foreground">{exercise.name}</p>
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              {[
                                exercise.sets && `${exercise.sets} sets`,
                                exercise.reps && `${exercise.reps} reps`,
                                exercise.weightLbs !== null && exercise.weightLbs !== undefined && `${exercise.weightLbs} lb${selectedSession.scheduledDate ? " planned" : ""}`,
                                exercise.durationSeconds && `${Math.round(exercise.durationSeconds / 60)} min`,
                              ].filter(Boolean).join(" · ") || "Details not specified"}
                            </p>
                            {exercise.notes && <p className="mt-1 text-xs italic text-muted-foreground">{exercise.notes}</p>}
                            </div>
                            {/* What each person lifted (the gym screen's pad), fixable here; only for people taking part. */}
                            {selectedWeights.data && (
                              <ExerciseWeights workoutId={selectedSession.id} exerciseId={String(exercise.id)} people={selectedSession.participants} data={selectedWeights.data} removals={weightRemovals} />
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="rounded-lg border border-dashed border-border p-3 text-sm text-muted-foreground">
                    No exercises were saved with this workout.
                  </p>
                )}
              </div>
            ) : null}

            {sessionErrors[selectedSession.id] && <p className="mt-4 text-sm font-medium text-destructive" role="alert">{sessionErrors[selectedSession.id]}</p>}
            {pickingDayFor === selectedSession.id ? (
              <div className="mt-4">
                <PushDayPicker
                  today={prefData?.currentLocalDate ?? format(new Date(), "yyyy-MM-dd")}
                  currentDate={selectedSession.scheduledDate ?? selectedSession.workoutDate}
                  busy={resolvingId === selectedSession.id}
                  onCancel={() => setPickingDayFor(null)}
                  onPick={date => rescheduleTo(selectedSession.id, date)}
                />
              </div>
            ) : (
            <div className="mt-4 flex flex-wrap gap-2">
              {selectedSession.sessionStatus === "scheduled" && (
                <>
                  <button type="button" disabled={resolvingId === selectedSession.id} data-testid="button-complete-session" onClick={() => resolve(selectedSession.id, "complete")} className="rounded-lg bg-foreground px-3 py-2 text-xs font-bold text-background disabled:opacity-50">Complete</button>
                  <button type="button" disabled={resolvingId === selectedSession.id} data-testid="button-reschedule-session" onClick={() => reschedule(selectedSession.id)} className="rounded-lg border border-border px-3 py-2 text-xs font-bold disabled:opacity-50">Reschedule</button>
                  <button type="button" disabled={resolvingId === selectedSession.id} data-testid="button-skip-session" onClick={() => resolve(selectedSession.id, "skipped")} className="rounded-lg border border-border px-3 py-2 text-xs font-bold disabled:opacity-50">Skip</button>
                </>
              )}
              {selectedSession.sessionStatus === "missed" && (
                <>
                  <button type="button" disabled={resolvingId === selectedSession.id} onClick={() => resolve(selectedSession.id, "complete")} className="rounded-lg bg-foreground px-3 py-2 text-xs font-bold text-background disabled:opacity-50">Yes, completed it</button>
                  <button type="button" disabled={resolvingId === selectedSession.id} onClick={() => reschedule(selectedSession.id)} className="rounded-lg border border-border px-3 py-2 text-xs font-bold disabled:opacity-50">Reschedule</button>
                </>
              )}
            </div>
            )}
          </div>
        ) : (
          <p className="mt-3 text-xs text-muted-foreground">Tap a workout to see its exercises. Tap the circle when it's done.</p>
        )}
        {gridStatus === "ready" && visibleSessions.length === 0 && !planItems && !dailyDraft && !importOpen && (
          <div className="mt-4 flex flex-col items-center justify-center p-5 text-center border border-dashed border-border rounded-2xl bg-muted/20">
            <Sparkles className="w-6 h-6 text-muted-foreground mb-2" />
            <h3 className="font-bold text-foreground text-sm">Your week is completely open</h3>
            <p className="text-xs text-muted-foreground max-w-md mt-1 mb-4">
              Paste a plan from Grok, have the AI plan the week, ask the coach, or log a workout.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {planMode === "weekly" ? (
                <button onClick={() => {
                  if (preferences.daysOfWeek.length === 0) setShowSettings(true);
                  else handleGenerate();
                }} className="px-4 py-2 bg-primary text-primary-foreground text-xs font-bold rounded-xl hover:bg-primary/90">
                  {preferences.daysOfWeek.length === 0 ? "Set Preferences & Plan" : "Generate Weekly Plan"}
                </button>
              ) : (
                <button onClick={handleGenerateDaily} className="px-4 py-2 bg-primary text-primary-foreground text-xs font-bold rounded-xl hover:bg-primary/90">
                  Generate Daily Plan
                </button>
              )}
              <button onClick={() => { setImportOpen(true); setPlanMode("weekly"); }} className="px-4 py-2 bg-card border border-border text-foreground text-xs font-bold rounded-xl hover:bg-muted/50">
                Paste a plan
              </button>
              {onOpenCoach && (
                <button onClick={onOpenCoach} className="px-4 py-2 bg-muted text-foreground text-xs font-bold rounded-xl hover:bg-muted/80">
                  Ask Coach
                </button>
              )}
              {onLogWorkout && (
                <button onClick={onLogWorkout} className="px-4 py-2 bg-card border border-border text-foreground text-xs font-bold rounded-xl hover:bg-muted/50">
                  Log Workout
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {importOpen && !planItems && (
        <WorkoutImportPanel
          weekStart={validWeekStart}
          weekLabel={weekLabel}
          onClose={() => setImportOpen(false)}
          onImported={items => { setPlanItems(items); setImportOpen(false); setActionMessage(null); setActionError(null); }}
        />
      )}

      {plannerOpen && !planItems && !dailyDraft && (
        <div className="flex w-fit rounded-xl bg-muted/50 p-1" role="group" aria-label="Planner">
          <button type="button" aria-pressed={planMode === "weekly"} onClick={() => setPlanMode("weekly")} className={`px-4 py-1.5 text-xs font-bold rounded-lg transition-colors ${planMode === "weekly" ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>Whole week</button>
          <button type="button" aria-pressed={planMode === "daily"} onClick={() => setPlanMode("daily")} className={`px-4 py-1.5 text-xs font-bold rounded-lg transition-colors ${planMode === "daily" ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>Just today</button>
        </div>
      )}

      {plannerOpen && planMode === "daily" && !dailyDraft && !planItems && (
        <div className="bg-card border border-border rounded-3xl p-6 shadow-sm">
          <div className="flex justify-between items-start mb-6">
            <div>
              <h2 className="font-serif font-bold text-2xl mb-1">Daily AI Planner</h2>
              <p className="text-muted-foreground text-sm">Generate a tailored workout for today.</p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleGenerateDaily}
            disabled={draftWorkout.isPending}
            className="w-full py-4 bg-primary text-primary-foreground font-bold text-lg rounded-xl hover:bg-primary/90 transition-all shadow-md shadow-primary/20 disabled:opacity-50 flex justify-center items-center gap-2"
          >
            {draftWorkout.isPending ? (
              <><RefreshCw className="w-5 h-5 animate-spin" /> Generating Plan...</>
            ) : (
              <><Sparkles className="w-5 h-5" /> Generate Today's Plan</>
            )}
          </button>
          {actionMessage && <p className="mt-3 text-center text-sm font-medium text-green-700" role="status">{actionMessage}</p>}
          {actionError && <p className="mt-3 text-center text-sm font-medium text-destructive" role="alert">{actionError}</p>}
        </div>
      )}

      {planMode === "daily" && dailyDraft && (
        <div className="space-y-6 animate-in slide-in-from-bottom-4 duration-500">
          <div className="flex flex-col justify-between gap-3 bg-card p-4 rounded-2xl border border-border sticky top-0 z-10 shadow-sm sm:flex-row sm:items-center">
            <div>
              <h2 className="font-bold text-lg">Review Schedule</h2>
              <p className="text-xs text-muted-foreground">Adjust your workout before scheduling.</p>
            </div>
            <div className="flex gap-2 sm:justify-end">
              <button type="button" onClick={() => setDailyDraft(null)} disabled={schedulingDaily} className="px-4 py-2 border border-border rounded-lg text-sm font-bold hover:bg-muted">Cancel</button>
              <button type="button" onClick={handleScheduleDaily} disabled={schedulingDaily} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-bold flex items-center gap-2 disabled:opacity-50 shadow-md">
                <Check className="w-4 h-4" /> {schedulingDaily ? "Scheduling..." : "Add to today's plan"}
              </button>
            </div>
          </div>
          <div className="bg-card border border-border p-4 rounded-3xl shadow-sm">
            <h3 className="font-serif font-bold text-xl mb-4 flex items-center gap-2">
              <Calendar className="w-5 h-5 text-primary" />
              Today
            </h3>
            <EditableDraftWorkout draft={dailyDraft} onUpdate={setDailyDraft} />
          </div>
          {actionMessage && <p className="mt-3 text-center text-sm font-medium text-green-700" role="status">{actionMessage}</p>}
          {actionError && <p className="mt-3 text-center text-sm font-medium text-destructive" role="alert">{actionError}</p>}
        </div>
      )}

      {plannerOpen && planMode === "weekly" && !planItems ? (
        <div className="bg-card border border-border rounded-3xl p-6 shadow-sm">
          <div className="flex justify-between items-start mb-6">
            <div>
              <h2 className="font-serif font-bold text-2xl mb-1">Weekly AI Planner</h2>
              <p className="text-muted-foreground text-sm">Generate a tailored weekly schedule based on your goals.</p>
            </div>
            <button 
              onClick={() => setShowSettings(!showSettings)}
              className="p-2 bg-muted/50 rounded-lg hover:bg-muted transition-colors text-muted-foreground"
            >
              <Settings className="w-5 h-5" />
            </button>
          </div>

          {showSettings ? (
            <form onSubmit={handleSavePref} className="space-y-4 mb-6 animate-in slide-in-from-top-2">
              <div className="bg-muted/30 p-4 rounded-2xl border border-border space-y-4">
                <h3 className="font-bold text-sm uppercase tracking-wider text-foreground">Plan Settings</h3>
                
                <div>
                  <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2 block">Workout Days</label>
                   <div className="grid grid-cols-4 gap-2 sm:grid-cols-7">
                    {DAYS.map((day, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => toggleDay(idx)}
                        className={`py-2 rounded-lg text-xs font-bold transition-all border ${
                          preferences.daysOfWeek.includes(idx) 
                            ? "bg-primary text-primary-foreground border-primary" 
                            : "bg-background text-muted-foreground border-border"
                        }`}
                      >
                        {day}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1 block">Goals</label>
                    <input type="text" value={preferences.goals} onChange={e => setPreferences({...preferences, goals: e.target.value})}
                      className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-primary" />
                  </div>
                  <div>
                    <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1 block">Session Duration (mins)</label>
                    <NativeSelect data-testid="select-workout-duration" value={preferences.sessionDurationMinutes} onChange={e => setPreferences({...preferences, sessionDurationMinutes: parseInt(e.target.value)})}
                      className="w-full">{[15,20,25,30,45,60].map(minutes => <option key={minutes} value={minutes}>{minutes} minutes</option>)}</NativeSelect>
                  </div>
                  <div>
                    <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1 block">Equipment</label>
                    <input type="text" value={preferences.equipment} onChange={e => setPreferences({...preferences, equipment: e.target.value})}
                      className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-primary" />
                  </div>
                  <div>
                    <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1 block">Limitations</label>
                    <input type="text" value={preferences.limitations} onChange={e => setPreferences({...preferences, limitations: e.target.value})}
                      className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-primary" />
                  </div>
                </div>

                <button type="submit" disabled={updatePref.isPending}
                  className="w-full py-2 bg-foreground text-background font-bold rounded-lg hover:bg-foreground/90 disabled:opacity-50">
                  {updatePref.isPending ? "Saving..." : "Save Preferences"}
                </button>
              </div>
            </form>
          ) : (
            <div className="flex gap-4 items-center bg-primary/5 border border-primary/20 p-4 rounded-2xl mb-6">
              <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                <Calendar className="w-6 h-6 text-primary" />
              </div>
              <div className="flex-1 min-w-0 text-sm">
                <p><strong>Goal:</strong> {preferences.goals || "None"}</p>
                <p><strong>Days:</strong> {preferences.daysOfWeek.map(d => DAYS[d]).join(", ") || "None"}</p>
                <p><strong>Time:</strong> {preferences.sessionDurationMinutes} mins</p>
              </div>
            </div>
          )}

          <button 
            onClick={handleGenerate}
            disabled={generatePlan.isPending}
            className="w-full py-4 bg-primary text-primary-foreground font-bold text-lg rounded-xl hover:bg-primary/90 transition-all shadow-md shadow-primary/20 disabled:opacity-50 flex justify-center items-center gap-2"
          >
            {generatePlan.isPending ? (
              <><RefreshCw className="w-5 h-5 animate-spin" /> Generating Plan...</>
            ) : (
              <><Sparkles className="w-5 h-5" /> Generate Weekly Plan</>
            )}
          </button>
          {actionMessage && <p className="mt-3 text-center text-sm font-medium text-green-700" role="status">{actionMessage}</p>}
          {actionError && <p className="mt-3 text-center text-sm font-medium text-destructive" role="alert">{actionError}</p>}
        </div>
      ) : planItems ? (
        <div className="space-y-6 animate-in slide-in-from-bottom-4 duration-500">
          <div className="flex flex-col justify-between gap-3 bg-card p-4 rounded-2xl border border-border sticky top-0 z-10 shadow-sm sm:flex-row sm:items-center">
            <div>
              <h2 className="font-bold text-lg">Review Schedule</h2>
              <p className="text-xs text-muted-foreground">Check who each one is for and adjust anything before saving.</p>
            </div>
            <div className="flex gap-2 sm:justify-end">
              <button onClick={() => setPlanItems(null)} disabled={saving} className="px-4 py-2 border border-border rounded-lg text-sm font-bold hover:bg-muted">Cancel</button>
              <button onClick={handleSavePlan} disabled={saving} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-bold flex items-center gap-2 disabled:opacity-50 shadow-md">
                <Check className="w-4 h-4" /> {saving ? "Saving..." : "Save Schedule"}
              </button>
            </div>
          </div>
          {actionError && <p className="text-center text-sm font-medium text-destructive" role="alert">{actionError}</p>}
          <div className="space-y-6">
            {planItems.map((item, idx) => (
              <div key={idx} className="bg-card border border-border p-4 rounded-3xl shadow-sm relative">
                <div className="flex flex-wrap justify-between items-start gap-2 mb-2">
                  <h3 className="font-serif font-bold text-xl flex items-center gap-2">
                    <Calendar className="w-5 h-5 text-primary" />
                    {formatDateOnly(item.workoutDate, "EEEE, MMM d")}
                  </h3>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => setSwapTargetIdx(idx)} className="px-3 py-1.5 border border-border text-xs font-bold rounded-lg hover:bg-muted text-muted-foreground transition-colors">Swap workout</button>
                    <button type="button" aria-label="Leave this one out" title="Leave this one out" data-testid={`button-remove-plan-item-${idx}`} onClick={() => setPlanItems(items => items ? items.filter((_, index) => index !== idx) : items)} className="p-2 border border-border rounded-lg hover:bg-muted text-muted-foreground"><Trash2 className="h-3.5 w-3.5" /></button>
                  </div>
                </div>
                {parents.length > 0 && (
                  <div className="mb-4 flex flex-wrap items-center gap-2" role="group" aria-label="Who is this for">
                    <span className="text-xs font-bold text-muted-foreground">{item.participantIds.length > 1 ? "Together:" : "For:"}</span>
                    {parents.map(person => {
                      const on = item.participantIds.includes(person.id);
                      return (
                        <button
                          key={person.id}
                          type="button"
                          aria-pressed={on}
                          onClick={() => setPlanItems(items => items ? items.map((current, index) => {
                            if (index !== idx) return current;
                            const next = on ? current.participantIds.filter(id => id !== person.id) : [...current.participantIds, person.id];
                            return next.length ? { ...current, participantIds: next } : current;
                          }) : items)}
                          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold transition-colors ${on ? "border-transparent" : "border-border bg-background text-muted-foreground"}`}
                          style={on ? personStyle(person.color) : undefined}
                        >
                          {person.name}
                        </button>
                      );
                    })}
                  </div>
                )}
                <EditableDraftWorkout 
                  draft={item.workout} 
                  onUpdate={(newDraft) => updateDraft(idx, newDraft)} 
                />
              </div>
            ))}
            {planItems.length === 0 && (
              <p className="text-center py-10 text-muted-foreground bg-card rounded-3xl border border-dashed border-border">
                No workouts scheduled for the selected days.
              </p>
            )}
          </div>
        </div>
      ) : null}

      {swapTargetIdx !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-background/80 backdrop-blur-sm animate-in fade-in" onClick={() => setSwapTargetIdx(null)}>
          <div className="bg-card w-full max-w-lg max-h-[85vh] overflow-y-auto rounded-3xl border border-border shadow-2xl p-6 relative" onClick={e => e.stopPropagation()}>
            <h3 className="font-serif font-bold text-2xl mb-4">Choose a workout</h3>
            <p className="text-sm text-muted-foreground mb-6">Select a starter routine or completed workout from your history to replace this day's plan.</p>

            <div className="space-y-6">
              <div>
                <h4 className="font-bold text-sm text-foreground mb-3 uppercase tracking-wider">Starter Routines</h4>
                <div className="grid gap-3">
                  {STARTER_ROUTINES.map((routine, idx) => (
                    <button key={`starter-${idx}`} onClick={() => handleSwapSelect(routine)} className="flex justify-between items-center text-left p-3 rounded-xl border border-border hover:border-primary/50 transition-colors group bg-background">
                      <div>
                        <strong className="font-bold text-sm block">{routine.title}</strong>
                        <span className="text-xs text-muted-foreground">{routine.exercises.length} exercises · {routine.durationMinutes}m</span>
                      </div>
                      <div className="w-8 h-8 rounded-full bg-primary/10 text-primary flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                        <Check className="w-4 h-4" />
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {allWorkouts && allWorkouts.filter(w => w.sessionStatus === "completed").length > 0 && (
                <div>
                  <h4 className="font-bold text-sm text-foreground mb-3 uppercase tracking-wider">From your history</h4>
                  <div className="grid gap-3">
                    {allWorkouts.filter(w => w.sessionStatus === "completed").map((w) => (
                      <SwapHistoryButton key={`history-${w.id}`} workout={w} onSelect={handleSwapSelect} />
                    ))}
                  </div>
                </div>
              )}
            </div>

            <button type="button" onClick={() => setSwapTargetIdx(null)} className="absolute top-4 right-4 p-2 text-muted-foreground hover:bg-muted rounded-full">
              <span className="sr-only">Close</span>
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
        </div>
      )}
      {/* Outside the workout panel, so Undo stays while another workout is opened (and the problem line with it). */}
      {weightRemovals.bar}
    </div>
  );
}

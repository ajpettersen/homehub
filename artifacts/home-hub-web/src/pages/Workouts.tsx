import React, { useEffect, useState } from "react";
import { CardBones } from "@/components/brand/PageSkeleton";
import { useLocation, useSearch } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { useActiveMember } from "@/context/ActiveMemberContext";
import { usePreferences } from "@/context/PreferencesContext";
import {
  useGetWorkouts, useGetMe, getGetMeQueryKey,
  useGetFamilyMembers, useGetWorkoutPreferences, useUpdateWorkoutPreferences,
  getGetWorkoutsQueryKey,
  getGetFamilyMembersQueryKey, getGetWorkoutPreferencesQueryKey, WorkoutPreferencesInput, DraftExercise,
  WorkoutDraft
} from "@workspace/api-client-react";
import { Plus, History, Calendar, Sparkles, BookOpen, WandSparkles, Check, ClipboardPaste, HeartPulse, Dumbbell } from "lucide-react";
import { WorkoutHistory } from "@/components/workouts/WorkoutHistory";
import { WorkoutWeeklyPlan } from "@/components/workouts/WorkoutWeeklyPlan";
import { WorkoutCoach } from "@/components/workouts/WorkoutCoach";
import { ExerciseLibrary } from "@/components/workouts/ExerciseLibrary";
import { CreateWorkoutModal } from "@/components/workouts/CreateWorkoutModal";
import { WorkoutHealth } from "@/components/workouts/WorkoutHealth";
import { MarkWorkoutDialog } from "@/components/workouts/MarkWorkoutDialog";
import { WORKOUT_STATUS_KEY } from "@/lib/workoutStatus";
import { NativeSelect } from "@/components/ui/native-select";

// The week's plan is the page; the coach is a side panel you open when you
// want it, and logged workouts have their own section.
const WORKOUT_TABS = [
  { id: "plan", label: "This week", short: "This week", Icon: Calendar },
  { id: "history", label: "Logged workouts", short: "Logged", Icon: History },
  { id: "library", label: "Exercise library", short: "Library", Icon: BookOpen },
  { id: "health", label: "Health", short: "Health", Icon: HeartPulse }
] as const;

type WorkoutTab = typeof WORKOUT_TABS[number]["id"];

function getSavedWorkoutTab(): WorkoutTab {
  if (typeof window === "undefined") return "plan";
  const savedTab = window.localStorage.getItem("homehub.workouts.activeTab");
  return WORKOUT_TABS.some(tab => tab.id === savedTab) ? savedTab as WorkoutTab : "plan";
}

export default function Workouts() {
  const queryClient = useQueryClient();
  const { data: allMembers } = useGetFamilyMembers({ query: { queryKey: getGetFamilyMembersQueryKey() } });
  const { activeMember } = useActiveMember();
  const { preferences } = usePreferences();
  const {
    data: workoutPreferences,
    isLoading: preferencesLoading,
    isSuccess: preferencesLoaded,
  } = useGetWorkoutPreferences({ query: { queryKey: getGetWorkoutPreferencesQueryKey() } });
  const updateWorkoutPreferences = useUpdateWorkoutPreferences();
  // Only parents can use workouts
  const parents = allMembers?.filter(m => m.role === "parent") ?? [];

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [location, setLocation] = useLocation();
  const searchString = useSearch();
  const searchParams = new URLSearchParams(searchString);
  const viewParam = searchParams.get("view");
  const [coachOpen, setCoachOpen] = useState(viewParam === "coach");
  // ?mark=<id>: where the "Mark your workout" notification lands.
  const markParam = searchParams.get("mark");
  const markId = markParam && /^\d{1,10}$/.test(markParam) ? markParam : null;
  const closeMark = React.useCallback(() => {
    const next = new URLSearchParams(searchString);
    next.delete("mark");
    setLocation(`${location}?${next.toString()}`, { replace: true });
  }, [searchString, location, setLocation]);
  const [importRequest, setImportRequest] = useState(0);
  const [plannerRequest, setPlannerRequest] = useState(0);
  useEffect(() => {
    if (!coachOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setCoachOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [coachOpen]);

  const activeTab: WorkoutTab = WORKOUT_TABS.some(t => t.id === viewParam)
    ? (viewParam as WorkoutTab)
    : getSavedWorkoutTab();

  const setActiveTab = (tab: WorkoutTab) => {
    window.localStorage.setItem("homehub.workouts.activeTab", tab);
    const newParams = new URLSearchParams(searchString);
    newParams.set("view", tab);
    setLocation(`${location}?${newParams.toString()}`);
  };

  useEffect(() => {
    if (!viewParam || !WORKOUT_TABS.some(t => t.id === viewParam)) {
      const newParams = new URLSearchParams(searchString);
      newParams.set("view", activeTab);
      setLocation(`${location}?${newParams.toString()}`, { replace: true });
    }
  }, [viewParam, searchString, location, setLocation, activeTab]);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupStep, setSetupStep] = useState(1);
  const [setupConfirmation, setSetupConfirmation] = useState<string | null>(null);
  const [pendingLibraryExercise, setPendingLibraryExercise] = useState<DraftExercise | null>(null);
  const [pendingLibraryRoutine, setPendingLibraryRoutine] = useState<WorkoutDraft | null>(null);
  const [setupValues, setSetupValues] = useState<WorkoutPreferencesInput>({ daysOfWeek: [1, 3, 6], goals: "", sessionDurationMinutes: 30, equipment: "", limitations: "", notes: "", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  const [setupError, setSetupError] = useState<string | null>(null);

  useEffect(() => {
    if (!preferencesLoaded || !workoutPreferences) return;
    setSetupValues({ daysOfWeek: workoutPreferences.daysOfWeek, goals: workoutPreferences.goals, sessionDurationMinutes: workoutPreferences.sessionDurationMinutes, equipment: workoutPreferences.equipment, limitations: workoutPreferences.limitations, notes: workoutPreferences.notes, timezone: workoutPreferences.timezone });
    if (!preferencesLoading && !localStorage.getItem("homehub.workouts.experience.v1") && !workoutPreferences.updatedAt) setSetupOpen(true);
  }, [workoutPreferences, preferencesLoading, preferencesLoaded]);

  const saveSetup = () => {
    setSetupError(null);
    updateWorkoutPreferences.mutate({ data: setupValues }, {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getGetWorkoutPreferencesQueryKey() });
        localStorage.setItem("homehub.workouts.experience.v1", "seen");
        setSetupOpen(false);
        setSetupConfirmation("Workout preferences saved. Your coach and weekly planner will use them.");
      },
      onError: () => setSetupError("Could not save preferences. Please try again.")
    });
  };

  // Initialize selected parents
  React.useEffect(() => {
    if (parents.length > 0 && selectedIds.length === 0) {
      const activeParent = preferences.tabs.workouts.defaultScope === "active"
        ? parents.find(parent => parent.id === activeMember?.id)
        : undefined;
      setSelectedIds(activeParent ? [activeParent.id] : parents.map(p => p.id));
    }
  }, [parents.length, preferences.tabs.workouts.defaultScope, activeMember?.id]);

  const bothSelected = selectedIds.length === parents.length && parents.length > 1;
  const singleSelected = selectedIds.length === 1 ? parents.find(p => p.id === selectedIds[0]) : null;

  // For history filtering, if we only select one, we can optionally pass `memberId` to query, 
  // but let's just fetch all and filter client side since workouts have multiple participants now
  const { data: allWorkouts, isLoading, isError, refetch } = useGetWorkouts(
    {}, 
    { query: { queryKey: getGetWorkoutsQueryKey() } }
  );

  // Someone with no workouts of their own gets a start card, not a week of
  // "Rest" (survey, 2026-12-15). The nav shows Workouts again once they have one.
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const myId = me?.linkedFamilyMemberId ?? null;
  const hasMine = myId !== null && !!allWorkouts?.some(w => w.participantIds?.includes(myId));
  const familyHasAny = (allWorkouts?.length ?? 0) > 0;
  const [showAnyway, setShowAnyway] = useState(false);
  const showStart = !!allWorkouts && myId !== null && !hasMine && !showAnyway && !markId;
  useEffect(() => {
    if (hasMine) queryClient.setQueryData(WORKOUT_STATUS_KEY, { mine: true });
  }, [hasMine, queryClient]);

  // Filter workouts by participantIds containing AT LEAST one of our selectedIds
  const workouts = allWorkouts?.filter(w => w.participantIds?.some(id => selectedIds.includes(id))) ?? [];
  // Logged workouts are the ones that happened; planned ones live on the week.
  const loggedWorkouts = workouts.filter(w => w.sessionStatus === "completed");
  const openLibraryInCoach = () => setCoachOpen(true);

  const toggleMember = (id: string) => {
    setSelectedIds(prev => {
      if (prev.includes(id)) {
        if (prev.length === 1) return prev;
        return prev.filter(x => x !== id);
      }
      return [...prev, id];
    });
  };

  const defaultLogMember = singleSelected ?? null;

  // "Make a plan" for one parent: show just them, open the AI planner or the
  // paste box on the week. Nothing is planned until they review and save.
  const planFor = (personId: string | null, how: "ai" | "paste") => {
    if (personId && parents.some(parent => parent.id === personId)) setSelectedIds([personId]);
    setShowAnyway(true);
    setActiveTab("plan");
    if (how === "ai") setPlannerRequest(count => count + 1);
    else setImportRequest(count => count + 1);
  };

  return (
    <main className="w-full min-w-0 space-y-4 overflow-x-hidden animate-in fade-in duration-500 sm:space-y-5" data-testid="workouts-page">
      <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div className="min-w-0">
          <h1 className="font-serif text-3xl font-bold tracking-tight text-foreground sm:text-4xl">Workouts</h1>
          <p className="mt-1 text-sm font-medium text-muted-foreground">The week's plan, together and on your own.</p>
        </div>

        <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:justify-end">
          <button type="button" data-testid="button-open-workout-coach" onClick={() => setCoachOpen(true)} aria-expanded={coachOpen} className="flex min-h-10 items-center justify-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-sm font-bold text-foreground transition-colors hover:bg-muted"><Sparkles className="h-4 w-4 text-primary" />Coach</button>
          <button type="button" data-testid="button-import-workout-plan" onClick={() => { setShowAnyway(true); setActiveTab("plan"); setImportRequest(count => count + 1); }} className="flex min-h-10 items-center justify-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-sm font-bold text-foreground transition-colors hover:bg-muted"><ClipboardPaste className="h-4 w-4 text-primary" />Paste a plan</button>
          <button type="button" data-testid="button-review-workout-preferences" onClick={() => { setSetupStep(1); setSetupOpen(true); }} className="flex min-h-10 items-center justify-center gap-2 rounded-xl px-3 py-2 text-sm font-bold text-primary transition-colors hover:bg-primary/10"><WandSparkles className="h-4 w-4" />Preferences</button>
          <button type="button" data-testid="button-log-workout" onClick={() => setShowCreateModal(true)} className="flex min-h-10 items-center justify-center gap-2 rounded-xl bg-foreground px-4 py-2 text-sm font-bold text-background shadow-sm transition-colors hover:bg-foreground/90"><Plus className="h-4 w-4" />Log workout</button>
        </div>
      </header>

      {setupConfirmation && (
        <div className="flex items-start gap-3 rounded-xl border border-green-200 bg-green-50 px-3 py-2.5 text-green-900" role="status">
          <Check className="mt-0.5 h-4 w-4 shrink-0" />
          <p className="min-w-0 flex-1 text-sm font-medium">{setupConfirmation}</p>
          <button type="button" onClick={() => setSetupConfirmation(null)} className="shrink-0 text-xs font-bold text-green-800 hover:underline">Dismiss</button>
        </div>
      )}

      {showStart ? (
        <section className="rounded-3xl border border-border bg-card p-5 sm:p-6" aria-labelledby="workouts-start-heading" data-testid="workouts-start">
          <Dumbbell className="h-6 w-6 text-primary" aria-hidden="true" />
          <h2 id="workouts-start-heading" className="mt-3 font-serif text-2xl font-bold text-foreground">Let's make your plan</h2>
          <p className="mt-1 max-w-prose text-sm text-muted-foreground">You don't have a workout plan yet. Have the AI plan your week, or paste one you already have (from Grok or anywhere). You'll see it before anything is saved. Workouts appears in the menu once you have one.</p>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <button type="button" data-testid="button-start-plan-ai" onClick={() => planFor(myId, "ai")} className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-foreground px-4 py-2 text-sm font-bold text-background shadow-sm transition-colors hover:bg-foreground/90"><Sparkles className="h-4 w-4" />Plan my week with AI</button>
            <button type="button" data-testid="button-start-paste-plan" onClick={() => planFor(myId, "paste")} className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-sm font-bold text-foreground transition-colors hover:bg-muted"><ClipboardPaste className="h-4 w-4 text-primary" />Paste a plan</button>
            <button type="button" data-testid="button-start-add-workout" onClick={() => setShowCreateModal(true)} className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-sm font-bold text-foreground transition-colors hover:bg-muted"><Plus className="h-4 w-4" />Add one workout</button>
            {familyHasAny && <button type="button" data-testid="button-start-show-family" onClick={() => setShowAnyway(true)} className="flex min-h-11 items-center justify-center rounded-xl px-3 py-2 text-sm font-bold text-primary transition-colors hover:bg-primary/10">See the family's workouts</button>}
          </div>
        </section>
      ) : (<>
      {parents.length > 0 && activeTab !== "health" && (
        <div className="flex max-w-full flex-wrap gap-2 pb-1" aria-label="Workout participants">
          {parents.map(parent => {
            const active = selectedIds.includes(parent.id);
            return (
              <button
                key={parent.id}
                onClick={() => toggleMember(parent.id)}
                aria-pressed={active}
                className={`shrink-0 flex items-center gap-2 px-4 py-2 rounded-full font-bold text-sm transition-all border-2 ${
                  active
                    ? "border-transparent text-white shadow-md"
                    : "border-border text-muted-foreground bg-card hover:border-border/80"
                }`}
                style={active ? { backgroundColor: parent.color || "var(--color-primary)" } : {}}
              >
                <div className={`w-5 h-5 rounded-full flex items-center justify-center text-xs font-bold ${active ? "bg-white/20" : "text-white"}`}
                  style={!active ? { backgroundColor: parent.color || "var(--color-primary)" } : {}}
                >
                  {parent.name.charAt(0)}
                </div>
                {parent.name}
              </button>
            );
          })}
        </div>
      )}
      {/* Tabs */}
      <div className="grid w-full grid-cols-4 gap-2 border-b border-border pb-3 sm:flex" role="tablist" aria-label="Workout views">
        {WORKOUT_TABS.map(tab => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              role="tab"
              aria-selected={active}
              className={`flex min-w-0 flex-col items-center justify-center gap-1 whitespace-nowrap rounded-lg px-1 py-2 text-xs font-bold leading-tight transition-all sm:shrink-0 sm:flex-row sm:gap-2 sm:px-3 sm:text-sm ${
                active 
                  ? "bg-primary text-primary-foreground shadow-sm" 
                  : "bg-muted/50 text-muted-foreground hover:text-foreground hover:bg-muted"
              }`}
            >
              <tab.Icon className="h-4 w-4 shrink-0" />
              <span className="sm:hidden">{tab.short}</span>
              <span className="hidden sm:inline">{tab.label}</span>
            </button>
          )
        })}
      </div>

      <div className="pt-2">
        {activeTab === "history" && (
          isLoading ? (
            <div className="space-y-4">
              {[1, 2, 3].map(i => <CardBones key={i} lines={2} />)}
            </div>
          ) : isError ? (
            <div className="bg-destructive/10 p-6 rounded-3xl text-center border-2 border-dashed border-destructive/30">
              <p className="text-sm font-medium text-destructive mb-3" role="alert">Failed to load workout history.</p>
              <button type="button" onClick={() => refetch()} className="px-4 py-2 bg-background border border-border rounded-xl text-sm font-bold shadow-sm">Try again</button>
            </div>
          ) : (
            <section aria-labelledby="logged-workouts-heading" className="space-y-3">
              <div className="flex items-baseline justify-between gap-3">
                <h2 id="logged-workouts-heading" className="font-serif text-2xl font-bold">Logged workouts</h2>
                <span className="text-xs font-bold text-muted-foreground">{loggedWorkouts.length} logged</span>
              </div>
              <WorkoutHistory
                workouts={loggedWorkouts}
                bothSelected={bothSelected}
                parents={parents}
                onLogWorkout={() => setShowCreateModal(true)}
              />
            </section>
          )
        )}
        
        {activeTab === "plan" && (
          <WorkoutWeeklyPlan participantIds={selectedIds} parents={parents} importRequest={importRequest} plannerRequest={plannerRequest} onPlanFor={planFor} onPlanSaved={() => undefined} onOpenCoach={() => setCoachOpen(true)} onLogWorkout={() => setShowCreateModal(true)} />
        )}
        
        {activeTab === "health" && <WorkoutHealth />}

        {activeTab === "library" && (
          <ExerciseLibrary onUseExercise={exercise => { setPendingLibraryExercise(exercise); openLibraryInCoach(); }} onUseRoutine={routine => { setPendingLibraryRoutine(routine); openLibraryInCoach(); }} />
        )}
      </div>

      </>)}

      {coachOpen && (
        <div className="fixed inset-0 z-[55] flex justify-end bg-black/30" role="dialog" aria-modal="true" aria-label="Workout coach" onClick={() => setCoachOpen(false)}>
          <div className="flex h-full w-full max-w-md flex-col bg-background p-2 shadow-2xl animate-in slide-in-from-right duration-200 sm:p-3" onClick={event => event.stopPropagation()}>
            <WorkoutCoach participantIds={selectedIds} onWorkoutLogged={() => { setCoachOpen(false); setActiveTab("plan"); }} onClose={() => setCoachOpen(false)} libraryExercise={pendingLibraryExercise} onLibraryExerciseAdded={() => setPendingLibraryExercise(null)} libraryRoutine={pendingLibraryRoutine} onLibraryRoutineAdded={() => setPendingLibraryRoutine(null)} panel />
          </div>
        </div>
      )}

      {markId && <MarkWorkoutDialog workoutId={markId} onClose={closeMark} />}

      {showCreateModal && (
        <CreateWorkoutModal
          defaultMember={defaultLogMember}
          members={parents}
          onClose={() => setShowCreateModal(false)}
        />
      )}
      {setupOpen && <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-black/40 p-3 pb-[calc(7rem+env(safe-area-inset-bottom))] sm:items-center sm:pb-3" role="dialog" aria-modal="true" aria-label="Workout preferences setup"><section className="w-full max-w-xl max-h-[calc(100dvh-7.75rem)] overflow-y-auto rounded-3xl bg-background p-5 shadow-2xl sm:max-h-[90dvh]"><div className="flex justify-between gap-4"><div><p className="text-[10px] uppercase tracking-[.13em] font-bold text-primary">Your workout rhythm</p><h2 className="font-serif text-3xl font-bold">Make movement fit real life.</h2><p className="mt-1 text-sm text-muted-foreground">Step {setupStep} of 3</p></div><button data-testid="button-close-workout-setup" onClick={() => setSetupOpen(false)} className="h-9 rounded-lg border border-border px-3 text-sm font-bold">Close</button></div><div className="mt-5 grid gap-4">{setupStep === 1 && <><h3 className="font-serif text-xl font-bold">When do you want to move?</h3><div className="grid grid-cols-4 gap-2">{["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].map((day, index) => <button data-testid={`button-setup-day-${index}`} key={day} onClick={() => setSetupValues(current => ({ ...current, daysOfWeek: current.daysOfWeek.includes(index) ? current.daysOfWeek.filter(value => value !== index) : [...current.daysOfWeek, index] }))} className={`rounded-xl border p-3 text-sm font-bold ${setupValues.daysOfWeek.includes(index) ? "border-primary bg-primary/10 text-primary" : "border-border"}`}>{day}</button>)}</div><label className="text-sm font-bold">How many sessions each week?<input data-testid="input-setup-frequency" type="number" min="1" max="7" value={setupValues.daysOfWeek.length} readOnly className="mt-1 block w-full rounded-lg border border-border bg-muted/30 p-2" /></label></>}{setupStep === 2 && <><h3 className="font-serif text-xl font-bold">What should the coach plan around?</h3><label className="text-sm font-bold">Session length<NativeSelect data-testid="select-setup-duration" value={setupValues.sessionDurationMinutes} onChange={e => setSetupValues(current => ({ ...current, sessionDurationMinutes: Number(e.target.value) }))} className="mt-1 block w-full">{[15,20,25,30,45,60].map(value => <option key={value} value={value}>{value} minutes</option>)}</NativeSelect></label><label className="text-sm font-bold">Goals<input data-testid="input-setup-goals" value={setupValues.goals} onChange={e => setSetupValues(current => ({ ...current, goals: e.target.value }))} className="mt-1 block w-full rounded-lg border border-border p-2" placeholder="Strength together, mobility…" /></label><label className="text-sm font-bold">Equipment<input data-testid="input-setup-equipment" value={setupValues.equipment} onChange={e => setSetupValues(current => ({ ...current, equipment: e.target.value }))} className="mt-1 block w-full rounded-lg border border-border p-2" placeholder="Dumbbells, bands…" /></label></>}{setupStep === 3 && <><h3 className="font-serif text-xl font-bold">Anything to work around?</h3><label className="text-sm font-bold">Limitations or preferences<textarea data-testid="input-setup-limitations" value={setupValues.limitations} onChange={e => setSetupValues(current => ({ ...current, limitations: e.target.value }))} className="mt-1 block min-h-24 w-full rounded-lg border border-border p-2" placeholder="Knee-friendly options, injuries, dislikes…" /></label><label className="text-sm font-bold">Extra notes<textarea data-testid="input-setup-notes" value={setupValues.notes} onChange={e => setSetupValues(current => ({ ...current, notes: e.target.value }))} className="mt-1 block min-h-20 w-full rounded-lg border border-border p-2" /></label></>}</div>
{setupError && <p className="mt-4 text-sm font-medium text-destructive" role="alert">{setupError}</p>}
<div className="sticky bottom-0 z-10 -mx-5 -mb-5 mt-6 flex justify-between gap-3 border-t border-border bg-background px-5 pb-5 pt-4"><button data-testid="button-skip-workout-setup" onClick={() => { localStorage.setItem("homehub.workouts.experience.v1", "seen"); setSetupOpen(false); setSetupConfirmation("Setup skipped for now. Return to Preferences whenever you are ready."); }} className="rounded-lg px-3 py-2 text-sm font-bold text-muted-foreground">Skip for now</button><div className="flex gap-2">{setupStep > 1 && <button onClick={() => setSetupStep(step => step - 1)} className="rounded-lg border border-border px-3 py-2 text-sm font-bold">Back</button>}{setupStep < 3 ? <button data-testid="button-next-workout-setup" onClick={() => setSetupStep(step => step + 1)} className="rounded-lg bg-foreground px-4 py-2 text-sm font-bold text-background">Next</button> : <button data-testid="button-save-workout-setup" onClick={saveSetup} disabled={updateWorkoutPreferences.isPending} className="rounded-lg bg-primary px-4 py-2 text-sm font-bold text-primary-foreground disabled:opacity-50">{updateWorkoutPreferences.isPending ? "Saving…" : "Save preferences"}</button>}</div></div></section></div>}
    </main>
  );
}

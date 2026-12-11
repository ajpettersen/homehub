import { useState } from "react";
import { useGetMe, getGetMeQueryKey, useUpdateHouseholdTabVisibility, type HomeHubWebTab } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Home, ChevronDown, SlidersHorizontal } from "lucide-react";
import { usePreferences } from "@/context/PreferencesContext";
import { AccordionSection } from "@/components/settings/SettingsShared";

// Settings → Look & feel.

export function PreferenceChoice({
  label,
  description,
  value,
  options,
  onChange,
}: {
  label: string;
  description: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <div className="rounded-xl border border-border/80 bg-background/60 p-3.5 flex flex-col justify-between">
      <div className="mb-2.5">
        <label className="text-sm font-bold text-foreground block" htmlFor={`pref-${label.replace(/\s+/g, '-')}`}>{label}</label>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>
      </div>
      <div className="relative mt-auto">
        <select
          id={`pref-${label.replace(/\s+/g, '-')}`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="w-full appearance-none rounded-lg border border-border bg-card px-3 py-2 text-sm font-bold text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary shadow-sm"
        >
          {options.map(option => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground opacity-70" />
      </div>
    </div>
  );
}

export function AppearanceAndTabsSection() {
  const { preferences, setAppearance, setTabPreference, resetPreferences } = usePreferences();
  const queryClient = useQueryClient();
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const updateVisibility = useUpdateHouseholdTabVisibility();
  const [visibilityError, setVisibilityError] = useState<string | null>(null);
  const tab = preferences.tabs;
  const canAdministerHousehold = me?.role === "family" && me.isAdmin;
  const visibleTabs = new Set<HomeHubWebTab>(me?.visibleTabs ?? ["home", "properties", "chores", "meals", "tasks", "workouts", "people", "settings"]);
  const optionalTabs: Array<{ key: HomeHubWebTab; label: string; description: string }> = [
    { key: "chores", label: "Kids", description: "Chores, allowance wallets, and wake-up alarms." },
    { key: "meals", label: "Meals", description: "Meal plans, groceries, and recipes." },
    { key: "tasks", label: "Tasks", description: "Shared household lists and projects." },
    { key: "properties", label: "Maintenance", description: "Recurring upkeep for each of your properties." },
    { key: "workouts", label: "Workouts", description: "Family exercise plans and progress." },
    { key: "people", label: "People", description: "Friends, neighbors, and contractors, opened from Settings." },
  ];

  const toggleTab = async (tabKey: HomeHubWebTab) => {
    const next = new Set(visibleTabs);
    if (next.has(tabKey)) next.delete(tabKey);
    else next.add(tabKey);
    setVisibilityError(null);
    try {
      await updateVisibility.mutateAsync({ data: { visibleTabs: Array.from(next) } });
      await queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
    } catch (error) {
      setVisibilityError(error instanceof Error ? error.message : "Could not update visible tabs.");
    }
  };

  return (
    <AccordionSection
      icon={<SlidersHorizontal className="h-4 w-4" />}
      title="Appearance & tabs"
      summary={<span className="text-xs text-muted-foreground">Customize UI and tab visibility</span>}
      defaultOpen={false}
      action={
        <button
          type="button"
          onClick={resetPreferences}
          className="inline-flex shrink-0 items-center justify-center rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-bold text-muted-foreground transition-colors hover:border-destructive/40 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
          data-testid="button-reset-preferences"
        >
          Reset
        </button>
      }
    >
      <div className="space-y-6">
        <div>
          <p className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">Overall look</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <PreferenceChoice
              label="Color mode"
              description="Choose the light or dark colors used across the app."
              value={preferences.appearance.colorMode}
              options={[{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }]}
              onChange={value => setAppearance("colorMode", value as "light" | "dark")}
            />
            <PreferenceChoice
              label="UI density"
              description="Use comfortable spacing or fit more information on screen."
              value={preferences.appearance.density}
              options={[{ value: "comfortable", label: "Comfortable" }, { value: "compact", label: "Compact" }]}
              onChange={value => setAppearance("density", value as "comfortable" | "compact")}
            />
          </div>
        </div>

        <div>
          <p className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">Tabs your household uses</p>
          <p className="mb-3 text-sm text-muted-foreground">
            Hidden tabs disappear from navigation on every device. Home and Settings always remain available.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {optionalTabs.map(item => {
              const enabled = visibleTabs.has(item.key);
              return (
                <button
                  key={item.key}
                  type="button"
                  aria-pressed={enabled}
                  disabled={updateVisibility.isPending || !canAdministerHousehold}
                  onClick={() => void toggleTab(item.key)}
                  className={`flex items-center justify-between gap-4 rounded-xl border p-3.5 text-left transition-colors ${
                    enabled ? "border-primary/40 bg-primary/5" : "border-border bg-background/60"
                  } disabled:cursor-not-allowed disabled:opacity-60`}
                >
                  <span>
                    <span className="block text-sm font-bold text-foreground">{item.label}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">{item.description}</span>
                  </span>
                  <span className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${enabled ? "bg-primary" : "bg-muted-foreground/30"}`}>
                    <span className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${enabled ? "translate-x-6" : "translate-x-1"}`} />
                  </span>
                </button>
              );
            })}
          </div>
          {!canAdministerHousehold && (
            <p className="mt-3 text-xs text-muted-foreground">Only a household administrator can change household-wide tabs.</p>
          )}
          {visibilityError && <p role="alert" className="mt-3 text-sm font-medium text-destructive">{visibilityError}</p>}
        </div>

        <div>
          <p className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">Customize each tab</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <PreferenceChoice
              label="Home"
              description="Choose whether your assistant or today’s household overview leads the page."
              value={tab.home.focus}
              options={[{ value: "overview", label: "Overview first" }, { value: "assistant", label: "Assistant first" }]}
              onChange={value => setTabPreference("home", "focus", value as "overview" | "assistant")}
            />
            <PreferenceChoice
              label="Kids: chores"
              description="Pick the chore filter shown automatically whenever you open Kids."
              value={tab.chores.defaultFilter}
              options={[
                { value: "all", label: "All pending" }, { value: "today", label: "Due today" },
                { value: "mine", label: "Mine" }, { value: "done", label: "Completed" },
              ]}
              onChange={value => setTabPreference("chores", "defaultFilter", value as "all" | "today" | "mine" | "done")}
            />
            <PreferenceChoice
              label="Meals"
              description="Open the meal planner, shopping list, or cookbook by default."
              value={tab.meals.defaultView}
              options={[
                { value: "meals", label: "Meal plan" }, { value: "shopping", label: "Shopping list" }, { value: "recipes", label: "Cookbook" },
              ]}
              onChange={value => setTabPreference("meals", "defaultView", value as "meals" | "shopping" | "recipes")}
            />
            <PreferenceChoice
              label="Tasks"
              description="Show task lists in two columns or one focused list per row."
              value={tab.tasks.layout}
              options={[{ value: "columns", label: "Two columns" }, { value: "list", label: "Single list" }]}
              onChange={value => setTabPreference("tasks", "layout", value as "columns" | "list")}
            />
            <PreferenceChoice
              label="Workouts"
              description="Start with everyone’s workouts or the person currently active in the household."
              value={tab.workouts.defaultScope}
              options={[{ value: "everyone", label: "Everyone" }, { value: "active", label: "Active member" }]}
              onChange={value => setTabPreference("workouts", "defaultScope", value as "everyone" | "active")}
            />
            <PreferenceChoice
              label="People"
              description="Use roomy profile cards or a compact directory when browsing people."
              value={tab.people.layout}
              options={[{ value: "cards", label: "Profile cards" }, { value: "compact", label: "Compact directory" }]}
              onChange={value => setTabPreference("people", "layout", value as "cards" | "compact")}
            />
          </div>
        </div>
      </div>
    </AccordionSection>
  );
}

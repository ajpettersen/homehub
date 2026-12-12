import { useState } from "react";
import { useGetMe, getGetMeQueryKey, useUpdateHouseholdTabVisibility, type HomeHubWebTab } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Laptop, Moon, Palette, Rows3, Rows4, Sun } from "lucide-react";
import { usePreferences, type ColorMode, type Density } from "@/context/PreferencesContext";
import { ACCENTS, SURFACES } from "@/lib/appTheme";
import { AccordionSection } from "@/components/settings/SettingsShared";

// Settings → Account → Look & feel: light or dark, accent colour, background
// tint and spacing for this browser, plus which tabs the household uses.
// (Per-tab defaults used to live here too; they were dropped as not useful.)

function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: { value: T; label: string; Icon: typeof Sun }[];
  onChange: (value: T) => void;
}) {
  return (
    <div>
      <p className="mb-2 text-sm font-bold text-foreground">{label}</p>
      <div role="radiogroup" aria-label={label} className="grid gap-1 rounded-2xl bg-muted/60 p-1" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
        {options.map(({ value: optionValue, label: optionLabel, Icon }) => (
          <button
            key={optionValue}
            type="button"
            role="radio"
            aria-checked={value === optionValue}
            onClick={() => onChange(optionValue)}
            className={`flex min-h-11 items-center justify-center gap-2 rounded-xl px-2 text-sm font-bold transition-colors ${value === optionValue ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
          >
            <Icon className="h-4 w-4 shrink-0" />
            <span className="truncate">{optionLabel}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function AppearanceAndTabsSection() {
  const { preferences, setAppearance, resetPreferences } = usePreferences();
  const queryClient = useQueryClient();
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const updateVisibility = useUpdateHouseholdTabVisibility();
  const [visibilityError, setVisibilityError] = useState<string | null>(null);
  const { appearance } = preferences;
  const canAdministerHousehold = me?.role === "family" && me.isAdmin;
  const visibleTabs = new Set<HomeHubWebTab>(me?.visibleTabs ?? ["home", "properties", "chores", "meals", "tasks", "workouts", "people", "settings"]);
  const optionalTabs: Array<{ key: HomeHubWebTab; label: string; description: string }> = [
    { key: "chores", label: "Chores & Kids", description: "Chores, points, allowance wallets, and wake-up alarms." },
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
    <>
      <AccordionSection
        icon={<Palette className="h-4 w-4" />}
        title="Colours and spacing"
        summary={<span className="text-xs text-muted-foreground">On this device only</span>}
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
          <p className="text-sm text-muted-foreground">
            These change how HomeHub looks on this device only. The wall screen has its own light and dark setting under Wall screen.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Segmented<ColorMode>
              label="Light or dark"
              value={appearance.colorMode}
              options={[
                { value: "light", label: "Light", Icon: Sun },
                { value: "dark", label: "Dark", Icon: Moon },
                { value: "system", label: "Device", Icon: Laptop },
              ]}
              onChange={value => setAppearance("colorMode", value)}
            />
            <Segmented<Density>
              label="Spacing"
              value={appearance.density}
              options={[
                { value: "comfortable", label: "Roomy", Icon: Rows3 },
                { value: "compact", label: "Compact", Icon: Rows4 },
              ]}
              onChange={value => setAppearance("density", value)}
            />
          </div>

          <div>
            <p className="mb-1 text-sm font-bold text-foreground">Accent colour</p>
            <p className="mb-3 text-xs text-muted-foreground">Buttons, links and highlights. Family members keep their own colours.</p>
            <div role="radiogroup" aria-label="Accent colour" className="grid grid-cols-4 gap-2 sm:grid-cols-8">
              {ACCENTS.map(accent => {
                const active = appearance.accent === accent.id;
                return (
                  <button
                    key={accent.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-label={accent.label}
                    title={accent.label}
                    onClick={() => setAppearance("accent", accent.id)}
                    className={`group flex flex-col items-center gap-1.5 rounded-xl p-1.5 text-[11px] font-semibold transition-colors ${active ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60"}`}
                  >
                    <span
                      className={`flex h-10 w-10 items-center justify-center rounded-full shadow-sm ring-offset-2 ring-offset-card transition-transform ${active ? "ring-2 ring-foreground" : "group-hover:scale-105"}`}
                      style={{ backgroundColor: `hsl(${accent.hsl})`, color: `hsl(${accent.foreground})` }}
                    >
                      {active && <Check className="h-5 w-5" />}
                    </span>
                    <span className="max-w-full truncate">{accent.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <p className="mb-1 text-sm font-bold text-foreground">Background tint</p>
            <p className="mb-3 text-xs text-muted-foreground">The colour of the page and cards behind everything.</p>
            <div role="radiogroup" aria-label="Background tint" className="grid grid-cols-3 gap-2">
              {SURFACES.map(surface => {
                const active = appearance.surface === surface.id;
                return (
                  <button
                    key={surface.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setAppearance("surface", surface.id)}
                    className={`overflow-hidden rounded-xl border text-left transition-colors ${active ? "border-primary ring-2 ring-primary/30" : "border-border hover:border-primary/40"}`}
                  >
                    <span className="flex h-10">
                      <span className="flex-1" style={{ backgroundColor: `hsl(${surface.light})` }} />
                      <span className="flex-1" style={{ backgroundColor: `hsl(${surface.dark})` }} />
                    </span>
                    <span className="block px-3 py-2">
                      <span className="flex items-center gap-1.5 text-sm font-bold text-foreground">{surface.label}{active && <Check className="h-4 w-4 text-primary" />}</span>
                      <span className="block text-xs text-muted-foreground">{surface.description}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </AccordionSection>

      <AccordionSection
        icon={<Rows3 className="h-4 w-4" />}
        title="Tabs your household uses"
        summary={<span className="text-xs text-muted-foreground">On every device</span>}
      >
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
      </AccordionSection>
    </>
  );
}

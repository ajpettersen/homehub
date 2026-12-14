import { useState } from "react";
import { useGetMe, getGetMeQueryKey, useUpdateHouseholdTabVisibility, type HomeHubWebTab } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Laptop, Loader2, Moon, Palette, Rows3, Rows4, Sun, SunMoon } from "lucide-react";
import { APP_BACKGROUNDS } from "@/lib/appBackgrounds";
import { usePreferences, type ColorMode, type Density } from "@/context/PreferencesContext";
import { THEMES, type AppTheme } from "@/lib/themes";
import { personStyle } from "@/lib/personColors";
import { useHouseholdTheme } from "@/hooks/useHouseholdTheme";
import { AccordionSection } from "@/components/settings/SettingsShared";

// Settings → Account → Look & feel: the household's colour theme (app and wall
// screen, lib/themes.ts), light or dark and spacing for this browser, and
// which tabs the household uses. (Per-tab defaults and the per-browser accent
// and tint used to live here; themes replaced them.)

/** A small picture of the theme: its page, a card, a button and its person colours. */
function ThemeCard({ theme, dark, selected, disabled, onSelect }: { theme: AppTheme; dark: boolean; selected: boolean; disabled: boolean; onSelect: () => void }) {
  const t = dark ? theme.dark : theme.light;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      aria-label={`${theme.name}: ${theme.description}`}
      disabled={disabled && !selected}
      onClick={onSelect}
      className={`overflow-hidden rounded-2xl border text-left transition-transform disabled:cursor-not-allowed ${selected ? "border-foreground ring-2 ring-foreground/70" : "border-border hover:-translate-y-0.5 disabled:hover:translate-y-0"} ${disabled && !selected ? "opacity-70" : ""}`}
    >
      <span className="block p-3" style={{ backgroundColor: t.background, backgroundImage: `radial-gradient(10rem 5rem at 0% 0%, ${t.glowA}, transparent 70%), radial-gradient(10rem 5rem at 100% 0%, ${t.glowB}, transparent 70%)` }}>
        <span className="block rounded-xl p-2.5 shadow-sm" style={{ backgroundColor: t.card, color: t.foreground, border: `1px solid ${t.border}` }}>
          <span className="flex items-center justify-between gap-2">
            <span className="truncate text-sm font-bold">{theme.name}</span>
            {selected && <Check className="h-4 w-4 shrink-0" style={{ color: t.primary }} />}
          </span>
          <span className="mt-0.5 block truncate text-xs" style={{ color: t.mutedForeground }}>{theme.description}</span>
          <span className="mt-2 flex items-center gap-1.5">
            <span className="rounded-full px-2.5 py-1 text-[11px] font-bold" style={{ backgroundColor: t.primary, color: t.primaryForeground }}>Button</span>
            <span className="rounded-full px-2 py-1 text-[11px] font-bold" style={{ backgroundColor: t.secondary, color: t.secondaryForeground }}>Tag</span>
          </span>
        </span>
        <span className="mt-2 flex gap-1" aria-hidden>
          {theme.people.slice(0, 6).map(color => (
            <span key={color.hex} className="h-4 flex-1 rounded-full" style={{ backgroundColor: personStyle(color.hex).backgroundColor }} />
          ))}
        </span>
      </span>
    </button>
  );
}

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
  const { theme, setTheme, saving } = useHouseholdTheme();
  const [themeError, setThemeError] = useState<string | null>(null);
  const pageIsDark = typeof document !== "undefined" && document.documentElement.classList.contains("dark");
  const chooseTheme = async (id: string) => {
    setThemeError(null);
    try { await setTheme(id); } catch (error) { setThemeError(error instanceof Error ? error.message : "Couldn't save the theme."); }
  };
  const canAdministerHousehold = me?.role === "family" && me.isAdmin;
  const visibleTabs = new Set<HomeHubWebTab>(me?.visibleTabs ?? ["home", "properties", "chores", "meals", "tasks", "workouts", "people", "settings"]);
  const optionalTabs: Array<{ key: HomeHubWebTab; label: string; description: string }> = [
    { key: "chores", label: "Chores & Kids", description: "Chores, points, allowance wallets, and wake-up alarms." },
    { key: "meals", label: "Kitchen", description: "Meal plans, cookbook, shopping list and pantry." },
    { key: "tasks", label: "Tasks", description: "Shared household lists and projects." },
    { key: "properties", label: "Maintenance", description: "Recurring upkeep for each of your properties." },
    { key: "workouts", label: "Workouts", description: "Family exercise plans and progress." },
    { key: "people", label: "People", description: "Your family, friends, neighbors and babysitter info." },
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
        title="Theme"
        summary={<span className="text-xs text-muted-foreground">{theme.name} · the whole household</span>}
      >
        <div className="space-y-5">
          <p className="text-sm text-muted-foreground">
            Colours for the whole household: the app on every device and the wall screen. Each theme comes with matching person colours you can hand out under People → Your family → Family colours.
          </p>
          {([["pastel", "Bright pastels"], ["calm", "Calm"]] as const).map(([mood, heading]) => (
            <div key={mood}>
              <p className="mb-2 text-sm font-bold text-foreground">{heading}</p>
              <div role="radiogroup" aria-label={`${heading} themes`} className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                {THEMES.filter(option => option.mood === mood).map(option => (
                  <ThemeCard
                    key={option.id}
                    theme={option}
                    dark={pageIsDark}
                    selected={option.id === theme.id}
                    disabled={!canAdministerHousehold || saving}
                    onSelect={() => void chooseTheme(option.id)}
                  />
                ))}
              </div>
            </div>
          ))}
          {!canAdministerHousehold && <p className="text-xs text-muted-foreground">Only a household administrator can change the theme.</p>}
          {saving && <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Saving…</p>}
          {themeError && <p role="alert" className="text-sm font-semibold text-destructive">{themeError}</p>}
        </div>
      </AccordionSection>

      <AccordionSection
        icon={<SunMoon className="h-4 w-4" />}
        title="Light, dark and spacing"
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
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            These change this device only. The wall screen has its own light and dark setting under Wall screen.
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
          <div role="radiogroup" aria-label="Page background">
            <p className="mb-1.5 text-sm font-medium">Background</p>
            <p className="mb-2 text-xs text-muted-foreground">Your theme with its soft wash, or a plain page. Plain colours apply in light mode; dark mode stays dark.</p>
            <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
              {APP_BACKGROUNDS.map(option => {
                const selected = appearance.background === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setAppearance("background", option.id)}
                    data-testid={`background-${option.id}`}
                    className={`flex min-h-[64px] flex-col items-center justify-center gap-1.5 rounded-xl border p-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${selected ? "border-primary bg-primary/10 text-primary" : "border-border bg-card text-foreground hover:bg-muted/60"}`}
                  >
                    <span
                      className={`relative h-7 w-full max-w-[3.5rem] overflow-hidden rounded-md border border-border ${option.hex ? "" : "bg-background"}`}
                      style={option.hex ? { backgroundColor: option.hex } : undefined}
                      aria-hidden="true"
                    >
                      {option.id === "theme" && <span className="absolute inset-0 bg-[radial-gradient(circle_at_0%_0%,hsl(var(--glow-a)/0.9),transparent_70%),radial-gradient(circle_at_100%_0%,hsl(var(--glow-b)/0.9),transparent_70%)]" />}
                      {selected && <Check className="absolute inset-0 m-auto h-4 w-4 text-primary" />}
                    </span>
                    {option.label}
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

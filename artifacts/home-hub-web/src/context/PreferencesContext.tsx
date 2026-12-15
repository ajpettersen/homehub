import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import { APP_BACKGROUND_IDS, type AppBackground } from "@/lib/appBackgrounds";

const STORAGE_KEY = "homehub-preferences";
const PREFERENCE_VERSION = 1 as const;

/** "system": follow the device's own light or dark setting. */
export type ColorMode = "light" | "dark" | "system";
export type Density = "comfortable" | "compact";
export type ChoreFilter = "all" | "today" | "mine" | "done";
export type MealView = "meals" | "shopping" | "recipes";
export type SettingsSection = "none" | "properties" | "notifications" | "memory";

export interface HomeHubPreferences {
  version: typeof PREFERENCE_VERSION;
  appearance: {
    colorMode: ColorMode;
    density: Density;
    /** The page background: the theme's (with its wash), plain, white or a plain light colour. */
    background: AppBackground;
  };
  tabs: {
    chores: { defaultFilter: ChoreFilter };
    meals: { defaultView: MealView };
    tasks: { layout: "columns" | "list" };
    workouts: { defaultScope: "everyone" | "active" };
    properties: { defaultProperty: string };
    people: { layout: "cards" | "compact" };
    settings: { startSection: SettingsSection };
  };
}

export const DEFAULT_PREFERENCES: HomeHubPreferences = {
  version: PREFERENCE_VERSION,
  appearance: { colorMode: "light", density: "comfortable", background: "theme" },
  tabs: {
    chores: { defaultFilter: "all" },
    meals: { defaultView: "meals" },
    tasks: { layout: "columns" },
    workouts: { defaultScope: "everyone" },
    properties: { defaultProperty: "house" },
    people: { layout: "cards" },
    settings: { startSection: "properties" },
  },
};

const isOneOf = <T extends string>(value: unknown, values: readonly T[], fallback: T): T =>
  typeof value === "string" && values.includes(value as T) ? value as T : fallback;

function parsePreferences(raw: string | null): HomeHubPreferences {
  if (!raw) return DEFAULT_PREFERENCES;
  try {
    type StoredPreferences = {
      version?: number;
      appearance?: Partial<HomeHubPreferences["appearance"]>;
      tabs?: { [K in keyof HomeHubPreferences["tabs"]]?: Partial<HomeHubPreferences["tabs"][K]> };
    };
    const value = JSON.parse(raw) as StoredPreferences;
    if (value.version !== PREFERENCE_VERSION) return DEFAULT_PREFERENCES;
    const appearance = value.appearance ?? {};
    const tabs = value.tabs ?? {};
    // Settings used to have "Customize each tab"; it's gone, so per-tab
    // choices saved back then go back to the defaults instead of sticking
    // with no way to change them. Only the default property and Settings'
    // start section are still read.
    const savedSettingsStartSection = tabs.settings?.startSection as string | undefined;
    return {
      version: PREFERENCE_VERSION,
      appearance: {
        colorMode: isOneOf(appearance.colorMode, ["light", "dark", "system"], DEFAULT_PREFERENCES.appearance.colorMode),
        density: isOneOf(appearance.density, ["comfortable", "compact"], DEFAULT_PREFERENCES.appearance.density),
        background: isOneOf(appearance.background, APP_BACKGROUND_IDS, DEFAULT_PREFERENCES.appearance.background),
      },
      tabs: {
        chores: DEFAULT_PREFERENCES.tabs.chores,
        meals: DEFAULT_PREFERENCES.tabs.meals,
        tasks: DEFAULT_PREFERENCES.tabs.tasks,
        workouts: DEFAULT_PREFERENCES.tabs.workouts,
        properties: {
          // "cabin" was the built-in default until 2026-12-15 and was saved
          // into every browser, so Maintenance opened on the cabin. A home
          // picked in Settings is saved as its id, so a bare "cabin" means the
          // old default: move it to the main house.
          defaultProperty: typeof tabs.properties?.defaultProperty === "string" && tabs.properties.defaultProperty !== "cabin"
            ? tabs.properties.defaultProperty
            : DEFAULT_PREFERENCES.tabs.properties.defaultProperty,
        },
        people: DEFAULT_PREFERENCES.tabs.people,
        settings: {
          // "members" was the former Settings landing section. Preserve every
          // other saved preference while moving those users to Properties.
          startSection: savedSettingsStartSection === "members"
            ? "properties"
            : isOneOf(savedSettingsStartSection, ["none", "properties", "notifications", "memory"], DEFAULT_PREFERENCES.tabs.settings.startSection),
        },
      },
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

interface PreferencesContextValue {
  preferences: HomeHubPreferences;
  setAppearance: <K extends keyof HomeHubPreferences["appearance"]>(
    key: K,
    value: HomeHubPreferences["appearance"][K],
  ) => void;
  setTabPreference: <T extends keyof HomeHubPreferences["tabs"], K extends keyof HomeHubPreferences["tabs"][T]>(
    tab: T,
    key: K,
    value: HomeHubPreferences["tabs"][T][K],
  ) => void;
  resetPreferences: () => void;
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null);

function loadPreferences(): HomeHubPreferences {
  try {
    return parsePreferences(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function PreferencesProvider({ children }: { children: React.ReactNode }) {
  const [preferences, setPreferences] = useState<HomeHubPreferences>(loadPreferences);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
    } catch {
      // Private browsing and storage-disabled browsers still get working in-memory preferences.
    }
    const root = document.documentElement;
    const { colorMode, density } = preferences.appearance;
    const deviceDark = window.matchMedia?.("(prefers-color-scheme: dark)");
    const applyMode = () => root.classList.toggle("dark", colorMode === "dark" || (colorMode === "system" && !!deviceDark?.matches));
    applyMode();
    root.dataset.colorMode = colorMode;
    root.dataset.density = density;
    if (colorMode !== "system" || !deviceDark) return;
    deviceDark.addEventListener("change", applyMode);
    return () => deviceDark.removeEventListener("change", applyMode);
  }, [preferences]);

  const value = useMemo<PreferencesContextValue>(() => ({
    preferences,
    setAppearance: (key, value) => setPreferences(current => ({
      ...current,
      appearance: { ...current.appearance, [key]: value },
    })),
    setTabPreference: (tab, key, value) => setPreferences(current => ({
      ...current,
      tabs: {
        ...current.tabs,
        [tab]: { ...current.tabs[tab], [key]: value },
      },
    })),
    resetPreferences: () => setPreferences(DEFAULT_PREFERENCES),
  }), [preferences]);

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function usePreferences() {
  const context = useContext(PreferencesContext);
  if (!context) throw new Error("usePreferences must be used inside PreferencesProvider");
  return context;
}
import type React from "react";
import type { UserProfile } from "@workspace/api-client-react";

type WebTab = NonNullable<UserProfile["visibleTabs"]>[number];
import {
  AlarmClock, Baby, Backpack, Dumbbell, Bell, CloudSnow, BellRing, Brain, Bus, CalendarClock, CalendarDays, CalendarRange, CloudSun, Contact, Frame, GitMerge, GraduationCap, Home, Image, KeyRound,
  ListChecks, ListMusic, ListOrdered, Mic, Monitor, Music, Newspaper, Palette, Sandwich, ShieldCheck, ShoppingBasket, SlidersHorizontal, Smile, Sparkle,
  Moon, Speaker, StickyNote, Store, SunMoon, Thermometer, Timer, Trophy, UserRound, Users, UserCog, type LucideIcon,
} from "lucide-react";
import { AccordionSection } from "@/components/settings/SettingsShared";
import { YourProfile } from "@/components/settings/YourProfile";
import { WallScreenPhotoSection } from "@/components/settings/WallScreenPhotoSection";
import { WallScreenSpotifySection } from "@/components/settings/WallScreenSpotifySection";
import { ThermostatsSection } from "@/components/settings/ThermostatsSection";
import { CabinSecuritySection } from "@/components/settings/CabinSecuritySection";
import { RingSection } from "@/components/settings/RingSection";
import { RentalCalendarsSection } from "@/components/settings/RentalCalendarsSection";
import { WallScreenFantasySection } from "@/components/settings/WallScreenFantasySection";
import { WallScreenMusicSettings } from "@/components/settings/WallScreenMusicSettings";
import { WallScreenPlaylistTags } from "@/components/settings/WallScreenPlaylistTags";
import { WallScreenSonosSection } from "@/components/settings/WallScreenSonosSection";
import { WallScreenRemindersSection } from "@/components/settings/WallScreenRemindersSection";
import { KidRoutinesSection } from "@/components/settings/KidRoutinesSection";
import { KidPicturesSection } from "@/components/settings/KidPicturesSection";
import { CountdownsSection, DeparturesSection } from "@/components/settings/WallScreenDeparturesSection";
import { WallScreenFeedsSection } from "@/components/settings/WallScreenFeedsSection";
import { WallScreenSchoolSection } from "@/components/settings/WallScreenSchoolSection";
import { SchoolCalendarSection } from "@/components/settings/SchoolCalendarSection";
import { WallScreenVoiceSection } from "@/components/settings/WallScreenVoiceSection";
import { WallScreenExitPinSection } from "@/components/settings/WallScreenExitPinSection";
import { WallScreenBabysitterSection } from "@/components/settings/WallScreenBabysitterSection";
import { WallScreenDisplaySection } from "@/components/settings/WallScreenDisplaySection";
import { WallScreenTimerAlarmSection } from "@/components/settings/WallScreenTimerAlarmSection";
import { WallScreenTabletHeatSection } from "@/components/tablet/TabletHeat";
import { WallScreenColoringSection } from "@/components/settings/WallScreenColoringSection";
import { WallScreenTickerSection } from "@/components/settings/WallScreenTickerSection";
import { WallScreenFrameSection } from "@/components/settings/WallScreenFrameSection";
import { WallScreenNotesSection } from "@/components/settings/WallScreenNotesSection";
import { AccountsAndAccessSection, FamilyLinkingSection, PasswordSection } from "@/components/settings/AccountsSettings";
import { MergeDuplicatesSection } from "@/components/settings/MergeDuplicatesSection";
import { AiMemorySection } from "@/components/settings/AiMemorySection";
import { AppearanceAndTabsSection } from "@/components/settings/AppearanceSection";
import { StoresSection } from "@/components/settings/StoresSettings";
import { FamilyColorsSection } from "@/components/settings/FamilyColorsSection";
import { FamilyMembersPanel } from "@/components/settings/FamilyMembersPanel";
import { PropertiesPanel } from "@/components/settings/PropertiesPanel";
import { NotificationsPanel } from "@/components/settings/NotificationsPanel";
import { OpenWallScreenCard } from "@/components/settings/OpenWallScreenCard";
import { WallScreenWeatherEffectsSection } from "@/components/settings/WallScreenWeatherEffectsSection";
import { WallScreenNightDimSection } from "@/components/settings/WallScreenNightDimSection";
import { WallScreenSchoolMorningSection } from "@/components/settings/WallScreenSchoolMorningSection";
import { WallScreenScreensSection } from "@/components/settings/WallScreenScreensSection";
import { searchSettingsIndex, type SearchableSetting, type SettingsMatch } from "@/lib/settingsSearch";

// ── Settings, in one list ────────────────────────────────────────────────────
//
// To add a section, add one entry to SETTINGS_SECTIONS: its group, a title,
// a few search words, who sees it, and what it shows. Settings draws the menu,
// the search and the page from this list; nothing else needs editing.
// Its address is /settings/<group>#<id> (settingsPath below): link to it with
// that, never with a hand-written string. Moving a section to another group is
// safe: an old /settings/<old group>#<id> address is sent on to the new one.
//
// Writing for it: say what it does for the family in plain words ("Bus in 12
// min" on the wall screen), not how it works. Titles in sentence case.

export type SettingsGroupId =
  | "family" | "kids" | "wall-screen" | "voice" | "calendar" | "music" | "kitchen" | "connections" | "account" | "advanced";

export interface SettingsGroup { id: SettingsGroupId; title: string; description: string; icon: LucideIcon }

/** In menu order. A group with nothing this person can see is left out. Never change an id: links point at it. */
export const SETTINGS_GROUPS: SettingsGroup[] = [
  { id: "family", title: "Family & people", description: "Who's in the family, who can sign in, and everyone's colour", icon: Users },
  { id: "kids", title: "Kids", description: "Routines, chores, points, rewards and fantasy teams", icon: Smile },
  { id: "wall-screen", title: "Wall screen", description: "The kitchen tablet: what it shows, how it looks, and the PIN", icon: Monitor },
  { id: "voice", title: "Voice", description: "Homie's wake name, voice, and what it answers", icon: Mic },
  { id: "calendar", title: "Calendars & weather", description: "Family calendars, the forecast, school days, recess and lunch", icon: CalendarDays },
  { id: "music", title: "Music", description: "Spotify, Sonos speakers and playlists", icon: Music },
  { id: "kitchen", title: "Kitchen", description: "Grocery stores and meal planning", icon: Store },
  // The id is older than the title: it held every linked service before the groups were sorted out.
  { id: "connections", title: "Home & devices", description: "Your homes, thermostats, Ring, cabin security, rentals and Hatch", icon: Home },
  { id: "account", title: "You & this device", description: "Your profile, password, look and notifications", icon: UserRound },
  { id: "advanced", title: "Advanced", description: "Merge duplicates, AI memory and guided setup", icon: SlidersHorizontal },
];

/** What a section can see when deciding to show itself and when drawing. */
export interface SettingsContext {
  me: UserProfile | undefined;
  familyMembers: any[] | undefined;
  /** A signed-in family account linked to a person (may add people, properties). */
  canManage: boolean;
  /** A linked parent with a linked account (the household reminder schedule, meal setup). */
  canManageNotificationSchedule: boolean;
}

export interface SettingsSection {
  /** Unique; the part after # in its address. Never change one: links point at it. */
  id: string;
  group: SettingsGroupId;
  /** A small heading inside the group's page; sections in a row share one. Optional. */
  subgroup?: string;
  title: string;
  /** One plain line, shown in search results and the menu. */
  description: string;
  /** Extra words people might search for ("bus", "PIN", "lunch"). */
  keywords?: string[];
  /**
   * Single settings inside the section, so search can jump straight to one and
   * highlight it. `find` (else `label`) is text that appears in the section; if it
   * isn't found, the whole section is highlighted instead.
   */
  items?: SearchableSetting[];
  icon: LucideIcon;
  /** Left out when false. Omit to show to everyone. */
  show?: (ctx: SettingsContext) => boolean;
  /** What it shows (usually one AccordionSection, drawn as a card). */
  render?: (ctx: SettingsContext) => React.ReactNode;
  /** A section that lives on another page: a link there instead of `render`. */
  href?: string;
  /** Connection ids (api-server lib/connectionHealth.ts) this section fixes, for the "needs you" marks. */
  problems?: string[];
  /** Older `/settings?section=<id>` ids that should open this section. */
  legacy?: string[];
  /**
   * The household's things live on the tabs, not in Settings. A section with a `home` is drawn on
   * that tab (`<TabSection id>`), and Settings shows "Manage this in <tab> →" instead, as long as
   * the person can see the tab; otherwise it stays here so nobody loses it.
   */
  home?: { tab: string; href: string; show?: (ctx: SettingsContext) => boolean };
  /** Found by search and suggestions, but not listed in the menus (a tab's own button is its home). */
  searchOnly?: boolean;
  /** Set on the copy Settings shows when the section lives on a tab: the tab's name. */
  movedTo?: string;
}

const family = (ctx: SettingsContext) => ctx.me?.role === "family";
const familyAdmin = (ctx: SettingsContext) => ctx.me?.role === "family" && !!ctx.me?.isAdmin;
const tabVisible = (tab: WebTab) => (ctx: SettingsContext) => !ctx.me?.visibleTabs || ctx.me.visibleTabs.includes(tab);
const canEdit = (ctx: SettingsContext) => !!ctx.me?.linkedFamilyMemberId;
const parentOrAdmin = (ctx: SettingsContext) => family(ctx) && (!!ctx.me?.isAdmin || canEdit(ctx));

export const SETTINGS_SECTIONS: SettingsSection[] = [
  // ── Family & people
  { id: "family-members", group: "family", title: "Family members", description: "Add, edit or remove people and pets",
    keywords: ["kids", "children", "add person", "birthday", "birthdays", "pets", "remove", "age", "anniversary", "wedding"], icon: Users, legacy: ["family"],
    items: [
      { label: "Birthdays", keywords: ["birthday", "age", "born"], find: "Birthday" },
      { label: "Wedding anniversary", keywords: ["anniversary", "wedding", "married"], find: "Anniversary" },
    ],
    home: { tab: "People", href: "/people?view=family#family-members", show: tabVisible("people") },
    render: ctx => <FamilyMembersPanel familyMembers={ctx.familyMembers} canManageMembers={ctx.canManage} /> },
  { id: "accounts", group: "family", title: "Sign-in & access", description: "Who can sign in, admins, and links for a forgotten password",
    keywords: ["account", "invite", "admin", "roles", "approve", "password link", "forgot password", "email", "login", "cleaner"], icon: UserCog,
    items: [
      { label: "Invite links", keywords: ["invite", "join", "new account"], find: "Invite links" },
      { label: "Join requests", keywords: ["approve", "pending", "waiting"], find: "Pending join requests" },
      { label: "Accounts and admins", keywords: ["admin", "role", "cleaner", "password link", "forgot"], find: "Existing accounts" },
      { label: "Link a sign-in to a person", keywords: ["link", "linking"], find: "Family linking" },
    ],
    render: ctx => <>
      <FamilyLinkingSection familyMembers={ctx.familyMembers ?? []} />
      <AccountsAndAccessSection familyMembers={ctx.familyMembers ?? []} />
    </> },
  { id: "family-colors", group: "family", title: "Family colours", description: "Each person's colour on events, chores and points",
    keywords: ["color", "colour"], icon: Palette, show: family, legacy: ["family-colors"],
    home: { tab: "People", href: "/people?view=family#family-colors", show: tabVisible("people") },
    render: ctx => (
      <AccordionSection icon={<Palette className="w-4 h-4" />} title="Family colours">
        <FamilyColorsSection members={ctx.familyMembers ?? []} canEdit={ctx.canManage} canEditFamily={!!ctx.me?.isAdmin} />
      </AccordionSection>
    ) },
  { id: "people", group: "family", title: "People & babysitter info", description: "Neighbours, babysitters and what a sitter needs to know",
    keywords: ["neighbors", "neighbours", "babysitter", "contacts", "phone numbers"], icon: Contact, show: tabVisible("people"), href: "/people", legacy: ["people"], searchOnly: true, movedTo: "People" },

  // ── Kids
  { id: "routines", group: "kids", title: "Routines", description: "Morning, after-school and bedtime steps, ticked off at the wall screen",
    keywords: ["morning", "bedtime", "after school", "steps", "checklist", "kids"], icon: ListOrdered, show: family, legacy: ["routines"],
    home: { tab: "Kids", href: "/kids?view=routines#routines", show: tabVisible("chores") },
    render: ctx => (
      <AccordionSection icon={<ListOrdered className="w-4 h-4" />} title="Kids' routines">
        <KidRoutinesSection members={ctx.familyMembers ?? []} canEdit={canEdit(ctx)} />
      </AccordionSection>
    ) },
  { id: "kid-pictures", group: "kids", title: "Chore & reward pictures", description: "The pictures kids see next to chores and rewards on the wall screen",
    keywords: ["pictures", "icons", "images", "chores", "rewards", "kindergarten", "can't read", "wall screen"], icon: Smile, show: family,
    home: { tab: "Kids", href: "/kids?view=routines#kid-pictures", show: tabVisible("chores") },
    render: ctx => (
      <AccordionSection icon={<Smile className="w-4 h-4" />} title="Chore & reward pictures" defaultOpen={false}>
        <KidPicturesSection canEdit={canEdit(ctx)} />
      </AccordionSection>
    ) },
  { id: "chores", group: "kids", title: "Points & rewards", description: "Kids' points, rewards and allowance, on the Kids tab",
    keywords: ["chores", "points", "rewards", "allowance", "goals", "jobs", "stars"], icon: ListChecks, show: tabVisible("chores"), href: "/kids?view=points", legacy: ["kids-chores"], searchOnly: true, movedTo: "Kids" },
  { id: "chores-quick-setup", group: "kids", title: "Chores quick setup", description: "Answer a few questions, get chores for each kid by age",
    keywords: ["chores", "setup", "questions", "routines", "age", "bulk"], icon: Sparkle, show: ctx => ctx.canManageNotificationSchedule, href: "/home-setup?part=kids", searchOnly: true },
  { id: "fantasy", group: "kids", title: "Fantasy teams (ESPN)", description: "The kids' ESPN fantasy teams on the wall screen",
    keywords: ["espn", "fantasy", "football", "baseball", "league", "teams"], icon: Trophy, show: familyAdmin, problems: ["espn"], legacy: ["fantasy"],
    render: () => <AccordionSection icon={<Trophy className="w-4 h-4" />} title="ESPN fantasy leagues"><WallScreenFantasySection /></AccordionSection> },

  // ── Wall screen
  { id: "open", group: "wall-screen", subgroup: "Start here", title: "Open the wall screen", description: "Open it here, or pair the tablet with your sign-in",
    keywords: ["pair", "tablet", "key", "kiosk", "set up"], icon: Monitor, show: familyAdmin, legacy: ["wall-screen"],
    render: () => <AccordionSection icon={<Monitor className="w-4 h-4" />} title="Open the wall screen"><OpenWallScreenCard /></AccordionSection> },
  { id: "ticker", group: "wall-screen", subgroup: "What it shows", title: "Verse of the day", description: "A Bible verse each morning, and the morning screen's sports news",
    keywords: ["ticker", "verse", "bible", "scripture", "berean", "bsb", "hours", "news", "sports", "scores", "espn", "vikings", "wild", "twins", "headlines"], icon: Newspaper, show: familyAdmin,
    items: [{ label: "How long the verse shows", keywords: ["hours", "morning", "time", "night clock"], find: "Show for" }],
    render: () => <AccordionSection icon={<Newspaper className="w-4 h-4" />} title="Ticker"><WallScreenTickerSection /></AccordionSection> },
  { id: "screens", group: "wall-screen", subgroup: "Start here", title: "Screens", description: "Name each paired tablet; make one a workout screen for the gym",
    keywords: ["screens", "tablets", "gym", "workout", "pair", "unpair", "remove", "role", "second screen", "exercise"], icon: Dumbbell, show: familyAdmin,
    items: [
      { label: "Make a tablet a workout screen", keywords: ["gym", "role", "exercise"], find: "Workout" },
      { label: "Whose workouts the gym screen shows", keywords: ["people", "parents"], find: "Whose workouts it shows" },
      { label: "Remove or un-pair a screen", keywords: ["unpair", "forget", "delete"], find: "Name" },
    ],
    render: () => <AccordionSection icon={<Dumbbell className="w-4 h-4" />} title="Screens"><WallScreenScreensSection /></AccordionSection> },
  { id: "exit-pin", group: "wall-screen", subgroup: "Start here", title: "Exit PIN", description: "Keeps kids on the wall screen, and lets a parent give stars there",
    keywords: ["pin", "lock", "leave", "exit", "code", "stars"], icon: KeyRound, show: familyAdmin,
    render: () => <AccordionSection icon={<KeyRound className="w-4 h-4" />} title="Exit PIN"><WallScreenExitPinSection /></AccordionSection> },
  { id: "reminders", group: "wall-screen", subgroup: "What it shows", title: "Reminders", description: "Things the wall screen says out loud at a set time",
    keywords: ["say out loud", "chime", "remind", "announce"], icon: BellRing, show: family, legacy: ["reminders"],
    home: { tab: "Calendar", href: "/calendar#reminders" },
    render: ctx => (
      <AccordionSection icon={<BellRing className="w-4 h-4" />} title="Reminders"
        summary={<span className="text-xs text-muted-foreground">Things the screen says out loud</span>} defaultOpen={false}>
        <WallScreenRemindersSection members={ctx.familyMembers ?? []} canEdit={canEdit(ctx)} />
      </AccordionSection>
    ) },
  { id: "departures", group: "wall-screen", subgroup: "What it shows", title: "Leaving for school", description: "\"Bus in 12 min\" countdowns on school mornings",
    keywords: ["bus", "leave", "leaving", "school", "carpool", "departure", "late start"], icon: Bus, show: family, legacy: ["leaving"],
    home: { tab: "Calendar", href: "/calendar#departures" },
    items: [{ label: "Special dates (late start, no school)", keywords: ["late start", "no school", "holiday"] }],
    render: ctx => (
      <AccordionSection icon={<Bus className="w-4 h-4" />} title="Leaving for school"
        summary={<span className="text-xs text-muted-foreground">"Bus in 12 min" on the wall screen</span>} defaultOpen>
        <DeparturesSection canEdit={canEdit(ctx)} members={ctx.familyMembers ?? []} />
      </AccordionSection>
    ) },
  { id: "school-morning", group: "wall-screen", subgroup: "What it shows", title: "School morning", description: "Routines, menus, weather and the bus countdown on school mornings",
    keywords: ["school", "morning", "bus", "hatch", "wake", "routine", "breakfast", "lunch", "recess", "countdown"], icon: Backpack, show: familyAdmin,
    render: () => <AccordionSection icon={<Backpack className="w-4 h-4" />} title="School morning"><WallScreenSchoolMorningSection /></AccordionSection> },
  { id: "countdowns", group: "wall-screen", subgroup: "What it shows", title: "Countdowns", description: "Days until big events, like \"Disney in 23 days\"",
    keywords: ["days until", "trip", "vacation", "birthday countdown"], icon: CalendarClock, show: family,
    home: { tab: "Calendar", href: "/calendar#countdowns" },
    render: ctx => (
      <AccordionSection icon={<CalendarClock className="w-4 h-4" />} title="Countdowns"
        summary={<span className="text-xs text-muted-foreground">"Disney in 23 days"</span>} defaultOpen>
        <CountdownsSection canEdit={canEdit(ctx)} />
      </AccordionSection>
    ) },
  { id: "notes", group: "wall-screen", subgroup: "What it shows", title: "Message board", description: "Notes left at the wall screen",
    keywords: ["notes", "messages", "board"], icon: StickyNote, show: familyAdmin,
    render: () => <AccordionSection icon={<StickyNote className="w-4 h-4" />} title="Message board"><WallScreenNotesSection /></AccordionSection> },
  { id: "babysitter", group: "wall-screen", subgroup: "What it shows", title: "Babysitter tab", description: "Turn on the sitter's tab with your instructions and numbers",
    keywords: ["sitter", "babysitter", "emergency", "sitter's here", "sitter's gone", "nanny", "on until 8"], icon: Baby, show: parentOrAdmin,
    items: [{ label: "Sitter's here: turn the Sitter tab on until 8 AM", keywords: ["sitter", "babysitter", "on", "off", "home"], find: "On until 8 AM" }],
    render: () => <AccordionSection icon={<Baby className="w-4 h-4" />} title="Babysitter tab"><WallScreenBabysitterSection /></AccordionSection> },
  { id: "coloring", group: "wall-screen", subgroup: "What it shows", title: "Coloring pages", description: "Kids make a coloring page at the wall screen and print it",
    keywords: ["coloring", "colouring", "draw", "print", "printer", "picture", "kids", "ai"], icon: Palette, show: familyAdmin,
    items: [{ label: "Pages a day", keywords: ["limit", "how many"] }],
    render: () => <AccordionSection icon={<Palette className="w-4 h-4" />} title="Coloring pages"><WallScreenColoringSection /></AccordionSection> },
  { id: "background", group: "wall-screen", subgroup: "How it looks", title: "Background", description: "The photo or colour behind everything",
    keywords: ["photo", "picture", "wallpaper", "seasonal"], icon: Image, show: familyAdmin,
    render: () => <AccordionSection icon={<Image className="w-4 h-4" />} title="Background"><WallScreenPhotoSection /></AccordionSection> },
  { id: "frame", group: "wall-screen", subgroup: "How it looks", title: "Picture frame", description: "A photo in a mat when no one's using it, or on a schedule",
    keywords: ["frame", "photo", "picture", "art", "idle", "screensaver", "screen saver", "schedule", "mat", "frame tv"], icon: Frame, show: familyAdmin,
    items: [
      { label: "Picture frame schedule", keywords: ["schedule", "times", "days"], find: "On a schedule" },
      { label: "Picture frame after no one touches it", keywords: ["idle", "screensaver", "minutes"], find: "Show it after no one has touched the screen for" },
    ],
    render: () => <AccordionSection icon={<Frame className="w-4 h-4" />} title="Picture frame"><WallScreenFrameSection /></AccordionSection> },
  { id: "display", group: "wall-screen", subgroup: "How it looks", title: "Light & dark", description: "When the wall screen goes dark at night",
    keywords: ["night", "dark mode", "sunset", "sunrise"], icon: SunMoon, show: familyAdmin,
    render: () => <AccordionSection icon={<SunMoon className="w-4 h-4" />} title="Light & dark"><WallScreenDisplaySection /></AccordionSection> },
  { id: "night-dim", group: "wall-screen", subgroup: "How it looks", title: "Dim at night", description: "Turn the tablet's screen down under the night clock",
    keywords: ["night", "dim", "brightness", "backlight", "sleep", "dark", "screen", "bedtime", "night clock"], icon: Moon, show: familyAdmin,
    items: [{ label: "How dim the screen gets", keywords: ["brightness", "level", "percent"], find: "How dim" }],
    render: () => <AccordionSection icon={<Moon className="w-4 h-4" />} title="Dim at night"><WallScreenNightDimSection /></AccordionSection> },
  { id: "weather-effects", group: "wall-screen", subgroup: "How it looks", title: "Snow and rain", description: "Snow or rain falling behind Home while it's snowing or raining",
    keywords: ["snow", "rain", "falling", "animation", "weather", "flakes", "motion"], icon: CloudSnow, show: familyAdmin,
    render: () => <AccordionSection icon={<CloudSnow className="w-4 h-4" />} title="Snow and rain"><WallScreenWeatherEffectsSection /></AccordionSection> },
  { id: "timer-alarm", group: "wall-screen", subgroup: "The tablet", title: "Timer alarm", description: "The sound when a timer runs out, and how long it rings",
    keywords: ["timer", "alarm", "sound", "beep", "ring", "volume", "loud", "chime"], icon: AlarmClock, show: familyAdmin,
    items: [
      { label: "Timer sound", keywords: ["beep", "chime", "bells"], find: "Sound" },
      { label: "Timer volume", keywords: ["loud", "quiet"], find: "Volume" },
      { label: "How long the timer rings", keywords: ["minutes", "length"], find: "Rings for" },
    ],
    render: () => <AccordionSection icon={<AlarmClock className="w-4 h-4" />} title="Timer alarm"><WallScreenTimerAlarmSection /></AccordionSection> },
  { id: "tablet-heat", group: "wall-screen", subgroup: "The tablet", title: "Tablet heat", description: "A warning when the tablet's battery runs hot in its frame",
    keywords: ["battery", "heat", "hot", "temperature", "tablet", "overheating", "frame", "airflow"], icon: Thermometer, show: familyAdmin,
    render: () => <AccordionSection icon={<Thermometer className="w-4 h-4" />} title="Tablet heat"><WallScreenTabletHeatSection /></AccordionSection> },

  // ── Voice
  { id: "voice", group: "voice", title: "Wake name, voice & Talk", description: "Wake name, how Homie sounds, and what Talk can answer",
    keywords: ["wake word", "talk", "ai", "microphone", "speech", "questions", "homie", "alexa"], icon: Mic, show: familyAdmin, legacy: ["voice"],
    items: [
      { label: "Wake name", keywords: ["hey homie", "wake word", "listen", "hands free"] },
      { label: "Wake name sensitivity", keywords: ["hear", "miss", "kids", "false wake", "eager"], find: "Sensitivity" },
      { label: "Stop listening at night", keywords: ["quiet hours", "night", "sleep"] },
      { label: "Speaking voice", keywords: ["sound", "speech", "tts", "accent"] },
      { label: "Answer general questions", keywords: ["ai", "chatgpt", "questions", "trivia"] },
      { label: "Let Homie look things up online", keywords: ["web", "internet", "search", "google", "lookup"] },
      { label: "Homie can say when cabin guests arrive", keywords: ["rental", "airbnb", "vrbo", "guests", "privacy", "cabin empty"] },
      { label: "Where music plays by voice", keywords: ["default room", "speaker", "play", "music"], find: "Music by voice" },
    ],
    render: () => <AccordionSection icon={<Mic className="w-4 h-4" />} title="Wake name, voice & Talk"><WallScreenVoiceSection /></AccordionSection> },

  // ── Calendars & weather
  { id: "calendars", group: "calendar", title: "Calendars", description: "The family's calendars on the wall screen and in the app",
    keywords: ["ical", "google calendar", "outlook", "events", "sorting", "work"], icon: CalendarDays, show: familyAdmin,
    problems: ["calendars"], legacy: ["calendar-weather"],
    items: [{ label: "Family events only", keywords: ["hide work", "work events", "meetings"], find: "Wall screen shows family events only" }],
    render: () => <AccordionSection icon={<CalendarDays className="w-4 h-4" />} title="Calendars"><WallScreenFeedsSection part="calendars" /></AccordionSection> },
  { id: "weather", group: "calendar", title: "Weather", description: "Your town, for the forecast and what to wear",
    keywords: ["forecast", "town", "place", "temperature", "radar", "wear", "rain"], icon: CloudSun, show: familyAdmin,
    render: () => <AccordionSection icon={<CloudSun className="w-4 h-4" />} title="Weather"><WallScreenFeedsSection part="weather" /></AccordionSection> },
  { id: "school-calendar", group: "calendar", title: "School calendar", description: "No-school days, late starts and early releases",
    keywords: ["school", "no school", "snow day", "late start", "early release", "ical", "district", "break"], icon: GraduationCap, show: familyAdmin,
    render: () => <AccordionSection icon={<GraduationCap className="w-4 h-4" />} title="School calendar"><SchoolCalendarSection /></AccordionSection> },
  { id: "recess", group: "calendar", title: "Recess times", description: "Each kid's recess, for \"Recess 11:30 · 30°\" on school mornings",
    keywords: ["recess", "outside", "school", "weather"], icon: Timer, show: familyAdmin,
    render: () => <AccordionSection icon={<Timer className="w-4 h-4" />} title="Recess times"><WallScreenSchoolSection part="recess" /></AccordionSection> },
  { id: "lunch", group: "calendar", title: "School lunch", description: "Today's school lunch menu on the wall screen",
    keywords: ["lunch", "menu", "cafeteria", "school", "nutrislice"], icon: Sandwich, show: familyAdmin,
    render: () => <AccordionSection icon={<Sandwich className="w-4 h-4" />} title="School lunch"><WallScreenSchoolSection part="lunch" /></AccordionSection> },

  // ── Music
  { id: "spotify", group: "music", title: "Spotify", description: "Connect the household's Spotify to play on the speakers",
    keywords: ["spotify", "connect", "premium"], icon: Music, show: familyAdmin, problems: ["spotify"], legacy: ["music"],
    render: () => <AccordionSection icon={<Music className="w-4 h-4" />} title="Spotify"><WallScreenSpotifySection /></AccordionSection> },
  { id: "sonos", group: "music", title: "Sonos speakers", description: "Connect Sonos, and the wall screen app's relay",
    keywords: ["sonos", "speakers", "relay", "rooms"], icon: Speaker, show: familyAdmin, problems: ["sonos", "sonos-relay"],
    items: [{ label: "Sonos relay", keywords: ["wall screen app", "pair", "code"], find: "Sonos relay" }],
    render: () => <AccordionSection icon={<Speaker className="w-4 h-4" />} title="Sonos speakers"><WallScreenSonosSection /></AccordionSection> },
  { id: "playlists", group: "music", title: "Playlists", description: "Whose playlists are whose, and playlists from other accounts",
    keywords: ["playlist", "tags", "whose"], icon: ListMusic, show: familyAdmin,
    render: () => <AccordionSection icon={<ListMusic className="w-4 h-4" />} title="Playlists"><WallScreenPlaylistTags /></AccordionSection> },
  { id: "music-search", group: "music", title: "Explicit songs", description: "Whether explicit songs can play or show up in search",
    keywords: ["explicit", "clean", "search", "songs", "swear"], icon: Music, show: familyAdmin,
    items: [{ label: "Allow explicit music", keywords: ["explicit", "clean"] }],
    render: () => <AccordionSection icon={<Music className="w-4 h-4" />} title="Explicit songs & search"><WallScreenMusicSettings /></AccordionSection> },

  // ── Kitchen
  { id: "stores", group: "kitchen", title: "Grocery stores", description: "Your stores and their aisle order",
    keywords: ["aisle", "grocery", "groceries", "shop", "store", "shopping list", "meals", "food"], icon: Store, legacy: ["stores"],
    home: { tab: "Kitchen", href: "/meals?view=shopping#stores", show: tabVisible("meals") },
    render: ctx => <StoresSection canEdit={ctx.canManage} /> },
  { id: "kitchen-setup", group: "kitchen", title: "Meal & shopping setup", description: "Stores, what you buy where, and how you plan",
    keywords: ["meal plan", "shopping", "groceries"], icon: ShoppingBasket, show: ctx => ctx.canManageNotificationSchedule, href: "/kitchen-setup", legacy: ["kitchen-setup"] },

  // ── Home & devices
  { id: "properties", group: "connections", title: "Properties", description: "Your homes and cabins",
    keywords: ["home", "cabin", "house", "maintenance", "address", "property", "properties"], icon: Home, legacy: ["properties"],
    home: { tab: "Maintenance", href: "/tasks?view=maintenance#properties", show: tabVisible("properties") },
    render: ctx => <PropertiesPanel canManageProperties={ctx.canManage} /> },
  { id: "maintenance-quick-setup", group: "connections", title: "Maintenance quick setup", description: "Answer a few questions about a home, get its maintenance list",
    keywords: ["maintenance", "filter", "furnace", "gutters", "setup", "questions", "bulk"], icon: Home, show: ctx => ctx.canManageNotificationSchedule, href: "/home-setup?part=home", searchOnly: true },
  { id: "thermostats", group: "connections", title: "Thermostats", description: "Temperatures at home and the cabin, and alerts",
    keywords: ["ecobee", "honeywell", "temperature", "heat", "furnace", "alert", "freeze"], icon: Thermometer, show: family,
    problems: ["ecobee", "honeywell"], legacy: ["thermostats"],
    render: () => <AccordionSection icon={<Thermometer className="w-4 h-4" />} title="Thermostats"><ThermostatsSection /></AccordionSection> },
  { id: "ring", group: "connections", title: "Ring", description: "Doorbells and cameras: look only, never control",
    keywords: ["doorbell", "camera", "ring", "live view"], icon: BellRing, show: parentOrAdmin,
    problems: ["ring"], legacy: ["ring"],
    items: [{ label: "Cameras on the wall screen", keywords: ["allow", "live view", "camera"], find: "Cameras and the wall screen" }],
    render: () => <AccordionSection icon={<BellRing className="w-4 h-4" />} title="Ring"><RingSection /></AccordionSection> },
  { id: "security", group: "connections", title: "Cabin security", description: "SimpliSafe status, look only",
    keywords: ["simplisafe", "alarm", "cabin", "security"], icon: ShieldCheck, show: parentOrAdmin,
    problems: ["simplisafe"], legacy: ["security"],
    render: () => <AccordionSection icon={<ShieldCheck className="w-4 h-4" />} title="Cabin security"><CabinSecuritySection /></AccordionSection> },
  { id: "rental-calendars", group: "connections", title: "Rental calendars", description: "Airbnb or VRBO bookings, for cleanings between guests",
    keywords: ["airbnb", "vrbo", "rental", "guests", "cleaning", "turnover", "cabin", "booking", "ical"], icon: CalendarRange,
    show: parentOrAdmin, problems: ["rental-calendars"],
    render: () => <AccordionSection icon={<CalendarRange className="w-4 h-4" />} title="Rental calendars"><RentalCalendarsSection /></AccordionSection> },
  { id: "hatch", group: "connections", title: "Hatch wake-up lights", description: "Connect the kids' Hatch lights to see their alarms",
    keywords: ["hatch", "alarm", "wake up", "night light", "kids"], icon: AlarmClock, show: ctx => family(ctx) && tabVisible("chores")(ctx),
    href: "/kids?view=alarms", problems: ["hatch"], legacy: ["kids-alarms"] },

  // ── You & this device
  { id: "profile", group: "account", title: "Profile & password", description: "Your name, photo and how you sign in",
    keywords: ["name", "photo", "password", "email", "change password"], icon: UserRound, legacy: ["profile"],
    render: () => <><YourProfile /><PasswordSection /></> },
  { id: "appearance", group: "account", title: "Look & feel", description: "Colour theme, light or dark, spacing, and which tabs show",
    keywords: ["theme", "dark mode", "tabs", "colors", "spacing", "hide tab"], icon: Palette, legacy: ["appearance"],
    items: [
      { label: "Colour theme", keywords: ["theme", "pastel"], find: "Theme" },
      { label: "Light, dark and spacing", keywords: ["dark mode", "compact", "spacing"] },
      { label: "Tabs your household uses", keywords: ["hide tab", "menu", "sidebar"] },
    ],
    render: () => <AppearanceAndTabsSection /> },
  { id: "notifications", group: "account", title: "Notifications", description: "What reaches your phone, quiet hours and reminder times",
    keywords: ["push", "phone", "alerts", "notify"], icon: Bell, legacy: ["notifications"],
    items: [
      { label: "What to tell me", keywords: ["thermostat", "doorbell", "ring", "tablet", "hot", "sign in", "connection", "grocery ask", "reward ask"], find: "What to tell me" },
      { label: "Quiet hours", keywords: ["night", "do not disturb", "sleep", "quiet"], find: "Quiet hours" },
      { label: "Notifications on this phone", keywords: ["push", "alerts", "turn on"], find: "This phone" },
      { label: "Household reminder schedule", keywords: ["schedule", "times", "quiet"] },
      { label: "Remind me to mark my workouts", keywords: ["workout", "exercise", "skipped", "pushed", "check off"], find: "Remind me to mark my workouts" },
      { label: "Open Workouts", keywords: ["workouts", "exercise", "gym", "plan", "menu"], find: "open Workouts" },
    ],
    render: ctx => <NotificationsPanel canManageNotificationSchedule={ctx.canManageNotificationSchedule} /> },

  // ── Advanced
  { id: "merge", group: "advanced", title: "Merge duplicates", description: "When the same person is listed twice",
    keywords: ["duplicate", "same person", "combine", "twice"], icon: GitMerge, show: familyAdmin,
    render: ctx => <MergeDuplicatesSection members={ctx.familyMembers ?? []} /> },
  { id: "ai", group: "advanced", title: "AI memory", description: "What the assistant has learned about your family",
    keywords: ["assistant", "memory", "ai", "forget"], icon: Brain, legacy: ["ai"],
    render: () => (
      <AccordionSection icon={<Brain className="w-4 h-4" />} title="AI memory"
        summary={<span className="text-xs text-muted-foreground">What the assistant has learned about your family</span>} defaultOpen={false}>
        <AiMemorySection />
      </AccordionSection>
    ) },
  { id: "start-here", group: "advanced", title: "Start here", description: "Your home, the kids' ages, calendars and the wall screen, one step at a time",
    keywords: ["setup", "set up", "getting started", "onboarding", "first steps", "kids", "ages", "birthday", "calendar", "pair", "tablet"], icon: Sparkle, show: family, href: "/start" },
  { id: "setup", group: "advanced", title: "Guided setup", description: "Add missing starter lists, chores and tasks",
    keywords: ["starter", "onboarding"], icon: Sparkle, show: familyAdmin, href: "/setup", legacy: ["setup"] },
];

/** Whether a section is drawn on its tab for this person (and so is only a link in Settings). */
export function livesOnTab(section: SettingsSection, ctx: SettingsContext): boolean {
  return !!section.home && (!section.home.show || section.home.show(ctx));
}

/** The section as Settings shows it: a link to its tab when it lives there. */
export function asSeenInSettings(section: SettingsSection, ctx: SettingsContext): SettingsSection {
  if (!section.home || !livesOnTab(section, ctx)) return section;
  return { ...section, href: section.home.href, render: undefined, movedTo: section.home.tab };
}

/** A section's address: /settings/<group>#<id>. */
export function settingsPath(sectionId: string, query = ""): string {
  const section = SETTINGS_SECTIONS.find(item => item.id === sectionId);
  if (!section) return "/settings";
  return `/settings/${section.group}${query ? `?${query.replace(/^\?/, "")}` : ""}#${section.id}`;
}

/** The section an older `?section=<id>` link meant (its own id, or an id it replaced). */
export function sectionForLegacyId(id: string): SettingsSection | undefined {
  return SETTINGS_SECTIONS.find(section => section.legacy?.includes(id)) ?? SETTINGS_SECTIONS.find(section => section.id === id);
}

const groupTitle = (id: string) => SETTINGS_GROUPS.find(group => group.id === id)?.title ?? "";

/** Search over sections and the single settings inside them (lib/settingsSearch.ts), best first. */
export function searchSettings(query: string, sections: SettingsSection[]): SettingsMatch<SettingsSection>[] {
  return searchSettingsIndex(query, sections, groupTitle);
}

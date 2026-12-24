import type React from "react";
import type { UserProfile } from "@workspace/api-client-react";

import {
  AlarmClock, Clock3, Baby, Backpack, Dumbbell, Bell, CloudSnow, BellRing, Brain, Bus, CalendarClock, CalendarDays, CalendarRange, CloudSun, Contact, Disc3, Frame, GitMerge, GraduationCap, Home, Image, KeyRound,
  ListChecks, ListMusic, ListOrdered, Mic, Monitor, Music, Newspaper, Palette, Sandwich, ShieldCheck, ShoppingBasket, SlidersHorizontal, Smile, Sparkle, Sparkles,
  Moon, Speaker, StickyNote, Store, SunMoon, Thermometer, Timer, Trophy, UserRound, Users, UserCog, type LucideIcon,
} from "lucide-react";
import { AccordionSection } from "@/components/settings/SettingsShared";
import { YourProfile } from "@/components/settings/YourProfile";
import { WallScreenPhotoSection } from "@/components/settings/WallScreenPhotoSection";
import { WallScreenSpotifySection } from "@/components/settings/WallScreenSpotifySection";
import { ThermostatsSection } from "@/components/settings/ThermostatsSection";
import { CabinSecuritySection } from "@/components/settings/CabinSecuritySection";
import { RingSection } from "@/components/settings/RingSection";
import { RoborockSection } from "@/components/settings/RoborockSection";
import { RentalCalendarsSection } from "@/components/settings/RentalCalendarsSection";
import { WallScreenFantasySection } from "@/components/settings/WallScreenFantasySection";
import { WallScreenPlaylistTags } from "@/components/settings/WallScreenPlaylistTags";
import { WallScreenSonosSection } from "@/components/settings/WallScreenSonosSection";
import { WallScreenFeedsSection } from "@/components/settings/WallScreenFeedsSection";
import { WallScreenVoiceSection } from "@/components/settings/WallScreenVoiceSection";
import { VoiceLearnedSection } from "@/components/settings/VoiceLearnedSection";
import { WallScreenExitPinSection } from "@/components/settings/WallScreenExitPinSection";
import { WallScreenColoringSection } from "@/components/settings/WallScreenColoringSection";
import { WallScreenTickerSection } from "@/components/settings/WallScreenTickerSection";
import { WallScreenFrameSection } from "@/components/settings/WallScreenFrameSection";
import { WallScreenClockFontSection } from "@/components/settings/WallScreenClockFontSection";
import { WallScreenNotesSection } from "@/components/settings/WallScreenNotesSection";
import { AccountsAndAccessSection, FamilyLinkingSection, PasswordSection } from "@/components/settings/AccountsSettings";
import { MergeDuplicatesSection } from "@/components/settings/MergeDuplicatesSection";
import { AiMemorySection } from "@/components/settings/AiMemorySection";
import { AppearanceAndTabsSection } from "@/components/settings/AppearanceSection";
import { NotificationsPanel } from "@/components/settings/NotificationsPanel";
import { OpenWallScreenCard } from "@/components/settings/OpenWallScreenCard";
import { WallScreenSchoolMorningSection } from "@/components/settings/WallScreenSchoolMorningSection";
import { WallScreenIdleClockSection } from "@/components/settings/WallScreenIdleClockSection";
import { WallScreenScreensSection } from "@/components/settings/WallScreenScreensSection";
import { SchoolSettings } from "@/components/settings/SchoolSettings";
import { SetupFlows } from "@/components/settings/SetupFlows";
import { HatchConnectionSettings } from "@/components/kids/KidsAlarms";
import { searchSettingsIndex, type SearchableSetting, type SettingsMatch } from "@/lib/settingsSearch";

// ── Settings, in one list ────────────────────────────────────────────────────
//
// Settings is only for setting things up and connecting services (the owner,
// 2026-12-15): the household's things (family, routines, reminders, stores,
// homes…) live on their tabs (tabSections.tsx), and nothing here only links to
// a tab. Each thing lives in exactly one place.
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
  | "family" | "kids" | "wall-screen" | "voice" | "calendar" | "music" | "connections" | "account" | "advanced";

export interface SettingsGroup { id: SettingsGroupId; title: string; description: string; icon: LucideIcon }

/** In menu order. A group with nothing this person can see is left out. Never change an id: links point at it. */
export const SETTINGS_GROUPS: SettingsGroup[] = [
  { id: "family", title: "Family & people", description: "Who can sign in, admins, and links for a forgotten password", icon: Users },
  { id: "kids", title: "Kids", description: "The kids' ESPN fantasy teams", icon: Smile },
  { id: "wall-screen", title: "Wall screen", description: "The kitchen tablet: what it shows, how it looks, and the PIN", icon: Monitor },
  { id: "voice", title: "Voice", description: "Homie's wake name, voice, and where music plays", icon: Mic },
  { id: "calendar", title: "Calendars & weather", description: "Family calendars, the forecast and school", icon: CalendarDays },
  { id: "music", title: "Music", description: "Spotify, Sonos speakers and playlists", icon: Music },
  // The id is older than the title: it held every linked service before the groups were sorted out.
  { id: "connections", title: "Home & devices", description: "Thermostats, Ring, cabin security, the vacuum, rentals and Hatch", icon: Home },
  { id: "account", title: "You & this device", description: "Your profile, password, look and notifications", icon: UserRound },
  { id: "advanced", title: "Advanced", description: "Setup, merge duplicates and AI memory", icon: SlidersHorizontal },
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
  /** Extra words people might search for ("bus", "PIN", "breakfast"). */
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
  render: (ctx: SettingsContext) => React.ReactNode;
  /** Connection ids (api-server lib/connectionHealth.ts) this section fixes, for the "needs you" marks. */
  problems?: string[];
  /** Older `/settings?section=<id>` ids that should open this section. */
  legacy?: string[];
}

const family = (ctx: SettingsContext) => ctx.me?.role === "family";
const familyAdmin = (ctx: SettingsContext) => ctx.me?.role === "family" && !!ctx.me?.isAdmin;
const canEdit = (ctx: SettingsContext) => !!ctx.me?.linkedFamilyMemberId;
const parentOrAdmin = (ctx: SettingsContext) => family(ctx) && (!!ctx.me?.isAdmin || canEdit(ctx));

export const SETTINGS_SECTIONS: SettingsSection[] = [
  // ── Family & people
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
  // ── Kids
  { id: "fantasy", group: "kids", title: "Fantasy teams (ESPN)", description: "The kids' ESPN fantasy teams on the wall screen",
    keywords: ["espn", "fantasy", "football", "baseball", "league", "teams"], icon: Trophy, show: familyAdmin, problems: ["espn"], legacy: ["fantasy"],
    render: () => <AccordionSection icon={<Trophy className="w-4 h-4" />} title="ESPN fantasy leagues"><WallScreenFantasySection /></AccordionSection> },

  // ── Wall screen
  { id: "open", group: "wall-screen", subgroup: "Start here", title: "Open the wall screen", description: "Open it here, or pair the tablet with your sign-in",
    keywords: ["pair", "tablet", "key", "kiosk", "set up"], icon: Monitor, show: familyAdmin, legacy: ["wall-screen"],
    render: () => <AccordionSection icon={<Monitor className="w-4 h-4" />} title="Open the wall screen"><OpenWallScreenCard /></AccordionSection> },
  { id: "screens", group: "wall-screen", subgroup: "Start here", title: "Screens", description: "Name each paired tablet; make one a gym screen with workouts and music",
    keywords: ["screens", "tablets", "gym", "workout", "pair", "unpair", "remove", "role", "second screen", "exercise", "sport court", "music rooms", "preview"], icon: Dumbbell, show: familyAdmin,
    items: [
      { label: "Make a tablet a workout screen", keywords: ["gym", "role", "exercise"], find: "Workout" },
      { label: "Whose workouts the gym screen shows", keywords: ["people", "parents"], find: "Whose workouts it shows" },
      { label: "Lock the gym screen's workouts", keywords: ["unlock", "code"], find: "Unlock PIN" },
      { label: "Gym screen music rooms", keywords: ["music", "sonos", "spotify", "speaker", "room", "sport court"], find: "Music rooms" },
      { label: "Preview the gym screen", keywords: ["preview", "look", "see"], find: "Preview gym screen" },
      { label: "Remove or un-pair a screen", keywords: ["unpair", "forget", "delete"], find: "Name" },
    ],
    render: () => <AccordionSection icon={<Dumbbell className="w-4 h-4" />} title="Screens"><WallScreenScreensSection /></AccordionSection> },
  { id: "exit-pin", group: "wall-screen", subgroup: "Start here", title: "Exit PIN", description: "Keeps kids on the wall screen, and lets a parent give stars there",
    keywords: ["pin", "lock", "leave", "exit", "code", "stars"], icon: KeyRound, show: familyAdmin,
    render: () => <AccordionSection icon={<KeyRound className="w-4 h-4" />} title="Exit PIN"><WallScreenExitPinSection /></AccordionSection> },
  { id: "ticker", group: "wall-screen", subgroup: "What it shows", title: "Verse of the day", description: "A Bible verse each morning, and the morning screen's sports news",
    keywords: ["ticker", "verse", "bible", "scripture", "berean", "bsb", "hours", "news", "sports", "scores", "espn", "vikings", "wild", "twins", "headlines"], icon: Newspaper, show: familyAdmin,
    render: () => <AccordionSection icon={<Newspaper className="w-4 h-4" />} title="Verse of the day"><WallScreenTickerSection /></AccordionSection> },
  { id: "school-morning", group: "wall-screen", subgroup: "What it shows", title: "School morning", description: "Routines, menus, weather and the bus countdown on school mornings",
    keywords: ["school", "morning", "bus", "hatch", "wake", "routine", "breakfast", "recess", "countdown"], icon: Backpack, show: familyAdmin,
    render: () => <AccordionSection icon={<Backpack className="w-4 h-4" />} title="School morning"><WallScreenSchoolMorningSection /></AccordionSection> },
  { id: "notes", group: "wall-screen", subgroup: "What it shows", title: "Message board", description: "Notes left at the wall screen",
    keywords: ["notes", "messages", "board"], icon: StickyNote, show: familyAdmin,
    render: () => <AccordionSection icon={<StickyNote className="w-4 h-4" />} title="Message board"><WallScreenNotesSection /></AccordionSection> },
  { id: "coloring", group: "wall-screen", subgroup: "What it shows", title: "Coloring pages", description: "Kids make a coloring page at the wall screen and print it",
    keywords: ["coloring", "colouring", "draw", "print", "printer", "picture", "kids", "ai"], icon: Palette, show: familyAdmin,
    render: () => <AccordionSection icon={<Palette className="w-4 h-4" />} title="Coloring pages"><WallScreenColoringSection /></AccordionSection> },
  { id: "background", group: "wall-screen", subgroup: "How it looks", title: "Background", description: "The photo or colour behind everything",
    keywords: ["photo", "picture", "wallpaper", "seasonal"], icon: Image, show: familyAdmin,
    render: () => <AccordionSection icon={<Image className="w-4 h-4" />} title="Background"><WallScreenPhotoSection /></AccordionSection> },
  { id: "idle-clock", group: "wall-screen", subgroup: "How it looks", title: "Resting clock", description: "A big clock when no one's using the screen, and how long a touch keeps it awake",
    keywords: ["clock", "idle", "rest", "resting", "sleep", "awake", "screensaver", "screen saver", "minutes", "time"], icon: Clock3, show: familyAdmin,
    items: [{ label: "Back to the clock after", keywords: ["idle", "minutes", "awake", "timeout"], find: "Back to the clock after no one has touched it for" }],
    render: () => <AccordionSection icon={<Clock3 className="w-4 h-4" />} title="Resting clock"><WallScreenIdleClockSection /></AccordionSection> },
  { id: "frame", group: "wall-screen", subgroup: "How it looks", title: "Picture frame", description: "A photo in a mat when no one's using it, or on a schedule",
    keywords: ["frame", "photo", "picture", "art", "idle", "screensaver", "screen saver", "schedule", "mat", "frame tv"], icon: Frame, show: familyAdmin,
    items: [
      { label: "Picture frame schedule", keywords: ["schedule", "times", "days"], find: "On a schedule" },
      { label: "Picture frame after no one touches it", keywords: ["idle", "screensaver", "minutes"], find: "Show it after no one has touched the screen for" },
    ],
    render: () => <AccordionSection icon={<Frame className="w-4 h-4" />} title="Picture frame"><WallScreenFrameSection /></AccordionSection> },
  { id: "clock-font", group: "wall-screen", subgroup: "How it looks", title: "Clock font", description: "The lettering for the clock, the night clock and countdowns",
    keywords: ["font", "clock", "time", "numbers", "digits", "lettering", "block", "typeface", "read", "night clock", "timer", "countdown"], icon: Clock3, show: familyAdmin,
    render: () => <AccordionSection icon={<Clock3 className="w-4 h-4" />} title="Clock font"><WallScreenClockFontSection /></AccordionSection> },
  // ── Voice
  { id: "voice", group: "voice", title: "Wake name & voice", description: "How Homie sounds, where music plays, and the name that wakes it",
    keywords: ["wake word", "talk", "tap to talk", "ai", "microphone", "speech", "questions", "homie", "alexa", "test", "sample", "teach"], icon: Mic, show: familyAdmin, legacy: ["voice"],
    items: [
      { label: "Wake name", keywords: ["hey homie", "wake word", "listen", "hands free"] },
      { label: "Wake name sensitivity", keywords: ["hear", "miss", "kids", "false wake", "eager"], find: "Sensitivity" },
      { label: "Stop listening at night", keywords: ["quiet hours", "night", "sleep"] },
      { label: "Speaking voice", keywords: ["sound", "speech", "tts", "accent", "tablet's own voice", "android voice", "faster", "test", "sample", "talk"] },
      { label: "Homie's style", keywords: ["hype", "hype announcer", "announcer", "excited", "energy", "sports", "football", "touchdown", "cheers", "calm", "fun", "personality"] },
      { label: "Where music plays by voice", keywords: ["default room", "speaker", "play", "music"], find: "Music by voice" },
    ],
    render: () => <AccordionSection icon={<Mic className="w-4 h-4" />} title="Wake name & voice"><WallScreenVoiceSection /></AccordionSection> },
  // Before migration 0143 (or if the list can't load) the card says so in one line.
  { id: "voice-learned", group: "voice", title: "What Homie learned", description: "Ways of asking Homie picked up on its own, to check or forget",
    keywords: ["learn", "learned", "learned phrases", "self learning", "misheard", "didn't catch that", "understand", "phrases", "forget", "homie", "voice"], icon: Sparkles, show: familyAdmin,
    items: [
      { label: "Forget all", keywords: ["delete", "clear", "reset", "forget"], find: "Forget all" },
    ],
    render: () => <VoiceLearnedSection /> },

  // ── Calendars & weather
  { id: "calendars", group: "calendar", title: "Calendars", description: "The family's calendars on the wall screen and in the app",
    keywords: ["ical", "google calendar", "outlook", "events", "sorting", "work"], icon: CalendarDays, show: familyAdmin,
    problems: ["calendars"], legacy: ["calendar-weather"],
    items: [{ label: "Family events only", keywords: ["hide work", "work events", "meetings"], find: "Wall screen shows family events only" }],
    render: () => <AccordionSection icon={<CalendarDays className="w-4 h-4" />} title="Calendars"><WallScreenFeedsSection part="calendars" /></AccordionSection> },
  { id: "weather", group: "calendar", title: "Weather", description: "Your town, for the forecast and what to wear",
    keywords: ["forecast", "town", "place", "temperature", "radar", "wear", "rain"], icon: CloudSun, show: familyAdmin,
    render: () => <AccordionSection icon={<CloudSun className="w-4 h-4" />} title="Weather"><WallScreenFeedsSection part="weather" /></AccordionSection> },
  { id: "school", group: "calendar", title: "School", description: "No-school days and late starts, each kid's recess, and the breakfast menu",
    keywords: ["school", "no school", "snow day", "late start", "early release", "ical", "district", "break", "recess", "outside", "breakfast", "menu", "nutrislice"], icon: GraduationCap, show: familyAdmin,
    // "lunch" was the School lunch section's id: old links to it still land here.
    legacy: ["school-calendar", "recess", "lunch"],
    items: [
      { label: "School calendar", keywords: ["no school", "late start", "early release", "district", "ical"], find: "School calendar" },
      { label: "Rotation day", keywords: ["rotation", "day 1", "day 3", "specials", "today is day"], find: "Rotation day" },
      { label: "Recess times", keywords: ["recess", "outside"], find: "Recess times" },
      { label: "School breakfast", keywords: ["breakfast", "menu", "nutrislice"], find: "School breakfast" },
    ],
    render: () => <AccordionSection icon={<GraduationCap className="w-4 h-4" />} title="School"><SchoolSettings /></AccordionSection> },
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
  // ── Home & devices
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
  { id: "roborock", group: "connections", title: "Roborock", description: "The robot vacuum on Home, and Homie can start it",
    keywords: ["vacuum", "robot", "roborock", "robot vacuum", "clean", "rooms"], icon: Disc3, show: parentOrAdmin,
    problems: ["roborock"],
    render: () => <AccordionSection icon={<Disc3 className="w-4 h-4" />} title="Roborock"><RoborockSection /></AccordionSection> },
  { id: "rental-calendars", group: "connections", title: "Rental calendars", description: "Airbnb or VRBO bookings, for cleanings between guests",
    keywords: ["airbnb", "vrbo", "rental", "guests", "cleaning", "turnover", "cabin", "booking", "ical"], icon: CalendarRange,
    show: parentOrAdmin, problems: ["rental-calendars"],
    render: () => <AccordionSection icon={<CalendarRange className="w-4 h-4" />} title="Rental calendars"><RentalCalendarsSection /></AccordionSection> },
  { id: "hatch", group: "connections", title: "Hatch wake-up lights", description: "Connect the kids' Hatch lights; their alarms show in Kids → Alarms",
    keywords: ["hatch", "alarm", "wake up", "night light", "kids"], icon: AlarmClock, show: family, problems: ["hatch"], legacy: ["kids-alarms"],
    render: () => <AccordionSection icon={<AlarmClock className="w-4 h-4" />} title="Hatch wake-up lights"><HatchConnectionSettings /></AccordionSection> },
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
      { label: "What to tell me", keywords: ["thermostat", "doorbell", "ring", "tablet", "hot", "sign in", "connection", "grocery ask", "reward ask", "home check", "reminder", "battery", "camera battery"], find: "What to tell me" },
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
  { id: "setup", group: "advanced", title: "Setup", description: "Start here, step by step, or add missing starter lists, chores and tasks",
    keywords: ["setup", "set up", "getting started", "onboarding", "first steps", "starter", "kids", "ages", "calendar", "pair", "tablet"], icon: Sparkle, show: family,
    legacy: ["setup", "start-here"],
    render: ctx => <AccordionSection icon={<Sparkle className="w-4 h-4" />} title="Setup"><SetupFlows isAdmin={!!ctx.me?.isAdmin} /></AccordionSection> },

];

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

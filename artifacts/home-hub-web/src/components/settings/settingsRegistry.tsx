import type React from "react";
import type { UserProfile } from "@workspace/api-client-react";

type WebTab = NonNullable<UserProfile["visibleTabs"]>[number];
import {
  AlarmClock, Baby, Bell, BellRing, Brain, Bus, CalendarClock, CalendarDays, CalendarRange, CloudSun, Contact, Frame, GitMerge, GraduationCap, Home, Image, KeyRound,
  ListChecks, ListMusic, ListOrdered, Mic, Monitor, Music, Newspaper, Palette, Plug, Sandwich, ShieldCheck, ShoppingBasket, Smile, Sparkle,
  Speaker, StickyNote, Store, SunMoon, Thermometer, Timer, Trophy, UserRound, Users, UserCog, type LucideIcon,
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

// ── Settings, in one list ────────────────────────────────────────────────────
//
// To add a section, add one entry to SETTINGS_SECTIONS: its group, a title,
// a few search words, who sees it, and what it shows. Settings draws the menu,
// the search and the page from this list; nothing else needs editing.
// Its address is /settings/<group>#<id> (settingsPath below): link to it with
// that, never with a hand-written string.

export type SettingsGroupId =
  | "family" | "kids" | "wall-screen" | "calendar" | "kitchen" | "music" | "connections" | "account";

export interface SettingsGroup { id: SettingsGroupId; title: string; description: string; icon: LucideIcon }

/** In menu order. A group with nothing this person can see is left out. */
export const SETTINGS_GROUPS: SettingsGroup[] = [
  { id: "family", title: "Family & people", description: "Who's in the family, who can sign in, colours", icon: Users },
  { id: "kids", title: "Kids", description: "Routines, chores, points and rewards", icon: Smile },
  { id: "wall-screen", title: "Wall screen", description: "Pairing, exit PIN, message board, reminders, leaving, voice", icon: Monitor },
  { id: "calendar", title: "Calendar & weather", description: "Calendars, the forecast, school days, recess and lunch", icon: CalendarDays },
  { id: "kitchen", title: "Kitchen", description: "Stores and meal planning", icon: Store },
  { id: "music", title: "Music", description: "Spotify, Sonos speakers and playlists", icon: Music },
  { id: "connections", title: "Connections", description: "Thermostats, Ring, cabin security, rentals, Hatch, ESPN", icon: Plug },
  { id: "account", title: "Account & household", description: "Your profile, look & feel, notifications, properties", icon: UserRound },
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
  title: string;
  /** One line, shown in search results. */
  description: string;
  /** Extra words people might search for ("bus", "PIN", "lunch"). */
  keywords?: string[];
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
}

const family = (ctx: SettingsContext) => ctx.me?.role === "family";
const familyAdmin = (ctx: SettingsContext) => ctx.me?.role === "family" && !!ctx.me?.isAdmin;
const tabVisible = (tab: WebTab) => (ctx: SettingsContext) => !ctx.me?.visibleTabs || ctx.me.visibleTabs.includes(tab);
const canEdit = (ctx: SettingsContext) => !!ctx.me?.linkedFamilyMemberId;

export const SETTINGS_SECTIONS: SettingsSection[] = [
  // ── Family & people
  { id: "family-members", group: "family", title: "Family members", description: "Add, edit or remove people and pets",
    keywords: ["kids", "children", "add person", "birthday", "pets", "remove"], icon: Users, legacy: ["family"],
    render: ctx => <FamilyMembersPanel familyMembers={ctx.familyMembers} canManageMembers={ctx.canManage} /> },
  { id: "accounts", group: "family", title: "Sign-in & access", description: "Who can sign in, household admins, password links",
    keywords: ["account", "invite", "admin", "roles", "approve", "password link", "email", "login"], icon: UserCog,
    render: ctx => <>
      <FamilyLinkingSection familyMembers={ctx.familyMembers ?? []} />
      <AccountsAndAccessSection familyMembers={ctx.familyMembers ?? []} />
    </> },
  { id: "merge", group: "family", title: "Merge duplicates", description: "When the same person is listed twice",
    keywords: ["duplicate", "same person", "combine"], icon: GitMerge,
    render: ctx => <MergeDuplicatesSection members={ctx.familyMembers ?? []} /> },
  { id: "family-colors", group: "family", title: "Family colours", description: "Each person's colour for their events, chores and points",
    keywords: ["color", "colour"], icon: Palette, show: family, legacy: ["family-colors"],
    render: ctx => (
      <AccordionSection icon={<Palette className="w-4 h-4" />} title="Family colours">
        <FamilyColorsSection members={ctx.familyMembers ?? []} canEdit={ctx.canManage} canEditFamily={!!ctx.me?.isAdmin} />
      </AccordionSection>
    ) },
  { id: "people", group: "family", title: "People", description: "Family, neighbors, babysitters and babysitter info",
    keywords: ["neighbors", "babysitter", "contacts", "phone numbers"], icon: Contact, show: tabVisible("people"), href: "/people", legacy: ["people"] },

  // ── Kids
  { id: "routines", group: "kids", title: "Kids' routines", description: "Morning, after school and bedtime, one step at a time",
    keywords: ["morning", "bedtime", "after school", "steps", "checklist"], icon: ListOrdered, show: family, legacy: ["routines"],
    render: ctx => (
      <AccordionSection icon={<ListOrdered className="w-4 h-4" />} title="Kids' routines">
        <KidRoutinesSection members={ctx.familyMembers ?? []} canEdit={canEdit(ctx)} />
      </AccordionSection>
    ) },
  { id: "chores", group: "kids", title: "Chores, points & rewards", description: "Set up chores and rewards on the Kids page",
    keywords: ["points", "rewards", "allowance", "goals", "jobs"], icon: ListChecks, show: tabVisible("chores"), href: "/chores", legacy: ["kids-chores"] },
  { id: "chores-quick-setup", group: "kids", title: "Chores quick setup", description: "Answer a few questions, get chores for each kid by age",
    keywords: ["chores", "setup", "questions", "routines", "age", "bulk"], icon: Sparkle, show: ctx => ctx.canManageNotificationSchedule, href: "/home-setup?part=kids" },

  // ── Wall screen
  { id: "open", group: "wall-screen", title: "Open the wall screen", description: "Open it here, or pair the tablet with your sign-in",
    keywords: ["pair", "tablet", "key", "kiosk", "set up"], icon: Monitor, show: familyAdmin, legacy: ["wall-screen"],
    render: () => <AccordionSection icon={<Monitor className="w-4 h-4" />} title="Open the wall screen"><OpenWallScreenCard /></AccordionSection> },
  { id: "background", group: "wall-screen", title: "Background", description: "The photo or colour behind the wall screen",
    keywords: ["photo", "picture", "wallpaper"], icon: Image, show: familyAdmin,
    render: () => <AccordionSection icon={<Image className="w-4 h-4" />} title="Background"><WallScreenPhotoSection /></AccordionSection> },
  { id: "frame", group: "wall-screen", title: "Picture frame", description: "A photo in a mat when no one's using it, or on a schedule",
    keywords: ["frame", "photo", "picture", "art", "idle", "screensaver", "screen saver", "schedule", "mat", "frame tv"], icon: Frame, show: familyAdmin,
    render: () => <AccordionSection icon={<Frame className="w-4 h-4" />} title="Picture frame"><WallScreenFrameSection /></AccordionSection> },
  { id: "display", group: "wall-screen", title: "Light & dark", description: "When the wall screen goes dark",
    keywords: ["night", "dark mode", "sunset"], icon: SunMoon, show: familyAdmin,
    render: () => <AccordionSection icon={<SunMoon className="w-4 h-4" />} title="Light & dark"><WallScreenDisplaySection /></AccordionSection> },
  { id: "timer-alarm", group: "wall-screen", title: "Timer alarm", description: "The sound when a timer runs out",
    keywords: ["timer", "alarm", "sound", "beep", "ring", "volume", "loud", "chime"], icon: AlarmClock, show: familyAdmin,
    render: () => <AccordionSection icon={<AlarmClock className="w-4 h-4" />} title="Timer alarm"><WallScreenTimerAlarmSection /></AccordionSection> },
  { id: "tablet-heat", group: "wall-screen", title: "Tablet heat", description: "Warn when the wall tablet's battery runs hot",
    keywords: ["battery", "heat", "hot", "temperature", "tablet", "overheating", "frame", "airflow"], icon: Thermometer, show: familyAdmin,
    render: () => <AccordionSection icon={<Thermometer className="w-4 h-4" />} title="Tablet heat"><WallScreenTabletHeatSection /></AccordionSection> },
  { id: "coloring", group: "wall-screen", title: "Coloring pages", description: "Kids make coloring pages at the wall screen and print them",
    keywords: ["coloring", "colouring", "draw", "print", "printer", "picture", "kids", "ai"], icon: Palette, show: familyAdmin,
    render: () => <AccordionSection icon={<Palette className="w-4 h-4" />} title="Coloring pages"><WallScreenColoringSection /></AccordionSection> },
  { id: "ticker", group: "wall-screen", title: "Ticker", description: "A one-line strip of scores, school news, countdowns and garbage night",
    keywords: ["ticker", "news", "sports", "scores", "vikings", "wild", "twins", "garbage", "trash", "recycling", "countdown", "birthday", "joke", "snow", "sunset"], icon: Newspaper, show: familyAdmin,
    render: () => <AccordionSection icon={<Newspaper className="w-4 h-4" />} title="Ticker"><WallScreenTickerSection /></AccordionSection> },
  { id: "exit-pin", group: "wall-screen", title: "Exit PIN", description: "Keeps the kids on the wall screen, and lets a parent give stars there",
    keywords: ["pin", "lock", "leave", "exit"], icon: KeyRound, show: familyAdmin,
    render: () => <AccordionSection icon={<KeyRound className="w-4 h-4" />} title="Exit PIN"><WallScreenExitPinSection /></AccordionSection> },
  { id: "notes", group: "wall-screen", title: "Message board", description: "Notes left at the wall screen",
    keywords: ["notes", "messages", "board"], icon: StickyNote, show: familyAdmin,
    render: () => <AccordionSection icon={<StickyNote className="w-4 h-4" />} title="Message board"><WallScreenNotesSection /></AccordionSection> },
  { id: "babysitter", group: "wall-screen", title: "Babysitter tab", description: "What a sitter sees on the wall screen",
    keywords: ["sitter", "babysitter", "emergency"], icon: Baby, show: familyAdmin,
    render: () => <AccordionSection icon={<Baby className="w-4 h-4" />} title="Babysitter tab"><WallScreenBabysitterSection /></AccordionSection> },
  { id: "reminders", group: "wall-screen", title: "Reminders", description: "Reminders the wall screen says out loud",
    keywords: ["say out loud", "chime", "remind", "announce"], icon: BellRing, show: family, legacy: ["reminders"],
    render: ctx => (
      <AccordionSection icon={<BellRing className="w-4 h-4" />} title="Wall Screen Reminders"
        summary={<span className="text-xs text-muted-foreground">Routines and reminders the screen says out loud</span>} defaultOpen={false}>
        <WallScreenRemindersSection members={ctx.familyMembers ?? []} canEdit={canEdit(ctx)} />
      </AccordionSection>
    ) },
  { id: "departures", group: "wall-screen", title: "School departures", description: "\"Bus in 12 min\" on the wall screen",
    keywords: ["bus", "leave", "leaving", "school", "carpool", "departure"], icon: Bus, show: family, legacy: ["leaving"],
    render: ctx => (
      <AccordionSection icon={<Bus className="w-4 h-4" />} title="School departures"
        summary={<span className="text-xs text-muted-foreground">"Bus in 12 min" on the wall screen</span>} defaultOpen>
        <DeparturesSection canEdit={canEdit(ctx)} members={ctx.familyMembers ?? []} />
      </AccordionSection>
    ) },
  { id: "countdowns", group: "wall-screen", title: "Countdowns", description: "Days until big events",
    keywords: ["days until", "trip", "vacation", "birthday countdown"], icon: CalendarClock, show: family,
    render: ctx => (
      <AccordionSection icon={<CalendarClock className="w-4 h-4" />} title="Countdowns"
        summary={<span className="text-xs text-muted-foreground">"Disney in 23 days"</span>} defaultOpen>
        <CountdownsSection canEdit={canEdit(ctx)} />
      </AccordionSection>
    ) },
  { id: "voice", group: "wall-screen", title: "Voice", description: "Wake name, how it sounds and what Talk can answer",
    keywords: ["wake word", "talk", "ai", "microphone", "speech", "questions"], icon: Mic, show: familyAdmin, legacy: ["voice"],
    render: () => <AccordionSection icon={<Mic className="w-4 h-4" />} title="Voice and AI"><WallScreenVoiceSection /></AccordionSection> },

  // ── Calendar & weather
  { id: "calendars", group: "calendar", title: "Calendars", description: "Family calendars on the wall screen and in the app",
    keywords: ["ical", "google calendar", "outlook", "events", "sorting", "work"], icon: CalendarDays, show: familyAdmin,
    problems: ["calendars"], legacy: ["calendar-weather"],
    render: () => <AccordionSection icon={<CalendarDays className="w-4 h-4" />} title="Calendars"><WallScreenFeedsSection part="calendars" /></AccordionSection> },
  { id: "weather", group: "calendar", title: "Weather", description: "The town for the forecast",
    keywords: ["forecast", "town", "place", "temperature", "radar"], icon: CloudSun, show: familyAdmin,
    render: () => <AccordionSection icon={<CloudSun className="w-4 h-4" />} title="Weather"><WallScreenFeedsSection part="weather" /></AccordionSection> },
  { id: "school-calendar", group: "calendar", title: "School calendar", description: "Days with no school, late starts and early releases",
    keywords: ["school", "no school", "snow day", "late start", "early release", "ical", "district", "break"], icon: GraduationCap, show: familyAdmin,
    render: () => <AccordionSection icon={<GraduationCap className="w-4 h-4" />} title="School calendar"><SchoolCalendarSection /></AccordionSection> },
  { id: "recess", group: "calendar", title: "Recess weather", description: "Whether recess will be outside",
    keywords: ["recess", "outside", "school"], icon: Timer, show: familyAdmin,
    render: () => <AccordionSection icon={<Timer className="w-4 h-4" />} title="Recess times"><WallScreenSchoolSection part="recess" /></AccordionSection> },
  { id: "lunch", group: "calendar", title: "School lunch", description: "Today's school lunch on the wall screen",
    keywords: ["lunch", "menu", "cafeteria", "school"], icon: Sandwich, show: familyAdmin,
    render: () => <AccordionSection icon={<Sandwich className="w-4 h-4" />} title="School lunch"><WallScreenSchoolSection part="lunch" /></AccordionSection> },

  // ── Kitchen
  { id: "stores", group: "kitchen", title: "Grocery stores", description: "Stores and their aisle order",
    keywords: ["aisle", "grocery", "shop", "store"], icon: Store, legacy: ["stores"],
    render: ctx => <StoresSection canEdit={ctx.canManage} /> },
  { id: "kitchen-setup", group: "kitchen", title: "Meal & shopping setup", description: "Stores, what you buy where, and how you plan",
    keywords: ["meal plan", "shopping", "groceries"], icon: ShoppingBasket, show: ctx => ctx.canManageNotificationSchedule, href: "/kitchen-setup", legacy: ["kitchen-setup"] },

  // ── Music
  { id: "spotify", group: "music", title: "Spotify", description: "Connect the household's Spotify",
    keywords: ["spotify", "connect", "premium"], icon: Music, show: familyAdmin, problems: ["spotify"], legacy: ["music"],
    render: () => <AccordionSection icon={<Music className="w-4 h-4" />} title="Spotify"><WallScreenSpotifySection /></AccordionSection> },
  { id: "music-search", group: "music", title: "Search & explicit songs", description: "What music search finds, and explicit songs",
    keywords: ["explicit", "clean", "search", "songs"], icon: Music, show: familyAdmin,
    render: () => <AccordionSection icon={<Music className="w-4 h-4" />} title="Music search & explicit songs"><WallScreenMusicSettings /></AccordionSection> },
  { id: "playlists", group: "music", title: "Playlists", description: "The household's playlists on the wall screen",
    keywords: ["playlist", "tags"], icon: ListMusic, show: familyAdmin,
    render: () => <AccordionSection icon={<ListMusic className="w-4 h-4" />} title="Playlists"><WallScreenPlaylistTags /></AccordionSection> },
  { id: "sonos", group: "music", title: "Sonos speakers", description: "Connect Sonos speakers",
    keywords: ["sonos", "speakers", "relay"], icon: Speaker, show: familyAdmin, problems: ["sonos", "sonos-relay"],
    render: () => <AccordionSection icon={<Speaker className="w-4 h-4" />} title="Sonos speakers"><WallScreenSonosSection /></AccordionSection> },

  // ── Connections
  { id: "thermostats", group: "connections", title: "Thermostats", description: "Temperatures at home and the cabin",
    keywords: ["ecobee", "honeywell", "temperature", "heat", "furnace"], icon: Thermometer, show: family,
    problems: ["ecobee", "honeywell"], legacy: ["thermostats"],
    render: () => <AccordionSection icon={<Thermometer className="w-4 h-4" />} title="Thermostats"><ThermostatsSection /></AccordionSection> },
  { id: "ring", group: "connections", title: "Ring", description: "Doorbells and cameras, read-only",
    keywords: ["doorbell", "camera", "ring"], icon: BellRing, show: ctx => family(ctx) && (!!ctx.me?.isAdmin || canEdit(ctx)),
    problems: ["ring"], legacy: ["ring"],
    render: () => <AccordionSection icon={<BellRing className="w-4 h-4" />} title="Ring"><RingSection /></AccordionSection> },
  { id: "security", group: "connections", title: "Cabin security", description: "SimpliSafe status, read-only",
    keywords: ["simplisafe", "alarm", "cabin"], icon: ShieldCheck, show: ctx => family(ctx) && (!!ctx.me?.isAdmin || canEdit(ctx)),
    problems: ["simplisafe"], legacy: ["security"],
    render: () => <AccordionSection icon={<ShieldCheck className="w-4 h-4" />} title="Cabin security"><CabinSecuritySection /></AccordionSection> },
  { id: "rental-calendars", group: "connections", title: "Rental calendars", description: "Airbnb or VRBO bookings, for cleanings between guests",
    keywords: ["airbnb", "vrbo", "rental", "guests", "cleaning", "turnover", "cabin", "booking", "ical"], icon: CalendarRange,
    show: ctx => family(ctx) && (!!ctx.me?.isAdmin || canEdit(ctx)), problems: ["rental-calendars"],
    render: () => <AccordionSection icon={<CalendarRange className="w-4 h-4" />} title="Rental calendars"><RentalCalendarsSection /></AccordionSection> },
  { id: "hatch", group: "connections", title: "Wake-up alarms (Hatch)", description: "Connect the kids' Hatch lights",
    keywords: ["hatch", "alarm", "wake up", "night light"], icon: AlarmClock, show: ctx => family(ctx) && tabVisible("chores")(ctx),
    href: "/kids?view=alarms", problems: ["hatch"], legacy: ["kids-alarms"] },
  { id: "fantasy", group: "connections", title: "ESPN fantasy", description: "The kids' fantasy teams on the wall screen",
    keywords: ["espn", "fantasy", "football", "league"], icon: Trophy, show: familyAdmin, problems: ["espn"], legacy: ["fantasy"],
    render: () => <AccordionSection icon={<Trophy className="w-4 h-4" />} title="ESPN fantasy leagues"><WallScreenFantasySection /></AccordionSection> },

  // ── Account & household
  { id: "profile", group: "account", title: "Profile & password", description: "Your name, photo and how you sign in",
    keywords: ["name", "photo", "password", "email"], icon: UserRound, legacy: ["profile"],
    render: () => <><YourProfile /><PasswordSection /></> },
  { id: "appearance", group: "account", title: "Look & feel", description: "Colour theme, light or dark, spacing and which tabs show",
    keywords: ["theme", "dark mode", "tabs", "colors", "spacing"], icon: Palette, legacy: ["appearance"],
    render: () => <AppearanceAndTabsSection /> },
  { id: "notifications", group: "account", title: "Notifications", description: "Reminder schedule and this phone's alerts",
    keywords: ["push", "phone", "alerts"], icon: Bell, legacy: ["notifications"],
    render: ctx => <NotificationsPanel canManageNotificationSchedule={ctx.canManageNotificationSchedule} /> },
  { id: "properties", group: "account", title: "Properties", description: "Your homes and cabins",
    keywords: ["home", "cabin", "house", "maintenance", "address"], icon: Home, legacy: ["properties"],
    render: ctx => <PropertiesPanel canManageProperties={ctx.canManage} /> },
  { id: "maintenance-quick-setup", group: "account", title: "Home maintenance setup", description: "Answer a few questions about the home, get its maintenance list",
    keywords: ["maintenance", "filter", "furnace", "gutters", "setup", "questions", "bulk"], icon: Home, show: ctx => ctx.canManageNotificationSchedule, href: "/home-setup?part=home" },
  { id: "ai", group: "account", title: "AI memory", description: "What the assistant has learned about your family",
    keywords: ["assistant", "memory", "ai"], icon: Brain, legacy: ["ai"],
    render: () => (
      <AccordionSection icon={<Brain className="w-4 h-4" />} title="AI Memory"
        summary={<span className="text-xs text-muted-foreground">What the assistant has learned about your family</span>} defaultOpen={false}>
        <AiMemorySection />
      </AccordionSection>
    ) },
  { id: "setup", group: "account", title: "Guided setup", description: "Add missing starter lists, chores and tasks",
    keywords: ["starter", "onboarding"], icon: Sparkle, show: familyAdmin, href: "/setup", legacy: ["setup"] },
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

/** Search: every word typed must appear in the title, description, group or keywords. */
export function searchSettings(query: string, sections: SettingsSection[]): SettingsSection[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return sections.filter(section => {
    const group = SETTINGS_GROUPS.find(item => item.id === section.group)?.title ?? "";
    const haystack = [section.title, section.description, group, ...(section.keywords ?? [])].join(" ").toLowerCase();
    return words.every(word => haystack.includes(word));
  });
}

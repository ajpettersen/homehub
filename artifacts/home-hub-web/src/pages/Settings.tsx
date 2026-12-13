import React, { useState } from "react";
import { useConnectionProblems } from "@/components/connections/ConnectionsBanner";
import { Bone } from "@/components/brand/PageSkeleton";
import { ConfirmActionDialog } from "@/components/ui/confirm-action-dialog";
import {
  useGetFamilyMembers,
  useCreateFamilyMember,
  useUpdateFamilyMember,
  useDeleteFamilyMember,
  useGetProperties,
  useCreateProperty,
  useUpdateProperty,
  useDeleteProperty,
  getGetFamilyMembersQueryKey,
  getGetPropertiesQueryKey,
  useGetMe,
  getGetMeQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useSearch } from "wouter";
import {
  Home,
  Users,
  Plus,
  Image,
  CalendarDays,
  Brain,
  Bell,
  Merge,
  Loader2,
  Store,
  ChevronRight,
  Contact,
  Monitor,
  KeyRound,
  BellRing,
  Music,
  ListMusic,
  ArrowLeft,
  Palette,
  UserRound,
  Sparkle,
  CloudSun,
  Mic,
  Trophy,
  Speaker,
  Thermometer,
  ShieldCheck,
  SunMoon,
  ListChecks,
  AlarmClock,
  Baby, StickyNote,
  Sandwich,
  Timer,
  ShoppingBasket,
  AlertTriangle,
  ListOrdered,
  Bus,
  CalendarClock,
} from "lucide-react";
import { usePreferences } from "@/context/PreferencesContext";
import { YourProfile } from "@/components/settings/YourProfile";
import { WallScreenPhotoSection } from "@/components/settings/WallScreenPhotoSection";
import { openWallScreen } from "@/lib/wallScreen";
import { WallScreenSpotifySection } from "@/components/settings/WallScreenSpotifySection";
import { ThermostatsSection } from "@/components/settings/ThermostatsSection";
import { CabinSecuritySection } from "@/components/settings/CabinSecuritySection";
import { RingSection } from "@/components/settings/RingSection";
import { WallScreenFantasySection } from "@/components/settings/WallScreenFantasySection";
import { WallScreenMusicSettings } from "@/components/settings/WallScreenMusicSettings";
import { WallScreenPlaylistTags } from "@/components/settings/WallScreenPlaylistTags";
import { WallScreenSonosSection } from "@/components/settings/WallScreenSonosSection";
import { WallScreenRemindersSection } from "@/components/settings/WallScreenRemindersSection";
import { KidRoutinesSection } from "@/components/settings/KidRoutinesSection";
import { CountdownsSection, DeparturesSection } from "@/components/settings/WallScreenDeparturesSection";
import { WallScreenFeedsSection } from "@/components/settings/WallScreenFeedsSection";
import { WallScreenSchoolSection } from "@/components/settings/WallScreenSchoolSection";
import { WallScreenVoiceSection } from "@/components/settings/WallScreenVoiceSection";
import { WallScreenExitPinSection } from "@/components/settings/WallScreenExitPinSection";
import { WallScreenBabysitterSection } from "@/components/settings/WallScreenBabysitterSection";
import { WallScreenDisplaySection } from "@/components/settings/WallScreenDisplaySection";
import { WallScreenNotesSection } from "@/components/settings/WallScreenNotesSection";
import { AccountsAndAccessSection, FamilyLinkingSection, PasswordSection } from "@/components/settings/AccountsSettings";
import { MergeDuplicatesSection } from "@/components/settings/MergeDuplicatesSection";
import { AiMemorySection, Memory } from "@/components/settings/AiMemorySection";
import { AppearanceAndTabsSection } from "@/components/settings/AppearanceSection";
import { MemberCard, MemberForm } from "@/components/settings/FamilyMembersSettings";
import { NotificationScheduleSection, WebNotificationsSection } from "@/components/settings/NotificationsSettings";
import { NewPropertyForm, PropertyRow } from "@/components/settings/PropertiesSettings";
import { AccordionSection, COLORS, Role, SectionPageContext } from "@/components/settings/SettingsShared";
import { StoresSection } from "@/components/settings/StoresSettings";
import { personStyle } from "@/lib/personColors";
import { FamilyColorsSection } from "@/components/settings/FamilyColorsSection";

// ── main page ─────────────────────────────────────────────────────────────────

function OpenWallScreenCard() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Opens the wall screen on this device, no screen key needed. To set up the tablet, open the wall screen on it
        and tap "Use my HomeHub sign-in": it pairs for a year and signs the tablet out of HomeHub, so kids can't get
        into the full app from it.
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={async () => { setBusy(true); setError(await openWallScreen()); setBusy(false); }}
        className="flex min-h-12 items-center gap-2 rounded-xl bg-primary px-5 text-base font-bold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-60"
      >
        {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Monitor className="h-5 w-5" />}
        Open wall screen
      </button>
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}

/** In this order on the Settings page. Groups with nothing to show for this person are left out. */
const SETTINGS_GROUPS = [
  "Family & people", "Wall screen", "Voice & music", "Calendar & weather",
  "Kitchen", "Kids & chores", "Home & connections", "Account",
] as const;
const TILE_TONES = {
  primary: "bg-primary/12 text-primary",
  sky: "bg-sky-500/12 text-sky-600 dark:text-sky-400",
  green: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
  amber: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  violet: "bg-violet-500/12 text-violet-600 dark:text-violet-400",
};
interface SettingsSectionDef {
  id: string;
  group: typeof SETTINGS_GROUPS[number];
  title: string;
  description: string;
  icon: React.ReactNode;
  tone: string;
  content: React.ReactNode;
  /** Opens another page instead of a Settings section. */
  href?: string;
  show?: boolean;
}

export default function Settings() {
  const queryClient = useQueryClient();
  const [, navigate] = useLocation();
  const searchParams = new URLSearchParams(useSearch());
  const { preferences, setTabPreference } = usePreferences();
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const canManageProperties = me?.role === "family" && !!me.linkedFamilyMemberId;
  const canManageMembers = me?.role === "family" && !!me.linkedFamilyMemberId;

  const { data: familyMembers } = useGetFamilyMembers({ query: { queryKey: getGetFamilyMembersQueryKey() } });
  const canManageNotificationSchedule = me?.role === "family"
    && !!me.linkedFamilyMemberId
    && !!familyMembers?.some(member => member.id === me.linkedFamilyMemberId && member.role === "parent" && member.hasLinkedAccount);
  const {
    data: properties,
    isLoading: propertiesLoading,
    isError: propertiesError,
    error: propertiesLoadError,
  } = useGetProperties({ query: { queryKey: getGetPropertiesQueryKey() } });

  const createMember = useCreateFamilyMember();
  const updateMember = useUpdateFamilyMember();
  const deleteMember = useDeleteFamilyMember();
  const createProperty = useCreateProperty();
  const updateProperty = useUpdateProperty();
  const deleteProperty = useDeleteProperty();

  const [addingMember, setAddingMember] = useState(false);
  const [memberError, setMemberError] = useState<string | null>(null);
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [addingProperty, setAddingProperty] = useState(false);
  const [propertyError, setPropertyError] = useState<string | null>(null);
  const [deletingMember, setDeletingMember] = useState<any>(null);

  const invalidateMembers = () => queryClient.invalidateQueries({ queryKey: getGetFamilyMembersQueryKey() });
  const invalidateProps = () => queryClient.invalidateQueries({ queryKey: getGetPropertiesQueryKey() });

  const memberSummary = familyMembers && familyMembers.length > 0 ? (
    <div className="flex items-center gap-1.5 mt-1">
      {familyMembers.slice(0, 6).map(m => (
        m.photoUrl ? (
          <img key={m.id} src={m.photoUrl} alt={m.name} className="w-6 h-6 rounded-full object-cover border border-border" />
        ) : (
          <div key={m.id} className="w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold border border-white/20 shrink-0"
            style={personStyle(m.color)}>
            {m.name.charAt(0)}
          </div>
        )
      ))}
      <span className="text-xs text-muted-foreground ml-1">{familyMembers.length} member{familyMembers.length !== 1 ? "s" : ""}</span>
    </div>
  ) : null;
  const defaultPropertyId = properties?.some(property => property.id === preferences.tabs.properties.defaultProperty)
    ? preferences.tabs.properties.defaultProperty
    : (properties?.find(property => property.type === preferences.tabs.properties.defaultProperty)?.id ?? properties?.[0]?.id);


  const sections: SettingsSectionDef[] = [
    { id: "family", group: "Family & people", title: "Family & accounts", description: "Family members, their accounts and who can sign in",
      icon: <Users className="h-6 w-6" />, tone: TILE_TONES.green, content: <>
      <FamilyLinkingSection familyMembers={familyMembers ?? []} />

      <AccountsAndAccessSection familyMembers={familyMembers ?? []} />

      <MergeDuplicatesSection members={familyMembers ?? []} />

      {/* ── Family Members ──────────────────────────────────────────────────── */}
      <AccordionSection
        icon={<Users className="w-4 h-4" />}
        title="Family Members"
        summary={memberSummary}
        defaultOpen={false}
        action={
          canManageMembers && !addingMember ? (
            <button onClick={() => { setAddingMember(true); setEditingMemberId(null); }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-primary text-primary-foreground font-bold text-xs hover:bg-primary/90 transition-colors">
              <Plus className="w-3.5 h-3.5" /> Add
            </button>
          ) : undefined
        }
      >
        {canManageMembers && addingMember && (
          <div className="mb-5">
            <MemberForm initial={{ name: "", role: "child", color: COLORS[0], photoUrl: "" }}
              onSave={data => {
                setMemberError(null);
                createMember.mutate({ data: { name: data.name, role: data.role as "child" | "pet", color: data.color, photoUrl: data.photoUrl || null, birthDate: data.role === "child" ? data.birthDate || null : null } },
                { onSuccess: () => { invalidateMembers(); setAddingMember(false); }, onError: (err) => setMemberError((err as any)?.data?.error || (err as Error).message || "Failed to add member") })
              }}
              onCancel={() => { setMemberError(null); setAddingMember(false); }} saving={createMember.isPending} error={memberError} />
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
          {familyMembers?.map(member =>
            canManageMembers && editingMemberId === member.id ? (
              <div key={member.id} className="sm:col-span-2 md:col-span-3">
                <MemberForm
                  initial={{ name: member.name, role: member.role as Role, color: member.color, photoUrl: member.photoUrl ?? "", birthDate: member.birthDate ?? "" }}
                  lockAdultRole={member.role === "parent" && member.hasLinkedAccount}
                  onSave={data => {
                    setMemberError(null);
                    updateMember.mutate({ id: member.id, data: { name: data.name, role: data.role, color: data.color, photoUrl: data.photoUrl || null, ...(data.role === "child" ? { birthDate: data.birthDate || null } : {}) } },
                    { onSuccess: () => { invalidateMembers(); setEditingMemberId(null); }, onError: (err) => setMemberError((err as any)?.data?.error || (err as Error).message || "Failed to update member") })
                  }}
                  onCancel={() => { setMemberError(null); setEditingMemberId(null); }} saving={updateMember.isPending} error={memberError} />
              </div>
            ) : (
              <MemberCard key={member.id} member={member}
                canManage={canManageMembers}
                onEdit={() => { setEditingMemberId(member.id); setAddingMember(false); }}
                onDelete={() => {
                  deleteMember.reset();
                  setDeletingMember(member);
                }} />
            )
          )}
        </div>

        {canManageMembers && !addingMember && (
          <button onClick={() => { setAddingMember(true); setEditingMemberId(null); }}
            className="w-full mt-4 flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-dashed border-border/60 hover:border-primary/40 hover:bg-muted/30 text-muted-foreground text-sm font-medium transition-all">
            <Plus className="w-4 h-4 text-primary/60" /> Add family member
          </button>
        )}

        <ConfirmActionDialog
          open={!!deletingMember}
          onOpenChange={(isOpen) => {
            if (!isOpen && !deleteMember.isPending) setDeletingMember(null);
          }}
          title="Remove Family Member"
          description={
            deletingMember
              ? `Remove ${deletingMember.name}? This only works when they have no linked account or household history.`
              : ""
          }
          confirmLabel="Remove"
          destructive={true}
          pending={deleteMember.isPending}
          error={
            deleteMember.isError
              ? deletingMember?.role === "parent"
                ? "This person still has household history. Use Merge duplicates (above) so it moves to the person you keep."
                : "This family member still has household history and cannot be removed until it is reassigned."
              : null
          }
          onConfirm={() => {
            if (deletingMember) {
              deleteMember.mutate(
                { id: deletingMember.id },
                {
                  onSuccess: () => {
                    invalidateMembers();
                    setDeletingMember(null);
                  },
                }
              );
            }
          }}
        />
      </AccordionSection>

      </> },
    { id: "people", group: "Family & people", title: "People", description: "Family, neighbors, babysitters and babysitter info",
      show: !me?.visibleTabs || me.visibleTabs.includes("people"), href: "/people",
      icon: <Contact className="h-6 w-6" />, tone: TILE_TONES.green, content: null },
    { id: "family-colors", group: "Family & people", title: "Family colours", description: "Each person's colour for their events, chores and points",
      show: me?.role === "family",
      icon: <Palette className="h-6 w-6" />, tone: TILE_TONES.violet, content:
        <FamilyColorsSection members={familyMembers ?? []} canEdit={canManageMembers} canEditFamily={!!me?.isAdmin} /> },
    { id: "wall-screen", group: "Wall screen", title: "Wall screen", description: "Open it, background, light & dark, exit PIN, message board and the babysitter tab",
      show: me?.role === "family" && !!me?.isAdmin,
      icon: <Monitor className="h-6 w-6" />, tone: TILE_TONES.sky, content: <>
        <AccordionSection icon={<Monitor className="w-4 h-4" />} title="Open the wall screen">
          <OpenWallScreenCard />
        </AccordionSection>
        <AccordionSection icon={<Image className="w-4 h-4" />} title="Background">
          <WallScreenPhotoSection />
        </AccordionSection>
        <AccordionSection icon={<SunMoon className="w-4 h-4" />} title="Light & dark">
          <WallScreenDisplaySection />
        </AccordionSection>
        <AccordionSection icon={<KeyRound className="w-4 h-4" />} title="Exit PIN">
          <WallScreenExitPinSection />
        </AccordionSection>
        <AccordionSection icon={<StickyNote className="w-4 h-4" />} title="Message board">
          <WallScreenNotesSection />
        </AccordionSection>
        <AccordionSection icon={<Baby className="w-4 h-4" />} title="Babysitter tab">
          <WallScreenBabysitterSection />
        </AccordionSection>
      </> },
    { id: "reminders", group: "Wall screen", title: "Reminders", description: "Routines the wall screen says out loud",
      show: me?.role === "family",
      icon: <BellRing className="h-6 w-6" />, tone: TILE_TONES.amber, content: <>
      {me?.role === "family" && (
        <AccordionSection
          icon={<BellRing className="w-4 h-4" />}
          title="Wall Screen Reminders"
          summary={<span className="text-xs text-muted-foreground">Routines and reminders the screen says out loud</span>}
          defaultOpen={false}
        >
          <WallScreenRemindersSection members={familyMembers ?? []} canEdit={!!me.linkedFamilyMemberId} />
        </AccordionSection>
      )}

      </> },
    { id: "routines", group: "Wall screen", title: "Kids' routines", description: "Morning, after school and bedtime, one step at a time",
      show: me?.role === "family",
      icon: <ListOrdered className="h-6 w-6" />, tone: TILE_TONES.amber, content: <>
      {me?.role === "family" && <KidRoutinesSection members={familyMembers ?? []} canEdit={!!me.linkedFamilyMemberId} />}
      </> },
    { id: "leaving", group: "Wall screen", title: "Leaving & countdowns", description: "Bus countdowns and days until big events",
      show: me?.role === "family",
      icon: <Bus className="h-6 w-6" />, tone: TILE_TONES.amber, content: <>
      {me?.role === "family" && (
        <>
          <AccordionSection icon={<Bus className="w-4 h-4" />} title="School departures"
            summary={<span className="text-xs text-muted-foreground">"Bus in 12 min" on the wall screen</span>} defaultOpen>
            <DeparturesSection canEdit={!!me.linkedFamilyMemberId} members={familyMembers ?? []} />
          </AccordionSection>
          <AccordionSection icon={<CalendarClock className="w-4 h-4" />} title="Countdowns"
            summary={<span className="text-xs text-muted-foreground">"Disney in 23 days"</span>} defaultOpen>
            <CountdownsSection canEdit={!!me.linkedFamilyMemberId} />
          </AccordionSection>
        </>
      )}
      </> },
    { id: "voice", group: "Voice & music", title: "Voice", description: "Wake name, how it sounds and what Talk can answer",
      show: me?.role === "family" && !!me?.isAdmin,
      icon: <Mic className="h-6 w-6" />, tone: TILE_TONES.violet, content: <>
        <AccordionSection icon={<Mic className="w-4 h-4" />} title="Voice and AI">
          <WallScreenVoiceSection />
        </AccordionSection>
      </> },
    { id: "music", group: "Voice & music", title: "Music", description: "Spotify, Sonos speakers, explicit songs and playlists",
      show: me?.role === "family" && !!me?.isAdmin,
      icon: <Music className="h-6 w-6" />, tone: TILE_TONES.primary, content: <>
        <AccordionSection icon={<Music className="w-4 h-4" />} title="Spotify">
          <WallScreenSpotifySection />
        </AccordionSection>
        <AccordionSection icon={<Music className="w-4 h-4" />} title="Music search & explicit songs">
          <WallScreenMusicSettings />
        </AccordionSection>
        <AccordionSection icon={<ListMusic className="w-4 h-4" />} title="Playlists">
          <WallScreenPlaylistTags />
        </AccordionSection>
        <AccordionSection icon={<Speaker className="w-4 h-4" />} title="Sonos speakers">
          <WallScreenSonosSection />
        </AccordionSection>
      </> },
    { id: "calendar-weather", group: "Calendar & weather", title: "Calendar & weather", description: "Family calendars, the forecast, recess and school lunch on the wall screen",
      show: me?.role === "family" && !!me?.isAdmin,
      icon: <CalendarDays className="h-6 w-6" />, tone: TILE_TONES.green, content: <>
        <AccordionSection icon={<CalendarDays className="w-4 h-4" />} title="Calendars">
          <WallScreenFeedsSection part="calendars" />
        </AccordionSection>
        <AccordionSection icon={<CloudSun className="w-4 h-4" />} title="Weather">
          <WallScreenFeedsSection part="weather" />
        </AccordionSection>
        <AccordionSection icon={<Timer className="w-4 h-4" />} title="Recess weather">
          <WallScreenSchoolSection part="recess" />
        </AccordionSection>
        <AccordionSection icon={<Sandwich className="w-4 h-4" />} title="School lunch">
          <WallScreenSchoolSection part="lunch" />
        </AccordionSection>
      </> },
    { id: "stores", group: "Kitchen", title: "Grocery stores", description: "Stores and their aisle order",
      icon: <Store className="h-6 w-6" />, tone: TILE_TONES.green, content: <>
      <StoresSection canEdit={canManageProperties} />

      </> },
    { id: "kitchen-setup", group: "Kitchen", title: "Meal & shopping setup", description: "Stores, what you buy where, and how you plan",
      show: canManageNotificationSchedule, href: "/kitchen-setup",
      icon: <ShoppingBasket className="h-6 w-6" />, tone: TILE_TONES.amber, content: null },
    { id: "kids-chores", group: "Kids & chores", title: "Chores, points & rewards", description: "Set up chores and rewards on the Kids page",
      show: !me?.visibleTabs || me.visibleTabs.includes("chores"), href: "/chores",
      icon: <ListChecks className="h-6 w-6" />, tone: TILE_TONES.amber, content: null },
    { id: "kids-alarms", group: "Kids & chores", title: "Wake-up alarms", description: "Connect the kids' Hatch lights",
      show: me?.role === "family" && (!me?.visibleTabs || me.visibleTabs.includes("chores")), href: "/kids?view=alarms",
      icon: <AlarmClock className="h-6 w-6" />, tone: TILE_TONES.violet, content: null },
    { id: "fantasy", group: "Kids & chores", title: "Fantasy teams", description: "The kids' ESPN fantasy teams on the wall screen",
      show: me?.role === "family" && !!me?.isAdmin,
      icon: <Trophy className="h-6 w-6" />, tone: TILE_TONES.amber, content: <>
        <AccordionSection icon={<Trophy className="w-4 h-4" />} title="ESPN fantasy leagues">
          <WallScreenFantasySection />
        </AccordionSection>
      </> },
    { id: "properties", group: "Home & connections", title: "Properties", description: "Your homes and cabins",
      icon: <Home className="h-6 w-6" />, tone: TILE_TONES.green, content: <>
      {/* ── Properties ──────────────────────────────────────────────────────── */}
      <AccordionSection
        icon={<Home className="w-4 h-4" />}
        title="Properties"
        summary={<span className="text-xs text-muted-foreground">{propertiesLoading ? "Loading properties…" : `${properties?.length ?? 0} propert${properties?.length === 1 ? "y" : "ies"}`}</span>}
        defaultOpen={false}
        action={
          canManageProperties && !addingProperty ? (
            <button
              onClick={() => setAddingProperty(true)}
              className="flex items-center gap-1.5 rounded-xl bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground transition-colors hover:bg-primary/90"
            >
              <Plus className="h-3.5 w-3.5" /> Add Property
            </button>
          ) : undefined
        }
      >
        <div className="space-y-3">
          <div>
            <h2 className="text-sm font-bold text-foreground">Your household properties</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              Every property your approved account can access is listed here, including shared homes and cabins.
            </p>
          </div>
          {!canManageProperties && (
            <div className="rounded-xl border border-border bg-muted/30 p-3 text-sm text-muted-foreground">
              You have read-only property access. An approved linked family account can add, edit, or delete properties; your existing authorized properties and maintenance remain available.
            </div>
          )}
          {propertiesLoading && (
            <div className="space-y-2 py-2" role="status" aria-label="Loading properties">
              {[1, 2].map(index => <Bone key={index} className="h-20" />)}
            </div>
          )}
          {propertiesError && (
            <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              Could not load your properties. {propertiesLoadError instanceof Error ? propertiesLoadError.message : "Please try again."}
            </div>
          )}
          {!propertiesLoading && !propertiesError && properties?.length === 0 && (
            <div className="rounded-xl border border-dashed border-border p-5 text-center">
              <p className="text-sm font-bold text-foreground">No accessible properties</p>
              <p className="mt-1 text-xs text-muted-foreground">{canManageProperties ? "Add the first property for this household." : "Ask a household administrator to grant property access."}</p>
            </div>
          )}
          {properties && properties.length > 0 && (
            <div className="rounded-xl border border-border bg-muted/20 p-3">
              <label htmlFor="default-property" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Default maintenance property</label>
              <p className="mb-2 mt-0.5 text-xs text-muted-foreground">This property opens first on the maintenance page.</p>
              <select
                id="default-property"
                value={defaultPropertyId ?? ""}
                onChange={event => setTabPreference("properties", "defaultProperty", event.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-bold focus:border-primary focus:outline-none"
              >
                {properties.map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
              </select>
            </div>
          )}
          {canManageProperties && addingProperty && (
            <NewPropertyForm
              onSave={data => {
                setPropertyError(null);
                createProperty.mutate(
                {
                  data: {
                    name: data.name,
                    type: data.type,
                    icon: data.type === "cabin" ? "mountain" : "home",
                    address: data.address || null,
                  },
                },
                {
                  onSuccess: () => {
                    invalidateProps();
                    setAddingProperty(false);
                  },
                  onError: (err) => setPropertyError((err as any)?.data?.error || (err as Error).message || "Failed to add property"),
                },
              )}}
              onCancel={() => {
                setPropertyError(null);
                setAddingProperty(false);
              }}
              saving={createProperty.isPending}
              error={propertyError}
            />
          )}
          {properties?.map(property => (
            <PropertyRow
              key={property.id}
              property={property}
              isDefault={property.id === defaultPropertyId}
              canManage={canManageProperties}
              onGoToTasks={() => navigate("/tasks")}
              onSaveInfo={async data => {
                await updateProperty.mutateAsync({
                  id: property.id,
                  data: {
                    name: data.name,
                    address: data.address || null,
                    type: data.type,
                    icon: data.type === "cabin" ? "mountain" : "home",
                  },
                });
                invalidateProps();
              }}
              onDelete={async () => {
                await deleteProperty.mutateAsync({ id: property.id });
                if (preferences.tabs.properties.defaultProperty === property.id) {
                  setTabPreference("properties", "defaultProperty", "");
                }
                await Promise.all([
                  queryClient.invalidateQueries({ queryKey: getGetPropertiesQueryKey() }),
                  queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() }),
                ]);
              }}
              saving={updateProperty.isPending}
              deleting={deleteProperty.isPending}
            />
          ))}
          {canManageProperties && !addingProperty && (
            <button
              onClick={() => setAddingProperty(true)}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-border/60 px-4 py-2.5 text-sm font-medium text-muted-foreground transition-all hover:border-primary/40 hover:bg-muted/30"
            >
              <Plus className="h-4 w-4 text-primary/60" /> Add property
            </button>
          )}
        </div>
      </AccordionSection>

      </> },
    { id: "thermostats", group: "Home & connections", title: "Thermostats", description: "Temperatures at home and the cabin",
      show: me?.role === "family",
      icon: <Thermometer className="h-6 w-6" />, tone: TILE_TONES.sky, content: <>
        <AccordionSection icon={<Thermometer className="w-4 h-4" />} title="Thermostats">
          <ThermostatsSection />
        </AccordionSection>
      </> },
    { id: "security", group: "Home & connections", title: "Cabin security", description: "SimpliSafe status, read-only",
      show: me?.role === "family" && (!!me?.isAdmin || !!me?.linkedFamilyMemberId),
      icon: <ShieldCheck className="h-6 w-6" />, tone: TILE_TONES.green, content: <>
        <AccordionSection icon={<ShieldCheck className="w-4 h-4" />} title="Cabin security">
          <CabinSecuritySection />
        </AccordionSection>
      </> },
    { id: "ring", group: "Home & connections", title: "Ring", description: "Doorbells and cameras, read-only",
      show: me?.role === "family" && (!!me?.isAdmin || !!me?.linkedFamilyMemberId),
      icon: <BellRing className="h-6 w-6" />, tone: TILE_TONES.sky, content: <>
        <AccordionSection icon={<BellRing className="w-4 h-4" />} title="Ring">
          <RingSection />
        </AccordionSection>
      </> },
    { id: "profile", group: "Account", title: "Profile & password", description: "Your name, photo and how you sign in",
      icon: <UserRound className="h-6 w-6" />, tone: TILE_TONES.primary, content: <>
      <YourProfile />

      <PasswordSection />

      </> },
    { id: "appearance", group: "Account", title: "Look & feel", description: "The household's colour theme, light or dark, spacing and which tabs show",
      icon: <Palette className="h-6 w-6" />, tone: TILE_TONES.violet, content: <>
      <AppearanceAndTabsSection />

      </> },
    { id: "notifications", group: "Account", title: "Notifications", description: "Reminder schedule and this phone's alerts",
      icon: <Bell className="h-6 w-6" />, tone: TILE_TONES.primary, content: <>
      <AccordionSection
        icon={<Bell className="w-4 h-4" />}
        title="Phone Notifications"
        summary={<span className="text-xs text-muted-foreground">Household reminder schedule and this phone’s alerts</span>}
        defaultOpen={false}
      >
        <div className="space-y-6">
          <div>
            <h2 className="text-sm font-bold text-foreground">Household reminder schedule</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Set when household reminders are sent, then choose whether this individual phone receives them.</p>
            <div className="mt-3">
              <NotificationScheduleSection canManageSchedule={canManageNotificationSchedule} />
            </div>
          </div>
          <div className="border-t border-border pt-5">
            <h2 className="text-sm font-bold text-foreground">This phone</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Push alerts are enabled separately on each device.</p>
            <div className="mt-3">
              <WebNotificationsSection />
            </div>
          </div>
        </div>
      </AccordionSection>

      </> },
    { id: "ai", group: "Account", title: "AI memory", description: "What the assistant has learned about your family",
      icon: <Brain className="h-6 w-6" />, tone: TILE_TONES.violet, content: <>
      {/* ── AI Memory ───────────────────────────────────────────────────────── */}
      <AccordionSection
        icon={<Brain className="w-4 h-4" />}
        title="AI Memory"
        summary={<span className="text-xs text-muted-foreground">What the assistant has learned about your family</span>}
        defaultOpen={false}
      >
        <AiMemorySection />
      </AccordionSection>
      </> },
    { id: "setup", group: "Account", title: "Guided setup", description: "Add missing starter lists, chores and tasks",
      show: me?.role === "family" && !!me?.isAdmin, href: "/setup",
      icon: <Sparkle className="h-6 w-6" />, tone: TILE_TONES.amber, content: null },
  ];
  const visibleSections = sections.filter(section => section.show !== false);
  // Linked services that need a parent, marked on their tiles and at the top of their page.
  const connectionProblems = useConnectionProblems();
  const problemsIn = (sectionId: string) => connectionProblems.filter(problem => problem.settingsSection === sectionId);
  // Spotify and Sonos send people back with ?spotify=… / ?sonos=…, which belong
  // to Music now (older links say wall-screen, or have no section at all).
  const backFromMusicSignIn = searchParams.has("spotify") || searchParams.has("sonos");
  const requested = searchParams.get("section");
  const sectionId = backFromMusicSignIn && (!requested || requested === "wall-screen") ? "music" : requested;
  const current = visibleSections.find(section => section.id === sectionId && !section.href) ?? null;

  return (
    <div className="space-y-4 max-w-3xl mx-auto animate-in fade-in duration-300">
      {current ? (
        <SectionPageContext.Provider value={true}>
          <div className="pb-1">
            <button
              type="button"
              onClick={() => navigate("/settings")}
              className="-ml-2 mb-2 flex min-h-11 items-center gap-2 rounded-xl px-2 text-sm font-bold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <ArrowLeft className="h-5 w-5" /> Settings
            </button>
            <h1 className="font-serif text-4xl md:text-5xl font-bold text-foreground tracking-tight">{current.title}</h1>
            <p className="text-muted-foreground mt-1 font-medium">{current.description}</p>
          </div>
          {problemsIn(current.id).length > 0 && (
            <div role="status" className="flex items-start gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-300" aria-hidden />
              <ul className="space-y-1 font-semibold">
                {problemsIn(current.id).map(problem => <li key={`${problem.id}:${problem.problem}`}>{problem.message}. Fix it below.</li>)}
              </ul>
            </div>
          )}
          {current.content}
        </SectionPageContext.Provider>
      ) : (
        <>
          <div className="pb-1">
            <h1 className="font-serif text-4xl md:text-5xl font-bold text-foreground tracking-tight">Settings</h1>
            <p className="text-muted-foreground mt-1 font-medium">Tap a section to open it.</p>
          </div>
          {SETTINGS_GROUPS.map(group => {
            const tiles = visibleSections.filter(section => section.group === group);
            if (tiles.length === 0) return null;
            return (
              <div key={group} className="space-y-2.5 pt-2">
                <h2 className="px-1 text-xs font-bold uppercase tracking-[0.14em] text-muted-foreground">{group}</h2>
                <div className="grid gap-3 sm:grid-cols-2">
                  {tiles.map(section => (
                    <button
                      key={section.id}
                      type="button"
                      data-testid={`settings-tile-${section.id}`}
                      onClick={() => section.href ? navigate(section.href) : navigate(`/settings?section=${section.id}`)}
                      className="group flex min-h-[5.5rem] w-full items-center gap-4 rounded-2xl border border-border bg-card px-5 py-4 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${section.tone}`}>{section.icon}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-base font-bold text-foreground">{section.title}</span>
                        <span className="mt-0.5 block text-sm leading-snug text-muted-foreground">{section.description}</span>
                        {problemsIn(section.id).length > 0 && (
                          <span className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-bold text-destructive">
                            <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
                            {problemsIn(section.id).map(problem => problem.label).join(", ")} {problemsIn(section.id).length === 1 ? "needs" : "need"} you
                          </span>
                        )}
                      </span>
                      <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}

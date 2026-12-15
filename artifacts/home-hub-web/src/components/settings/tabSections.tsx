import type React from "react";
import { AccordionSection } from "@/components/settings/SettingsShared";
import { KidRoutinesSection } from "@/components/settings/KidRoutinesSection";
import { KidPicturesSection } from "@/components/settings/KidPicturesSection";
import { WallScreenRemindersSection } from "@/components/settings/WallScreenRemindersSection";
import { CountdownsSection, DeparturesSection } from "@/components/settings/WallScreenDeparturesSection";
import { StoresSection } from "@/components/settings/StoresSettings";
import { FamilyColorsSection } from "@/components/settings/FamilyColorsSection";
import { FamilyMembersPanel } from "@/components/settings/FamilyMembersPanel";
import { PropertiesPanel } from "@/components/settings/PropertiesPanel";
import type { SettingsContext } from "@/components/settings/settingsRegistry";
import { BellRing, Bus, CalendarClock, ListOrdered, Palette, Smile } from "lucide-react";

// ── The household's things, drawn on their tabs ─────────────────────────────
//
// Settings is only for setting things up and connecting services (the owner,
// 2026-12-15), and each thing lives in exactly one place. These sections are
// drawn on their tab with <TabSection id> and nowhere else; Settings neither
// lists nor searches them. An old Settings address (/settings/<group>#<id>, or
// /settings?section=<id>) that names one is sent on to its tab: see
// tabHomeFor below. test:settings-links checks each entry has a TabSection.

export interface TabSectionEntry {
  /** The part after # on its tab, and the id old Settings links used. Never change one. */
  id: string;
  /** The tab's name. */
  tab: string;
  /** Where it lives: the tab's address, ending in #<id>. */
  href: string;
  /** Left out when false. Omit to show to everyone who sees the tab. */
  show?: (ctx: SettingsContext) => boolean;
  render: (ctx: SettingsContext) => React.ReactNode;
}

const family = (ctx: SettingsContext) => ctx.me?.role === "family";
const canEdit = (ctx: SettingsContext) => !!ctx.me?.linkedFamilyMemberId;

export const TAB_SECTIONS: TabSectionEntry[] = [
  // People
  { id: "family-members", tab: "People", href: "/people?view=family#family-members",
    render: ctx => <FamilyMembersPanel familyMembers={ctx.familyMembers} canManageMembers={ctx.canManage} /> },
  { id: "family-colors", tab: "People", href: "/people?view=family#family-colors", show: family,
    render: ctx => (
      <AccordionSection icon={<Palette className="w-4 h-4" />} title="Family colours">
        <FamilyColorsSection members={ctx.familyMembers ?? []} canEdit={ctx.canManage} canEditFamily={!!ctx.me?.isAdmin} />
      </AccordionSection>
    ) },
  // Kids → Routines
  { id: "routines", tab: "Kids", href: "/kids?view=routines#routines", show: family,
    render: ctx => (
      <AccordionSection icon={<ListOrdered className="w-4 h-4" />} title="Kids' routines">
        <KidRoutinesSection members={ctx.familyMembers ?? []} canEdit={canEdit(ctx)} />
      </AccordionSection>
    ) },
  { id: "kid-pictures", tab: "Kids", href: "/kids?view=routines#kid-pictures", show: family,
    render: ctx => (
      <AccordionSection icon={<Smile className="w-4 h-4" />} title="Chore & reward pictures"
        summary={<span className="text-xs text-muted-foreground">The pictures kids see next to chores and rewards</span>}>
        <KidPicturesSection canEdit={canEdit(ctx)} />
      </AccordionSection>
    ) },
  // Calendar
  { id: "reminders", tab: "Calendar", href: "/calendar#reminders", show: family,
    render: ctx => (
      <AccordionSection icon={<BellRing className="w-4 h-4" />} title="Reminders"
        summary={<span className="text-xs text-muted-foreground">Things the screen says out loud</span>} defaultOpen={false}>
        <WallScreenRemindersSection members={ctx.familyMembers ?? []} canEdit={canEdit(ctx)} />
      </AccordionSection>
    ) },
  { id: "departures", tab: "Calendar", href: "/calendar#departures", show: family,
    render: ctx => (
      <AccordionSection icon={<Bus className="w-4 h-4" />} title="Leaving for school"
        summary={<span className="text-xs text-muted-foreground">"Bus in 12 min" on the wall screen</span>} defaultOpen>
        <DeparturesSection canEdit={canEdit(ctx)} members={ctx.familyMembers ?? []} />
      </AccordionSection>
    ) },
  { id: "countdowns", tab: "Calendar", href: "/calendar#countdowns", show: family,
    render: ctx => (
      <AccordionSection icon={<CalendarClock className="w-4 h-4" />} title="Countdowns"
        summary={<span className="text-xs text-muted-foreground">"Disney in 23 days"</span>} defaultOpen>
        <CountdownsSection canEdit={canEdit(ctx)} />
      </AccordionSection>
    ) },
  // Kitchen → Shopping
  { id: "stores", tab: "Kitchen", href: "/meals?view=shopping#stores",
    render: ctx => <StoresSection canEdit={ctx.canManage} /> },
  // Tasks → Maintenance
  { id: "properties", tab: "Maintenance", href: "/tasks?view=maintenance#properties",
    render: ctx => <PropertiesPanel canManageProperties={ctx.canManage} /> },
];

/**
 * Things that were once in Settings (by section id or an older ?section= id) and now live on a
 * tab or their own page, for old links. The sections above are included by their own id.
 */
const MOVED: Record<string, string> = {
  family: "/people?view=family#family-members",
  people: "/people",
  leaving: "/calendar#departures",
  chores: "/kids?view=points",
  "kids-chores": "/kids?view=points",
  "chores-quick-setup": "/home-setup?part=kids",
  "maintenance-quick-setup": "/home-setup?part=home",
  "kitchen-setup": "/kitchen-setup",
};

/** The tab (or page) an old Settings id now lives on, or null if it's still in Settings. */
export function tabHomeFor(id: string): string | null {
  return TAB_SECTIONS.find(section => section.id === id)?.href ?? MOVED[id] ?? null;
}


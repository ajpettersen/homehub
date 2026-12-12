import React, { useState } from "react";
import { Home, CalendarDays, Wrench, Droplets, Filter, Leaf, ChevronDown } from "lucide-react";
import { getLocalDateOnly } from "@/lib/dateOnly";

// Pieces shared by the Settings sections: the accordion card, colours, form shapes.

export const COLORS = [
  "#C1440E","#2D6A4F","#E07B39","#4A90D9","#9B59B6",
  "#E74C3C","#2ECC71","#F39C12","#1ABC9C","#E91E8C","#607D8B","#795548",
];
export const ROLES = ["parent", "child", "pet"] as const;
export const MANUAL_MEMBER_ROLES = ["child", "pet"] as const;
export type Role = typeof ROLES[number];

export const CATEGORIES = [
  { key: "seasonal",  label: "Seasonal",  Icon: CalendarDays, color: "text-orange-500",  bg: "bg-orange-50" },
  { key: "appliance", label: "Appliance", Icon: Wrench,       color: "text-blue-500",    bg: "bg-blue-50" },
  { key: "water",     label: "Water",     Icon: Droplets,     color: "text-cyan-500",    bg: "bg-cyan-50" },
  { key: "filter",    label: "Filter",    Icon: Filter,       color: "text-purple-500",  bg: "bg-purple-50" },
  { key: "yard",      label: "Yard",      Icon: Leaf,         color: "text-green-500",   bg: "bg-green-50" },
  { key: "cleaning",  label: "Cleaning",  Icon: Home,         color: "text-primary",     bg: "bg-primary/5" },
  { key: "other",     label: "Other",     Icon: Wrench,       color: "text-muted-foreground", bg: "bg-muted" },
] as const;

export function getCat(key: string) {
  return CATEGORIES.find(c => c.key === key) ?? CATEGORIES[CATEGORIES.length - 1];
}

export interface MemberFormState { name: string; role: Role; color: string; photoUrl: string; birthDate?: string; }
export interface PropertyFormState { name: string; address: string; type: "house" | "cabin"; }
export type NewPropertyFormState = PropertyFormState;
export interface TaskFormState {
  title: string;
  category: string;
  scheduleType: "recurring" | "one-time";
  frequencyDays: number;
  dueDate: string;
  description: string;
  assigneeId: string; // "" = anyone
}
export const defaultTaskForm = (): TaskFormState => ({
  title: "",
  category: "other",
  scheduleType: "recurring",
  frequencyDays: 30,
  dueDate: getLocalDateOnly(),
  description: "",
  assigneeId: "",
});

export function dateFromToday(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return getLocalDateOnly(date);
}

// ── Accordion section wrapper ─────────────────────────────────────────────────
/** True on a single Settings page, where every section is shown open as a plain card. */
export const SectionPageContext = React.createContext(false);

export function AccordionSection({
  icon, title, summary, defaultOpen = true, children, action,
}: {
  icon: React.ReactNode;
  title: string;
  summary?: React.ReactNode;
  defaultOpen?: boolean;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const flat = React.useContext(SectionPageContext);
  if (flat) {
    return (
      <section className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
        <div className="flex items-center gap-3.5 border-b border-border px-5 py-4">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">{icon}</div>
          <h2 className="min-w-0 flex-1 text-base font-bold text-foreground">{title}</h2>
          {action}
        </div>
        <div className="px-5 py-5">{children}</div>
      </section>
    );
  }
  return (
    <section className="border border-border rounded-2xl overflow-hidden bg-card shadow-sm">
      <div className="flex items-center hover:bg-muted/30 transition-colors">
        <button
          type="button"
          onClick={() => setOpen(v => !v)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-3.5 px-5 py-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
        >
          <div className="w-9 h-9 rounded-xl bg-primary/10 flex items-center justify-center text-primary shrink-0">
            {icon}
          </div>
          <div className="flex-1 min-w-0">
            <span className="font-bold text-base text-foreground">{title}</span>
            {summary && !open && (
              <div className="mt-0.5">{summary}</div>
            )}
          </div>
          <ChevronDown className={`w-4 h-4 text-muted-foreground shrink-0 transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
        </button>
        {action && <div className="pr-5" onClick={() => setOpen(true)}>{action}</div>}
      </div>

      {open && (
        <div className="border-t border-border px-5 py-5">
          {children}
        </div>
      )}
    </section>
  );
}

// ── ColorPicker ───────────────────────────────────────────────────────────────
export function ColorPicker({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {COLORS.map(c => (
        <button key={c} type="button" onClick={() => onChange(c)}
          className={`w-7 h-7 rounded-full border-2 transition-transform ${value === c ? "border-foreground scale-110 shadow-md" : "border-transparent hover:scale-105"}`}
          style={{ backgroundColor: c }} />
      ))}
    </div>
  );
}

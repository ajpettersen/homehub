import React, { useEffect, useState } from "react";
import { openingHome } from "@/lib/mainHome";
import { RowBones } from "@/components/brand/PageSkeleton";
import { personStyle } from "@/lib/personColors";
import { ConfirmActionDialog } from "@/components/ui/confirm-action-dialog";
import { NativeSelect } from "@/components/ui/native-select";
import {
  useGetMaintenanceTasks, getGetMaintenanceTasksQueryKey,
  useCompleteMaintenanceTask,
  useCreateMaintenanceTask,
  useUpdateMaintenanceTask,
  useDeleteMaintenanceTask,
  useGetProperties, getGetPropertiesQueryKey,
  useGetFamilyMembers, getGetFamilyMembersQueryKey,
  getGetDashboardQueryKey,
  useRecommendMaintenance,
  type CreateMaintenanceTaskInputCategory,
  type MaintenanceRecommendation,
} from "@workspace/api-client-react";
import { useActiveMember } from "@/context/ActiveMemberContext";
import { usePreferences } from "@/context/PreferencesContext";
import { useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2, Clock, AlertTriangle, Plus, Trash2, X, Check,
  TreePine, Home, CalendarDays, Repeat, Wrench, Droplets,
  Leaf, Filter, ChevronDown, ChevronUp, Sparkles, Loader2, Pencil, Car, Star
} from "lucide-react";
import { addDays, format, parseISO } from "date-fns";
import { daysUntilDate, dueDayLabel } from "@/lib/dueDayLabel";
import { getLocalDateOnly, getResolvedTimeZone } from "@/lib/dateOnly";
import { BulkAddMaintenance } from "@/components/maintenance/BulkAddMaintenance";
import { QuickSetupButton, QuickSetupCard, SHORT_LIST } from "@/components/home-setup/QuickSetupLinks";
import { RentalTurnovers } from "@/components/rentals/RentalTurnovers";
import { HomeCheckCard } from "@/components/home-check/HomeCheckCard";
import {
  SuppliesSection, SupplyDoneDialog, SupplySuggestionPrompt, TaskSupplyControls, supplyNotice,
} from "@/components/maintenance/MaintenanceSupplies";
import { SupplyApiError, suppliesApi, useMaintenanceSupplies, type SupplyUpdate } from "@/lib/maintenanceSupplies";
import { useKidJobs } from "@/lib/maintenanceKidJobs";
import { KidJobControls } from "@/components/maintenance/KidJobControls";
import { PersonAvatar } from "@/components/PersonAvatar";

// ── category config ────────────────────────────────────────────────────────────

const CATEGORIES = [
  { key: "seasonal",  label: "Seasonal",  Icon: CalendarDays, color: "text-orange-500" },
  { key: "appliance", label: "Appliance", Icon: Wrench,       color: "text-blue-500" },
  { key: "water",     label: "Water",     Icon: Droplets,     color: "text-cyan-500" },
  { key: "filter",    label: "Filter",    Icon: Filter,       color: "text-purple-500" },
  { key: "yard",      label: "Yard",      Icon: Leaf,         color: "text-green-500" },
  { key: "cleaning",  label: "Cleaning",  Icon: Home,         color: "text-primary" },
  // Cars: listed together under "Vehicles", not under whichever home they're filed at.
  { key: "vehicle",   label: "Vehicle",   Icon: Car,          color: "text-slate-500" },
  { key: "other",     label: "Other",     Icon: Wrench,       color: "text-muted-foreground" },
];

function getCategoryConfig(key: string) {
  return CATEGORIES.find(c => c.key === key) ?? CATEGORIES.find(c => c.key === "other")!;
}

/** The "Vehicles" list: not a home, every home's car tasks. */
const VEHICLES_VIEW = "vehicles";
function isVehicleTask(task: { category: string }): boolean {
  return task.category === "vehicle";
}

type AttentionTask = { id: string; title: string; propertyId: string; category: string; nextDueDate: string; isOverdue: boolean };

/** Overdue and due-soon tasks from every home, soonest first; five, then "Show all". */
function MaintenanceAttention({ tasks, placeName, placeKey, onOpenPlace, onComplete, busyId }: {
  tasks: AttentionTask[];
  placeName: (task: AttentionTask) => string;
  placeKey: (task: AttentionTask) => string;
  onOpenPlace: (key: string) => void;
  onComplete: (id: string) => void;
  busyId: string | null;
}) {
  const [showAll, setShowAll] = useState(false);
  const overdue = tasks.filter(t => t.isOverdue).length;
  const shown = showAll ? tasks : tasks.slice(0, 5);
  return (
    <section className="rounded-2xl border border-border bg-card p-4 shadow-sm" aria-labelledby="maintenance-attention-heading" data-testid="maintenance-attention">
      <h2 id="maintenance-attention-heading" className="flex flex-wrap items-center gap-x-2 text-sm font-bold text-foreground">
        Due soon / Overdue
        <span className="text-xs font-semibold text-muted-foreground">
          {overdue > 0 ? `${overdue} overdue · ` : ""}{tasks.length - overdue} due soon · all homes
        </span>
      </h2>
      <ul className="mt-2 divide-y divide-border">
        {shown.map(task => {
          const days = daysUntilDate(task.nextDueDate);
          return (
            <li key={task.id} className="flex items-center gap-3 py-1.5">
              <button
                type="button"
                onClick={() => onComplete(task.id)}
                disabled={busyId === task.id}
                aria-label={`Mark ${task.title} done`}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-primary/10 hover:text-primary disabled:opacity-50"
              >
                {busyId === task.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <span className="h-5 w-5 rounded-full border-2 border-current" aria-hidden="true" />}
              </button>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-foreground">{task.title}</p>
                <p className="text-xs">
                  <span className={task.isOverdue ? "font-bold text-destructive" : "font-semibold text-amber-600"}>
                    {task.isOverdue && days >= 0 ? "Overdue" : dueDayLabel(days)}
                  </span>
                  {" · "}
                  <button type="button" onClick={() => onOpenPlace(placeKey(task))} className="font-semibold text-muted-foreground hover:text-foreground hover:underline">
                    {placeName(task)}
                  </button>
                </p>
              </div>
            </li>
          );
        })}
      </ul>
      {tasks.length > 5 && (
        <button type="button" onClick={() => setShowAll(v => !v)} className="mt-1 min-h-11 text-sm font-bold text-primary hover:underline">
          {showAll ? "Show fewer" : `Show all ${tasks.length}`}
        </button>
      )}
    </section>
  );
}

// ── task card ─────────────────────────────────────────────────────────────────

function TaskCard({
  task,
  members,
  onComplete,
  onDelete,
  onEdit,
  onAssign,
  onDueDateChange,
  updatingDueDate,
  busy,
  supplyControls,
  kidJobControls,
  kidJobStars,
  suggestion,
}: {
  task: any;
  members: any[];
  onComplete: () => void;
  onDelete: () => void;
  onEdit: () => void;
  onAssign: (assigneeId: string | null) => void;
  onDueDateChange: (nextDueDate: string) => void;
  updatingDueDate: boolean;
  busy: boolean;
  /** "Uses supply" in the details (Maintenance → Supplies). */
  supplyControls?: React.ReactNode;
  /** "Kids can do this" in the details (parents only; components/maintenance/KidJobControls.tsx). */
  kidJobControls?: React.ReactNode;
  /** A kids' job's stars, shown beside the schedule (parents only). */
  kidJobStars?: number | null;
  /** "Count filters for this?" under the title. */
  suggestion?: React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const [dueDate, setDueDate] = useState(task.nextDueDate);
  const cat = getCategoryConfig(task.category);
  const CatIcon = cat.Icon;

  const daysUntil = daysUntilDate(task.nextDueDate);
  const overdue = task.isOverdue;
  const dueSoon = task.isDueSoon && !overdue;

  const urgencyBorder = overdue
    ? "border-destructive/40"
    : dueSoon
    ? "border-amber-400/60"
    : "border-border/60";

  const dueBadge = overdue
    ? <span className="text-xs font-bold text-destructive flex items-center gap-1"><AlertTriangle className="w-3 h-3" />{daysUntil < 0 ? dueDayLabel(daysUntil) : "Overdue"}</span>
    : dueSoon
    ? <span className="text-xs font-bold text-amber-600 flex items-center gap-1"><Clock className="w-3 h-3" />{dueDayLabel(daysUntil)}</span>
    : <span className="text-xs text-muted-foreground font-medium">Due {format(parseISO(task.nextDueDate), "MMM d")}</span>;

  return (
    <div className={`bg-card rounded-2xl border-2 ${urgencyBorder} overflow-hidden transition-all`}>
      <div
        className="flex items-start gap-3 p-4 cursor-pointer"
        onClick={() => setExpanded(e => !e)}
      >
        <div className={`w-9 h-9 rounded-xl bg-muted flex items-center justify-center shrink-0 ${cat.color}`}>
          <CatIcon className="w-4.5 h-4.5" />
        </div>

        <div className="flex-1 min-w-0">
          <p className="font-semibold text-sm text-foreground leading-snug">{task.title}</p>
          {/* Wraps whole pieces onto a second line on a phone, never a word at a time. */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1">
            {dueBadge}
            <span className="text-xs text-muted-foreground">
              {task.scheduleType === "one-time" ? "One-time task" : `Every ${task.frequencyDays}d`}
            </span>
            {kidJobStars != null && (
              // The app's star badge (Kids → Chores), so it reads as stars, not as another due-soon warning.
              // -my-0.5 keeps the row as tall as a task without one.
              <span className="-my-0.5 inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-amber-100 px-1.5 py-0.5 text-xs font-bold text-amber-800 dark:bg-amber-900/30 dark:text-amber-300" title="Kids can do this">
                Kids · <Star className="h-3 w-3" aria-hidden="true" />{kidJobStars}<span className="sr-only"> stars</span>
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {task.assigneeName && (
            <span data-testid={`avatar-assignee-${task.id}`} className="inline-flex shrink-0">
              <PersonAvatar name={task.assigneeName} color={task.assigneeColor} title={`Assigned to ${task.assigneeName}`} className="w-7 h-7 text-[11px] font-bold shadow-sm" decorative />
            </span>
          )}
          <button
            type="button"
            onClick={event => {
              event.stopPropagation();
              onEdit();
            }}
            disabled={busy}
            aria-label={`Edit ${task.title}`}
            title="Edit task"
            data-testid={`button-edit-maintenance-${task.id}`}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary disabled:cursor-wait disabled:opacity-50"
          >
            <Pencil className="h-4 w-4" />
          </button>
          <button
            onClick={e => { e.stopPropagation(); onComplete(); }}
            disabled={busy}
            className="w-8 h-8 flex items-center justify-center bg-primary/10 text-primary hover:bg-primary hover:text-primary-foreground rounded-lg transition-all disabled:cursor-wait disabled:opacity-50"
            title="Mark done"
          >
            <CheckCircle2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={event => {
              event.stopPropagation();
              setExpanded(current => !current);
            }}
            aria-expanded={expanded}
            aria-label={`${expanded ? "Hide" : "Show"} details for ${task.title}`}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {suggestion}

      {expanded && (
        <div className="border-t border-border/50 px-4 py-3 bg-muted/20 space-y-3">
          <div className="flex items-start justify-between gap-3">
            {task.description ? (
              <p className="text-sm text-foreground/80 leading-relaxed flex-1">{task.description}</p>
            ) : (
              <p className="text-sm text-muted-foreground italic flex-1">No notes.</p>
            )}
            <button
              onClick={e => { e.stopPropagation(); onDelete(); }}
              disabled={busy}
              className="w-7 h-7 flex items-center justify-center text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-lg transition-all shrink-0 disabled:cursor-wait disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>

          <div>
            <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1.5">Assign to</p>
            <div className="flex gap-1.5 flex-wrap" onClick={e => e.stopPropagation()}>
              <button
                onClick={() => onAssign(null)}
                disabled={busy}
                // 44 px tall on phones like "Kids can do this" below (components/maintenance/KidJobControls.tsx).
                className={`inline-flex min-h-11 items-center px-2.5 rounded-full text-xs font-bold border transition-all md:min-h-0 md:py-1 ${
                  !task.assigneeId
                    ? "bg-foreground text-background border-foreground"
                    : "border-border text-muted-foreground hover:border-foreground/40"
                }`}
              >
                Anyone
              </button>
              {members.map(m => {
                const active = task.assigneeId === m.id;
                return (
                  <button
                    key={m.id}
                    onClick={() => onAssign(m.id)}
                    disabled={busy}
                    data-testid={`button-assign-${task.id}-${m.id}`}
                    className={`inline-flex min-h-11 items-center px-2.5 rounded-full text-xs font-bold border transition-all md:min-h-0 md:py-1 ${
                      active ? "border-transparent shadow-sm" : "border-border text-muted-foreground hover:border-foreground/40"
                    }`}
                    style={active ? personStyle(m.color) : undefined}
                  >
                    {m.name}
                  </button>
                );
              })}
            </div>
          </div>

          {supplyControls}

          {kidJobControls}

          <div onClick={e => e.stopPropagation()}>
            <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-1.5">Next due date</p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                value={dueDate}
                 disabled={updatingDueDate || busy}
                aria-label={`Next due date for ${task.title}`}
                onChange={event => {
                  const nextDueDate = event.target.value;
                  setDueDate(nextDueDate);
                  if (nextDueDate) onDueDateChange(nextDueDate);
                }}
                className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-bold focus:outline-none focus:border-primary disabled:opacity-50"
              />
              <button
                type="button"
                 disabled={updatingDueDate || busy}
                onClick={() => {
                  const nextDueDate = getLocalDateOnly(addDays(new Date(), 1));
                  setDueDate(nextDueDate);
                  onDueDateChange(nextDueDate);
                }}
                className="rounded-lg border border-border px-2.5 py-1.5 text-xs font-bold hover:border-primary disabled:opacity-50"
              >
                Tomorrow
              </button>
              <button
                type="button"
                 disabled={updatingDueDate || busy}
                onClick={() => {
                  const nextDueDate = getLocalDateOnly(addDays(new Date(), 7));
                  setDueDate(nextDueDate);
                  onDueDateChange(nextDueDate);
                }}
                className="rounded-lg border border-border px-2.5 py-1.5 text-xs font-bold hover:border-primary disabled:opacity-50"
              >
                Next week
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── add task form ─────────────────────────────────────────────────────────────

function AddTaskForm({
  properties,
  members,
  onSubmit,
  onCancel,
  saving,
  defaultPropertyId,
  defaultCategory,
  initialTask,
  error,
}: {
  properties: any[];
  members: any[];
  onSubmit: (data: any) => void;
  onCancel: () => void;
  saving: boolean;
  defaultPropertyId?: string;
  defaultCategory?: string;
  initialTask?: any;
  error?: string | null;
}) {
  const editing = Boolean(initialTask);
  const [title, setTitle] = useState(initialTask?.title ?? "");
  const [propertyId, setPropertyId] = useState(initialTask?.propertyId ?? defaultPropertyId ?? properties[0]?.id ?? "");
  const [category, setCategory] = useState(initialTask?.category ?? defaultCategory ?? "other");
  const [assigneeId, setAssigneeId] = useState(initialTask?.assigneeId ?? "");
  const [scheduleType, setScheduleType] = useState<"recurring" | "one-time">(initialTask?.scheduleType ?? "recurring");
  const [freqDays, setFreqDays] = useState(String(initialTask?.frequencyDays ?? 30));
  const [description, setDescription] = useState(initialTask?.description ?? "");
  const [startDate, setStartDate] = useState(
    initialTask?.scheduleType === "recurring"
      ? initialTask.startDate ?? initialTask.nextDueDate ?? getLocalDateOnly()
      : getLocalDateOnly(),
  );
  const [dueDate, setDueDate] = useState(
    initialTask?.scheduleType === "one-time"
      ? initialTask.nextDueDate ?? getLocalDateOnly()
      : getLocalDateOnly(),
  );

  const handle = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !propertyId) return;
    const today = getLocalDateOnly();
    onSubmit({
      title: title.trim(),
      description: description || null,
      propertyId,
      category,
      assigneeId: assigneeId || null,
      scheduleType,
      frequencyDays: scheduleType === "recurring" ? parseInt(freqDays) || 30 : undefined,
      startDate: scheduleType === "recurring" ? startDate || null : null,
      nextDueDate: scheduleType === "one-time" ? dueDate : today,
    });
  };

  return (
    <form onSubmit={handle} className="bg-card border-2 border-primary/20 rounded-2xl p-5 space-y-4 shadow-md">
      {editing && (
        <div>
          <p className="font-serif text-xl font-bold">Edit maintenance task</p>
          <p className="mt-0.5 text-sm text-muted-foreground">Update its details and schedule, then save your changes.</p>
        </div>
      )}
      <div>
        <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1 block">Task Name</label>
        <input
          autoFocus
          required
          value={title}
          onChange={e => setTitle(e.target.value)}
          className="w-full bg-background border-2 border-border rounded-xl px-4 py-2.5 font-medium focus:outline-none focus:border-primary"
          placeholder="e.g. Pump septic tank"
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1 block">Property</label>
          <NativeSelect
            value={propertyId}
            onChange={e => setPropertyId(e.target.value)}
            disabled={editing}
            className="w-full border-2 border-border font-medium"
          >
            {properties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </NativeSelect>
        </div>
        <div>
          <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1 block">Category</label>
          <NativeSelect
            value={category}
            onChange={e => setCategory(e.target.value)}
            className="w-full border-2 border-border font-medium"
          >
            {CATEGORIES.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
          </NativeSelect>
        </div>
      </div>

      <div>
        <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1 block">Assign to</label>
        <div className="flex gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => setAssigneeId("")}
            className={`px-3 py-1.5 rounded-full text-xs font-bold border-2 transition-all ${
              !assigneeId ? "bg-foreground text-background border-foreground" : "border-border text-muted-foreground hover:border-foreground/40"
            }`}
          >
            Anyone
          </button>
          {members.map(m => {
            const active = assigneeId === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setAssigneeId(m.id)}
                data-testid={`button-form-assign-${m.id}`}
                className={`px-3 py-1.5 rounded-full text-xs font-bold border-2 transition-all ${
                  active ? "border-transparent shadow-sm" : "border-border text-muted-foreground hover:border-foreground/40"
                }`}
                style={active ? personStyle(m.color) : undefined}
              >
                {m.name}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1 block">Schedule</label>
        <div className="grid grid-cols-2 gap-2">
          {[
            { value: "recurring", label: "Repeat" },
            { value: "one-time", label: "One time" },
          ].map(option => (
            <button
              key={option.value}
              type="button"
              onClick={() => setScheduleType(option.value as "recurring" | "one-time")}
              className={`rounded-xl border-2 px-3 py-2.5 text-sm font-bold transition-colors ${
                scheduleType === option.value
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border text-muted-foreground hover:border-primary/40"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1 block">
            {scheduleType === "recurring" ? "Repeat every (days)" : "Due date"}
          </label>
          {scheduleType === "recurring" ? (
          <input
            type="number"
            min="1"
            value={freqDays}
            onChange={e => setFreqDays(e.target.value)}
            className="w-full bg-background border-2 border-border rounded-xl px-3 py-2.5 text-sm font-medium focus:outline-none focus:border-primary"
          />
          ) : (
            <input
              type="date"
              required
              value={dueDate}
              onChange={e => setDueDate(e.target.value)}
              className="w-full bg-background border-2 border-border rounded-xl px-3 py-2.5 text-sm font-medium focus:outline-none focus:border-primary"
            />
          )}
        </div>
        {scheduleType === "recurring" && (
          <div>
            <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1 block">Anchor date (optional)</label>
            <input
              type="date"
              value={startDate}
              onChange={e => setStartDate(e.target.value)}
              className="w-full bg-background border-2 border-border rounded-xl px-3 py-2.5 text-sm font-medium focus:outline-none focus:border-primary"
            />
          </div>
        )}
      </div>

      <div>
        <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1 block">Notes (optional)</label>
        <input
          value={description}
          onChange={e => setDescription(e.target.value)}
          className="w-full bg-background border-2 border-border rounded-xl px-4 py-2.5 text-sm font-medium focus:outline-none focus:border-primary"
          placeholder="Any details…"
        />
      </div>

      {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}

      <div className="flex gap-3 pt-1">
        <button type="button" onClick={onCancel} className="flex-1 py-2.5 font-bold rounded-xl border-2 border-border hover:bg-muted transition-colors flex items-center justify-center gap-2">
          <X className="w-4 h-4" /> Cancel
        </button>
        <button type="submit" disabled={saving} className="flex-1 py-2.5 font-bold rounded-xl bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 shadow-md shadow-primary/20 flex items-center justify-center gap-2">
          <Check className="w-4 h-4" /> {saving ? "Saving…" : editing ? "Save Changes" : "Add Task"}
        </button>
      </div>
    </form>
  );
}

export type EditableMaintenanceRecommendation = MaintenanceRecommendation & {
  canonicalKey: string;
  selected: boolean;
  title: string;
  frequencyDays: number;
};

export interface MaintenanceSuggestionsProps {
  property: any;
  timezone: string;
  onClose: () => void;
  onCreated: () => Promise<unknown>;
}

export function MaintenanceSuggestions({
  property,
  timezone,
  onClose,
  onCreated,
}: MaintenanceSuggestionsProps) {
  const recommend = useRecommendMaintenance();
  const createTask = useCreateMaintenanceTask();
  const [items, setItems] = useState<EditableMaintenanceRecommendation[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  useEffect(() => {
    recommend.mutate(
      { data: { propertyId: property.id } },
      {
        onSuccess: data => setItems(data.recommendations.map(item => ({
          ...item,
          selected: true,
          frequencyDays: item.defaultFrequencyDays,
        }))),
      },
    );
  }, [property.id]);

  const selected = items.filter(item => item.selected && Number.isInteger(item.frequencyDays) && item.frequencyDays > 0 && item.frequencyDays <= 3650);
  const addSelected = async () => {
    if (submitting || selected.length === 0) return;
    const submission = selected.map(item => ({ ...item }));
    setSubmitting(true);
    setResult(null);
    try {
      const today = getLocalDateOnly();
      const results = await Promise.allSettled(submission.map(item => createTask.mutateAsync({
        data: {
          title: item.title,
          description: item.description ?? null,
          propertyId: property.id,
          category: item.category as CreateMaintenanceTaskInputCategory,
          scheduleType: "recurring",
          frequencyDays: item.frequencyDays,
          startDate: today,
          timezone,
          canonicalKey: item.canonicalKey,
        },
      })));
      const added = results.filter(item => item.status === "fulfilled").length;
      const failed = results.length - added;
      if (added > 0) await onCreated();
      const successfulTitles = new Set(submission.filter((_, index) => results[index]?.status === "fulfilled").map(item => item.title));
      // Remove only the snapshot items that succeeded. Failed snapshot items
      // stay intact for an explicit retry; unrelated live selections remain.
      setItems(current => current.filter(item => !successfulTitles.has(item.title)));
      const rejected = results.find((item): item is PromiseRejectedResult => item.status === "rejected");
      setResult(failed === 0
        ? `${added} maintenance task${added === 1 ? "" : "s"} added successfully.`
        : `${added} added; ${failed} could not be added. ${rejected?.reason instanceof Error ? rejected.reason.message : "The remaining items are ready to retry."}`);
    } catch {
      setResult("The selected tasks could not be added. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/40 p-4" role="presentation" onMouseDown={event => {
      if (event.target === event.currentTarget && !submitting) onClose();
    }}>
      <section role="dialog" aria-modal="true" aria-labelledby="maintenance-suggestions-title" className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-border p-5">
          <div>
            <h2 id="maintenance-suggestions-title" className="font-serif text-2xl font-bold">Suggested maintenance</h2>
            <p className="mt-1 text-sm text-muted-foreground">Choose recurring tasks for {property.name} and adjust how often they repeat.</p>
          </div>
          <button type="button" onClick={onClose} disabled={submitting} aria-label="Close suggestions" className="rounded-lg p-2 text-muted-foreground hover:bg-muted disabled:opacity-50">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5">
          {recommend.isPending ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm font-medium text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /> Creating practical ideas…</div>
          ) : recommend.isError ? (
            <div className="py-12 text-center">
              <p className="font-bold text-destructive">Suggestions could not be loaded.</p>
              <button type="button" disabled={submitting} onClick={() => recommend.mutate({ data: { propertyId: property.id } }, { onSuccess: data => setItems(data.recommendations.map(item => ({ ...item, selected: true, frequencyDays: item.defaultFrequencyDays }))) })} className="mt-3 rounded-xl border border-border px-4 py-2 text-sm font-bold hover:bg-muted disabled:opacity-50">Try again</button>
            </div>
          ) : items.length === 0 ? (
            <p className="py-16 text-center text-sm text-muted-foreground">{result ?? "No new maintenance ideas were found. Your current tasks may already cover the essentials."}</p>
          ) : (
            <div className="space-y-3">
              {items.map((item, index) => {
                const category = getCategoryConfig(item.category);
                return (
                  <div key={`${item.title}-${index}`} className={`rounded-xl border p-4 transition-colors ${item.selected ? "border-primary/40 bg-primary/5" : "border-border opacity-70"}`}>
                    <div className="flex items-start gap-3">
                      <input type="checkbox" disabled={submitting} checked={item.selected} aria-label={`Select ${item.title}`} onChange={event => setItems(current => current.map((value, i) => i === index ? { ...value, selected: event.target.checked } : value))} className="mt-1 h-4 w-4 accent-primary disabled:cursor-not-allowed" />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            aria-label={`Title for ${item.title}`}
                            disabled={submitting}
                            value={item.title}
                            onChange={event => setItems(current => current.map((value, i) => i === index ? { ...value, title: event.target.value } : value))}
                            className="min-w-0 flex-1 bg-transparent font-bold focus:outline-none focus:ring-1 focus:ring-primary"
                          />
                          <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-bold uppercase text-muted-foreground">{category.label}</span>
                        </div>
                        {item.description && <p className="mt-1 text-sm text-foreground/80">{item.description}</p>}
                        <p className="mt-1.5 text-xs text-muted-foreground">{item.reason}</p>
                        {item.selected && (
                          <div className="mt-3 flex flex-wrap items-center gap-2">
                            <label htmlFor={`frequency-${index}`} className="text-xs font-bold">Repeat every</label>
                            <input id={`frequency-${index}`} disabled={submitting} type="number" min={1} max={3650} value={item.frequencyDays} onChange={event => setItems(current => current.map((value, i) => i === index ? { ...value, frequencyDays: Number(event.target.value) } : value))} className="w-20 rounded-lg border border-border bg-background px-2 py-1.5 text-sm font-bold disabled:cursor-not-allowed" />
                            <span className="text-xs text-muted-foreground">days</span>
                            {[30, 90, 180, 365].map(days => <button key={days} disabled={submitting} type="button" onClick={() => setItems(current => current.map((value, i) => i === index ? { ...value, frequencyDays: days } : value))} className="rounded-lg border border-border px-2 py-1 text-[11px] font-bold hover:border-primary disabled:cursor-not-allowed">{days === 365 ? "Yearly" : days === 180 ? "6 months" : days === 90 ? "3 months" : "Monthly"}</button>)}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {result && items.length > 0 && <p className="mt-4 rounded-xl bg-muted p-3 text-sm font-medium" role="status">{result}</p>}
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-border p-5">
          <span className="text-sm text-muted-foreground">{selected.length} selected</span>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} disabled={submitting} className="rounded-xl border border-border px-4 py-2 text-sm font-bold hover:bg-muted disabled:opacity-50">Close</button>
            <button type="button" onClick={addSelected} disabled={submitting || selected.length === 0} className="flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-bold text-primary-foreground disabled:opacity-50">
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}{submitting ? "Adding…" : "Add selected tasks"}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

// ── main page ─────────────────────────────────────────────────────────────────

export default function Properties({ isEmbedded }: { isEmbedded?: boolean }) {
  const queryClient = useQueryClient();
  const { activeMember } = useActiveMember();
  const isParent = activeMember?.role === "parent";
  const { preferences } = usePreferences();
  const timezone = getResolvedTimeZone();
  const maintenanceQuery = { timezone };


  const { data: tasks, isLoading, isError: tasksFailed, refetch: retryTasks } = useGetMaintenanceTasks(maintenanceQuery, { query: { queryKey: getGetMaintenanceTasksQueryKey(maintenanceQuery), retry: false } });
  const { data: properties, isError: propertiesFailed, refetch: retryProperties } = useGetProperties({ query: { queryKey: getGetPropertiesQueryKey(), retry: false } });
  const { data: members } = useGetFamilyMembers({ query: { queryKey: getGetFamilyMembersQueryKey() } });

  const completeTask = useCompleteMaintenanceTask();
  const createTask = useCreateMaintenanceTask();
  const updateTask = useUpdateMaintenanceTask();
  const deleteTask = useDeleteMaintenanceTask();

  // `?property=<id>` (Home's rental cleaning line) opens that property.
  const [activePropertyId, setActivePropertyId] = useState(() => new URLSearchParams(window.location.search).get("property") ?? preferences.tabs.properties.defaultProperty);
  const [adding, setAdding] = useState(false);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [bulkAdding, setBulkAdding] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [updatingDueDateId, setUpdatingDueDateId] = useState<string | null>(null);
  const [pendingTaskId, setPendingTaskId] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");
  const [deletingTask, setDeletingTask] = useState<{ id: string; title: string } | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const supplies = useMaintenanceSupplies();
  const kidJobs = useKidJobs(isParent);
  // Marking a task that uses a supply done asks "how many now?" first.
  const [countingTask, setCountingTask] = useState<{ id: string; title: string } | null>(null);
  const [countPending, setCountPending] = useState(false);
  const [countError, setCountError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 10000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const linkFor = (taskId: string) => {
    const link = supplies.data?.links.find(l => l.taskId === taskId);
    const supply = link ? supplies.data?.supplies.find(s => s.id === link.supplyId) : undefined;
    return link && supply ? { link, supply } : null;
  };

  const invalidate = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: getGetMaintenanceTasksQueryKey(maintenanceQuery) }),
    queryClient.invalidateQueries({ queryKey: getGetDashboardQueryKey() }),
    // New or renamed tasks can bring a "count filters for this?" suggestion.
    supplies.reload(),
    // A task done, moved or deleted moves its kids' job with it.
    kidJobs.reload(),
  ]);

  const handleComplete = (id: string) => {
    if (completeTask.isPending) return;
    setActionError("");
    const task = tasks?.find(candidate => candidate.id === id);
    if (task && linkFor(id)) {
      setCountError(null);
      setCountingTask({ id, title: task.title });
      return;
    }
    setPendingTaskId(id);
    completeTask.mutate(
      { id, data: { completedBy: activeMember?.name ?? "Someone", completedOn: getLocalDateOnly(), timezone } },
      {
        onSuccess: invalidate,
        onError: (err) => setActionError((err as any)?.data?.error || "Could not complete that maintenance task. Please try again."),
        onSettled: () => setPendingTaskId(null),
      }
    );
  };

  /** Done from the "how many now?" dialog: count null is Skip. */
  const completeWithCount = async (count: number | null) => {
    if (!countingTask || countPending) return;
    setCountPending(true);
    setCountError(null);
    setPendingTaskId(countingTask.id);
    try {
      const result = await suppliesApi<{ supplyUpdate?: SupplyUpdate }>(`/maintenance-tasks/${countingTask.id}/complete`, {
        method: "POST",
        body: {
          completedBy: activeMember?.name ?? "Someone",
          completedOn: getLocalDateOnly(),
          timezone,
          ...(count !== null && { supplyCount: count }),
        },
      });
      setCountingTask(null);
      const text = supplyNotice(result.supplyUpdate);
      if (text) setNotice(text);
      await invalidate();
    } catch (err) {
      setCountError(err instanceof SupplyApiError ? err.message : "Could not complete that maintenance task. Please try again.");
    } finally {
      setCountPending(false);
      setPendingTaskId(null);
    }
  };

  const handleDelete = (id: string, title: string) => {
    setDeletingTask({ id, title });
    setDeleteError(null);
  };

  const performDelete = () => {
    if (!deletingTask || deleteTask.isPending) return;
    setPendingTaskId(deletingTask.id);
    deleteTask.mutate({ id: deletingTask.id }, {
      onSuccess: () => {
        invalidate();
        setDeletingTask(null);
      },
      onError: (err) => setDeleteError((err as any)?.data?.error || "Could not remove that maintenance task. Please try again."),
      onSettled: () => setPendingTaskId(null),
    });
  };

  const handleCreate = (data: any) => {
    setActionError("");
    createTask.mutate({ data: { ...data, ...(data.scheduleType === "recurring" && { timezone }) } }, {
      onSuccess: () => { setAdding(false); invalidate(); },
      onError: (err) => setActionError((err as any)?.data?.error || "Could not create that maintenance task. Please try again."),
    });
  };

  const handleEdit = (task: any, data: any) => {
    if (updateTask.isPending) return;
    setActionError("");
    setPendingTaskId(task.id);
    updateTask.mutate(
      {
        id: task.id,
        data: {
          title: data.title,
          category: data.category,
          scheduleType: data.scheduleType,
          frequencyDays: data.scheduleType === "recurring" ? data.frequencyDays : undefined,
          startDate: data.scheduleType === "recurring" ? data.startDate : null,
          nextDueDate: data.scheduleType === "one-time" ? data.nextDueDate : undefined,
          description: data.description || null,
          assigneeId: data.assigneeId || null,
          ...(data.scheduleType === "recurring" && { timezone }),
        },
      },
      {
        onSuccess: () => {
          setEditingTaskId(null);
          void invalidate();
        },
        onError: (err) => setActionError((err as any)?.data?.error || "Could not update that maintenance task. Please try again."),
        onSettled: () => setPendingTaskId(null),
      },
    );
  };

  const handleAssign = (id: string, assigneeId: string | null) => {
    if (updateTask.isPending) return;
    setActionError("");
    setPendingTaskId(id);
    const task = tasks?.find(candidate => candidate.id === id);
    updateTask.mutate(
      {
        id,
        data: {
          assigneeId,
          ...(task?.scheduleType === "recurring" && { timezone }),
        },
      },
      {
        onSuccess: invalidate,
        onError: (err) => setActionError((err as any)?.data?.error || "Could not change the assignment. Please try again."),
        onSettled: () => setPendingTaskId(null),
      },
    );
  };

  const handleDueDateChange = (task: any, nextDueDate: string) => {
    if (updateTask.isPending) return;
    setActionError("");
    setUpdatingDueDateId(task.id);
    updateTask.mutate(
      {
        id: task.id,
        data: {
          nextDueDate,
          ...(task.scheduleType === "recurring" && { timezone }),
        },
      },
      {
        onSuccess: invalidate,
        onError: (err) => setActionError((err as any)?.data?.error || "Could not change the due date. Please try again."),
        onSettled: () => setUpdatingDueDateId(null),
      },
    );
  };

  // A link's or Settings' home by id; otherwise the main house (lib/mainHome.ts).
  // "Vehicles" isn't a home: it lists every home's car tasks, and new tasks
  // there are filed at the main house.
  const viewingVehicles = activePropertyId === VEHICLES_VIEW;
  const currentProperty = openingHome(properties, viewingVehicles ? null : activePropertyId);
  const vehicleTasks = (tasks ?? []).filter(isVehicleTask);
  const showVehiclesTab = vehicleTasks.length > 0 || viewingVehicles;
  // A short list gets the bigger "Quick setup" card instead of the button.
  const shortList = !viewingVehicles && !isLoading && (tasks ?? []).filter(task => task.propertyId === currentProperty?.id).length < SHORT_LIST;

  const propertyTasks = viewingVehicles
    ? vehicleTasks
    : (tasks ?? []).filter(t => t.propertyId === currentProperty?.id && !isVehicleTask(t));
  // Overdue and due soon across every home and the cars, for the card on top.
  const attention = [...(tasks ?? [])]
    .filter(t => t.isOverdue || t.isDueSoon)
    .sort((a, b) => a.nextDueDate.localeCompare(b.nextDueDate));
  const placeName = (task: { propertyId: string; category: string }) =>
    isVehicleTask(task) ? "Vehicles" : (properties ?? []).find(p => p.id === task.propertyId)?.name ?? "";
  const openPlace = (key: string) => { setActivePropertyId(key); setCategoryFilter("all"); setAdding(false); setEditingTaskId(null); };

  const filteredTasks = categoryFilter === "all"
    ? propertyTasks
    : propertyTasks.filter(t => t.category === categoryFilter);

  const overdue = filteredTasks.filter(t => t.isOverdue);
  const dueSoon = filteredTasks.filter(t => t.isDueSoon && !t.isOverdue);
  const upcoming = filteredTasks.filter(t => !t.isOverdue && !t.isDueSoon);

  const usedCategories = [...new Set(propertyTasks.map(t => t.category))];

  const renderTask = (task: any) => {
    if (editingTaskId === task.id) {
      return (
        <AddTaskForm
          key={task.id}
          properties={properties ?? []}
          members={members ?? []}
          defaultPropertyId={task.propertyId}
          initialTask={task}
          onSubmit={data => handleEdit(task, data)}
          onCancel={() => {
            setEditingTaskId(null);
            setActionError("");
          }}
          saving={updateTask.isPending}
          error={actionError}
        />
      );
    }

    return (
      <TaskCard
        key={task.id}
        task={task}
        members={members ?? []}
        onComplete={() => handleComplete(task.id)}
        onDelete={() => handleDelete(task.id, task.title)}
        onEdit={() => {
          setEditingTaskId(task.id);
          setAdding(false);
          setActionError("");
        }}
        onAssign={assigneeId => handleAssign(task.id, assigneeId)}
        onDueDateChange={date => handleDueDateChange(task, date)}
        updatingDueDate={updatingDueDateId === task.id}
        busy={pendingTaskId === task.id}
        supplyControls={<TaskSupplyControls taskId={task.id} propertyId={task.propertyId} data={supplies.data} reload={supplies.reload} />}
        kidJobStars={kidJobs.jobs?.get(String(task.id))?.points ?? null}
        kidJobControls={isParent && (kidJobs.jobs || kidJobs.notReady) ? (
          <KidJobControls
            taskId={String(task.id)}
            job={kidJobs.jobs?.get(String(task.id))}
            kids={(members ?? []).filter(m => m.role === "child")}
            notReady={kidJobs.notReady}
            reload={kidJobs.reload}
          />
        ) : null}
        suggestion={(() => {
          const offer = supplies.data?.suggestions.find(s => s.taskId === task.id);
          return offer ? <SupplySuggestionPrompt suggestion={offer} propertyId={task.propertyId} reload={supplies.reload} /> : null;
        })()}
      />
    );
  };

  if (tasksFailed || propertiesFailed || (!isLoading && (!tasks || !properties))) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center rounded-3xl border-2 border-dashed border-destructive/30 bg-card px-5 py-12 text-center" role="alert">
        <AlertTriangle className="mb-3 h-10 w-10 text-destructive" />
        <h1 className="font-serif text-2xl font-bold">Properties couldn’t load</h1>
        <p className="mt-2 text-sm text-muted-foreground">Check your connection and try again.</p>
        <button
          type="button"
          className="mt-5 min-h-11 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground"
          onClick={() => void Promise.all([retryTasks(), retryProperties()])}
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className={`space-y-6 ${!isEmbedded ? "animate-in fade-in duration-300" : ""}`}>
      {/* Floats at the bottom: whoever tapped is scrolled down to the task or supply. */}
      {notice && (
        <div className="fixed inset-x-3 bottom-[calc(var(--phone-tab-bar)+0.5rem)] z-50 mx-auto flex max-w-md items-start justify-between gap-3 rounded-xl border border-primary/30 bg-card px-4 py-3 text-sm font-medium shadow-lg md:bottom-6" role="status" data-testid="supply-notice">
          <span>{notice}</span>
          <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)} className="-m-2 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted"><X className="h-4 w-4" /></button>
        </div>
      )}
      {actionError && !adding && !editingTaskId && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm font-medium text-destructive" role="alert">
          {actionError}
        </div>
      )}
      {/* Header */}
      {!isEmbedded && (
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="font-serif text-4xl md:text-5xl font-bold text-foreground tracking-tight">Properties</h1>
            <p className="text-muted-foreground mt-1 font-medium">Maintenance schedules for your properties</p>
          </div>
        </div>
      )}

      {/* Due soon / Overdue across every home and the cars, so nothing waits
          behind a tab. A row's place opens that home's list. */}
      {!isLoading && attention.length > 0 && (
        <MaintenanceAttention
          tasks={attention}
          placeName={placeName}
          placeKey={task => (isVehicleTask(task) ? VEHICLES_VIEW : task.propertyId)}
          onOpenPlace={openPlace}
          onComplete={handleComplete}
          busyId={pendingTaskId}
        />
      )}

      {/* Property tabs and Actions: one row when they fit; otherwise the
          actions move under the properties as a group. Names never break,
          and a long list of properties scrolls sideways instead of wrapping. */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="-m-1 flex min-w-0 max-w-[calc(100%+0.5rem)] gap-2 overflow-x-auto p-1">
          {(properties ?? []).map(prop => {
            const key = prop.id;
            const label = prop.name;
            const propTasks = (tasks ?? []).filter(t => t.propertyId === prop?.id && !isVehicleTask(t));
            const urgent = propTasks.filter(t => t.isOverdue || t.isDueSoon).length;
            return (
              <button
                key={key}
                onClick={() => openPlace(key)}
                aria-pressed={!viewingVehicles && currentProperty?.id === key}
                className={`flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap px-4 py-2 rounded-xl font-bold text-sm transition-all border-2 ${
                  !viewingVehicles && currentProperty?.id === key
                    ? "bg-card border-primary/40 text-foreground shadow-md"
                    : "border-border text-muted-foreground hover:border-border/80 hover:text-foreground"
                }`}
              >
                {label}
                {urgent > 0 && (
                  <span className="w-5 h-5 shrink-0 rounded-full bg-amber-500 text-white text-xs font-bold flex items-center justify-center">
                    {urgent}
                  </span>
                )}
              </button>
            );
          })}
          {showVehiclesTab && (() => {
            const urgent = vehicleTasks.filter(t => t.isOverdue || t.isDueSoon).length;
            return (
              <button
                key={VEHICLES_VIEW}
                onClick={() => openPlace(VEHICLES_VIEW)}
                aria-pressed={viewingVehicles}
                data-testid="maintenance-vehicles-tab"
                className={`flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap px-4 py-2 rounded-xl font-bold text-sm transition-all border-2 ${
                  viewingVehicles
                    ? "bg-card border-primary/40 text-foreground shadow-md"
                    : "border-border text-muted-foreground hover:border-border/80 hover:text-foreground"
                }`}
              >
                <Car className="h-4 w-4 shrink-0" aria-hidden="true" /> Vehicles
                {urgent > 0 && (
                  <span className="w-5 h-5 shrink-0 rounded-full bg-amber-500 text-white text-xs font-bold flex items-center justify-center">
                    {urgent}
                  </span>
                )}
              </button>
            );
          })()}
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          {isParent && currentProperty && !shortList && <QuickSetupButton part="home" propertyId={currentProperty.id} />}
          {currentProperty && !viewingVehicles && <button onClick={() => setSuggesting(true)} className="flex min-h-11 grow items-center justify-center gap-2 whitespace-nowrap rounded-xl border-2 border-primary/30 bg-primary/5 px-3.5 py-2 text-sm font-bold text-primary hover:bg-primary/10"><Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" /> Suggest maintenance</button>}
          {currentProperty && !viewingVehicles && <button onClick={() => setBulkAdding(true)} className="flex min-h-11 grow items-center justify-center gap-2 whitespace-nowrap rounded-xl border-2 border-border px-3.5 py-2 text-sm font-bold hover:bg-muted"><Plus className="h-4 w-4 shrink-0" aria-hidden="true" /> Add many</button>}
          {!adding && <button onClick={() => setAdding(true)} className="flex min-h-11 grow items-center justify-center gap-2 whitespace-nowrap px-3.5 py-2 rounded-xl bg-foreground text-background text-sm font-bold hover:bg-foreground/90 transition-colors shadow-md"><Plus className="h-4 w-4 shrink-0" aria-hidden="true" /> Add Task</button>}
        </div>
      </div>

      {bulkAdding && currentProperty && <BulkAddMaintenance property={currentProperty} timezone={timezone} onClose={() => setBulkAdding(false)} onCreated={invalidate} />}
      {suggesting && currentProperty && <MaintenanceSuggestions property={currentProperty} timezone={timezone} onClose={() => setSuggesting(false)} onCreated={invalidate} />}
      {isParent && currentProperty && shortList && !adding && !bulkAdding && !suggesting && <QuickSetupCard part="home" propertyId={currentProperty.id} />}

      {/* Add form */}
      {adding && (
        <AddTaskForm
          properties={properties ?? []}
          members={members ?? []}
          defaultPropertyId={currentProperty?.id}
          defaultCategory={viewingVehicles ? "vehicle" : undefined}
          onSubmit={handleCreate}
          onCancel={() => setAdding(false)}
          saving={createTask.isPending}
          error={actionError}
        />
      )}

      <ConfirmActionDialog
        open={!!deletingTask}
        onOpenChange={(isOpen) => {
          if (!isOpen && !deleteTask.isPending) setDeletingTask(null);
        }}
        title="Remove Task"
        description={`Remove "${deletingTask?.title}"?`}
        confirmLabel="Remove"
        destructive={true}
        pending={deleteTask.isPending}
        error={deleteError}
        onConfirm={performDelete}
      />

      {currentProperty && !viewingVehicles && <RentalTurnovers property={currentProperty} />}

      {currentProperty && !viewingVehicles && <HomeCheckCard property={currentProperty} />}

      {/* Category filter chips */}
      {usedCategories.length > 1 && (
        <div className="flex gap-2 flex-wrap">
          <button
            onClick={() => setCategoryFilter("all")}
            className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all border ${categoryFilter === "all" ? "bg-foreground text-background border-foreground" : "border-border text-muted-foreground hover:border-foreground/40"}`}
          >
            All
          </button>
          {usedCategories.map(cat => {
            const config = getCategoryConfig(cat);
            return (
              <button
                key={cat}
                onClick={() => setCategoryFilter(cat)}
                className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all border capitalize ${categoryFilter === cat ? "bg-foreground text-background border-foreground" : "border-border text-muted-foreground hover:border-foreground/40"}`}
              >
                {config.label}
              </button>
            );
          })}
        </div>
      )}

      {/* Tasks */}
      {isLoading ? (
        <div className="space-y-3">
          <RowBones rows={5} />
        </div>
      ) : filteredTasks.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 border-2 border-dashed border-border rounded-3xl bg-card text-center px-4">
          <TreePine className="w-12 h-12 text-primary/30 mb-3" />
          <p className="font-serif font-bold text-xl mb-1">No tasks yet</p>
          <p className="text-muted-foreground text-sm">{viewingVehicles ? "Car tasks (category Vehicle) show here, from every home." : `Add your first maintenance task for ${currentProperty?.name ?? "this property"}.`}</p>
        </div>
      ) : (
        <div className="space-y-6">
          {overdue.length > 0 && (
            <section>
              <h2 className="text-xs font-bold text-destructive uppercase tracking-wider mb-3 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" /> Overdue ({overdue.length})
              </h2>
              <div className="space-y-2">
                {overdue.map(renderTask)}
              </div>
            </section>
          )}

          {dueSoon.length > 0 && (
            <section>
              <h2 className="text-xs font-bold text-amber-600 uppercase tracking-wider mb-3 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5" /> Coming Up ({dueSoon.length})
              </h2>
              <div className="space-y-2">
                {dueSoon.map(renderTask)}
              </div>
            </section>
          )}

          {upcoming.length > 0 && (
            <section>
              <h2 className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-3">
                Scheduled ({upcoming.length})
              </h2>
              <div className="space-y-2">
                {upcoming.map(renderTask)}
              </div>
            </section>
          )}
        </div>
      )}

      {currentProperty && !viewingVehicles && (
        <SuppliesSection
          data={supplies.data}
          reload={supplies.reload}
          property={currentProperty}
          properties={properties ?? []}
          tasks={tasks ?? []}
          onNotice={setNotice}
        />
      )}

      <SupplyDoneDialog
        open={!!countingTask}
        taskTitle={countingTask?.title ?? ""}
        supply={countingTask ? linkFor(countingTask.id)?.supply ?? null : null}
        uses={countingTask ? linkFor(countingTask.id)?.link.uses ?? 1 : 1}
        pending={countPending}
        error={countError}
        onDone={count => void completeWithCount(count)}
        onClose={() => setCountingTask(null)}
      />
    </div>
  );
}

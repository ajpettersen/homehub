import React, { useState, useId } from "react";
import { ConfirmActionDialog } from "@/components/ui/confirm-action-dialog";
import {
  useGetFamilyMembers,
  useGetMaintenanceTasks,
  getGetMaintenanceTasksQueryKey,
  useCreateMaintenanceTask,
  useUpdateMaintenanceTask,
  useDeleteMaintenanceTask,
  getGetFamilyMembersQueryKey,
  type CreateMaintenanceTaskInputCategory,
  type UpdateMaintenanceTaskInputCategory,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Home,
  Plus,
  Pencil,
  Trash2,
  Check,
  MapPin,
  Mountain,
  CalendarDays,
  Repeat,
  ChevronDown,
  ClipboardList,
  Sparkles,
} from "lucide-react";
import { MaintenanceSuggestions } from "@/pages/Maintenance";
import { getLocalDateOnly, getResolvedTimeZone } from "@/lib/dateOnly";
import { CATEGORIES, NewPropertyFormState, PropertyFormState, TaskFormState, dateFromToday, defaultTaskForm, getCat } from "@/components/settings/SettingsShared";
import { personStyle } from "@/lib/personColors";

// Settings → Home → Properties: each home and its recurring maintenance.

// ── TaskForm ──────────────────────────────────────────────────────────────────
export function TaskForm({ initial, members, onSave, onCancel, saving, creationOnly = false, error }: {
  initial: TaskFormState; members: any[]; onSave: (d: TaskFormState) => void; onCancel: () => void; saving: boolean; creationOnly?: boolean; error?: string;
}) {
  const [form, setForm] = useState<TaskFormState>(initial);
  const formId = useId();
  const set = <K extends keyof TaskFormState>(k: K, v: TaskFormState[K]) => setForm(f => ({ ...f, [k]: v }));

  return (
    <form onSubmit={e => { e.preventDefault(); if (form.title.trim()) onSave({ ...form, title: form.title.trim() }); }}
      className="bg-muted/40 border border-border rounded-xl p-4 space-y-3 mt-2">
      <input
        autoFocus required value={form.title}
        onChange={e => set("title", e.target.value)}
        placeholder="Task title…"
        className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm font-medium focus:outline-none focus:border-primary"
      />
      <div className="flex flex-wrap gap-1.5">
        {CATEGORIES.map(cat => (
          <button key={cat.key} type="button" onClick={() => set("category", cat.key)}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold border transition-all ${
              form.category === cat.key
                ? `${cat.bg} ${cat.color} border-current`
                : "border-border text-muted-foreground hover:border-primary/40"
            }`}>
            <cat.Icon className="w-3 h-3" /> {cat.label}
          </button>
        ))}
      </div>
      {!creationOnly && <div>
        <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1.5 block">Schedule</label>
        <div className="grid grid-cols-2 gap-2">
          {[
            { value: "recurring", label: "Repeat" },
            { value: "one-time", label: "One time" },
          ].map(option => (
            <button
              key={option.value}
              type="button"
              onClick={() => set("scheduleType", option.value as TaskFormState["scheduleType"])}
              className={`rounded-lg border px-3 py-2 text-xs font-bold transition-colors ${
                form.scheduleType === option.value
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border text-muted-foreground hover:border-primary/40"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>}
      <div>
        {(creationOnly || form.scheduleType === "recurring") ? (
          <div className="grid gap-3 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-end">
            <label className="block">
              <span className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-muted-foreground">Repeat</span>
              <span className="flex min-h-10 items-center gap-2 rounded-lg border border-border bg-background px-3">
                <Repeat className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span className="text-xs text-muted-foreground">Every</span>
                <input
                  type="number"
                  min={1}
                  max={3650}
                  value={form.frequencyDays}
                  onChange={e => set("frequencyDays", Number(e.target.value))}
                  data-testid="input-maintenance-frequency"
                  className="w-16 border-x-0 border-b border-t-0 border-border bg-transparent px-1 py-0.5 text-center text-sm font-bold focus:border-primary focus:outline-none"
                />
                <span className="text-xs text-muted-foreground">days</span>
              </span>
            </label>
            <div>
              <label htmlFor={`${formId}-start-date`} className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Starts on
              </label>
              <input
                id={`${formId}-start-date`}
                type="date"
                required
                value={form.dueDate}
                onChange={e => set("dueDate", e.target.value)}
                data-testid="input-maintenance-start-date"
                className="min-h-10 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-bold focus:border-primary focus:outline-none"
              />
              <div className="mt-1.5 flex gap-1.5">
                <button
                  type="button"
                  onClick={() => set("dueDate", getLocalDateOnly())}
                  data-testid="button-maintenance-start-today"
                  className="rounded-md border border-border px-2.5 py-1 text-xs font-bold text-muted-foreground hover:border-primary/40 hover:text-foreground"
                >
                  Today
                </button>
                <button
                  type="button"
                  onClick={() => set("dueDate", dateFromToday(7))}
                  data-testid="button-maintenance-start-next-week"
                  className="rounded-md border border-border px-2.5 py-1 text-xs font-bold text-muted-foreground hover:border-primary/40 hover:text-foreground"
                >
                  Next week
                </button>
              </div>
            </div>
          </div>
        ) : (
          <label className="block">
            <span className="mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
              <CalendarDays className="h-3.5 w-3.5" /> Due
            </span>
            <input
              type="date"
              required
              value={form.dueDate}
              onChange={e => set("dueDate", e.target.value)}
              className="min-h-10 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-bold focus:border-primary focus:outline-none"
            />
          </label>
        )}
      </div>
      <div>
        <label htmlFor="task-assignee" className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1.5 block">Assign to</label>
        <div className="relative">
          <select
            id="task-assignee"
            value={form.assigneeId}
            onChange={e => set("assigneeId", e.target.value)}
            data-testid="select-settings-assign"
            className="w-full appearance-none rounded-lg border border-border bg-background px-3 py-2 text-sm font-bold text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary shadow-sm"
          >
            <option value="">Anyone</option>
            {members.map(m => (
              <option key={m.id} value={m.id}>{m.name}</option>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground opacity-70" />
        </div>
      </div>
      <textarea value={form.description} onChange={e => set("description", e.target.value)}
        placeholder="Notes (optional)…" rows={2}
        className="w-full bg-background border border-border rounded-lg px-3 py-2 text-xs text-muted-foreground focus:outline-none focus:border-primary resize-none"
      />
      {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={onCancel}
          className="flex-1 py-1.5 rounded-lg border border-border text-sm font-bold hover:bg-muted transition-colors">
          Cancel
        </button>
        <button type="submit" disabled={saving}
          className="flex-1 py-1.5 rounded-lg bg-primary text-primary-foreground text-sm font-bold hover:bg-primary/90 transition-colors disabled:opacity-50">
          {saving ? "Saving…" : "Save Task"}
        </button>
      </div>
    </form>
  );
}

// ── Recurring maintenance ──────────────────────────────────────────────────────
export function PropertyTasksSection({ property, onGoToTasks }: { property: any; onGoToTasks: () => void }) {
  const propertyId = property.id;
  const timezone = getResolvedTimeZone();
  const maintenanceQuery = { propertyId, includeCompleted: true, timezone };
  const queryClient = useQueryClient();
  const { data: tasks, isLoading } = useGetMaintenanceTasks(
    maintenanceQuery,
    { query: { queryKey: getGetMaintenanceTasksQueryKey(maintenanceQuery) } }
  );
  const { data: members } = useGetFamilyMembers({ query: { queryKey: getGetFamilyMembersQueryKey() } });
  const createTask = useCreateMaintenanceTask();
  const updateTask = useUpdateMaintenanceTask();
  const deleteTask = useDeleteMaintenanceTask();

  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [deletingTask, setDeletingTask] = useState<{ id: string; title: string } | null>(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: getGetMaintenanceTasksQueryKey(maintenanceQuery) });

  const handleAdd = (data: TaskFormState) => {
    setSaveError("");
    createTask.mutate(
      {
        data: {
          title: data.title,
          category: data.category as CreateMaintenanceTaskInputCategory,
          scheduleType: data.scheduleType,
          frequencyDays: data.scheduleType === "recurring" ? data.frequencyDays : undefined,
          description: data.description || undefined,
          propertyId,
          assigneeId: data.assigneeId || null,
          // The server needs a due date; an omitted optional anchor starts today.
          nextDueDate: data.dueDate || getLocalDateOnly(),
          startDate: data.scheduleType === "recurring" ? data.dueDate || getLocalDateOnly() : null,
          timezone,
        },
      },
      {
        onSuccess: () => { invalidate(); setAdding(false); setSaveError(""); },
        onError: () => setSaveError("Could not save this maintenance task. Please try again."),
      }
    );
  };

  const handleEdit = (id: string, data: TaskFormState) => {
    setSaveError("");
    updateTask.mutate(
      {
        id,
        data: {
          title: data.title,
          category: data.category as UpdateMaintenanceTaskInputCategory,
          scheduleType: data.scheduleType,
          frequencyDays: data.scheduleType === "recurring" ? data.frequencyDays : undefined,
          startDate: data.scheduleType === "recurring" ? data.dueDate : null,
          nextDueDate: data.scheduleType === "one-time" ? data.dueDate : undefined,
          description: data.description || undefined,
          assigneeId: data.assigneeId || null,
          ...(data.scheduleType === "recurring" && { timezone }),
        },
      },
      {
        onSuccess: () => { invalidate(); setEditingId(null); setSaveError(""); },
        onError: () => setSaveError("Could not update this maintenance task. Please try again."),
      }
    );
  };

  const handleDelete = (id: string, title: string) => {
    deleteTask.reset();
    setDeletingTask({ id, title });
  };

  if (isLoading) {
    return <div className="py-4 flex gap-2 flex-col">{[1,2,3].map(i => <div key={i} className="h-9 bg-muted animate-pulse rounded-lg" />)}</div>;
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 rounded-lg bg-muted/40 p-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs leading-relaxed text-muted-foreground">
          Create repeating upkeep here. Existing one-time records remain available to edit; add new one-off items in Tasks.
        </p>
        <div className="flex shrink-0 flex-wrap gap-2">
          <button type="button" onClick={() => setSuggesting(true)} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-primary/30 px-3 py-1.5 text-xs font-bold text-primary hover:bg-primary/5">
            <Sparkles className="h-3.5 w-3.5" /> Suggestions
          </button>
          <button type="button" onClick={onGoToTasks} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-bold text-foreground hover:bg-background">
            <ClipboardList className="h-3.5 w-3.5" /> New one-off task
          </button>
        </div>
      </div>
      {suggesting && <MaintenanceSuggestions property={property} timezone={timezone} onClose={() => setSuggesting(false)} onCreated={invalidate} />}
      {tasks?.length === 0 && !adding && (
        <p className="text-xs text-muted-foreground py-2 text-center">No maintenance records yet. Create a recurring schedule or use Suggestions.</p>
      )}

      {tasks?.filter(task => !(task.scheduleType === "one-time" && task.isCompleted)).map(task => {
        const cat = getCat(task.category);
        if (editingId === task.id) {
          return (
            <TaskForm
              key={task.id}
              members={members ?? []}
              initial={{
                title: task.title,
                category: task.category,
                scheduleType: task.scheduleType ?? "recurring",
                frequencyDays: task.frequencyDays ?? 30,
                dueDate: task.scheduleType === "recurring"
                  ? task.startDate ?? task.nextDueDate
                  : task.nextDueDate,
                description: task.description ?? "",
                assigneeId: task.assigneeId ?? "",
              }}
              onSave={data => handleEdit(task.id, data)}
              onCancel={() => { setEditingId(null); setSaveError(""); }}
              saving={updateTask.isPending}
              error={saveError}
            />
          );
        }
        return (
          <div key={task.id}
            className="group flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-muted/60 transition-colors">
            <div className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 ${cat.bg}`}>
              <cat.Icon className={`w-3 h-3 ${cat.color}`} />
            </div>
            <span className="text-sm font-medium flex-1 min-w-0 truncate">{task.title}</span>
            {task.assigneeName && (
              <span
                title={`Assigned to ${task.assigneeName}`}
                className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0"
                style={personStyle(task.assigneeColor)}
              >
                {task.assigneeName.charAt(0).toUpperCase()}
              </span>
            )}
            <span className="text-xs text-muted-foreground shrink-0 flex items-center gap-1">
              {task.scheduleType === "one-time" ? (
                <><CalendarDays className="w-3 h-3" /> One time</>
              ) : (
                <><Repeat className="w-3 h-3" /> {task.frequencyDays}d</>
              )}
            </span>
            <div className="flex shrink-0 gap-0.5 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
              <button
                onClick={() => { setEditingId(task.id); setSaveError(""); }}
                aria-label={`Edit ${task.title}`}
                data-testid={`button-edit-maintenance-${task.id}`}
                className="flex h-9 w-9 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary sm:h-7 sm:w-7">
                <Pencil className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => handleDelete(task.id, task.title)}
                aria-label={`Delete ${task.title}`}
                data-testid={`button-delete-maintenance-${task.id}`}
                className="flex h-9 w-9 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive sm:h-7 sm:w-7">
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        );
      })}
      {(tasks ?? []).some(task => task.scheduleType === "one-time" && task.isCompleted) && (
        <div className="border-t border-border pt-3">
          <p className="mb-1 px-3 text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Completed one-time history
          </p>
          <p className="mb-2 px-3 text-xs text-muted-foreground">
            These completed records are kept for reference. Edit one to reopen it.
          </p>
          {tasks?.filter(task => task.scheduleType === "one-time" && task.isCompleted).map(task => {
            const cat = getCat(task.category);
            if (editingId === task.id) {
              return (
                <TaskForm
                  key={task.id}
                  members={members ?? []}
                  initial={{
                    title: task.title,
                    category: task.category,
                    scheduleType: task.scheduleType,
                    frequencyDays: task.frequencyDays ?? 30,
                    dueDate: task.scheduleType === "recurring"
                      ? task.startDate ?? task.nextDueDate
                      : task.nextDueDate,
                    description: task.description ?? "",
                    assigneeId: task.assigneeId ?? "",
                  }}
                  onSave={data => handleEdit(task.id, data)}
                  onCancel={() => { setEditingId(null); setSaveError(""); }}
                  saving={updateTask.isPending}
                  error={saveError}
                />
              );
            }
            return (
              <div key={task.id} className="group flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-muted/60 transition-colors">
                <div className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 ${cat.bg}`}>
                  <cat.Icon className={`w-3 h-3 ${cat.color}`} />
                </div>
                <span className="text-sm font-medium flex-1 min-w-0 truncate">{task.title}</span>
                <span className="text-xs text-muted-foreground shrink-0 flex items-center gap-1">
                  <Check className="w-3 h-3" /> Completed
                </span>
                <div className="flex shrink-0 gap-0.5 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
                  <button
                    onClick={() => { setEditingId(task.id); setSaveError(""); }}
                    aria-label={`Edit ${task.title}`}
                    data-testid={`button-edit-maintenance-${task.id}`}
                    className="flex h-9 w-9 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary sm:h-7 sm:w-7">
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => handleDelete(task.id, task.title)}
                    aria-label={`Delete ${task.title}`}
                    data-testid={`button-delete-maintenance-${task.id}`}
                    className="flex h-9 w-9 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive sm:h-7 sm:w-7">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {adding ? (
        <TaskForm
          members={members ?? []}
          initial={defaultTaskForm()}
          onSave={handleAdd}
          onCancel={() => { setAdding(false); setSaveError(""); }}
          saving={createTask.isPending}
          creationOnly
          error={saveError}
        />
      ) : (
        <button
          onClick={() => { setAdding(true); setSaveError(""); }}
          className="w-full flex items-center gap-2 px-3 py-2 rounded-lg border border-dashed border-border/60 hover:border-primary/40 hover:bg-muted/30 text-muted-foreground text-xs font-medium transition-all group">
          <Plus className="w-3.5 h-3.5 text-primary/60 group-hover:text-primary" />
           Add recurring maintenance
        </button>
      )}

      <ConfirmActionDialog
        open={!!deletingTask}
        onOpenChange={(isOpen) => {
          if (!isOpen && !deleteTask.isPending) setDeletingTask(null);
        }}
        title="Delete Maintenance Task"
        description={`Are you sure you want to delete "${deletingTask?.title}"? This cannot be undone.`}
        confirmLabel="Delete"
        destructive={true}
        pending={deleteTask.isPending}
        error={deleteTask.error ? ((deleteTask.error as any).data?.error || (deleteTask.error as Error).message || "Failed to delete task. Please try again.") : null}
        onConfirm={() => {
          if (deletingTask) {
            deleteTask.mutate(
              { id: deletingTask.id },
              {
                onSuccess: () => {
                  setDeletingTask(null);
                  invalidate();
                },
              }
            );
          }
        }}
      />
    </div>
  );
}

// ── PropertyRow — compact accordion row for one property ─────────────────────
export function NewPropertyForm({ onSave, onCancel, saving }: {
  onSave: (data: NewPropertyFormState) => void;
  onCancel: () => void;
  saving: boolean;
  error?: string | null;
}) {
  const [form, setForm] = useState<NewPropertyFormState>({ name: "", address: "", type: "cabin" });

  return (
    <form
      onSubmit={event => {
        event.preventDefault();
        if (form.name.trim()) onSave({ ...form, name: form.name.trim() });
      }}
      className="space-y-3 rounded-xl border-2 border-primary/20 bg-muted/30 p-4"
    >
      <div className="grid grid-cols-2 gap-2">
        {([
          { type: "house", label: "House", Icon: Home },
          { type: "cabin", label: "Cabin", Icon: Mountain },
        ] as const).map(({ type, label, Icon }) => (
          <button
            key={type}
            type="button"
            onClick={() => setForm(current => ({ ...current, type }))}
            className={`flex items-center justify-center gap-2 rounded-xl border-2 px-3 py-2.5 text-sm font-bold transition-colors ${
              form.type === type
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-background text-muted-foreground hover:border-primary/40"
            }`}
          >
            <Icon className="h-4 w-4" />
            {label}
          </button>
        ))}
      </div>
      <input
        autoFocus
        required
        value={form.name}
        onChange={event => setForm(current => ({ ...current, name: event.target.value }))}
        placeholder={form.type === "cabin" ? "Cabin name" : "Property name"}
        className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-medium focus:border-primary focus:outline-none"
      />
      <input
        value={form.address}
        onChange={event => setForm(current => ({ ...current, address: event.target.value }))}
        placeholder="Address (optional)"
        className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:border-primary focus:outline-none"
      />
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="flex-1 rounded-lg border border-border py-2 text-sm font-bold hover:bg-muted"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving}
          className="flex-1 rounded-lg bg-primary py-2 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
        >
          {saving ? "Adding…" : `Add ${form.type === "cabin" ? "Cabin" : "House"}`}
        </button>
      </div>
    </form>
  );
}

export function PropertyRow({ property, onSaveInfo, onDelete, saving, deleting, canManage, isDefault, onGoToTasks }: {
  property: any;
  onSaveInfo: (data: PropertyFormState) => Promise<void>;
  onDelete: () => Promise<void>;
  saving: boolean;
  deleting: boolean;
  canManage: boolean;
  isDefault: boolean;
  onGoToTasks: () => void;
}) {
  const baseUrl = (import.meta.env.BASE_URL ?? "").replace(/\/$/, "");
  const streetViewSrc = `${baseUrl}/api/properties/${property.id}/streetview`;
  const [imgError, setImgError] = useState(false);
  const isCabin = property.type === "cabin";
  const [editingInfo, setEditingInfo] = useState(false);
  const [infoForm, setInfoForm] = useState<PropertyFormState>({
    name: property.name,
    address: property.address ?? "",
    type: property.type === "cabin" ? "cabin" : "house",
  });
  const [tasksOpen, setTasksOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveError(null);
    try {
      await onSaveInfo(infoForm);
      setEditingInfo(false);
    } catch (err) {
      setSaveError((err as any)?.data?.error || (err as Error).message || "Failed to update property.");
    }
  };
  const handleDelete = async () => {
    setDeleteError(null);
    try {
      await onDelete();
      setConfirmDelete(false);
    } catch (error) {
      const apiError = error as {
        status?: number;
        data?: {
          error?: string;
          code?: string;
          total?: number;
          dependencies?: Record<string, number>;
        };
      };
      const data = apiError.data;
      if (apiError.status === 409 && data?.code === "PROPERTY_HAS_DEPENDENCIES") {
        const labels: Record<string, string> = {
          chores: "chores",
          maintenanceTasks: "maintenance tasks",
          groceryLists: "grocery lists",
          mealPlans: "meal plans",
          recipes: "recipes",
          todoLists: "to-do lists",
          people: "people",
          contractors: "contractors",
          allowedUserProfiles: "property access assignments",
        };
        const details = Object.entries(data.dependencies ?? {})
          .filter(([, count]) => count > 0)
          .map(([key, count]) => `${count} ${labels[key] ?? key}`)
          .join(", ");
        setDeleteError(`This property still has ${data.total ?? "some"} household record${data.total === 1 ? "" : "s"}${details ? `: ${details}` : ""}. Reassign or clear them first.`);
      } else if (apiError.status === 409 && data?.code === "LAST_PROPERTY") {
        setDeleteError("This is the household's last property, so it cannot be deleted.");
      } else {
        setDeleteError(data?.error ?? "Unable to delete this property. Please try again.");
      }
    }
  };

  return (
    <div className="border border-border rounded-xl overflow-hidden">
      {/* Property header */}
      <div className="flex flex-wrap items-center gap-3 px-3 py-3 sm:px-4 bg-muted/20">
        {/* Thumbnail */}
        <div className="w-12 h-12 rounded-lg overflow-hidden shrink-0 bg-muted">
          {property.address && !imgError ? (
            <img src={streetViewSrc} alt={property.name} className="w-full h-full object-cover" onError={() => setImgError(true)} />
          ) : (
            <div className="w-full h-full flex items-center justify-center">
              {isCabin ? <Mountain className="w-5 h-5 text-muted-foreground/40" /> : <Home className="w-5 h-5 text-muted-foreground/40" />}
            </div>
          )}
        </div>

        {editingInfo && canManage ? (
          <form onSubmit={handleSave} className="flex-1 flex flex-col gap-2">
            <div className="grid grid-cols-2 gap-2">
              {([
                { type: "house" as const, label: "House", Icon: Home },
                { type: "cabin" as const, label: "Cabin", Icon: Mountain },
              ]).map(({ type, label, Icon }) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => setInfoForm(form => ({ ...form, type }))}
                  className={`flex min-h-10 items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-bold transition-colors ${
                    infoForm.type === type
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-muted-foreground hover:border-primary/50"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              ))}
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input autoFocus required value={infoForm.name}
                onChange={e => setInfoForm(f => ({ ...f, name: e.target.value }))}
                className="flex-1 bg-background border border-border rounded-lg px-3 py-1.5 font-bold text-sm focus:outline-none focus:border-primary"
                placeholder="Property name" />
              <input value={infoForm.address}
                onChange={e => setInfoForm(f => ({ ...f, address: e.target.value }))}
                className="flex-[2] bg-background border border-border rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:border-primary"
                placeholder="123 Main St, City, ST" />
            </div>
            {saveError && <p role="alert" className="text-sm font-medium text-destructive">{saveError}</p>}
            <div className="flex gap-2">
              <button type="button" onClick={() => { setEditingInfo(false); setSaveError(null); }}
                className="px-3 py-1 rounded-lg border border-border text-xs font-bold hover:bg-muted transition-colors">Cancel</button>
              <button type="submit" disabled={saving}
                className="px-3 py-1 rounded-lg bg-primary text-primary-foreground text-xs font-bold hover:bg-primary/90 transition-colors disabled:opacity-50">
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
          </form>
        ) : (
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-bold text-sm">{property.name}</span>
              <span className="text-[10px] font-bold px-1.5 py-0.5 bg-muted rounded-md text-muted-foreground capitalize">{property.type}</span>
              {isDefault && <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-[10px] font-bold text-primary">Default</span>}
            </div>
            {property.address ? (
              <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1 truncate">
                <MapPin className="w-3 h-3 shrink-0" />{property.address}
              </p>
            ) : canManage ? (
              <button onClick={() => setEditingInfo(true)} className="text-xs text-primary/60 hover:text-primary mt-0.5 flex items-center gap-1 transition-colors">
                <MapPin className="w-3 h-3 shrink-0" /> Add address…
              </button>
            ) : (
              <p className="mt-0.5 text-xs text-muted-foreground">No address added</p>
            )}
          </div>
        )}

        {!editingInfo && canManage && (
          <div className="ml-auto flex w-full gap-2 sm:w-auto">
            <button onClick={() => setEditingInfo(true)}
              className="flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border bg-background px-3 py-2 text-xs font-bold text-foreground transition-colors hover:border-primary/50 hover:text-primary sm:min-h-0 sm:flex-none sm:py-1.5">
              <Pencil className="w-3.5 h-3.5" />
              Edit
            </button>
            <button onClick={() => { setDeleteError(null); setConfirmDelete(true); }}
              className="flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-lg border border-destructive/30 bg-background px-3 py-2 text-xs font-bold text-destructive transition-colors hover:bg-destructive/10 sm:min-h-0 sm:flex-none sm:py-1.5">
              <Trash2 className="w-3.5 h-3.5" />
              Delete
            </button>
          </div>
        )}
      </div>
      {deleteError && (
        <div role="alert" className="border-t border-destructive/20 bg-destructive/5 px-4 py-3 text-sm font-medium text-destructive">
          {deleteError}
        </div>
      )}

      {/* Tasks accordion */}
      <button type="button" onClick={() => setTasksOpen(v => !v)}
        className="w-full flex items-center justify-between px-4 py-2.5 border-t border-border hover:bg-muted/30 transition-colors text-sm">
        <span className="flex items-center gap-2 font-semibold text-foreground/70">
          <Repeat className="w-3.5 h-3.5 text-primary/50" />
          Recurring maintenance
        </span>
        <ChevronDown className={`w-3.5 h-3.5 text-muted-foreground transition-transform duration-200 ${tasksOpen ? "rotate-180" : ""}`} />
      </button>

      {tasksOpen && (
        <div className="px-3 pb-3 border-t border-border/50 pt-1">
          <PropertyTasksSection property={property} onGoToTasks={onGoToTasks} />
        </div>
      )}
      <ConfirmActionDialog
        open={confirmDelete}
        onOpenChange={(isOpen) => {
          if (!isOpen && !deleting) setConfirmDelete(false);
        }}
        title={`Delete ${property.name}?`}
        description={
          "This permanently deletes the property and cannot be undone.\n\nProperties with household records cannot be deleted. Reassign or clear chores, plans, lists, people, and other records first."
        }
        confirmLabel="Delete permanently"
        destructive={true}
        pending={deleting}
        error={deleteError}
        onConfirm={() => {
          void handleDelete();
        }}
      />
    </div>
  );
}

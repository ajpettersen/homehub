// House projects on Tasks → Projects & to-dos: the ready-made "House
// projects" list (HouseProjectsCard) and the dialog that holds a to-do item's
// steps and notes (ProjectDialog), used for projects and, from "Steps", for
// items on any other list. Server side: routes/todos.ts, lib/houseProjects.ts.
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetTodoItems, getGetTodoItemsQueryKey,
  useAddTodoItem, useUpdateTodoItem, useDeleteTodoItem,
  useGetTodoProject, getGetTodoProjectQueryKey,
  useAddTodoStep, useUpdateTodoStep, useDeleteTodoStep, useUpdateTodoNotes,
  useGetFamilyMembers, getGetFamilyMembersQueryKey,
  getGetDashboardQueryKey,
  type TodoItem, type TodoList, type TodoStep,
} from "@workspace/api-client-react";
import { ArrowDown, ArrowUp, Check, ChevronRight, Hammer, Plus, Trash2, CalendarClock, User } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Bone } from "@/components/brand/PageSkeleton";
import { ConfirmActionDialog } from "@/components/ui/confirm-action-dialog";
import { formatDateOnly, getLocalDateOnly } from "@/lib/dateOnly";

const STEP_MAX = 200;
const NOTES_MAX = 4000;

function serverMessage(err: unknown, fallback: string): string {
  const data = (err as { data?: { error?: unknown } } | null)?.data;
  const status = (err as { status?: number } | null)?.status;
  if (status && status < 500 || status === 503) {
    if (typeof data?.error === "string") return data.error;
  }
  return fallback;
}

/** "3 of 5 steps" with a thin bar. Nothing when the item has no steps. */
export function StepProgress({ total, done, className = "" }: { total: number; done: number; className?: string }) {
  if (total <= 0) return null;
  const percent = Math.round((done / total) * 100);
  return (
    <div className={`flex items-center gap-2 ${className}`}>
      <div className="h-1.5 w-20 overflow-hidden rounded-full bg-muted sm:w-24" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label={`${done} of ${total} steps done`}>
        <div className={`h-full rounded-full ${done === total ? "bg-accent" : "bg-primary"}`} style={{ width: `${percent}%` }} />
      </div>
      <span className="text-xs font-medium text-muted-foreground tabular-nums">{done} of {total} steps</span>
    </div>
  );
}

function DueChip({ dueDate, completed }: { dueDate: string; completed: boolean }) {
  const overdue = !completed && dueDate < getLocalDateOnly();
  return (
    <span className={`inline-flex items-center gap-1 text-xs font-medium ${overdue ? "text-destructive" : "text-muted-foreground"}`}>
      <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
      {overdue ? "Overdue · " : "Due "}{formatDateOnly(dueDate, "MMM d")}
    </span>
  );
}

// ---------------------------------------------------------------------------

export function HouseProjectsCard({ list }: { list: TodoList }) {
  const queryClient = useQueryClient();
  const { data: items, isLoading, isError, refetch } = useGetTodoItems(list.id, {
    query: { queryKey: getGetTodoItemsQueryKey(list.id), retry: false },
  });
  const addItem = useAddTodoItem();
  const updateItem = useUpdateTodoItem();
  const [title, setTitle] = useState("");
  const [addError, setAddError] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});

  const open = (items ?? []).filter(item => !item.completed);
  const done = (items ?? []).filter(item => item.completed);
  // Soonest due first; undated after, in the order they were added.
  open.sort((a, b) => (a.dueDate ?? "9999") < (b.dueDate ?? "9999") ? -1 : (a.dueDate ?? "9999") > (b.dueDate ?? "9999") ? 1 : 0);
  const opened = (items ?? []).find(item => item.id === openId) ?? null;

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: getGetTodoItemsQueryKey(list.id) });
    queryClient.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
  };

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const content = title.trim();
    if (!content) { setAddError("Give the project a name."); return; }
    setAddError("");
    addItem.mutate({ id: list.id, data: { content } }, {
      onSuccess: (item) => {
        setTitle("");
        invalidate();
        // Straight to its steps.
        setOpenId(item.id);
      },
      onError: () => setAddError("Could not add the project. Please try again."),
    });
  };

  const toggle = (item: TodoItem) => {
    setRowErrors(prev => { const next = { ...prev }; delete next[item.id]; return next; });
    updateItem.mutate({ id: item.id, data: { completed: !item.completed } }, {
      onSuccess: invalidate,
      onError: () => setRowErrors(prev => ({ ...prev, [item.id]: "Could not update the project." })),
    });
  };

  const row = (item: TodoItem) => {
    const busy = updateItem.isPending && updateItem.variables?.id === item.id;
    return (
      <li key={item.id} className={`flex items-stretch gap-1 rounded-xl border transition-colors ${item.completed ? "border-transparent bg-muted/30" : "border-border bg-background shadow-sm hover:border-primary/50"}`}>
        <label className={`flex shrink-0 items-center pl-3 ${busy ? "cursor-wait opacity-60" : "cursor-pointer"}`}>
          <span className={`flex h-6 w-6 items-center justify-center rounded border transition-colors focus-within:ring-2 focus-within:ring-primary focus-within:ring-offset-2 ${item.completed ? "border-accent bg-accent text-accent-foreground" : "border-input bg-background"}`}>
            {item.completed && <Check className="h-4 w-4" aria-hidden="true" />}
            <input type="checkbox" className="sr-only" checked={item.completed} disabled={busy} onChange={() => toggle(item)} aria-label={`${item.content}: ${item.completed ? "done" : "mark done"}`} />
          </span>
        </label>
        <button
          type="button"
          onClick={() => setOpenId(item.id)}
          className="flex min-h-[60px] min-w-0 flex-1 items-center gap-3 rounded-r-xl px-2 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          aria-label={`Open ${item.content}`}
        >
          <span className="min-w-0 flex-1">
            <span className={`block truncate font-semibold ${item.completed ? "text-muted-foreground line-through decoration-foreground/30" : "text-foreground"}`}>{item.content}</span>
            <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
              {(item.stepCount ?? 0) > 0
                ? <StepProgress total={item.stepCount ?? 0} done={item.stepsDone ?? 0} />
                : !item.completed && <span className="text-xs text-muted-foreground">No steps yet</span>}
              {item.dueDate && <DueChip dueDate={item.dueDate} completed={item.completed} />}
              {item.assigneeName && (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
                  <User className="h-3.5 w-3.5" aria-hidden="true" />{item.assigneeName}
                </span>
              )}
            </span>
            {rowErrors[item.id] && <span className="mt-1 block text-xs font-medium text-destructive" role="alert">{rowErrors[item.id]}</span>}
          </span>
          <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
        </button>
      </li>
    );
  };

  return (
    <Card className="col-span-full flex flex-col border-border bg-card/50 shadow-sm" data-testid="house-projects">
      <div className="flex items-start justify-between gap-3 border-b border-border bg-muted/20 p-3 sm:p-4">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 font-serif text-lg font-bold sm:text-xl">
            <Hammer className="h-5 w-5 shrink-0 text-accent-foreground" aria-hidden="true" /> {list.name}
          </h3>
          <p className="mt-0.5 text-sm text-muted-foreground">Bigger jobs around the house, broken into steps.</p>
        </div>
        {items && items.length > 0 && (
          <span className="shrink-0 rounded-full bg-muted px-2.5 py-1 text-xs font-bold text-muted-foreground">{open.length} open</span>
        )}
      </div>

      <div className="space-y-3 p-3 sm:p-4">
        {isLoading ? (
          <div className="space-y-2" aria-busy="true">{[0, 1].map(i => <Bone key={i} className="h-16 w-full rounded-xl" />)}</div>
        ) : isError || !items ? (
          <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-center" role="alert">
            <p className="text-sm font-medium text-destructive">Projects couldn’t load.</p>
            <Button type="button" variant="outline" size="sm" className="mt-3 min-h-11" onClick={() => void refetch()}>Try again</Button>
          </div>
        ) : (
          <>
            {open.length === 0 && (
              <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-sm text-muted-foreground">
                {done.length > 0 ? "Every project is done." : "No projects yet. Add one, like “Build the wall-screen frame”."}
              </p>
            )}
            {open.length > 0 && <ul className={`grid gap-2 ${open.length > 1 ? "lg:grid-cols-2" : ""}`} aria-label="Open projects">{open.map(row)}</ul>}
            {done.length > 0 && (
              <div>
                <Button type="button" variant="ghost" size="sm" className="min-h-11 px-2 text-muted-foreground" aria-expanded={showDone} onClick={() => setShowDone(value => !value)}>
                  {showDone ? "Hide done" : `Show done (${done.length})`}
                </Button>
                {showDone && <ul className={`mt-2 grid gap-2 ${done.length > 1 ? "lg:grid-cols-2" : ""}`} aria-label="Done projects">{done.map(row)}</ul>}
              </div>
            )}
          </>
        )}
      </div>

      <div className="mt-auto rounded-b-xl border-t border-border bg-card p-3 sm:p-4">
        <form onSubmit={handleAdd} className="flex flex-col gap-2 sm:flex-row">
          <Input
            value={title}
            onChange={(e) => { setTitle(e.target.value); setAddError(""); }}
            placeholder="New project, like “Paint the hallway”"
            className="min-h-11 flex-1"
            maxLength={500}
            aria-label="New project name"
          />
          <Button type="submit" className="min-h-11 gap-1.5" disabled={addItem.isPending}>
            <Plus className="h-4 w-4" aria-hidden="true" /> {addItem.isPending ? "Adding…" : "Add project"}
          </Button>
        </form>
        {addError && <p className="mt-2 text-sm font-medium text-destructive" role="alert">{addError}</p>}
      </div>

      <ProjectDialog
        item={opened}
        listId={list.id}
        asProject
        open={!!opened}
        onOpenChange={(value) => { if (!value) setOpenId(null); }}
      />
    </Card>
  );
}

// ---------------------------------------------------------------------------

/**
 * A to-do item's steps and notes. `asProject` adds the name, due date, owner
 * (a household adult), done and delete: the House projects list's own items.
 */
export function ProjectDialog({ item, listId, asProject = false, open, onOpenChange }: {
  item: TodoItem | null;
  listId: string;
  asProject?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const itemId = item?.id ?? "";
  const { data: project, isLoading, isError, refetch } = useGetTodoProject(itemId, {
    query: { queryKey: getGetTodoProjectQueryKey(itemId), enabled: open && !!itemId, retry: false },
  });
  const { data: members } = useGetFamilyMembers({ query: { queryKey: getGetFamilyMembersQueryKey(), enabled: open && asProject } });
  const adults = (members ?? []).filter(member => member.role === "parent");

  const updateItem = useUpdateTodoItem();
  const deleteItem = useDeleteTodoItem();
  const addStep = useAddTodoStep();
  const updateStep = useUpdateTodoStep();
  const deleteStep = useDeleteTodoStep();
  const saveNotes = useUpdateTodoNotes();

  const [name, setName] = useState("");
  const [newStep, setNewStep] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const [notesSaved, setNotesSaved] = useState(false);
  const [editingStep, setEditingStep] = useState<{ id: string; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const stepInput = useRef<HTMLInputElement>(null);

  useEffect(() => { if (item) setName(item.content); }, [item?.id, item?.content]);
  useEffect(() => { setNotes(project?.notes ?? ""); setNotesSaved(false); }, [project?.itemId, project?.notes]);
  useEffect(() => { if (!open) { setError(""); setNewStep(""); setEditingStep(null); } }, [open]);

  if (!item) return null;

  const steps = project?.steps ?? [];
  const doneCount = steps.filter(step => step.completed).length;
  const notesChanged = (project?.notes ?? "") !== notes.trim();

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: getGetTodoProjectQueryKey(item.id) });
    queryClient.invalidateQueries({ queryKey: getGetTodoItemsQueryKey(listId) });
    queryClient.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
  };
  const fail = (fallback: string) => (err: unknown) => setError(serverMessage(err, fallback));

  const saveItem = (data: Parameters<typeof updateItem.mutate>[0]["data"], fallback: string) => {
    setError("");
    updateItem.mutate({ id: item.id, data }, { onSuccess: refresh, onError: fail(fallback) });
  };

  const saveName = () => {
    const trimmed = name.trim();
    if (!trimmed) { setName(item.content); return; }
    if (trimmed !== item.content) saveItem({ content: trimmed }, "Could not rename the project.");
  };

  const handleAddStep = (e: React.FormEvent) => {
    e.preventDefault();
    const content = newStep.trim();
    if (!content) return;
    setError("");
    addStep.mutate({ id: item.id, data: { content } }, {
      onSuccess: () => { setNewStep(""); refresh(); stepInput.current?.focus(); },
      onError: fail("Could not add the step."),
    });
  };

  const changeStep = (step: TodoStep, data: { completed?: boolean; content?: string; move?: "up" | "down" }, fallback: string) => {
    setError("");
    updateStep.mutate({ id: step.id, data }, { onSuccess: refresh, onError: fail(fallback) });
  };

  const stepBusy = (id: string) => (updateStep.isPending && updateStep.variables?.id === id) || (deleteStep.isPending && deleteStep.variables?.id === id);

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" aria-describedby={undefined} onOpenAutoFocus={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle className="pr-6 font-serif text-xl">{asProject ? "Project" : "Steps & notes"}</DialogTitle>
            {!asProject && <p className="break-words text-sm text-muted-foreground">{item.content}</p>}
          </DialogHeader>

          <div className="space-y-5">
            {asProject && (
              <div className="space-y-3">
                <div>
                  <label htmlFor="project-name" className="mb-1 block text-sm font-medium">Name</label>
                  <Input id="project-name" value={name} maxLength={500} className="min-h-11 font-semibold"
                    onChange={(e) => setName(e.target.value)}
                    onBlur={saveName}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLInputElement).blur(); } }} />
                </div>
                <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
                  <div>
                    <label htmlFor="project-due" className="mb-1 block text-sm font-medium">Due date</label>
                    <Input id="project-due" type="date" className="min-h-11" value={item.dueDate ?? ""}
                      onChange={(e) => saveItem({ dueDate: e.target.value || null }, "Could not change the due date.")} />
                  </div>
                  <div>
                    <label htmlFor="project-owner" className="mb-1 block text-sm font-medium">Owner</label>
                    <select
                      id="project-owner"
                      className="flex min-h-11 w-full rounded-xl border border-input bg-background px-3 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                      value={item.assigneeId ?? ""}
                      onChange={(e) => saveItem({ assigneeId: e.target.value || null }, "Could not change the owner.")}
                    >
                      <option value="">No one yet</option>
                      {adults.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
                      {item.assigneeId && !adults.some(member => member.id === item.assigneeId) && (
                        <option value={item.assigneeId}>{item.assigneeName ?? "Someone"}</option>
                      )}
                    </select>
                  </div>
                </div>
              </div>
            )}

            <section aria-labelledby="project-steps">
              <div className="mb-2 flex items-center justify-between gap-3">
                <h4 id="project-steps" className="text-sm font-bold">Steps</h4>
                <StepProgress total={steps.length} done={doneCount} />
              </div>
              {isLoading ? (
                <div className="space-y-2" aria-busy="true">{[0, 1].map(i => <Bone key={i} className="h-11 w-full rounded-lg" />)}</div>
              ) : isError || !project ? (
                <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm" role="alert">
                  <span className="text-destructive">Steps couldn’t load.</span>{" "}
                  <button type="button" className="font-semibold underline" onClick={() => void refetch()}>Try again</button>
                </div>
              ) : !project.available ? (
                <p className="rounded-lg bg-muted/50 p-3 text-sm text-muted-foreground">Steps and notes will be ready after HomeHub’s next update.</p>
              ) : (
                <>
                  {steps.length === 0 && <p className="mb-2 text-sm text-muted-foreground">Break it into steps, like “Buy wood”, “Cut”, “Stain”.</p>}
                  <ol className="space-y-1.5">
                    {steps.map((step, index) => (
                      <li key={step.id} className={`group flex items-center gap-1 rounded-lg border px-2 ${step.completed ? "border-transparent bg-muted/40" : "border-border bg-background"}`}>
                        <label className={`flex min-h-11 shrink-0 items-center px-1 ${stepBusy(step.id) ? "cursor-wait opacity-60" : "cursor-pointer"}`}>
                          <span className={`flex h-5 w-5 items-center justify-center rounded border focus-within:ring-2 focus-within:ring-primary focus-within:ring-offset-2 ${step.completed ? "border-accent bg-accent text-accent-foreground" : "border-input bg-background"}`}>
                            {step.completed && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                            <input type="checkbox" className="sr-only" checked={step.completed} disabled={stepBusy(step.id)}
                              aria-label={step.content}
                              onChange={() => changeStep(step, { completed: !step.completed }, "Could not update the step.")} />
                          </span>
                        </label>
                        {editingStep?.id === step.id ? (
                          <Input
                            autoFocus
                            value={editingStep.text}
                            maxLength={STEP_MAX}
                            className="h-9 min-w-0 flex-1"
                            aria-label={`Rename step ${step.content}`}
                            onChange={(e) => setEditingStep({ id: step.id, text: e.target.value })}
                            onBlur={() => {
                              const text = editingStep.text.trim();
                              if (text && text !== step.content) changeStep(step, { content: text }, "Could not rename the step.");
                              setEditingStep(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLInputElement).blur(); }
                              if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setEditingStep(null); }
                            }}
                          />
                        ) : (
                          <button type="button" className={`min-h-11 min-w-0 flex-1 truncate text-left text-sm ${step.completed ? "text-muted-foreground line-through decoration-foreground/30" : "text-foreground"}`}
                            title="Rename" onClick={() => setEditingStep({ id: step.id, text: step.content })}>
                            {step.content}
                          </button>
                        )}
                        <div className="flex shrink-0 items-center">
                          <Button type="button" variant="ghost" size="icon" className="h-11 w-9 text-muted-foreground" disabled={index === 0 || stepBusy(step.id)}
                            aria-label={`Move ${step.content} up`} onClick={() => changeStep(step, { move: "up" }, "Could not move the step.")}>
                            <ArrowUp className="h-4 w-4" aria-hidden="true" />
                          </Button>
                          <Button type="button" variant="ghost" size="icon" className="h-11 w-9 text-muted-foreground" disabled={index === steps.length - 1 || stepBusy(step.id)}
                            aria-label={`Move ${step.content} down`} onClick={() => changeStep(step, { move: "down" }, "Could not move the step.")}>
                            <ArrowDown className="h-4 w-4" aria-hidden="true" />
                          </Button>
                          <Button type="button" variant="ghost" size="icon" className="h-11 w-9 text-muted-foreground hover:text-destructive" disabled={stepBusy(step.id)}
                            aria-label={`Delete step ${step.content}`}
                            onClick={() => { setError(""); deleteStep.mutate({ id: step.id }, { onSuccess: refresh, onError: fail("Could not delete the step.") }); }}>
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ol>
                  <form onSubmit={handleAddStep} className="mt-2 flex gap-2">
                    <Input ref={stepInput} value={newStep} maxLength={STEP_MAX} placeholder="Add a step" className="min-h-11 flex-1"
                      aria-label="New step" onChange={(e) => setNewStep(e.target.value)} />
                    <Button type="submit" variant="secondary" className="min-h-11" disabled={addStep.isPending || !newStep.trim()} aria-label="Add step">
                      <Plus className="h-5 w-5" aria-hidden="true" />
                    </Button>
                  </form>
                </>
              )}
            </section>

            {project?.available && (
              <section aria-labelledby="project-notes">
                <label id="project-notes" htmlFor="project-notes-text" className="mb-1 block text-sm font-bold">Notes</label>
                <Textarea id="project-notes-text" value={notes} maxLength={NOTES_MAX} className="min-h-[96px] text-base"
                  placeholder="Sizes, what to buy, who to call…"
                  onChange={(e) => { setNotes(e.target.value); setNotesSaved(false); }} />
                <div className="mt-2 flex items-center justify-end gap-3">
                  {notesSaved && !notesChanged && <span className="text-sm text-muted-foreground" role="status">Saved</span>}
                  <Button type="button" variant="outline" className="min-h-11" disabled={!notesChanged || saveNotes.isPending}
                    onClick={() => {
                      setError("");
                      saveNotes.mutate({ id: item.id, data: { notes: notes.trim() || null } }, {
                        onSuccess: () => { setNotesSaved(true); refresh(); },
                        onError: fail("Could not save the notes."),
                      });
                    }}>
                    {saveNotes.isPending ? "Saving…" : "Save notes"}
                  </Button>
                </div>
              </section>
            )}

            {error && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive" role="alert">{error}</p>}

            {asProject && (
              <div className="flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
                <Button type="button" variant="ghost" className="min-h-11 text-muted-foreground hover:bg-destructive/10 hover:text-destructive" onClick={() => setConfirmDelete(true)}>
                  <Trash2 className="mr-1.5 h-4 w-4" aria-hidden="true" /> Delete project
                </Button>
                <Button type="button" variant={item.completed ? "outline" : "default"} className="min-h-11" disabled={updateItem.isPending}
                  onClick={() => saveItem({ completed: !item.completed }, "Could not update the project.")}>
                  {item.completed ? "Reopen project" : <><Check className="mr-1.5 h-4 w-4" aria-hidden="true" /> Mark project done</>}
                </Button>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
      {asProject && (
        <ConfirmActionDialog
          open={confirmDelete}
          onOpenChange={(value: boolean) => !value && setConfirmDelete(false)}
          title={`Delete ${item.content}?`}
          description="The project, its steps and notes will be permanently removed."
          confirmLabel="Delete project"
          destructive
          pending={deleteItem.isPending}
          error={deleteItem.isError ? "Could not delete the project. Please try again." : null}
          onConfirm={() => deleteItem.mutate({ id: item.id }, {
            onSuccess: () => {
              setConfirmDelete(false);
              onOpenChange(false);
              queryClient.invalidateQueries({ queryKey: getGetTodoItemsQueryKey(listId) });
              queryClient.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
            },
          })}
        />
      )}
    </>
  );
}

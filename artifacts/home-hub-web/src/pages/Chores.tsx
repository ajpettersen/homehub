import React, { useState, useMemo, useEffect, useRef } from "react";
import { Bone, CardBones, PageSkeleton, RowBones } from "@/components/brand/PageSkeleton";
import {
  useGetChores, getGetChoresQueryKey,
  useCompleteChore,
  useCreateChore,
  useUpdateChore,
  useDeleteChore,
  useApproveChore,
  useRejectChore,
  usePostChoreAgain,
  getGetDashboardQueryKey,
  useGetProperties, getGetPropertiesQueryKey,
  useGetFamilyMembers, getGetFamilyMembersQueryKey,
  useGetWallets, getGetWalletsQueryKey,
  getGetPointsQueryKey,
  useCreateWalletTransaction,
  Chore,
  ChildWallet
} from "@workspace/api-client-react";
import { useActiveMember } from "@/context/ActiveMemberContext";
import { usePreferences } from "@/context/PreferencesContext";
import { ConfirmActionDialog } from "@/components/ui/confirm-action-dialog";
import { useQueryClient } from "@tanstack/react-query";
import { QuickSetupButton, QuickSetupCard, SHORT_LIST } from "@/components/home-setup/QuickSetupLinks";
import { CheckCircle2, Plus, Trash2, X, Check, Home, CalendarClock, CreditCard, ChevronRight, AlertCircle, Clock, CheckCircle, AlertTriangle, Smile, ListChecks, Wallet, AlarmClock, Star, MonitorPlay, Pencil, Users, Gift, ArrowRight, ListOrdered, MoreHorizontal, RotateCcw } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { NativeSelect } from "@/components/ui/native-select";
import { TabSection } from "@/components/settings/TabSection";
import { Link, useLocation, useSearch } from "wouter";
import { KidsAlarms } from "@/components/kids/KidsAlarms";
import { KidsMoney } from "@/components/kids/KidsMoney";
import { SavedShows } from "@/components/shows/SavedShows";
import { KidsPoints } from "@/components/kids/KidsPoints";
import { HomeTodaySwitch } from "@/components/kids/HomeTodaySwitch";
import { addDays, differenceInCalendarDays, isToday, parseISO } from "date-fns";
import { formatDateOnly, getLocalDateOnly, getResolvedTimeZone } from "@/lib/dateOnly";
import { PersonAvatar } from "@/components/PersonAvatar";

// ── types ─────────────────────────────────────────────────────────────────────

type Frequency = "once" | "daily" | "weekly" | "biweekly" | "monthly" | "custom";
const FREQUENCIES: { value: Frequency; label: string }[] = [
  { value: "once",      label: "One time" },
  { value: "daily",     label: "Daily" },
  { value: "weekly",    label: "Weekly" },
  { value: "biweekly",  label: "Bi-weekly" },
  { value: "monthly",   label: "Monthly" },
];

// ── utility ───────────────────────────────────────────────────────────────────

// The API's isOverdue compares against the server's UTC day, which is already
// tomorrow during US evenings; compare against the viewer's local day instead.
/**
 * Whether only a parent may move this chore's due date: a weekly, biweekly or
 * monthly chore that earns stars or money comes back on its due date's
 * schedule (api-server lib/choreEditRules.ts, which refuses it too).
 */
function dueDateIsParentOnly(chore: { frequency: string; points?: number; rewardCents?: number }): boolean {
  return ["weekly", "biweekly", "monthly"].includes(chore.frequency) && ((chore.points ?? 0) > 0 || (chore.rewardCents ?? 0) > 0);
}

function isChoreOverdue(chore: { completedAt?: string | null; dueDate?: string | null }): boolean {
  return !chore.completedAt && !!chore.dueDate && chore.dueDate < getLocalDateOnly();
}

/** A start date still to come, by the viewer's own day (migration 0126). */
function choreNotStarted(chore: { startDate?: string | null }): boolean {
  return !!chore.startDate && chore.startDate > getLocalDateOnly();
}

/** "Starts Fri" within the week, else "Starts Jan 9". */
function startsLabel(startDate: string): string {
  const days = differenceInCalendarDays(parseISO(startDate), new Date());
  if (days === 1) return "Starts tomorrow";
  return `Starts ${formatDateOnly(startDate, days < 7 ? "EEE" : "MMM d")}`;
}

function formatMoney(cents: number) {
  return `$${(Math.abs(cents) / 100).toFixed(2)}`;
}

// ── chore card ────────────────────────────────────────────────────────────────

function ChoreCard({
  chore,
  onComplete,
  onDelete,
  onUpdateDueDate,
  onApprove,
  onReject,
  onUpdatePoints,
  onEdit,
  updating,
  error,
  members,
  isParent,
  showAssignee = true,
  takenBy = [],
  onPostAgain,
}: {
  chore: Chore;
  /** A posting's takers' names (from their copies in the list). */
  takenBy?: string[];
  /** A finished up-for-grabs posting (every spot taken and done): put it up again. Parents only. */
  onPostAgain?: () => void;
  onComplete: () => void;
  onDelete: () => void;
  onEdit: () => void;
  showAssignee?: boolean;
  onUpdateDueDate: (dueDate: string) => void;
  onApprove: () => void;
  onReject: () => void;
  onUpdatePoints: (points: number) => void;
  updating: boolean;
  error: string | null;
  members: any[];
  isParent: boolean;
}) {
  const [pickedDate, setPickedDate] = useState(chore.dueDate ?? getLocalDateOnly());
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const isDone = chore.status === "approved";
  const isPending = chore.status === "pending";
  const notStarted = chore.status === "open" && !chore.completedAt && choreNotStarted(chore);
  // Every spot taken and every copy done: shown quietly, with "Post again" for parents.
  const finished = !!chore.upForGrabs && !!chore.grabFinished;
  // A finished posting's date is history, not a warning: no red "Was due" or "Due today".
  const overdue = chore.status === "open" && !notStarted && !finished && isChoreOverdue(chore);
  const dueToday = chore.status === "open" && !finished && chore.dueDate && isToday(parseISO(chore.dueDate));
  const hasReward = chore.rewardCents > 0;
  const [editingPoints, setEditingPoints] = useState(false);
  const [pointsDraft, setPointsDraft] = useState(String(chore.points));

  const assignee = members.find(m => m.id === chore.assigneeId);
  // Only a parent changes or removes a posting (the server refuses anyone else).
  const canManage = !chore.upForGrabs || isParent;
  const spotsLeft = Math.max(0, (chore.grabLimit ?? 1) - (chore.grabsTaken ?? 0));

  // A brief bounce the moment a chore flips to done — small reward for
  // finishing it, gone before it can feel like it's in the way.
  const [justCompleted, setJustCompleted] = useState(false);
  const wasDoneRef = useRef(isDone);
  useEffect(() => {
    if (isDone && !wasDoneRef.current) {
      setJustCompleted(true);
      const timer = setTimeout(() => setJustCompleted(false), 600);
      wasDoneRef.current = isDone;
      return () => clearTimeout(timer);
    }
    wasDoneRef.current = isDone;
    return undefined;
  }, [isDone]);

  // Quiet by colour, not opacity: faded text fell to about 3:1 in light mode,
  // and phones have no hover to bring it back.
  const urgency = finished
    ? "border-border/40 bg-muted/20"
    : isPending
    ? "border-primary/50 bg-primary/5"
    : overdue
    ? "border-destructive/40 bg-destructive/5"
    : dueToday
    ? "border-accent/60 bg-accent/5"
    : isDone
    ? "border-border/30 bg-muted/20 opacity-60 hover:opacity-100"
    : "border-border bg-card";

  const snoozeByDays = (days: number) => {
    const dueDate = getLocalDateOnly(addDays(new Date(), days));
    setPickedDate(dueDate);
    onUpdateDueDate(dueDate);
  };

  return (
    <div className={`group rounded-3xl border-2 transition-all shadow-sm hover:shadow-md ${urgency} overflow-hidden flex flex-col`}>
      <div className="flex items-start gap-4 p-4 sm:p-5">

        {/* Action Button / Status Icon */}
        <div className="pt-0.5 shrink-0">
          {chore.upForGrabs && (
            // A posting is taken on the wall screen, never checked off itself.
            <div className={`w-7 h-7 sm:w-8 sm:h-8 rounded-full flex items-center justify-center ${finished ? "bg-muted text-muted-foreground" : "bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300"}`} title="Up for grabs">
              <Gift className="w-4 h-4 sm:w-5 sm:h-5" aria-hidden="true" />
            </div>
          )}
          {notStarted && !chore.upForGrabs && (
            // Not anyone's job yet: nothing to check off until it starts.
            <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-full border-2 border-dashed border-muted-foreground/30 flex items-center justify-center text-muted-foreground" title="Coming up" role="img" aria-label="Coming up">
              <CalendarClock className="w-4 h-4" aria-hidden="true" />
            </div>
          )}
          {!chore.upForGrabs && !notStarted && !isDone && !isPending && (
            <button
              onClick={onComplete}
              disabled={updating}
              className={`relative w-7 h-7 sm:w-8 sm:h-8 rounded-full border-2 flex items-center justify-center transition-all after:absolute after:-inset-2 after:content-[''] focus:outline-none focus:ring-4 focus:ring-primary/20 disabled:opacity-50 ${
                overdue
                  ? "border-destructive/50 hover:bg-destructive/10 text-transparent hover:text-destructive"
                  : "border-muted-foreground/30 hover:border-primary hover:bg-primary/10 text-transparent hover:text-primary"
              }`}
              aria-label="Complete chore"
            >
              <Check className="w-4 h-4 sm:w-5 sm:h-5" />
            </button>
          )}
          {isDone && (
            <div className={`w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-green-500 flex items-center justify-center shadow-sm ${justCompleted ? "animate-bounce" : ""}`}>
              <Check className="w-4 h-4 sm:w-5 sm:h-5 text-white" />
            </div>
          )}
          {isPending && (
            <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-full border-2 border-primary border-dashed flex items-center justify-center animate-[spin_4s_linear_infinite]">
              <div className="w-2.5 h-2.5 sm:w-3 sm:h-3 rounded-full bg-primary" />
            </div>
          )}
        </div>

        {/* Content */}
        <div className="flex-1 min-w-0">
          <div className="flex items-start justify-between gap-2 pointer-fine:gap-3">
            <div className="min-w-0">
              <h3 className={`font-bold text-lg leading-snug break-words min-w-0 ${isDone ? "line-through text-muted-foreground" : finished ? "text-muted-foreground" : "text-foreground"}`}>
                {chore.title}
              </h3>
              {chore.upForGrabs && (finished ? (
                <p className="mt-0.5 text-xs font-bold text-muted-foreground">
                  Done{takenBy.length > 0 && <span className="font-medium"> · by {takenBy.join(", ")}</span>}
                </p>
              ) : (
                <p className="mt-0.5 text-xs font-bold text-amber-700 dark:text-amber-300">
                  {spotsLeft === 0 ? "All taken" : spotsLeft === 1 ? "1 spot left" : `${spotsLeft} spots left`}
                  {takenBy.length > 0 && <span className="font-medium text-muted-foreground"> · Taken by {takenBy.join(", ")}</span>}
                </p>
              ))}
            </div>
            {/* Right side badges / Delete */}
            <div className="flex items-center shrink-0 -my-2.5 -mr-2 pointer-fine:my-0 pointer-fine:mr-0 pointer-fine:gap-2">
              {assignee && showAssignee && (
                <PersonAvatar memberId={assignee.id} name={assignee.name} color={assignee.color} label={assignee.name.charAt(0)} className="w-8 h-8 font-bold text-sm shadow-sm" title={assignee.name} />
              )}
              {/* Edit, snooze and delete live behind one "⋯" so the card stays calm. */}
              {canManage && <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    disabled={updating}
                    className="flex min-h-11 min-w-11 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                    aria-label={`More for ${chore.title}`}
                    data-testid={`chore-menu-${chore.id}`}
                  >
                    <MoreHorizontal className="h-5 w-5" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-[200px]">
                  {chore.status === "open" && (
                    <>
                      <DropdownMenuItem onSelect={onEdit}><Pencil className="mr-2 h-4 w-4" /> Edit</DropdownMenuItem>
                      <DropdownMenuSeparator />
                      {(isParent || !dueDateIsParentOnly(chore)) && (
                        <>
                          <DropdownMenuLabel className="text-xs text-muted-foreground">Snooze</DropdownMenuLabel>
                          <DropdownMenuItem onSelect={() => snoozeByDays(1)}><AlarmClock className="mr-2 h-4 w-4" /> Until tomorrow</DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => snoozeByDays(7)}><AlarmClock className="mr-2 h-4 w-4" /> Until next week</DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => setDatePickerOpen(true)}><CalendarClock className="mr-2 h-4 w-4" /> Pick a due date…</DropdownMenuItem>
                          <DropdownMenuSeparator />
                        </>
                      )}
                    </>
                  )}
                  <DropdownMenuItem onSelect={onDelete} className="text-destructive focus:text-destructive"><Trash2 className="mr-2 h-4 w-4" /> Delete</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 mt-1.5 text-sm text-muted-foreground font-medium">
            <span className="bg-muted px-2 py-0.5 rounded-md text-xs">{FREQUENCIES.find(f => f.value === chore.frequency)?.label ?? chore.frequency}</span>
            {notStarted && chore.startDate && (
              <span className="flex items-center gap-1.5">
                <CalendarClock className="w-3.5 h-3.5" />
                Coming up · {startsLabel(chore.startDate)}
              </span>
            )}
            {chore.dueDate && !(notStarted && chore.frequency !== "once") && (
              <span className={`flex items-center gap-1.5 ${overdue ? "text-destructive font-bold" : dueToday ? "text-accent-foreground font-bold" : ""}`}>
                <CalendarClock className="w-3.5 h-3.5" />
                {overdue
                  ? (chore.frequency === "once" ? `Was due ${formatDateOnly(chore.dueDate, "MMM d")}` : "Overdue")
                  : dueToday ? "Due today" : `Due ${formatDateOnly(chore.dueDate, "MMM d")}`}
              </span>
            )}
            {chore.propertyName && (
              <span className="flex items-center gap-1.5">
                <Home className="w-3.5 h-3.5" />{chore.propertyName}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 mt-3">
            {editingPoints ? (
              <form
                className="inline-flex items-center gap-1"
                onSubmit={e => {
                  e.preventDefault();
                  const n = Number(pointsDraft);
                  if (!Number.isInteger(n) || n < 0 || n > 1000) return;
                  onUpdatePoints(n);
                  setEditingPoints(false);
                }}
              >
                <input
                  autoFocus
                  aria-label={`Stars for ${chore.title}`}
                  type="number"
                  min="0"
                  max="1000"
                  step="1"
                  value={pointsDraft}
                  onChange={e => setPointsDraft(e.target.value)}
                  className="w-20 min-h-11 rounded-lg border-2 border-border bg-background px-2 text-sm font-bold focus:outline-none focus:border-primary"
                />
                <button type="submit" className="min-h-11 min-w-11 flex items-center justify-center rounded-lg bg-primary text-primary-foreground" aria-label="Save stars"><Check className="w-4 h-4" /></button>
                <button type="button" onClick={() => { setEditingPoints(false); setPointsDraft(String(chore.points)); }} className="min-h-11 min-w-11 flex items-center justify-center rounded-lg bg-muted text-foreground" aria-label="Cancel"><X className="w-4 h-4" /></button>
              </form>
            ) : isParent && chore.status === "open" ? (
              <button
                type="button"
                onClick={() => { setPointsDraft(String(chore.points)); setEditingPoints(true); }}
                className="relative inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-100 dark:bg-amber-900/30 text-amber-800 dark:text-amber-300 text-xs font-bold shadow-sm hover:ring-2 hover:ring-amber-400/50 transition-shadow after:absolute after:inset-x-0 after:-inset-y-2.5 after:content-['']"
                aria-label={`${chore.points} stars. Change stars for ${chore.title}`}
                title="Change stars"
              >
                <Star className="w-3.5 h-3.5" aria-hidden="true" /> {chore.points}
              </button>
            ) : chore.points > 0 ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-100 dark:bg-amber-900/30 text-amber-800 dark:text-amber-300 text-xs font-bold shadow-sm">
                <Star className="w-3.5 h-3.5" aria-hidden="true" /> {chore.points}<span className="sr-only"> stars</span>
              </span>
            ) : null}
            {hasReward && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400 text-xs font-bold shadow-sm">
                <CreditCard className="w-3.5 h-3.5" /> {formatMoney(chore.rewardCents)}
              </span>
            )}
            {isPending && !isParent && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-primary/10 text-primary text-xs font-bold">
                <Clock className="w-3.5 h-3.5" /> Awaiting Approval
              </span>
            )}
            {isDone && chore.completedBy && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-muted text-muted-foreground text-xs font-bold">
                <CheckCircle className="w-3.5 h-3.5" /> Done by {chore.completedBy}
              </span>
            )}
          </div>

          {/* Bundles */}
          {chore.bundleItems && chore.bundleItems.length > 0 && (
            <div className="mt-4 space-y-2">
              {chore.bundleItems.map((item, i) => (
                <div key={i} className="flex items-start gap-2.5 text-sm">
                  <div className={`mt-1.5 w-1.5 h-1.5 rounded-full shrink-0 ${isDone ? "bg-muted-foreground" : "bg-primary/60"}`} />
                  <span className={`break-words min-w-0 ${isDone ? "line-through text-muted-foreground" : "text-foreground font-medium"}`}>
                    {item}
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* Parent Approval Actions */}
          {isPending && isParent && (
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button
                onClick={onApprove}
                disabled={updating}
                className="flex-1 sm:flex-none flex items-center justify-center whitespace-nowrap min-h-[44px] gap-2 px-4 py-2.5 rounded-xl bg-primary text-primary-foreground font-bold hover:bg-primary/90 transition-colors shadow-md hover:shadow-lg hover:-translate-y-0.5 disabled:opacity-50"
              >
                {/* A kids' home job (Maintenance → "Kids can do this") is worth stars only; approving also marks the task done. */}
                <Check className="w-4 h-4" /> {chore.rewardCents > 0 ? "Approve & Pay" : "Approve"}
              </button>
              <button
                onClick={onReject}
                disabled={updating}
                className="flex-1 sm:flex-none flex items-center justify-center whitespace-nowrap min-h-[44px] gap-2 px-4 py-2.5 rounded-xl bg-muted text-foreground font-bold hover:bg-muted-foreground/10 transition-colors disabled:opacity-50"
              >
                <X className="w-4 h-4" /> Reject
              </button>
            </div>
          )}

          {finished && isParent && onPostAgain && (
            <div className="mt-4">
              <button
                type="button"
                onClick={onPostAgain}
                disabled={updating}
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border-2 border-border bg-background px-4 text-sm font-bold text-foreground transition-colors hover:border-primary/50 hover:bg-primary/5 hover:text-primary disabled:opacity-50"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" /> Post again
              </button>
            </div>
          )}

          {error && (
            <div role="alert" className="mt-4 flex items-center gap-2 text-sm font-semibold text-destructive bg-destructive/10 p-3 rounded-lg">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <p>{error}</p>
            </div>
          )}
        </div>
      </div>

      {/* Due date picker: opened from the "⋯" menu, gone again once set. */}
      {chore.status === "open" && datePickerOpen && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border/40 px-4 py-3 sm:px-5 bg-muted/10">
          <label className="text-xs font-bold text-muted-foreground" htmlFor={`chore-due-date-${chore.id}`}>Due date</label>
          <input
            id={`chore-due-date-${chore.id}`}
            type="date"
            autoFocus
            value={pickedDate}
            onChange={event => setPickedDate(event.target.value)}
            className="rounded-lg border-2 min-h-11 border-border bg-background px-2.5 py-1.5 text-xs font-medium focus:border-primary focus:outline-none w-[140px] sm:w-auto"
          />
          <button
            type="button"
            onClick={() => { if (pickedDate) { onUpdateDueDate(pickedDate); setDatePickerOpen(false); } }}
            disabled={!pickedDate || updating || pickedDate === chore.dueDate}
            className="rounded-lg bg-foreground min-h-11 min-w-11 px-3 py-1.5 text-xs font-bold text-background disabled:opacity-50 transition-colors hover:bg-foreground/90 shrink-0"
          >
            Set
          </button>
          <button
            type="button"
            onClick={() => { setDatePickerOpen(false); setPickedDate(chore.dueDate ?? getLocalDateOnly()); }}
            className="min-h-11 rounded-lg px-3 text-xs font-bold text-muted-foreground hover:bg-muted"
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}

// ── chore form (new and edit) ─────────────────────────────────────────────────

const EVERY_KID = "__every_kid__";
/** "Up for grabs": no one assigned; any kid takes it on the wall screen. */
const UP_FOR_GRABS = "__up_for_grabs__";

function ChoreForm({
  properties,
  members,
  initial,
  presetAssigneeId,
  isParent,
  onSubmit,
  onCancel,
  saving,
  createError,
}: {
  properties: any[];
  members: any[];
  /** The chore being edited; absent for a new one. */
  initial?: Chore;
  /** A new chore started from a kid's column: that kid is already picked (or UP_FOR_GRABS, from "Post a bonus chore"). */
  presetAssigneeId?: string;
  isParent: boolean;
  onSubmit: (data: any) => void;
  onCancel: () => void;
  saving: boolean;
  createError?: string | null;
}) {
  const editing = !!initial;
  const [title, setTitle] = useState(initial?.title ?? "");
  const [propertyId, setPropertyId] = useState(initial?.propertyId ?? properties[0]?.id ?? "");
  // "+ Post a bonus chore" opens the form already up for grabs, as a one-off.
  const [frequency, setFrequency] = useState<Frequency>((initial?.frequency as Frequency) ?? (presetAssigneeId === UP_FOR_GRABS ? "once" : "weekly"));
  const [assigneeId, setAssigneeId] = useState(initial?.upForGrabs ? UP_FOR_GRABS : initial?.assigneeId ?? presetAssigneeId ?? "");
  const [grabLimit, setGrabLimit] = useState(initial?.grabLimit ?? 1);
  const [dueDate, setDueDate] = useState(initial?.dueDate ?? "");
  const [startDate, setStartDate] = useState(initial?.startDate ?? "");
  const [rewardAmount, setRewardAmount] = useState(initial && initial.rewardCents > 0 ? (initial.rewardCents / 100).toFixed(2) : "");
  const [pointsAmount, setPointsAmount] = useState(String(initial?.points ?? 10));
  const [bundleItems, setBundleItems] = useState<string[]>(initial?.bundleItems ?? []);
  const [newItem, setNewItem] = useState("");
  const [formError, setFormError] = useState("");
  const titleRef = useRef<HTMLInputElement>(null);
  // Homes can finish loading after the form opens: fall back to the first one.
  const chosenPropertyId = propertyId || properties[0]?.id || "";
  const noHome = properties.length === 0;
  const isPaid = Number(rewardAmount) > 0;
  const everyKid = assigneeId === EVERY_KID;
  const upForGrabs = assigneeId === UP_FOR_GRABS;
  // Editing, only a parent changes who it's for, how often it repeats, its
  // points, reward or up-for-grabs settings (the server enforces the same).
  const parentOnly = editing && !isParent;
  // Only a parent posts one, and a kid's copy of a posting can't become one.
  const canPost = isParent && !initial?.grabbedFromId;
  const kids = members.filter(member => member.role === "child");
  const eligibleAssignees = isPaid ? kids : members.filter(member => member.role !== "pet");

  React.useEffect(() => {
    if (isPaid && !everyKid && !upForGrabs && !eligibleAssignees.some(member => String(member.id) === String(assigneeId))) {
      setAssigneeId("");
    }
  }, [isPaid, everyKid, upForGrabs, assigneeId, eligibleAssignees]);

  const handle = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    if (!title.trim()) return;
    if (!chosenPropertyId) {
      setFormError("Add your home first: chores belong to a home.");
      return;
    }

    let rewardCents = 0;
    if (rewardAmount) {
      const parsed = parseFloat(rewardAmount);
      if (!isNaN(parsed) && parsed > 0) {
        rewardCents = Math.round(parsed * 100);
      }
    }
    if (rewardCents > 0 && !assigneeId) {
      setFormError("Choose which child can earn this reward.");
      return;
    }
    if (frequency === "once" && !dueDate && !upForGrabs) {
      setFormError("Pick the day it's due.");
      return;
    }
    if (frequency === "once" && startDate && dueDate && dueDate < startDate) {
      setFormError("The due day can't be before it starts.");
      return;
    }

    onSubmit({
      title: title.trim(),
      propertyId: chosenPropertyId,
      frequency,
      ...(upForGrabs
        ? { upForGrabs: true, grabLimit }
        : everyKid
          ? { assignToAllKids: true }
          : { assigneeId: assigneeId || null, ...(initial?.upForGrabs ? { upForGrabs: false } : {}) }),
      dueDate: dueDate || null,
      // When it starts is a parent's call (the server checks too).
      ...(isParent ? { startDate: startDate || null } : {}),
      // Only a parent sets what a chore is worth; others leave it as it was.
      ...(isParent || !editing ? { points: Math.min(1000, Math.max(0, Math.round(Number(pointsAmount) || 0))) } : {}),
      rewardCents,
      bundleItems: editing ? bundleItems : bundleItems.length > 0 ? bundleItems : undefined,
    });
  };

  const addBundleItem = () => {
    if (newItem.trim()) {
      setBundleItems([...bundleItems, newItem.trim()]);
      setNewItem("");
    }
  };

  const removeBundleItem = (index: number) => {
    setBundleItems(bundleItems.filter((_, i) => i !== index));
  };

  const fieldLabel = "text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2 block";
  const fieldInput = "w-full bg-background border-2 border-border rounded-xl px-3 py-3 min-h-11 text-sm font-medium focus:outline-none focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-foreground/20 backdrop-blur-sm animate-in fade-in duration-200 overflow-y-auto">
      <div className="bg-card w-full max-w-lg rounded-[2rem] shadow-2xl border-2 border-border overflow-hidden flex flex-col max-h-full animate-in zoom-in-95 duration-300">
        <div className="px-6 py-5 border-b border-border/50 flex items-center justify-between bg-muted/30 shrink-0">
          <h2 className="font-serif text-2xl font-bold text-foreground">{editing ? "Edit Chore" : "New Chore"}</h2>
          <button onClick={onCancel} aria-label="Close" className="w-11 h-11 rounded-full flex items-center justify-center hover:bg-muted text-muted-foreground transition-colors shrink-0">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handle} className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6">
          {!editing && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="w-full sm:w-auto text-xs font-bold text-muted-foreground uppercase tracking-wider">Quick start</span>
              <button
                type="button"
                onClick={() => {
                  setFrequency("daily");
                  setDueDate("");
                  if (!title.trim()) setTitle("Read for 20 minutes");
                  if (kids.length > 1) setAssigneeId(EVERY_KID);
                  titleRef.current?.focus();
                }}
                className="inline-flex items-center gap-1.5 min-h-11 px-3 rounded-xl border-2 border-border bg-background text-sm font-bold text-foreground hover:border-foreground/40 transition-colors"
              >
                <Star className="w-4 h-4 text-amber-500" aria-hidden="true" /> Daily activity
              </button>
              <button
                type="button"
                onClick={() => {
                  setFrequency("once");
                  if (!dueDate) setDueDate(getLocalDateOnly());
                  titleRef.current?.focus();
                }}
                className="inline-flex items-center gap-1.5 min-h-11 px-3 rounded-xl border-2 border-border bg-background text-sm font-bold text-foreground hover:border-foreground/40 transition-colors"
              >
                <CalendarClock className="w-4 h-4" aria-hidden="true" /> One-time task
              </button>
              {canPost && kids.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setFrequency("once");
                    setAssigneeId(UP_FOR_GRABS);
                    titleRef.current?.focus();
                  }}
                  className="inline-flex items-center gap-1.5 min-h-11 px-3 rounded-xl border-2 border-border bg-background text-sm font-bold text-foreground hover:border-foreground/40 transition-colors"
                >
                  <Gift className="w-4 h-4 text-amber-500" aria-hidden="true" /> Bonus up for grabs
                </button>
              )}
            </div>
          )}

          {/* Title */}
          <div>
            <label htmlFor="chore-title" className={fieldLabel}>What needs to be done?</label>
            <input
              id="chore-title"
              ref={titleRef}
              autoFocus
              required
              value={title}
              onChange={e => setTitle(e.target.value)}
              className="w-full bg-background border-2 border-border rounded-xl px-4 py-3 min-h-11 font-medium text-lg focus:outline-none focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all placeholder:text-muted-foreground/50"
              placeholder="e.g. Clean the kitchen"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            {/* Property (across both columns while it's the one-line "add your home" note) */}
            <div className={noHome ? "sm:col-span-2" : undefined}>
              <label htmlFor={noHome ? undefined : "chore-property"} className={fieldLabel}>Property</label>
              {noHome ? (
                <div className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 rounded-xl border-2 border-dashed border-border pl-3 pr-1 text-sm">
                  <p className="font-medium text-muted-foreground">No home added yet.</p>
                  <Link href="/tasks?view=maintenance#properties" className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 font-semibold text-primary hover:underline">
                    Add your home <ArrowRight className="h-4 w-4" aria-hidden />
                  </Link>
                </div>
              ) : (
                <NativeSelect id="chore-property" value={chosenPropertyId} onChange={e => setPropertyId(e.target.value)} className="h-12 w-full border-2 border-border font-medium" required>
                  {properties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </NativeSelect>
              )}
            </div>

            {/* Assignee */}
            <div>
              <label htmlFor="chore-assignee" className={fieldLabel}>Assign to</label>
              <NativeSelect id="chore-assignee" value={assigneeId} onChange={e => setAssigneeId(e.target.value)} className="h-12 w-full border-2 border-border font-medium" required={isPaid} disabled={parentOnly}>
                <option value="">{isPaid ? "Choose a child" : "Anyone"}</option>
                {kids.length > 1 && <option value={EVERY_KID}>Everyone (each kid does it)</option>}
                {(canPost || upForGrabs) && kids.length > 0 && <option value={UP_FOR_GRABS}>Up for grabs (a kid takes it)</option>}
                {eligibleAssignees.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
              </NativeSelect>
              {parentOnly && (
                <p className="mt-1.5 text-xs text-muted-foreground">Only a parent changes who it's for, how often it repeats, or its reward.</p>
              )}
              {everyKid && (
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {editing ? "Each kid who doesn't have it yet gets their own copy." : `Makes ${kids.length} chores, one for each kid.`}
                </p>
              )}
              {upForGrabs && (
                <div className="mt-2 space-y-1.5">
                  <label htmlFor="chore-grab-limit" className="flex items-center justify-between gap-2 text-sm font-semibold text-foreground">
                    How many kids can take it
                    <NativeSelect id="chore-grab-limit" value={grabLimit} disabled={parentOnly} onChange={e => setGrabLimit(Number(e.target.value))}
                      className="border-2 border-border font-medium">
                      {Array.from({ length: Math.min(10, Math.max(kids.length, grabLimit)) }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}
                    </NativeSelect>
                  </label>
                  <p className="text-xs text-muted-foreground">Shows on the wall screen. A kid taps it, picks their name, and it becomes theirs for today.</p>
                </div>
              )}
            </div>
          </div>

          {/* Frequency */}
          <div>
            <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-3 block">Repeats</label>
            <div className="flex gap-2 flex-wrap" role="radiogroup" aria-label="Repeats">
              {FREQUENCIES.map(f => (
                <button
                  key={f.value}
                  type="button"
                  role="radio"
                  aria-checked={frequency === f.value}
                  onClick={() => setFrequency(f.value)}
                  disabled={parentOnly && frequency !== f.value}
                  className={`px-4 py-2 min-h-[44px] rounded-xl text-sm font-bold transition-all border-2 ${
                    frequency === f.value
                      ? "bg-foreground text-background border-foreground shadow-md"
                      : "border-border text-muted-foreground hover:border-foreground/40 bg-background"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {/* Due date / deadline */}
          <div>
            <label htmlFor="chore-due" className={fieldLabel}>{frequency === "once" ? "Due by" : "Next due (optional)"}</label>
            <div className="flex items-center gap-2">
              <input
                id="chore-due"
                type="date"
                value={dueDate}
                disabled={parentOnly && !!initial && dueDateIsParentOnly(initial)}
                required={frequency === "once"}
                onChange={e => setDueDate(e.target.value)}
                className={`${fieldInput} sm:max-w-[14rem]`}
              />
              {dueDate && frequency !== "once" && !(parentOnly && initial && dueDateIsParentOnly(initial)) && (
                <button type="button" onClick={() => setDueDate("")} className="min-h-11 px-3 rounded-xl text-sm font-bold text-muted-foreground hover:bg-muted">
                  Clear
                </button>
              )}
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">
              {parentOnly && initial && dueDateIsParentOnly(initial)
                ? "Only a parent moves this chore's due date."
                : frequency === "once"
                ? "Shows on the wall screen until it's done."
                : "Without a date it's on the list every day until it's checked off."}
            </p>
          </div>

          {/* Start date: parents only; a chore stays off the wall screen until then */}
          {isParent ? (
            <div>
              <label htmlFor="chore-starts" className={fieldLabel}>Starts (optional)</label>
              <div className="flex items-center gap-2">
                <input
                  id="chore-starts"
                  type="date"
                  value={startDate}
                  min={editing ? undefined : getLocalDateOnly()}
                  onChange={e => setStartDate(e.target.value)}
                  className={`${fieldInput} sm:max-w-[14rem]`}
                />
                {startDate && (
                  <button type="button" onClick={() => setStartDate("")} className="min-h-11 px-3 rounded-xl text-sm font-bold text-muted-foreground hover:bg-muted">
                    Clear
                  </button>
                )}
              </div>
              <p className="mt-1.5 text-xs text-muted-foreground">
                {startDate
                  ? "Not on the wall screen and can't be checked off until then."
                  : "Leave empty to start now."}
              </p>
            </div>
          ) : initial?.startDate && choreNotStarted(initial) ? (
            <p className="text-sm text-muted-foreground">{startsLabel(initial.startDate)}. Only a parent changes when it starts.</p>
          ) : null}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
          {/* Points */}
          <div>
            <label htmlFor="chore-points" className={fieldLabel}>Stars</label>
            <div className="relative">
              <Star className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-amber-500" aria-hidden="true" />
              <input
                id="chore-points"
                type="number"
                min="0"
                max="1000"
                step="1"
                inputMode="numeric"
                value={pointsAmount}
                disabled={editing && !isParent}
                onChange={e => setPointsAmount(e.target.value)}
                className="w-full bg-background border-2 border-border rounded-xl pl-9 pr-4 py-3 min-h-11 font-medium focus:outline-none focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all disabled:opacity-60"
              />
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">{editing && !isParent ? "Only a parent changes stars." : !assigneeId ? "Go to the kid it's assigned to." : isPaid ? "Earned when you approve it." : "Earned when it's checked off."}</p>
          </div>

          {/* Reward */}
          <div>
            <label htmlFor="chore-allowance" className={fieldLabel}>Allowance (Optional)</label>
            <div className="relative">
              <span className="absolute left-4 top-1/2 -translate-y-1/2 text-muted-foreground font-bold text-lg">$</span>
              <input
                id="chore-allowance"
                type="number"
                min="0"
                step="0.01"
                value={rewardAmount}
                disabled={parentOnly}
                onChange={e => setRewardAmount(e.target.value)}
                className="w-full bg-background border-2 border-border rounded-xl pl-8 pr-4 py-3 min-h-11 font-medium focus:outline-none focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all disabled:opacity-60"
                placeholder="0.00"
              />
            </div>
          </div>
          </div>

          {/* Checklist Bundles */}
          <div>
            <label className={fieldLabel}>Checklist Items (Optional)</label>
            <div className="space-y-3">
              {bundleItems.map((item, i) => (
                <div key={i} className="flex items-center gap-2 bg-muted/50 px-3 py-2 min-h-11 rounded-xl border border-border/50">
                  <div className="w-1.5 h-1.5 rounded-full bg-primary/60 shrink-0" />
                  <span className="flex-1 text-sm font-medium text-foreground break-words min-w-0">{item}</span>
                  <button type="button" onClick={() => removeBundleItem(i)} disabled={parentOnly && isPaid} aria-label={`Remove ${item}`} className="p-2 min-h-11 min-w-[44px] flex items-center justify-center text-muted-foreground hover:text-destructive transition-colors rounded-lg shrink-0">
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ))}
              <div className="flex gap-2">
                <input
                  type="text"
                  value={newItem}
                  aria-label="New checklist item"
                  disabled={parentOnly && isPaid}
                  onChange={e => setNewItem(e.target.value)}
                  onKeyDown={e => { if(e.key === 'Enter') { e.preventDefault(); addBundleItem(); } }}
                  placeholder="Add an item to the bundle..."
                  className="flex-1 bg-background border-2 border-border rounded-xl px-3 py-2 min-h-11 text-sm font-medium focus:outline-none focus:border-primary transition-all min-w-0"
                />
                <button
                  type="button"
                  onClick={addBundleItem}
                  disabled={!newItem.trim() || (parentOnly && isPaid)}
                  className="px-4 py-2 min-h-11 rounded-xl bg-muted text-foreground font-bold text-sm hover:bg-foreground hover:text-background transition-colors disabled:opacity-50 shrink-0"
                >
                  Add
                </button>
              </div>
            </div>
          </div>

          {formError && <p role="alert" className="text-sm font-semibold text-destructive">{formError}</p>}
          {createError && <p role="alert" className="text-sm font-semibold text-destructive">{createError}</p>}
        </form>

        <div className="p-4 sm:p-5 border-t border-border/50 bg-muted/30 flex gap-3 shrink-0">
          <button type="button" onClick={onCancel} className="flex-1 py-3.5 min-h-11 font-bold rounded-xl border-2 border-border text-foreground hover:bg-background transition-colors flex items-center justify-center gap-2">
            Cancel
          </button>
          <button type="submit" onClick={handle} disabled={saving} className="flex-[2] py-3.5 min-h-11 font-bold rounded-xl bg-primary text-primary-foreground hover:bg-primary/90 transition-all shadow-md shadow-primary/20 flex items-center justify-center gap-2 disabled:opacity-50">
            {saving ? "Saving…" : editing ? "Save Changes" : "Create Chore"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── wallet transaction modal ───────────────────────────────────────────────────

function WalletTransactionModal({
  wallet,
  onClose,
  onSave,
  saving,
  saveError
}: {
  wallet: ChildWallet;
  onClose: () => void;
  onSave: (amountCents: number, description: string, type: "manual_credit" | "manual_debit") => void;
  saving: boolean;
  saveError?: string | null;
}) {
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [isAdd, setIsAdd] = useState(true);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseFloat(amount);
    if (isNaN(parsed) || parsed <= 0 || !description.trim()) return;
    const cents = Math.round(parsed * 100);
    onSave(isAdd ? cents : -cents, description.trim(), isAdd ? "manual_credit" : "manual_debit");
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-foreground/20 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="bg-card w-full max-w-sm rounded-[2rem] shadow-2xl border-2 border-border p-5 sm:p-6 animate-in zoom-in-95 duration-300">
        <div className="flex items-center justify-between mb-5 sm:mb-6">
          <h2 className="font-serif text-xl font-bold text-foreground">Adjust Allowance</h2>
          <button onClick={onClose} aria-label="Close" className="w-11 h-11 rounded-full flex items-center justify-center hover:bg-muted text-muted-foreground transition-colors shrink-0">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="flex p-1 bg-muted rounded-xl gap-1 border border-border/50">
            <button
              type="button"
              onClick={() => setIsAdd(true)}
              className={`flex-1 min-h-[44px] py-2 text-sm font-bold rounded-lg transition-all ${isAdd ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
            >
              Add Funds
            </button>
            <button
              type="button"
              onClick={() => setIsAdd(false)}
              className={`flex-1 min-h-[44px] py-2 text-sm font-bold rounded-lg transition-all ${!isAdd ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
            >
              Deduct
            </button>
          </div>

          <div>
            <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2 block">Amount</label>
            <div className="relative">
              <span className="absolute left-4 top-1/2 -translate-y-1/2 text-muted-foreground font-bold text-lg">$</span>
              <input
                autoFocus
                type="number"
                min="0.01"
                step="0.01"
                required
                value={amount}
                onChange={e => setAmount(e.target.value)}
                className="w-full bg-background border-2 border-border rounded-xl pl-8 pr-4 py-3 min-h-11 font-bold text-lg focus:outline-none focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all"
                placeholder="0.00"
              />
            </div>
          </div>

          <div>
            <label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2 block">Reason</label>
            <input
              type="text"
              required
              value={description}
              onChange={e => setDescription(e.target.value)}
              className="w-full bg-background border-2 border-border rounded-xl px-4 py-3 min-h-11 font-medium focus:outline-none focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all"
              placeholder={isAdd ? "e.g. Good grades" : "e.g. Bought a toy"}
            />
          </div>

          {saveError && <p role="alert" className="text-sm font-semibold text-destructive">{saveError}</p>}

          <button type="submit" disabled={saving} className="w-full py-3.5 min-h-11 font-bold rounded-xl bg-foreground text-background hover:bg-foreground/90 transition-all shadow-md mt-4 disabled:opacity-50">
            {saving ? "Saving..." : "Confirm"}
          </button>
        </form>
      </div>
    </div>
  );
}

// ── main page ─────────────────────────────────────────────────────────────────

/** `isEmbedded`: the chores alone, inside Tasks → Kids' chores (no Kids header or Points/Wallet/Alarms tabs). */
export function ChoresView({ isEmbedded = false }: { isEmbedded?: boolean }) {
  const queryClient = useQueryClient();
  const { activeMember } = useActiveMember();
  const { preferences } = usePreferences();

  const isParent = activeMember?.role === "parent";

  const [location, setLocation] = useLocation();
  const viewParam = new URLSearchParams(useSearch()).get("view");
  const view: KidsView = !isEmbedded && (viewParam === "points" || viewParam === "wallet" || viewParam === "routines" || viewParam === "alarms" || (viewParam === "shows" && isParent)) ? viewParam : "chores";
  const setView = (next: KidsView) => setLocation(next === "chores" ? location : `${location}?view=${next}`);

  const choresParams = { timezone: getResolvedTimeZone() };
  const { data: chores, isLoading, isError: isChoresError, refetch: refetchChores } = useGetChores(choresParams, { query: { queryKey: getGetChoresQueryKey(choresParams), retry: false } });
  const { data: properties } = useGetProperties({ query: { queryKey: getGetPropertiesQueryKey() } });
  const { data: members } = useGetFamilyMembers({ query: { queryKey: getGetFamilyMembersQueryKey() } });
  const { data: wallets, isLoading: walletsLoading, isError: walletsError, refetch: refetchWallets } = useGetWallets({ query: { queryKey: getGetWalletsQueryKey() } });

  const completeChore = useCompleteChore();
  const createChore = useCreateChore();
  const updateChore = useUpdateChore();
  const deleteChore = useDeleteChore();
  const postChoreAgain = usePostChoreAgain();
  const approveChore = useApproveChore();
  const rejectChore = useRejectChore();
  const createWalletTx = useCreateWalletTransaction();

  const [adding, setAdding] = useState(false);
  // Who a new chore is for when it's started from a kid's column.
  const [addingFor, setAddingFor] = useState<string | undefined>(undefined);
  const [editingChore, setEditingChore] = useState<Chore | null>(null);
  const [filter, setFilter] = useState<"all" | "mine" | "today" | "pending" | "done">(() => preferences.tabs.chores.defaultFilter);
  const [transactWallet, setTransactWallet] = useState<ChildWallet | null>(null);
  const [deletingChore, setDeletingChore] = useState<{ id: string; title: string } | null>(null);
  const [actionErrors, setActionErrors] = useState<Record<string, string>>({});

  const clearError = (id: string) => {
    setActionErrors(prev => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const invalidateChores = () => {
    queryClient.invalidateQueries({ queryKey: getGetChoresQueryKey() });
    queryClient.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
    queryClient.invalidateQueries({ queryKey: getGetPointsQueryKey() });
    queryClient.invalidateQueries({ predicate: q => typeof q.queryKey[0] === "string" && (q.queryKey[0] as string).startsWith("/api/points/") });
  };

  const invalidateWallets = () => {
    queryClient.invalidateQueries({ queryKey: getGetWalletsQueryKey() });
  };

  const handleComplete = (id: string) => {
    clearError(id);
    completeChore.mutate(
      { id, data: { completedBy: activeMember?.name ?? "Someone" } },
      {
        onSuccess: invalidateChores,
        onError: () => setActionErrors(prev => ({ ...prev, [id]: "Failed to complete chore. Please try again." }))
      }
    );
  };

  // A finished bonus chore goes up again as a new posting; the old one stays as history.
  const handlePostAgain = (id: string) => {
    clearError(id);
    postChoreAgain.mutate(
      { id },
      {
        onSuccess: invalidateChores,
        onError: () => setActionErrors(prev => ({ ...prev, [id]: "Couldn't post it again. Please try again." })),
      }
    );
  };

  const handleDelete = (chore: Chore) => {
    deleteChore.reset();
    setDeletingChore({ id: chore.id, title: chore.title });
  };

  const handleUpdateDueDate = (id: string, dueDate: string) => {
    clearError(id);
    updateChore.mutate(
      { id, data: { dueDate } },
      {
        onSuccess: invalidateChores,
        onError: () => setActionErrors(prev => ({ ...prev, [id]: "Failed to update date. Please try again." }))
      }
    );
  };

  const handleUpdatePoints = (id: string, points: number) => {
    clearError(id);
    updateChore.mutate(
      { id, data: { points } },
      {
        onSuccess: invalidateChores,
        onError: () => setActionErrors(prev => ({ ...prev, [id]: "Failed to update stars. Please try again." }))
      }
    );
  };

  const handleApprove = (id: string) => {
    clearError(id);
    approveChore.mutate(
      { id },
      {
        onSuccess: () => {
          invalidateChores();
          invalidateWallets();
        },
        onError: () => setActionErrors(prev => ({ ...prev, [id]: "Failed to approve chore. Please try again." }))
      }
    );
  };

  const handleReject = (id: string) => {
    clearError(id);
    rejectChore.mutate(
      { id },
      {
        onSuccess: invalidateChores,
        onError: () => setActionErrors(prev => ({ ...prev, [id]: "Failed to reject chore. Please try again." }))
      }
    );
  };

  // ── derived data ─────────────────────────────────────────────────────────────

  const filteredChores = useMemo(() => {
    if (!chores) return [];
    let list = chores;
    if (filter === "mine" && activeMember) list = list.filter(c => c.assigneeId === activeMember.id);
    if (filter === "today") list = list.filter(c => c.status === "open" && c.dueDate && isToday(parseISO(c.dueDate)));
    if (filter === "pending") list = list.filter(c => c.status === "pending");
    if (filter === "done") list = list.filter(c => c.status === "approved");

    if (filter !== "done") {
      list = list.filter(c => c.status !== "approved");
    }

    return list.sort((a, b) => {
      if (a.status === "pending" && b.status !== "pending") return -1;
      if (b.status === "pending" && a.status !== "pending") return 1;

      const aOverdue = isChoreOverdue(a);
      const bOverdue = isChoreOverdue(b);
      if (aOverdue && !bOverdue) return -1;
      if (bOverdue && !aOverdue) return 1;

      if (!a.dueDate && b.dueDate) return 1;
      if (a.dueDate && !b.dueDate) return -1;
      if (a.dueDate && b.dueDate) {
        return a.dueDate.localeCompare(b.dueDate);
      }

      return a.title.localeCompare(b.title);
    });
  }, [chores, filter, activeMember]);

  // A column per kid (oldest first), then grown-ups, then chores for anyone.
  const choreColumns = useMemo(() => {
    const people = [...(members ?? [])].filter(member => member.role !== "pet").sort((a, b) => {
      if (a.role !== b.role) return a.role === "child" ? -1 : 1;
      if (a.birthDate && b.birthDate && a.birthDate !== b.birthDate) return a.birthDate.localeCompare(b.birthDate);
      if (!!a.birthDate !== !!b.birthDate) return a.birthDate ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    const columns = people.map(member => ({
      key: member.id,
      member: member as typeof member | null,
      chores: filteredChores.filter(chore => chore.assigneeId === member.id),
    }));
    const unassigned = filteredChores.filter(chore => !chore.upForGrabs && (!chore.assigneeId || !people.some(member => member.id === chore.assigneeId)));
    // Every kid always gets a column (empty ones say so), whatever the filter:
    // a kid with nothing due today used to drop off the page and looked deleted.
    // "Mine" is the one exception: it's about the person using the app.
    return [
      ...columns.filter(column => (filter !== "mine" && column.member?.role === "child") || column.chores.length > 0),
      ...(unassigned.length ? [{ key: "anyone", member: null, chores: unassigned }] : []),
    ];
  }, [members, filteredChores, filter]);

  // "Up for grabs" is its own section, always shown (whatever the filter), so
  // families know bonus chores exist. Who took each one comes from the kids'
  // copies in the same list (grabbedFromId). Finished ones (every spot taken
  // and done) come last, quietly, with "Post again"; one posted again is kept
  // as history (status approved) and not shown.
  const grabs = useMemo(() => {
    const all = chores ?? [];
    const postings = all.filter(chore => chore.upForGrabs && chore.status !== "approved");
    return [...postings.filter(posting => !posting.grabFinished), ...postings.filter(posting => posting.grabFinished)].map(posting => ({
      posting,
      takenBy: [...new Set(all
        .filter(copy => copy.grabbedFromId === posting.id && copy.assigneeId)
        .map(copy => (members ?? []).find(member => member.id === copy.assigneeId)?.name)
        .filter((name): name is string => !!name))],
    }));
  }, [chores, members]);
  const hasKids = (members ?? []).some(member => member.role === "child");

  const stats = useMemo(() => {
    if (!chores) return { total: 0, pending: 0, done: 0, mine: 0, today: 0 };
    return {
      total: chores.filter(c => c.status !== "approved").length,
      pending: chores.filter(c => c.status === "pending").length,
      done: chores.filter(c => c.status === "approved").length,
      mine: activeMember ? chores.filter(c => c.assigneeId === activeMember.id && c.status !== "approved").length : 0,
      today: chores.filter(c => c.status === "open" && c.dueDate && isToday(parseISO(c.dueDate))).length,
    };
  }, [chores, activeMember]);

  const FilterPill = ({ id, label, count, icon: Icon }: { id: typeof filter, label: string, count?: number, icon: any }) => (
    <button
      type="button"
      onClick={() => setFilter(id)}
      aria-pressed={filter === id}
      aria-label={count !== undefined && count > 0 ? `${label}, ${count}` : label}
      className={`flex items-center gap-1.5 whitespace-nowrap px-4 py-2 min-h-11 rounded-xl text-sm font-bold transition-all border-2 shrink-0 ${
        filter === id
          ? "bg-foreground text-background border-foreground shadow-md"
          : "border-transparent bg-muted/50 text-muted-foreground hover:bg-muted"
      }`}
    >
      <Icon className="w-4 h-4" aria-hidden="true" />
      <span>{label}</span>
      {count !== undefined && count > 0 && (
        <span className={`ml-1 px-1.5 py-0.5 rounded-md text-[10px] ${filter === id ? "bg-background/20" : "bg-background shadow-sm"}`}>
          {count}
        </span>
      )}
    </button>
  );

  return (
    <div className="space-y-6 pb-12">
      {/* Header */}
      <div className={`flex flex-col sm:flex-row justify-between gap-4 ${isEmbedded ? "sm:items-center" : "sm:items-end"}`}>
        {isEmbedded ? (
          <Link href="/kids?view=points" className="inline-flex min-h-11 items-center gap-1.5 self-start text-sm font-semibold text-primary hover:underline sm:self-auto">
            Stars, wallet, routines and alarms <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        ) : <div>
          <h1 className="font-serif text-4xl font-bold text-foreground flex items-center gap-3">
            <Smile className="w-8 h-8 text-foreground" aria-hidden="true" />
            Kids
          </h1>
          <p className="text-muted-foreground mt-2 text-lg">Chores, stars, allowance, routines and wake-up alarms.</p>
        </div>}
        {view === "chores" && (
          <div className="flex flex-wrap gap-2">
            {isParent && (isLoading || (chores ?? []).length >= SHORT_LIST) && <QuickSetupButton part="kids" />}
            <button
              onClick={() => {
                clearError("createChore");
                setAddingFor(undefined);
                setAdding(true);
              }}
              className="flex shrink-0 items-center justify-center gap-2 whitespace-nowrap px-5 py-3 min-h-11 rounded-xl bg-primary text-primary-foreground font-bold shadow-md shadow-primary/20 hover:bg-primary/90 transition-all hover:-translate-y-0.5"
            >
              <Plus className="w-5 h-5" /> New Chore
            </button>
          </div>
        )}
      </div>

      {/* A kid staying home from school today (wall screen: no school morning, bus or chore nag for them). */}
      {!isEmbedded && <HomeTodaySwitch />}

      {/* Sections */}
      {!isEmbedded && <div role="tablist" aria-label="Kids sections" className={`grid gap-1 rounded-2xl bg-muted/60 p-1 ${isParent ? "grid-cols-3 sm:grid-cols-6" : "grid-cols-5"}`}>
        {([
          { id: "chores", label: "Chores", Icon: ListChecks },
          { id: "points", label: "Stars", Icon: Star },
          { id: "wallet", label: "Wallet", Icon: Wallet },
          { id: "routines", label: "Routines", Icon: ListOrdered },
          { id: "alarms", label: "Alarms", Icon: AlarmClock },
          // The kitchen screen's news and pregame shows, to watch again: parents only.
          ...(isParent ? [{ id: "shows", label: "Shows", Icon: MonitorPlay } as const] : []),
        ] as const).map(({ id, label, Icon }) => (
          <button
            key={id}
            role="tab"
            aria-selected={view === id}
            onClick={() => setView(id)}
            className={`flex min-h-11 min-w-0 items-center justify-center gap-2 rounded-xl px-2 sm:px-3 text-sm font-bold transition-colors ${view === id ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
          >
            <Icon className="hidden sm:block md:hidden lg:block h-4 w-4 shrink-0" aria-hidden="true" /> {label}
          </button>
        ))}
      </div>}

      {/* Wallet */}
      {/* Spend, Invest and Give (components/kids/KidsMoney.tsx); the plain wallets below until migration 0131 is applied. */}
      {view === "wallet" && members && (
        <KidsMoney isParent={isParent} activeMemberId={activeMember?.id ?? null} fallback={
        // Three kids read across from tablet width up (more wrap onto the next row); one per row on phones.
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:gap-4 items-start">
          {walletsLoading ? (
            <>{[0, 1, 2].map(index => <CardBones key={index} lines={2} className="rounded-3xl" />)}</>
          ) : walletsError ? (
            <div className="rounded-3xl border-2 border-destructive/20 bg-destructive/5 p-4 flex items-center gap-3 col-span-full">
              <AlertTriangle className="text-destructive w-5 h-5 shrink-0" />
              <p className="text-sm font-medium text-destructive flex-1">Failed to load allowances.</p>
              <button onClick={() => void refetchWallets()} className="text-xs min-h-11 px-3 font-bold border border-destructive/30 rounded-lg hover:bg-destructive/10">Retry</button>
            </div>
          ) : (() => {
            const visibleWallets = isParent ? wallets : wallets?.filter(w => w.memberId === activeMember?.id);
            if (!visibleWallets?.length) {
              return (
                <div className="col-span-full py-16 flex flex-col items-center justify-center bg-card rounded-[2rem] border-2 border-dashed border-border text-center px-4">
                  <Wallet className="w-12 h-12 text-muted-foreground/30 mb-3" />
                  <h3 className="font-serif text-2xl font-bold text-foreground mb-2">No wallets yet</h3>
                  <p className="text-muted-foreground">Allowance wallets will show up here.</p>
                </div>
              );
            }
            // Oldest first, like the Chores columns.
            const order = (id: string) => {
              const member = members.find(m => m.id === id);
              return member?.birthDate ?? "9999";
            };
            const sortedWallets = [...visibleWallets].sort((a, b) => order(a.memberId).localeCompare(order(b.memberId)) || a.memberName.localeCompare(b.memberName));
            return sortedWallets.map(wallet => {
              const member = members.find(m => m.id === wallet.memberId);
              if (!member) return null;
              return (
                // A narrow card (three across on a tablet) puts the name on its own line and stacks each entry.
                <section key={wallet.memberId} className="@container bg-card border-2 border-border p-3 lg:p-4 rounded-3xl shadow-sm min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-1 items-center gap-2.5 min-w-0 @max-[11rem]:contents">
                      <PersonAvatar memberId={member.id} name={member.name} color={member.color} label={member.name.charAt(0)} className="w-10 h-10 shrink-0 font-bold text-base shadow-sm" decorative />
                      <h3 className="font-bold text-foreground truncate @max-[11rem]:order-last @max-[11rem]:basis-full" title={member.name}>{isParent ? member.name : "My Wallet"}</h3>
                    </div>
                    {isParent && (
                      <button
                        onClick={() => {
                          clearError("walletModal");
                          setTransactWallet(wallet);
                        }}
                        className="flex shrink-0 items-center justify-center gap-1.5 min-h-11 min-w-11 px-3 rounded-xl bg-muted text-foreground font-bold text-sm hover:bg-foreground hover:text-background transition-colors"
                        aria-label={`Adjust allowance for ${member.name}`}
                      >
                        <Plus className="w-4 h-4" /> <span className="hidden @[16rem]:inline">Adjust</span>
                      </button>
                    )}
                  </div>
                  <p className={`mt-2 font-serif text-2xl @[11rem]:text-3xl font-bold tabular-nums truncate ${wallet.balanceCents < 0 ? "text-destructive" : "text-green-600 dark:text-green-500"}`}>
                    {wallet.balanceCents < 0 ? "-" : ""}{formatMoney(wallet.balanceCents)}
                  </p>
                  {wallet.recentTransactions.length > 0 ? (
                    <ul className="mt-3 divide-y divide-border border-t border-border">
                      {wallet.recentTransactions.slice(0, 4).map(tx => (
                        <li key={tx.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 py-2">
                          <div className="min-w-0 @max-[11rem]:contents">
                            <p className="text-sm font-semibold text-foreground truncate @max-[11rem]:col-span-2" title={tx.description}>{tx.description}</p>
                            <p className="text-xs text-muted-foreground">{new Date(tx.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</p>
                          </div>
                          <span className={`shrink-0 text-sm font-bold tabular-nums ${tx.amountCents < 0 ? "text-destructive" : "text-green-600 dark:text-green-500"}`}>
                            {tx.amountCents < 0 ? "-" : "+"}{formatMoney(tx.amountCents)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-3 border-t border-border pt-2.5 text-sm text-muted-foreground">No activity yet.</p>
                  )}
                </section>
              );
            });
          })()}
        </div>
        } />
      )}

      {/* Points */}
      {view === "points" && <KidsPoints isParent={isParent} activeMemberId={activeMember?.id ?? null} />}

      {/* Routines (moved here from Settings, which keeps a link) */}
      {view === "routines" && <><TabSection id="routines" /><TabSection id="kid-pictures" /></>}

      {/* Alarms */}
      {view === "alarms" && <KidsAlarms />}

      {/* Saved cartoon shows */}
      {view === "shows" && <SavedShows />}

      {view === "chores" && (<>
      {isParent && !isLoading && !isChoresError && (chores ?? []).length < SHORT_LIST && <QuickSetupCard part="kids" />}
      {/* Filters */}
      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-2 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0" role="group" aria-label="Chore filters">
        <FilterPill id="all" label="All Open" count={stats.total} icon={CheckCircle2} />
        {activeMember && <FilterPill id="mine" label="My Chores" count={stats.mine} icon={CheckCircle2} />}
        <FilterPill id="today" label="Due Today" count={stats.today} icon={CalendarClock} />
        <FilterPill id="pending" label={isParent ? "Needs Approval" : "Pending"} count={stats.pending} icon={Clock} />
        <FilterPill id="done" label="Completed" icon={Check} />
      </div>

      {/* Chores, a column per kid */}
      {isLoading ? (
        <PageSkeleton label="Loading chores…" className="grid grid-cols-1 gap-4 !space-y-0 sm:gap-6 lg:grid-cols-2">
          {[0, 1].map(index => (
            <div key={index} className="rounded-3xl border border-border bg-card p-4 shadow-sm">
              <div className="mb-3 flex items-center gap-3"><Bone className="h-10 w-10 rounded-full" /><Bone className="h-4 w-28" /></div>
              <RowBones rows={3} className="border-0 shadow-none" />
            </div>
          ))}
        </PageSkeleton>
      ) : isChoresError ? (
        <div className="py-16 flex flex-col items-center justify-center bg-destructive/5 rounded-[2rem] border-2 border-dashed border-destructive/20 text-center px-4">
          <AlertCircle className="w-12 h-12 text-destructive mb-3" />
          <h3 className="font-serif text-2xl font-bold text-foreground mb-2">Chores failed to load</h3>
          <p className="text-muted-foreground mb-6">We couldn't fetch the latest chores.</p>
          <button onClick={() => void refetchChores()} className="px-6 py-3 min-h-11 rounded-xl bg-background border-2 border-border font-bold hover:bg-muted transition-colors">
            Try again
          </button>
        </div>
      ) : choreColumns.length === 0 ? (
        <div className="py-16 flex flex-col items-center justify-center bg-card rounded-[2rem] border-2 border-dashed border-border text-center px-4">
          <CheckCircle className="w-12 h-12 text-muted-foreground/30 mb-3" />
          <h3 className="font-serif text-2xl font-bold text-foreground mb-2">All caught up!</h3>
          <p className="text-muted-foreground">No chores match this filter right now.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-[repeat(auto-fit,minmax(20rem,1fr))] items-start">
          {choreColumns.map(column => (
            <section key={column.key} aria-label={column.member ? `${column.member.name}'s chores` : "Chores for anyone"} className="min-w-0 space-y-3">
              <h2 className="flex items-center gap-3 px-1">
                {column.member ? (
                  <PersonAvatar memberId={column.member.id} name={column.member.name} color={column.member.color} label={column.member.name.charAt(0)} className="w-9 h-9 shrink-0 font-bold text-sm shadow-sm" decorative />
                ) : (
                  <span className="w-9 h-9 shrink-0 rounded-full flex items-center justify-center bg-muted text-muted-foreground" aria-hidden="true">
                    <Users className="w-4 h-4" />
                  </span>
                )}
                <span className="font-serif text-xl font-bold text-foreground truncate" title={column.member?.name}>{column.member?.name ?? "Anyone"}</span>
                <span className="ml-auto rounded-lg bg-muted px-2 py-0.5 text-xs font-bold tabular-nums text-muted-foreground">{column.chores.length}</span>
              </h2>
              {column.member && (
                <button
                  type="button"
                  onClick={() => {
                    clearError("createChore");
                    setAddingFor(column.member!.id);
                    setAdding(true);
                  }}
                  className="flex w-full min-h-11 items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-border px-4 text-sm font-bold text-muted-foreground hover:border-primary/50 hover:bg-primary/5 hover:text-primary transition-colors"
                  aria-label={`Add a chore for ${column.member.name}`}
                >
                  <Plus className="w-4 h-4" aria-hidden="true" /> Add chore
                </button>
              )}
              {column.chores.length === 0 ? (
                <p className="px-1 py-2 text-center text-sm text-muted-foreground">Nothing to do right now.</p>
              ) : column.chores.map(chore => (
                <ChoreCard
                  key={chore.id}
                  chore={chore}
                  members={members ?? []}
                  isParent={isParent}
                  showAssignee={!column.member}
                  updating={
                    (completeChore.isPending && completeChore.variables?.id === chore.id) ||
                    (updateChore.isPending && updateChore.variables?.id === chore.id) ||
                    (approveChore.isPending && approveChore.variables?.id === chore.id) ||
                    (rejectChore.isPending && rejectChore.variables?.id === chore.id)
                  }
                  error={actionErrors[chore.id] ?? null}
                  onComplete={() => handleComplete(chore.id)}
                  onUpdateDueDate={(date) => handleUpdateDueDate(chore.id, date)}
                  onApprove={() => handleApprove(chore.id)}
                  onReject={() => handleReject(chore.id)}
                  onUpdatePoints={(points) => handleUpdatePoints(chore.id, points)}
                  onEdit={() => {
                    clearError("editChore");
                    setEditingChore(chore);
                  }}
                  onDelete={() => handleDelete(chore)}
                />
              ))}
            </section>
          ))}
        </div>
      )}

      {!isLoading && !isChoresError && (
        <section aria-labelledby="up-for-grabs-heading" className="rounded-[2rem] border-2 border-dashed border-amber-300/70 bg-amber-50/40 p-4 sm:p-5 dark:border-amber-500/30 dark:bg-amber-500/5">
          <div className="flex flex-wrap items-center gap-3">
            <span className="w-9 h-9 shrink-0 rounded-full flex items-center justify-center bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300" aria-hidden="true">
              <Gift className="w-4 h-4" />
            </span>
            <div className="min-w-[9rem] flex-1">
              <h2 id="up-for-grabs-heading" className="font-serif text-xl font-bold text-foreground">Up for grabs</h2>
              <p className="text-sm text-muted-foreground">Bonus chores any kid can take for extra stars.</p>
            </div>
            {isParent && hasKids && (
              <button
                type="button"
                onClick={() => {
                  clearError("createChore");
                  setAddingFor(UP_FOR_GRABS);
                  setAdding(true);
                }}
                className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border-2 border-border bg-background px-4 text-sm font-bold text-foreground sm:w-auto hover:border-primary/50 hover:bg-primary/5 hover:text-primary transition-colors"
              >
                <Plus className="w-4 h-4" aria-hidden="true" /> Post a bonus chore
              </button>
            )}
          </div>
          {grabs.length === 0 ? (
            <p className="mt-3 px-1 text-sm text-muted-foreground">
              Nothing up for grabs right now.{isParent && hasKids ? " Post one and the kids can take it on the wall screen." : ""}
            </p>
          ) : (
            <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-[repeat(auto-fill,minmax(20rem,1fr))] items-start">
              {grabs.map(({ posting, takenBy }) => (
                <ChoreCard
                  key={posting.id}
                  chore={posting}
                  members={members ?? []}
                  isParent={isParent}
                  showAssignee={false}
                  takenBy={takenBy}
                  onPostAgain={() => handlePostAgain(posting.id)}
                  updating={
                    (updateChore.isPending && updateChore.variables?.id === posting.id) ||
                    (deleteChore.isPending && deleteChore.variables?.id === posting.id) ||
                    (postChoreAgain.isPending && postChoreAgain.variables?.id === posting.id)
                  }
                  error={actionErrors[posting.id] ?? null}
                  onComplete={() => {}}
                  onUpdateDueDate={(date) => handleUpdateDueDate(posting.id, date)}
                  onApprove={() => {}}
                  onReject={() => {}}
                  onUpdatePoints={(points) => handleUpdatePoints(posting.id, points)}
                  onEdit={() => {
                    clearError("editChore");
                    setEditingChore(posting);
                  }}
                  onDelete={() => handleDelete(posting)}
                />
              ))}
            </div>
          )}
        </section>
      )}
      </>)}

      {editingChore && (
        <ChoreForm
          key={editingChore.id}
          initial={editingChore}
          isParent={isParent}
          properties={properties ?? []}
          members={members ?? []}
          saving={updateChore.isPending}
          createError={actionErrors["editChore"]}
          onSubmit={(data) => {
            clearError("editChore");
            updateChore.mutate(
              { id: editingChore.id, data },
              {
                onSuccess: () => {
                  setEditingChore(null);
                  invalidateChores();
                },
                onError: (err: any) => setActionErrors(prev => ({ ...prev, editChore: err?.data?.error ?? "Could not save the chore. Please try again." })),
              }
            );
          }}
          onCancel={() => {
            setEditingChore(null);
            clearError("editChore");
          }}
        />
      )}

      {adding && (
        <ChoreForm
          key={addingFor ?? "new"}
          presetAssigneeId={addingFor}
          isParent={isParent}
          properties={properties ?? []}
          members={members ?? []}
          saving={createChore.isPending}
          createError={actionErrors["createChore"]}
          onSubmit={(data) => {
            clearError("createChore");
            createChore.mutate(
              { data },
              {
                onSuccess: () => {
                  setAdding(false);
                  invalidateChores();
                },
                onError: (err: any) => setActionErrors(prev => ({ ...prev, createChore: err?.data?.error ?? "Could not create chore. Please try again." }))
              }
            );
          }}
          onCancel={() => {
            setAdding(false);
            clearError("createChore");
          }}
        />
      )}

      {transactWallet && (
        <WalletTransactionModal
          wallet={transactWallet}
          onClose={() => {
            setTransactWallet(null);
            clearError("walletModal");
          }}
          onSave={(amountCents, description, type) => {
            clearError("walletModal");
            createWalletTx.mutate(
              { memberId: transactWallet.memberId, data: { amountCents, description, type } },
              {
                onSuccess: () => {
                  setTransactWallet(null);
                  invalidateWallets();
                },
                onError: () => setActionErrors(prev => ({ ...prev, walletModal: "Failed to update allowance. Please try again." }))
              }
            );
          }}
          saving={createWalletTx.isPending}
          saveError={actionErrors["walletModal"]}
        />
      )}

      <ConfirmActionDialog
        open={!!deletingChore}
        onOpenChange={(open) => !open && setDeletingChore(null)}
        title="Delete chore?"
        description={deletingChore ? `Are you sure you want to delete "${deletingChore.title}"?` : ""}
        confirmLabel="Delete chore"
        destructive
        pending={deleteChore.isPending}
        error={deletingChore && actionErrors[`delete-${deletingChore.id}`] ? actionErrors[`delete-${deletingChore.id}`] : null}
        onConfirm={() => {
          if (!deletingChore) return;
          clearError(`delete-${deletingChore.id}`);
          deleteChore.mutate(
            { id: deletingChore.id },
            {
              onSuccess: () => {
                setDeletingChore(null);
                invalidateChores();
              },
              onError: () => setActionErrors(prev => ({ ...prev, [`delete-${deletingChore.id}`]: "Could not delete chore. Please try again." }))
            }
          );
        }}
      />
    </div>
  );
}

type KidsView = "chores" | "points" | "wallet" | "routines" | "alarms" | "shows";

export default function Chores() {
  return <ChoresView />;
}

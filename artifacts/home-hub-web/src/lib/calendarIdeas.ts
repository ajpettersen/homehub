// Home → For you → "Get ready": prep ideas from tomorrow's and the next day's
// family events (api-server lib/calendarSuggestions*.ts). Words and the
// server calls only; HomeForYou draws them. Parents only: everyone else gets
// an empty list from the server. No "@/" imports: test:calendar-ideas runs it in plain Node.

export interface CalendarIdeaPerson { id: number; name: string }

export interface CalendarIdea {
  id: number;
  title: string;
  forWho: "kids" | "parents" | "everyone";
  eventTitle: string;
  eventDate: string;
  eventAllDay: boolean;
  /** Whom "Add as chore" gives it to, one chore each; empty = not offered. */
  kids: CalendarIdeaPerson[];
  parent: CalendarIdeaPerson | null;
  dueDate: string;
}

export interface CalendarIdeas { available: boolean; ideas: CalendarIdea[] }

export const CALENDAR_IDEAS_KEY = ["calendar-ideas"] as const;

export async function loadCalendarIdeas(timeZone: string): Promise<CalendarIdeas> {
  const zone = encodeURIComponent(timeZone);
  const response = await fetch(`/api/home/calendar-ideas?timezone=${zone}`, { credentials: "include", cache: "no-store" });
  if (!response.ok) throw new Error(`Calendar ideas failed: ${response.status}`);
  return response.json() as Promise<CalendarIdeas>;
}

export type IdeaAction = "chore" | "todo" | "dismiss" | "undo";

export async function actOnIdea(id: number, action: IdeaAction, timeZone: string): Promise<void> {
  const zone = encodeURIComponent(timeZone);
  const response = await fetch(`/api/home/calendar-ideas/${id}/${action}?timezone=${zone}`, { method: "POST", credentials: "include" });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: unknown };
    throw new Error(typeof body.error === "string" && body.error !== "not_ready" ? body.error : "Couldn’t do that. Try again in a moment.");
  }
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "tomorrow", else the weekday ("Friday"), from today's local date. */
export function eventDayLabel(eventDate: string, today: string): string {
  const days = Math.round((Date.parse(`${eventDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  if (days === 1) return "tomorrow";
  if (days === 0) return "today";
  return WEEKDAYS[new Date(`${eventDate}T00:00:00Z`).getUTCDay()] ?? eventDate;
}

function names(list: string[]): string {
  if (list.length <= 1) return list[0] ?? "";
  if (list.length === 2) return `${list[0]} & ${list[1]}`;
  return `${list.slice(0, -1).join(", ")} & ${list.at(-1)}`;
}

/** The quiet second line: "Cabin trip tomorrow · for Holden & Daphne". */
export function ideaHint(idea: CalendarIdea, today: string): string {
  const when = `${idea.eventTitle} ${eventDayLabel(idea.eventDate, today)}`;
  const who = idea.forWho === "parents"
    ? (idea.parent ? `for ${idea.parent.name}` : "for the parents")
    : idea.kids.length > 0 ? `for ${names(idea.kids.map(kid => kid.name))}` : "";
  return who ? `${when} · ${who}` : when;
}

/** Which add button leads: the kids' chore for kids' ideas, the to-do for the parents'. */
export function primaryAction(idea: CalendarIdea): "chore" | "todo" {
  return idea.forWho !== "parents" && idea.kids.length > 0 ? "chore" : "todo";
}

/** "Add as chore" only when there's a kid to give it to and it isn't a parents' job. */
export function canAddAsChore(idea: CalendarIdea): boolean {
  return idea.forWho !== "parents" && idea.kids.length > 0;
}

export function choreButtonLabel(idea: CalendarIdea): string {
  return idea.kids.length > 1 ? `Add as chores (${idea.kids.length})` : "Add as chore";
}

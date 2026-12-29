/**
 * GET /api/agent/docs: the endpoints the owner's assistant uses, with example
 * requests and responses. One list, served as is. `test/agent-auth.test.ts`
 * checks every entry against the routes in src/routes, so an endpoint that
 * moves or disappears fails the test instead of leaving the docs wrong.
 */
import { NEWS_ITEMS_AHEAD_DAYS, NEWS_ITEMS_A_DAY, NEWS_SENTENCES_MAX, NEWS_SENTENCE_CHARS } from "./newsItemRules";
import { SHOW_AHEAD_DAYS, SHOW_ID_RULE, SHOW_LINES_MAX, SHOW_LINES_MIN, SHOW_LINE_CHARS, SHOW_TOTAL_CHARS } from "./gameShowRules";
import { PROGRESS_DAYS_MAX } from "./gymProgressRange";
import { ROUTINE_ICONS } from "./routineIconList";

export interface AgentEndpoint {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  summary: string;
  query?: Record<string, string>;
  body?: unknown;
  response?: unknown;
}

export interface AgentArea { area: string; notes?: string[]; endpoints: AgentEndpoint[] }

const WORKOUT = {
  id: "412",
  memberId: "1",
  memberName: "AJ",
  participantIds: ["1"],
  participants: [{ id: "1", name: "AJ", color: "blue" }],
  workoutDate: "2026-12-10",
  scheduledDate: null,
  scheduledTime: null,
  scheduledTimezone: null,
  sessionStatus: "completed",
  sessionKind: "ad_hoc",
  completedAt: "2026-12-10T12:00:00.000Z",
  followUpDismissedAt: null,
  rescheduledFromWorkoutId: null,
  title: "Upper body",
  durationMinutes: 45,
  notes: "Felt strong",
  externalId: "harper-2026-12-10-upper",
  exercises: [{
    id: "901", workoutId: "412", libraryExerciseId: "33", name: "Bench press", muscleGroups: ["chest"],
    sets: 3, reps: 8, weightLbs: 155, durationSeconds: null, notes: "Last set hard", section: "weights", sectionGuessed: false, perSide: false,
  }],
  sections: [{ section: "weights", checkedAt: "2026-12-10T12:00:00.000Z" }],
  createdAt: "2026-12-14T15:02:11.000Z",
};

const EXERCISES_IN = [
  { name: "Bench press", muscleGroups: ["chest"], section: "weights", sets: 3, reps: 8, weightLbs: 155, notes: "Last set hard" },
  { name: "Hip flexor stretch", section: "stretch", perSide: true, durationSeconds: 60 },
];

const TASK = {
  id: "77",
  title: "Change furnace filter",
  canonicalKey: "furnace_filter",
  description: null,
  propertyId: "2",
  propertyName: "Cabin",
  category: "filter",
  assigneeId: null,
  assigneeName: null,
  assigneeColor: null,
  frequencyDays: 90,
  scheduleType: "recurring",
  isCompleted: false,
  isCleanerTask: false,
  startDate: null,
  lastCompletedAt: "2026-12-14T12:00:00.000Z",
  lastCompletedBy: "AJ",
  nextDueDate: "2027-03-14",
  isOverdue: false,
  isDueSoon: false,
  externalId: "harper-cabin-furnace-filter",
};

const ITEM = {
  id: "530", listId: "12", content: "Call the plumber", completed: false,
  dueDate: "2026-12-18", assigneeId: null, assigneeName: null, createdAt: "2026-12-14T15:02:11.000Z",
};

const GYM_KID_EXERCISES = [
  { text: "10 bodyweight squats", icon: "squat" },
  { text: "8 reverse lunges (each side)", icon: "lunge" },
  { text: "10-sec bear crawl", icon: "crawl" },
  { text: "15-sec plank", keepScore: "longest" },
  { text: "Around the bases: home runs in 10 swings", icon: "baseball", keepScore: "highest", onceAtEnd: true },
];

const GYM_KID_BODY = {
  memberIds: ["3", "4", "5"],
  title: "Christmas workout",
  sets: 3,
  stars: 2,
  date: "2026-12-25",
  exercises: GYM_KID_EXERCISES,
  externalId: "harper-2026-12-25-kids",
};

/** Made-up lines, to show the shape. */
const GAME_SHOW = {
  id: "game-2027-01-03", team: "Vikings", sport: "football", startsAt: "2027-01-03T18:00:00.000Z", showAt: null,
  lines: [
    { role: "host", text: "Welcome to the pregame show! I've got my partner here, and kickoff is almost upon us." },
    { role: "cohost", text: "I've been waiting all week for this one! Tell them what's on the line." },
    { role: "host", text: "Here is where a real fact about today's game goes, checked this morning." },
    { role: "host", text: "Let's ask our rookie, Bo Biscuit! Bo, how did you get ready for today?" },
    { role: "rookie", text: "I stretched, I studied the plays, and I put my helmet on backwards. Twice!" },
    { role: "cohost", text: "Then I'm ready. Everybody up, and let's hear it for the Vikings!" },
  ],
  seconds: 29, updatedAt: "2027-01-03T15:00:00.000Z",
};

const NEWS_ITEM = {
  id: "2027-01-11-boys-basketball", date: "2027-01-11", kind: "score", text: ["Sam's team won 32 to 28 on Saturday.", "Sam scored 8 points!"], kid: "Sam", outcome: "win",
  sourceName: "School athletics page", sourceUrl: "https://example.org/scores", updatedAt: "2027-01-11T11:00:00.000Z",
};

const GYM_KID_WORKOUT = {
  id: "87",
  memberId: "3",
  memberName: "Ava",
  title: "Christmas workout",
  sets: 3,
  stars: 2,
  days: ["fri"],
  date: "2026-12-25",
  exercises: [
    { id: "501", text: "10 bodyweight squats", icon: "squat", keepScore: "off", onceAtEnd: false },
    { id: "502", text: "8 reverse lunges (each side)", icon: "lunge", keepScore: "off", onceAtEnd: false },
    { id: "503", text: "10-sec bear crawl", icon: "crawl", keepScore: "off", onceAtEnd: false },
    { id: "504", text: "15-sec plank", icon: "plank", keepScore: "longest", onceAtEnd: false },
    { id: "505", text: "Around the bases: home runs in 10 swings", icon: "baseball", keepScore: "highest", onceAtEnd: true },
  ],
  externalId: "harper-2026-12-25-kids",
};

export const AGENT_DOCS: { title: string; basics: string[]; areas: AgentArea[] } = {
  title: "HomeHub API for Harper",
  basics: [
    "Send 'Authorization: Bearer <key>' on every request. It acts as the owner's account, like his own sign-in.",
    "Bodies are JSON ('Content-Type: application/json'). Ids are strings in responses; send them back as strings or numbers.",
    "Dates are YYYY-MM-DD. Times are ISO 8601 with a zone.",
    "Errors are { \"error\": \"...\" } with 400 (bad input), 401 (key missing or wrong, or the feature is off), 403 (not allowed with the key), 404, 409 (conflict, such as a duplicate or a taken externalId), 429 (too many requests; see Retry-After) or 503 (the server's database update isn't applied yet).",
    "Limits: 120 requests a minute and 5,000 a day. 20 wrong keys in 15 minutes stops all key requests for the rest of those 15 minutes. Paid AI calls (any POST under /api/ai) also have their own budget with the key: 6 a minute and 60 a day (429 past it), on top of the app's own caps (photo reads: 40 a day per household).",
    "Since 2026-12-15 the key can use the app's API the way the owner can in the app: settings, accounts and approvals, family members, cameras, thermostat readings, the AI routes, babysitter info and the rest. Each route still checks what the owner's own account may do.",
    "Not possible with the key: signing in or out, sessions, changing a password or making a password link (/api/auth/*, /api/admin/users/{id}/password-link), and the wall screen itself (/api/kiosk/*, pairing a screen, changing or removing a paired screen, the exit PIN). Changing a thermostat (POST /api/thermostats/change, setpoints or back to the schedule) is also refused: the owner's choice. Use the app for those.",
    "Every change made with the key shows in the app's Activity as the owner's, 'via Harper'.",
  ],
  areas: [
    {
      area: "Sync",
      notes: [
        "Keep 'nextSince' from the last page you read and pass it as 'since' next time. Pages overlap by a minute on purpose: dedupe by kind and id.",
        "'deleted' lists workouts, maintenance tasks, to-do lists and to-do items deleted since then (with the externalId a workout or task had). A to-do item deleted along with its whole list, or a task deleted with its whole home, is covered by that deletion and not listed on its own.",
        "Changing a workout's exercises or people counts as changing the workout. A to-do item's steps and notes don't change the item.",
      ],
      endpoints: [
        { method: "GET", path: "/api/agent/docs", summary: "This list." },
        {
          method: "GET", path: "/api/agent/changes",
          summary: "Workouts, maintenance tasks, to-do lists and items created or changed since a time, plus deletions. Oldest first, paged.",
          query: { since: "required, ISO time at most 90 days ago", cursor: "optional, nextCursor from the previous page", limit: "optional, 1-500, default 100", timezone: "optional IANA zone for maintenance 'overdue' flags, default UTC" },
          response: {
            since: "2026-12-13T00:00:00.000Z",
            syncedAt: "2026-12-14T15:05:00.000Z",
            nextSince: "2026-12-14T15:04:00.000Z",
            nextCursor: null,
            workouts: [{ ...WORKOUT, updatedAt: "2026-12-14T15:02:11.204113Z" }],
            maintenanceTasks: [{ ...TASK, updatedAt: "2026-12-14T15:03:40.551200Z" }],
            todoLists: [{ id: "12", name: "Errands", assigneeId: null, propertyId: null, createdAt: "2026-11-02T18:00:00.000Z", updatedAt: "2026-12-14T15:04:02.000100Z" }],
            todoItems: [{ id: "530", listId: "12", content: "Call the plumber", completed: false, dueDate: "2026-12-18", assigneeId: null, createdAt: "2026-12-14T15:02:11.000Z", updatedAt: "2026-12-14T15:04:02.000100Z" }],
            deleted: [{ kind: "todo_item", id: "529", externalId: null, deletedAt: "2026-12-14T15:01:00.000000Z" }],
          },
        },
      ],
    },
    {
      area: "People and homes",
      notes: ["Workouts are for the household's adults: use the parent ids (the owner and Emily) from /api/family-members."],
      endpoints: [
        { method: "GET", path: "/api/family-members", summary: "Everyone in the family, with ids, names and roles (parent or child).", response: [{ id: "1", name: "AJ", role: "parent", color: "blue" }, { id: "2", name: "Emily", role: "parent", color: "pink" }] },
        { method: "GET", path: "/api/properties", summary: "The homes (Main House, Cabin), with ids for maintenance tasks.", response: [{ id: "1", name: "Main House" }, { id: "2", name: "Cabin" }] },
      ],
    },
    {
      area: "Workouts",
      notes: [
        "section on an exercise is warmup, weights, finisher or stretch; the gym screen shows one section at a time, in that order. Send it when you know it. Left out or null, HomeHub works it out from the notes (\"Finisher: ...\"), the name, the muscle groups and where it sits, else weights; sectionGuessed says when it did. Keep the sets and reps (or time) the same within a section: the screen then says them once at the top, like \"3 x 10 each side\".",
        "perSide (true, false or null) says the reps or time are for each side. Left out or null, it's worked out: yes for a single-leg or one-arm name, or words like \"each side\"; alternating isn't. Use short exercise names; longer notes are a tap away on the gym screen.",
        "sections on one workout lists its sections in order with checkedAt, when each was checked off on the gym screen (null: not). Checking the last one (stretching, when there is any) completes the workout at that time, and unchecking it puts it back to scheduled, so its checkedAt is the workout's completedAt. Read-only.",
        "A logged workout has sessionStatus 'completed'; one on the plan is 'scheduled' (or 'skipped').",
        "Exercises: name required; muscleGroups from full_body, chest, back, shoulders, arms, core, glutes, quadriceps, hamstrings, calves, cardio, mobility (left out: the library's, else full_body); sets, reps, weightLbs, durationSeconds, notes optional.",
        "To sync without duplicates, use PUT /api/workout-sessions/by-external-id/{yourId}: it creates the workout the first time and replaces it after that.",
      ],
      endpoints: [
        { method: "GET", path: "/api/workouts", summary: "Every workout, newest first (without exercises; read one for those).", query: { memberId: "optional, one adult's", externalId: "optional, returns [] or [that workout]" }, response: [{ ...WORKOUT, exercises: undefined, exerciseCount: 1 }] },
        { method: "GET", path: "/api/workouts/:id", summary: "One workout with its exercises.", response: WORKOUT },
        {
          method: "POST", path: "/api/workouts", summary: "Log a workout that happened, on any date (backdating is fine).",
          body: { participantIds: ["1"], title: "Upper body", workoutDate: "2026-12-10", durationMinutes: 45, notes: "Felt strong", completedAt: "2026-12-10T18:30:00Z", externalId: "harper-2026-12-10-upper", exercises: EXERCISES_IN },
          response: { ...WORKOUT, exercises: undefined, exerciseCount: 2 },
        },
        {
          method: "PUT", path: "/api/workouts/:id", summary: "Change a workout's title, date, people, length, notes or externalId (send only what changes). A scheduled one's date moves through reschedule.",
          body: { title: "Upper body + core", durationMinutes: 50, participantIds: ["1", "2"], externalId: "harper-2026-12-10-upper" },
          response: WORKOUT,
        },
        { method: "DELETE", path: "/api/workouts/:id", summary: "Delete a workout (logged or planned). 204." },
        { method: "POST", path: "/api/workouts/:id/exercises", summary: "Add an exercise at the end.", body: EXERCISES_IN[0], response: WORKOUT.exercises[0] },
        { method: "PUT", path: "/api/workout-exercises/:id", summary: "Change an exercise's sets, reps, weight, time, notes or name (only what's sent).", body: { sets: 4, reps: 6, weightLbs: 165, notes: null }, response: { ...WORKOUT.exercises[0], sets: 4, reps: 6, weightLbs: 165, notes: null } },
        { method: "DELETE", path: "/api/workout-exercises/:id", summary: "Remove an exercise. 204." },
        { method: "PUT", path: "/api/workouts/:id/exercises/order", summary: "Reorder: every exercise id, in the new order.", body: { exerciseIds: ["902", "901"] }, response: WORKOUT },
        { method: "GET", path: "/api/workout-sessions/by-external-id/:externalId", summary: "The workout with this externalId, with exercises. 404 if none.", response: WORKOUT },
        {
          method: "PUT", path: "/api/workout-sessions/by-external-id/:externalId",
          summary: "Create or replace the workout with this externalId (201 created, 200 replaced). Same body as POST /api/workouts plus status ('completed', default, or 'scheduled'), scheduledTimezone and scheduledTime for a scheduled one. completedAt defaults to noon UTC on a past workoutDate. Sending exercises replaces them all; leaving it out keeps them.",
          body: { participantIds: ["1"], title: "Upper body", workoutDate: "2026-12-10", status: "completed", durationMinutes: 45, notes: "Felt strong", exercises: EXERCISES_IN },
          response: WORKOUT,
        },
      ],
    },
    {
      area: "Logged weights (read only)",
      notes: [
        "The weight each parent actually lifted, entered on the gym screen (or fixed in the app), separate from an exercise's planned weightLbs, which an entry never changes. AJ and Emily share one workout but each has their own weight.",
        "A weight belongs to a person and an exercise's words (case and spacing ignored), so 'Goblet squat' on Tuesday and 'goblet squat' on Friday are one history. Pounds, in halves (22.5).",
        "Read only for the key (owner, 2026-12-24): adding, changing or deleting a weight is refused (403). Plan the next weight with weightLbs on the exercise instead.",
      ],
      endpoints: [
        {
          method: "GET", path: "/api/workout-weights", summary: "Both parents' weights per exercise, latest first: each exercise's latest weight and its recent days.",
          query: { recent: "optional, how many days per exercise (1–30, default 10)" },
          response: { people: [{ memberId: "1", name: "AJ", exercises: [{ key: "goblet squat", exercise: "Goblet squat", latest: 50, recent: [{ day: "2026-12-23", lbs: 50, workoutId: "412" }, { day: "2026-12-19", lbs: 45, workoutId: "398" }] }] }] },
        },
        {
          method: "GET", path: "/api/workout-sessions/:id/weights", summary: "The weights logged on one workout, per exercise and person.",
          response: { weights: [{ exerciseId: "901", memberId: "1", lbs: 50 }, { exerciseId: "901", memberId: "2", lbs: 25 }], me: null, takes: ["901"] },
        },
      ],
    },
    {
      area: "This week (the workout plan)",
      notes: ["Weeks start on Monday. A planned workout is a workout with sessionStatus 'scheduled' and a scheduledDate."],
      endpoints: [
        { method: "GET", path: "/api/workout-sessions", summary: "The week's workouts, planned and logged, oldest first.", query: { weekStart: "required, a Monday, YYYY-MM-DD", memberId: "optional" }, response: [{ ...WORKOUT, sessionStatus: "scheduled", scheduledDate: "2026-12-15", sessionKind: "weekly_plan", completedAt: null, exercises: undefined, exerciseCount: 1 }] },
        {
          method: "POST", path: "/api/workout-week-plan/save", summary: "Add a plan for any week: one workout per item, each with at least one exercise. Adds to what's already planned (delete first to replace). 201 with the saved workouts.",
          body: {
            weekStart: "2026-12-14", timezone: "America/Chicago",
            items: [{ workoutDate: "2026-12-15", participantIds: ["1", "2"], workout: { title: "Legs", durationMinutes: 40, notes: null, rationale: "Lower body day", exercises: [{ name: "Squat", muscleGroups: ["quadriceps", "glutes"], sets: 4, reps: 8, weightLbs: 135, durationSeconds: null, notes: null }] } }],
          },
          response: [{ ...WORKOUT, title: "Legs", sessionStatus: "scheduled", sessionKind: "weekly_plan", scheduledDate: "2026-12-15", completedAt: null }],
        },
        { method: "POST", path: "/api/workout-sessions", summary: "Put one workout on the plan.", body: { participantIds: ["1"], title: "Run", scheduledDate: "2026-12-16", scheduledTime: "06:30", scheduledTimezone: "America/Chicago", durationMinutes: 30, externalId: "harper-run-1216", exercises: [{ name: "Run", muscleGroups: ["cardio"], durationSeconds: 1800 }] }, response: { ...WORKOUT, title: "Run", sessionStatus: "scheduled" } },
        { method: "POST", path: "/api/workout-sessions/:id/complete", summary: "Check off a planned workout.", body: { completedAt: "2026-12-16T12:40:00Z" }, response: WORKOUT },
        { method: "POST", path: "/api/workout-sessions/:id/status", summary: "Mark a planned workout skipped.", body: { status: "skipped" }, response: { ...WORKOUT, sessionStatus: "skipped" } },
        { method: "POST", path: "/api/workout-sessions/:id/reopen", summary: "Uncheck a planned workout (back to scheduled).", response: { ...WORKOUT, sessionStatus: "scheduled" } },
        { method: "POST", path: "/api/workout-sessions/:id/reschedule", summary: "Move a planned workout to another day.", body: { scheduledDate: "2026-12-17", scheduledTime: null, scheduledTimezone: "America/Chicago" }, response: { ...WORKOUT, sessionStatus: "scheduled", scheduledDate: "2026-12-17" } },
      ],
    },
    {
      area: "Exercise library",
      endpoints: [
        { method: "GET", path: "/api/exercise-library", summary: "Every exercise the household has used, A-Z.", response: [{ id: "33", name: "Bench press", normalizedName: "bench press", muscleGroups: ["chest"], createdAt: "2026-10-01T00:00:00.000Z" }] },
        { method: "POST", path: "/api/exercise-library", summary: "Add one (409 if the name exists).", body: { name: "Face pull", muscleGroups: ["shoulders", "back"] }, response: { id: "34", name: "Face pull", normalizedName: "face pull", muscleGroups: ["shoulders", "back"], createdAt: "2026-12-14T15:00:00.000Z" } },
        { method: "PUT", path: "/api/exercise-library/:id", summary: "Rename or change muscle groups (both required); past workouts follow.", body: { name: "Cable face pull", muscleGroups: ["shoulders"] } },
        { method: "DELETE", path: "/api/exercise-library/:id", summary: "Delete one no workout uses (409 otherwise). 204." },
        { method: "GET", path: "/api/exercise-library/:id/history", summary: "Every logged workout that used it." },
      ],
    },
    {
      area: "Maintenance (Main House and Cabin)",
      notes: [
        "propertyId picks the home (see /api/properties). scheduleType is 'recurring' (needs frequencyDays 1-3650) or 'one-time' (needs nextDueDate).",
        "categories: filter, water, seasonal, appliance, yard, cleaning, vehicle, other.",
        "Send timezone (IANA) so 'today' and overdue are the household's, not UTC.",
      ],
      endpoints: [
        { method: "GET", path: "/api/maintenance-tasks", summary: "Tasks for every home, soonest due first.", query: { propertyId: "optional", includeCompleted: "optional true/false (finished one-offs)", externalId: "optional, returns [] or [that task]", timezone: "optional" }, response: [TASK] },
        { method: "GET", path: "/api/maintenance-tasks/by-external-id/:externalId", summary: "The task with this externalId. 404 if none.", response: TASK },
        { method: "POST", path: "/api/maintenance-tasks", summary: "Add a task (409 if that home already has one with the same title).", body: { title: "Change furnace filter", propertyId: "2", category: "filter", scheduleType: "recurring", frequencyDays: 90, startDate: "2026-12-14", timezone: "America/Chicago", externalId: "harper-cabin-furnace-filter" }, response: TASK },
        { method: "PUT", path: "/api/maintenance-tasks/:id", summary: "Change a task; send only what changes. nextDueDate reschedules it; externalId null removes it.", body: { nextDueDate: "2027-01-05", description: "16x25x1", timezone: "America/Chicago" }, response: TASK },
        { method: "DELETE", path: "/api/maintenance-tasks/:id", summary: "Delete a task. 204." },
        { method: "POST", path: "/api/maintenance-tasks/:id/complete", summary: "Mark it done. A recurring task's next due date becomes completedOn + frequencyDays; a one-off is finished.", body: { completedOn: "2026-12-14", completedBy: "AJ", timezone: "America/Chicago" }, response: TASK },
      ],
    },
    {
      area: "To-dos",
      notes: ["Complete, reopen or reschedule an item with PUT /api/todo-items/{id} (completed, dueDate). The 'House projects' list can't be deleted or renamed."],
      endpoints: [
        { method: "GET", path: "/api/todo-lists", summary: "Every list with item counts.", response: [{ id: "12", name: "Errands", kind: null, assigneeId: null, assigneeName: null, propertyId: null, propertyName: null, itemCount: 3, completedCount: 1, createdAt: "2026-11-02T18:00:00.000Z" }] },
        { method: "POST", path: "/api/todo-lists", summary: "Make a list.", body: { name: "Errands", assigneeId: null, propertyId: null } },
        { method: "PUT", path: "/api/todo-lists/:id", summary: "Rename a list or change whose it is.", body: { name: "Weekend errands", assigneeId: "1" }, response: { id: "12", name: "Weekend errands", assigneeId: "1", propertyId: null, createdAt: "2026-11-02T18:00:00.000Z" } },
        { method: "DELETE", path: "/api/todo-lists/:id", summary: "Delete a list and its items. 204." },
        { method: "GET", path: "/api/todo-lists/:id/items", summary: "A list's items.", response: [ITEM] },
        { method: "POST", path: "/api/todo-lists/:id/items", summary: "Add an item.", body: { content: "Call the plumber", dueDate: "2026-12-18", assigneeId: null }, response: ITEM },
        { method: "POST", path: "/api/todo-lists/:id/items/bulk", summary: "Add up to 50 items at once.", body: { defaultDueDate: "2026-12-18", items: [{ content: "Buy salt" }, { content: "Return library books", dueDate: "2026-12-20" }] } },
        { method: "PUT", path: "/api/todo-items/:id", summary: "Complete, reopen, reschedule, reword or reassign an item.", body: { completed: true, dueDate: "2026-12-19" }, response: { ...ITEM, completed: true, dueDate: "2026-12-19" } },
        { method: "DELETE", path: "/api/todo-items/:id", summary: "Delete an item. 204." },
      ],
    },
    {
      area: "More of the app (opened 2026-12-15)",
      notes: [
        "These are the app's own routes, as the owner uses them in the app; bodies and answers are the app's. Only a few are listed here: anything else the app does is there too, except what the basics say isn't.",
        "Ask before anything you can't take back or that others will notice: looking at a camera (it shows in Activity), approving someone, changing someone's role, merging or deleting family members, deleting a home.",
      ],
      endpoints: [
        { method: "GET", path: "/api/thermostats", summary: "Every connected thermostat with temperature, setpoints, mode and alerts. Read only with the key." },
        { method: "GET", path: "/api/security", summary: "The cabin's SimpliSafe status: armed or not, and sensors with something wrong. Read only (nothing in HomeHub arms or disarms)." },
        { method: "GET", path: "/api/ring/events", summary: "Recent doorbell rings and motion, plus cameras offline or low on battery." },
        { method: "GET", path: "/api/babysitter", summary: "The babysitter instructions and contacts, whether sitter mode is on (shownNow), the household's kids (kids: id and name, oldest first) and tonight's check-in notes (tonight: null when sitter mode is off or there are none; tonightDefaults: the last notes used)." },
        { method: "PUT", path: "/api/babysitter/shown", summary: "Sitter mode: {mode: \"off\" | \"on\" | \"until\", until?: ISO time within a week}. Turning it off (or on afresh) wipes tonight's notes." },
        { method: "PUT", path: "/api/babysitter/tonight", summary: "Tonight's check-in notes for the sitter, shown on the wall screen's Sitter tab while sitter mode is on: {bedtimes?: [{memberId (a kid from kids), time?: \"HH:MM\" (24-hour), flexible?: true}], screenChoice?: \"none\" | \"one_show\" | \"until_8\" | null, screenNote?, food?, where?, notes?: text up to 300 characters each, homeAt?: \"HH:MM\", shown?: {mode: \"on\" | \"until\", until?}}. Fields left out keep their value; \"\" or null clears one. Sitter mode must be on, or send shown to turn it on in the same call (409 otherwise). Cleared by itself when sitter mode goes off." },
        { method: "GET", path: "/api/workout-health", summary: "The owner's own workout health: done, skipped and moved this week and month, minutes, streaks." },
        { method: "POST", path: "/api/ai/workout-week-plan", summary: "HomeHub's AI drafts a week of workouts (not saved; save it with /api/workout-week-plan/save). Counts against the key's AI budget." },
        { method: "GET", path: "/api/admin/users", summary: "The household's accounts, roles and who's linked to whom." },
      ],
    },
    {
      area: "Kids' Hatch lights (alarms)",
      notes: [
        "The same as Kids → Alarms in the app. Hatch has no public API: HomeHub changes only Restore (1st gen IoT), Restore 2 and Restore 3 alarms; every other light's alarms come back with editable: false. Ask before changing an alarm: it wakes someone up.",
        "A change is refused with problem \"changed\" (409) unless `seen` still matches what Hatch holds; read the alarms again first. Problems \"no_answer\", \"odd_reply\" and \"unconfirmed\" mean it may or may not have gone through: read again, never just retry. Limited to 20 changes per household per 10 minutes.",
      ],
      endpoints: [
        { method: "GET", path: "/api/hatch/alarms", summary: "Every Hatch light: id (opaque), name, product, owner (whose light, or null), alarms (id, kind wake|bedtime, enabled, wakeTime \"HH:MM\", daysMask: Sunday 1, Monday 2 … Saturday 64, editable). people lists who a light can belong to." },
        { method: "PUT", path: "/api/hatch/lights/:deviceId/owner", summary: "Whose light it is: {memberId} (a person in the family) or {memberId: null}.", body: { memberId: 7 }, response: { ok: true } },
        { method: "PATCH", path: "/api/hatch/lights/:deviceId/alarms/:alarmId", summary: "Turn an alarm on or off, or change its time or days. Send only what changes, with seen: what you last read.", body: { seen: { enabled: true, wakeTime: "06:45", daysMask: 62 }, wakeTime: "06:30", timezone: "America/Chicago" }, response: { ok: true, alarm: { id: "1", kind: "wake", name: "School", enabled: true, wakeTime: "06:30", days: "Weekdays", daysMask: 62, editable: true } } },
      ],
    },
    {
      area: "Kids' gym workouts (the gym screen)",
      notes: [
        "The same as Kids → Routines → Gym workout in the app: a kid's workout on the gym screen, done in sets (Set 1, Set 2…). Finishing the last set pays its stars once that day. Kitchen routines aren't reachable here.",
        "Find the kids' member ids with GET /api/family-members: the people with role \"child\" (in this example Ava, Ben and Cleo). A workout for several kids is one routine per kid; each comes back with its own id.",
        "Send days (weekday names, like [\"mon\",\"wed\",\"fri\"]) for a weekly workout, or one date (YYYY-MM-DD, yesterday to 60 days ahead) for that day only: it won't come back next week, and once it's over it doesn't count toward the household's 40 routines or show in the app. Not both.",
        "sets 1-5 (default 3); stars 0-1000 (default 1), the same as a parent can set in the app; title up to 40 characters; 1-12 exercises of up to 60 characters each, in order.",
        `An exercise's icon is optional: leave it out and HomeHub picks one from the words ("10 bodyweight squats" → squat, "15-sec plank" → plank, "10 squat jumps" → jump). Icons: ${ROUTINE_ICONS.join(", ")}.`,
        "To load workouts every morning without duplicates, use PUT /api/gym-kid-workouts/by-external-id/{yourId}. It is the whole workout: every kid in memberIds gets theirs made or brought in line, and a kid with this id who isn't listed any more has theirs removed. Sending the same body again changes nothing (changed: false). Use a new id per day for one-day workouts (like harper-2026-12-25-kids).",
        "A weekly workout and a one-day workout on the same day both show on the gym screen, as two workouts. To swap a kid's usual workout for a special one that day, delete the weekly one first (DELETE /api/gym-kid-workouts/{id} or …/by-external-id/{id}), or replace it.",
        "An exercise's keepScore turns on a personal best for it: off, highest (a number, like baskets made), fastest or longest (a time). Leave it out and the kid's setting for those words stays: what a parent chose in the app (Off included) carries over to a new workout with the same words, even under a new externalId and date, and the kid's bests are kept by the exercise's words, so they carry over too. Send it only to change it. Reads always say it (\"off\" when none).",
        "onceAtEnd: true on an exercise (like a scored game) leaves it out of the sets: it shows once, after the last set, and the workout's stars are paid when it's done instead of with the last set. At least one exercise has to stay in the sets. Leave it out on a replace and an exercise with the same words keeps its setting; a new one is in every set. It goes with any keepScore, or none, and any kind of game: basketball (icon hoop), baseball (icon baseball), or anything else.",
        "Changing a workout a kid already started or finished today keeps their sets and their finished day. Stars are paid once a day per kid under the same externalId: changing the stars, or dropping a kid and adding them back, never pays twice under the same externalId and never takes back stars already paid. An exercise that keeps its words keeps its place in the kid's progress and any setting a parent gave it in the app.",
        "A kid's workout changed in the app (PUT /api/gym-kid-workouts/{id} too) keeps its externalId; the next PUT by that id brings it back in line.",
      ],
      endpoints: [
        {
          method: "GET", path: "/api/gym-kid-workouts",
          summary: "Every kid's gym workout, one per kid, oldest kid first. One-day workouts that are over are left out.",
          query: { externalId: "optional, only the kids' workouts with this id", includePast: "optional, 1 to include one-day workouts that are over" },
          response: [GYM_KID_WORKOUT],
        },
        {
          method: "POST", path: "/api/gym-kid-workouts",
          summary: "A new workout for one or more kids (one routine each). With externalId, 409 if the household already has one with it.",
          body: GYM_KID_BODY,
          response: { changed: true, workouts: [GYM_KID_WORKOUT, { ...GYM_KID_WORKOUT, id: "88", memberId: "4", memberName: "Ben" }, { ...GYM_KID_WORKOUT, id: "89", memberId: "5", memberName: "Cleo" }] },
        },
        {
          method: "GET", path: "/api/gym-kid-workouts/progress",
          summary: `Each kid's progress by day: the workouts they started or finished (sets done, when, stars earned), every kept score from their games, and the personal best for each game played in the range. Read-only, up to ${PROGRESS_DAYS_MAX} days. Kept after a one-day workout is gone. A game keeps its best and its latest 20 scores, so older ones can be missing. startedAt is null for days before this was added. stars are what finishing paid.`,
          query: { from: "optional, YYYY-MM-DD; a week up to `to`", to: "optional, YYYY-MM-DD, included; today" },
          response: { from: "2026-12-23", to: "2026-12-29", kids: [{
            memberId: "3", name: "Ava", workoutsStarted: 1, workoutsFinished: 1, setsDone: 3, starsEarned: 2,
            workouts: [{ workoutId: "87", externalId: "harper-2026-12-25-kids", day: "2026-12-25", title: "Christmas workout", status: "finished", sets: 3, setsDone: 3, startedAt: "2026-12-25T13:02:11.000Z", finishedAt: "2026-12-25T13:21:40.000Z", stars: 2 }],
            scores: [{ day: "2026-12-25", exercise: "Around the bases: home runs in 10 swings", kind: "highest", value: 6, at: "2026-12-25T13:21:12.000Z", personalBest: true }],
            personalBests: [{ exercise: "Around the bases: home runs in 10 swings", kind: "highest", best: 6, day: "2026-12-25" }],
          }] },
        },
        { method: "GET", path: "/api/gym-kid-workouts/:id", summary: "One kid's gym workout.", response: GYM_KID_WORKOUT },
        {
          method: "PUT", path: "/api/gym-kid-workouts/:id",
          summary: "Replace one kid's workout (memberIds: exactly one kid; another kid moves it). Leaving externalId out keeps it; null removes it.",
          body: { ...GYM_KID_BODY, memberIds: ["3"], externalId: undefined },
          response: GYM_KID_WORKOUT,
        },
        { method: "DELETE", path: "/api/gym-kid-workouts/:id", summary: "Delete one kid's workout. 204. Stars already paid stay paid." },
        {
          method: "GET", path: "/api/gym-kid-workouts/by-external-id/:externalId",
          summary: "Every kid's workout with this externalId (including one-day ones that are over). 404 if none.",
          response: { externalId: "harper-2026-12-25-kids", workouts: [GYM_KID_WORKOUT] },
        },
        {
          method: "PUT", path: "/api/gym-kid-workouts/by-external-id/:externalId",
          summary: "Create or bring in line the whole workout with this id, for exactly the kids listed (201 the first time, else 200). The externalId in the path wins over one in the body. Example: three kids' workout for Christmas morning only.",
          body: { ...GYM_KID_BODY, externalId: undefined },
          response: { externalId: "harper-2026-12-25-kids", changed: true, workouts: [GYM_KID_WORKOUT, { ...GYM_KID_WORKOUT, id: "88", memberId: "4", memberName: "Ben" }, { ...GYM_KID_WORKOUT, id: "89", memberId: "5", memberName: "Cleo" }] },
        },
        { method: "DELETE", path: "/api/gym-kid-workouts/by-external-id/:externalId", summary: "Delete every kid's workout with this id. 204, or 404 if none." },
      ],
    },
    {
      area: "Pregame shows (the wall screen's Hype us up! button)",
      notes: [
        "A show for one game of one of the household's Sports teams. From 15 minutes before the start (6:45 PM for a late game: see showAt below), the kitchen screen's Hype us up! button plays an opener, the family's starting lineup, then your lines, then a big finish (for the Vikings, the Skol chant). While it plays, a cartoon stage fills the screen: the characters talk at a desk with the family's name on it (\"Smith Sports Network\") and each line is shown as a caption. role host is Penny Playbook, a quick, bright play-by-play announcer; role cohost is Big Walt, a warm, deep analyst, a former player who loves teaching the game; role rookie is Bo Biscuit, a goofy young player, number zero (next note). HomeHub picks the voices and adds the music, crowd, drums and horn. A game with no show gets HomeHub's usual script.",
        "A game you send counts as a game even when no calendar has it. So sending one also brings, by itself, the game pop-up 15 minutes before the start and, 5 minutes before (unless the button was used), claps and a short chant out loud. If a calendar has it too (the same team within two hours) it's one game, at your time.",
        "startsAt is always the real start of the game, never the time you want the show: it is what a calendar's copy is matched by and the time the screen shows. When the show opens is separate. Leave showAt out and HomeHub decides: a game at 7:00 PM or later (the household's clock) opens at 6:45 PM, any earlier game 15 minutes before its start. To choose, send showAt (optional, with its zone): at or before startsAt, on the same day, not between 10 PM and 6 AM. PUT replaces the whole show, so a PUT without showAt (or with null) goes back to HomeHub's choice. Answers carry showAt as you sent it, or null.",
        "A show that opens more than 15 minutes before the start stays on offer for 45 minutes (or until the start, if that comes first), and is over by the end of them. After that the game is done with: no pop-up, claps or chant at the real start, even if nobody played it. A showAt inside the last 15 minutes means the usual 15 minutes, claps and chant included, so sending showAt 15 minutes before the start turns the 6:45 opening off for that game. Two late games on one evening take turns: the one that starts first goes first, and the other opens when its time is over.",
        "Example, a 9:30 PM game: { team: \"Wolves\", startsAt: \"2027-01-04T21:30:00-06:00\", lines } opens at 6:45 PM, shows \"Wolves · tonight at 9:30\", and is over by 7:30. Add showAt: \"2027-01-04T18:00:00-06:00\" to open at 6:00 PM instead. In a show that opens early, never say the game is moments or minutes away: say the real time, like: Tip-off is tonight at nine thirty.",
        "The rookie is optional, and best as a short interview of two to four answers: he pops up from behind the desk on his first line, so have the host or cohost introduce him by name just before. He is made up. He is on no real team's list of players, he never speaks as, or for, a real player, and his lines never say what a real player thinks, feels or told him. Give him jokes and real facts: the joke is about himself, his snacks or his gear, and any fact about the game is checked like every other fact.",
        "A real player's words: only an exact quote, word for word, short (a sentence or two), recently published by a source you can name, and still up when you check it on the day. Only the host or the cohost reads it, saying who said it and when or where, like: After practice on Friday, the quarterback told reporters, then the words. The rookie never reads one. Never make a quote up, shorten or reword one and still call it a quote, guess what a player would say, or use one to make fun of anybody. If you can't find the exact words, leave the quote out and say the fact instead.",
        `The format: team, startsAt (with its zone, still ahead, up to ${SHOW_AHEAD_DAYS} days), sport only for a team with several, and ${SHOW_LINES_MIN} to ${SHOW_LINES_MAX} lines in order. Each line is { role, text }: up to ${SHOW_LINE_CHARS} characters of whole sentences, ${SHOW_TOTAL_CHARS} characters in all at the most. How long it plays depends on the voices: seconds in the answer is a rough guess for your lines alone, and the lineup and chant add to it. A show near the limits can run past three and a half minutes, so write fewer lines for a shorter one.`,
        "Public facts about the game only. The lines go to a kitchen screen with no sign-in and are said out loud: never put in family names or anything about the family, phone numbers, addresses, or when anyone is away or the house is empty. Keep names out of the id too; request logs keep the path.",
        "Use real, verified, current facts about this very game: the records, what's at stake, players to watch, injuries, last meeting. Check them against today's sources the day of the game, leave out anything you can't confirm, and send the show again if something changes. Don't guess or use what you remember.",
        "Write it to be heard: short sentences, numbers as words (ten and four, not 10-4), hard names spelled the usual way. Kind to the other team and right for young kids. All three characters are our own and made up: never imitate, name or quote a real broadcaster, and no catchphrases or song lyrics. Write one thought per line and let them answer each other: the host asks and sets up, the co-host explains, the rookie is funny. Don't write the lineup, sound effects or the Skol chant; HomeHub adds them.",
        "The screen listens for the word stop and for Homie's name while the show plays, so no line can have stop, spot, top, drop, shop, stomp, turn or home, or longer words made from them (unstoppable, turnover, dropped, hometown). A 400 names each line and word. Plain words only: no links, emoji or markup.",
        "Every line is checked for kid-safe words when you send it (422 names the lines). Make the last line a good ending: a show started late leaves out lines from the middle, keeps the last one, and is over by the start (or by the end of an early show's 45 minutes).",
        "Send it at least 5 minutes before the show opens: by 6:40 PM for a game at 7:00 PM or later, else 20 minutes before the start. Changing startsAt once the show is open can lose the pop-up. PUT is safe to repeat: the same show again answers changed: false. Shows are deleted two weeks after the game.",
      ],
      endpoints: [
        { method: "GET", path: "/api/game-shows", summary: "Every show, soonest game first (the last two weeks' included).", response: [GAME_SHOW] },
        { method: "GET", path: "/api/game-shows/:id", summary: "One show.", response: GAME_SHOW },
        { method: "PUT", path: "/api/game-shows/:id", summary: `Create or replace a game's show. ${SHOW_ID_RULE} 201 when new, 200 otherwise; 400 says what to fix; 409 if the game already has a show under another id; 503 before the database update (for showAt too: nothing is saved, and the same show without showAt still works).`, body: { team: GAME_SHOW.team, startsAt: "2027-01-03T12:00:00-06:00", lines: GAME_SHOW.lines }, response: { changed: true, ...GAME_SHOW } },
        { method: "DELETE", path: "/api/game-shows/:id", summary: "Delete a show. 204. The game goes back to its usual script; without a calendar's copy, it's no longer a game." },
      ],
    },
    {
      area: "News items (the wall screen's family news)",
      notes: [
        "Scores, school news and local news for the morning's cartoon family news on the kitchen screen. HomeHub writes the show and already has the calendar, weather, dinner and the household teams' games; send only what it can't know. It plays well with nothing sent, so send nothing you aren't sure of.",
        `The format: date (the morning it's read, today up to ${NEWS_ITEMS_AHEAD_DAYS} days ahead; last night's result goes on today's date), kind, and text: 1 to ${NEWS_SENTENCES_MAX} whole sentences of up to ${NEWS_SENTENCE_CHARS} characters each. Up to ${NEWS_ITEMS_A_DAY} a day. A short school-day show may leave out local and team items when it's full. An item is left out as a repeat only when the show already says all of it: the same words as another item for the same kid; one that names today or tomorrow and one of the event's kids (or is about a whole-family event) and adds nothing to what the family calendar has; or plain school news (no school, a late start, an early release) for a day the show already says that about. Name the day, and say anything that's different. A score or team item is never left out as a repeat of the calendar.`,
        "kind score with a kid is that kid's own result, read near the start with one cheer after the last of them (that's the day's one shoutout): add kid (their first name as in HomeHub) and outcome (win, loss or tie; the cheer after a loss is a kind one). score without a kid is a school team's result; team is one of the family's teams; school is the kids' schools; local is around town. Only a score may have kid or outcome.",
        "Only facts you found today in a source you can name, about this family's own schools, teams and town. Check the date, the level (varsity, seventh grade) and that it's the right school before sending. Never guess a score or who played. Put the source in sourceName and sourceUrl: parents can read them back here; the screen never gets or says them.",
        "It's said out loud in a kitchen anyone can walk into: no other child's name, no address, phone number or time the house is empty, nothing medical, legal, about money, work or a parent's own plans. A 400 says which sentence and why. No crime, accidents, politics or sad news: it's breakfast with young kids.",
        "The screen listens for the word stop and Homie's name, so no sentence can have stop, spot, top, drop, shop, stomp, turn or home, or longer words made from them (hometown, homecoming). Plain words only, no links or emoji. Say baskets, not shots.",
        "Best sent before 6 AM; one sent later still makes the show if it hasn't started (the screen looks every two minutes). PUT is safe to repeat: the same item again answers changed: false. An item is read on its day only and deleted a week later.",
      ],
      endpoints: [
        { method: "GET", path: "/api/news-items", summary: "Every item, by day (the last week's included).", response: [NEWS_ITEM] },
        { method: "GET", path: "/api/news-items/:id", summary: "One item.", response: NEWS_ITEM },
        { method: "PUT", path: "/api/news-items/:id", summary: `Create or replace an item. ${SHOW_ID_RULE.replace("game-2027-01-03", "2027-01-11-boys-basketball")} 201 when new, 200 otherwise; 400 says what to fix; 409 when that day is full; 422 names sentences the word check refuses; 503 before the database update.`, body: { ...NEWS_ITEM, id: undefined, updatedAt: undefined }, response: { changed: true, ...NEWS_ITEM } },
        { method: "DELETE", path: "/api/news-items/:id", summary: "Delete an item. 204." },
      ],
    },
    {
      area: "Home today (a kid staying home from school)",
      notes: [
        "The same as the Home today switch on Kids and in Calendar → Leaving. For that kid, today only, the wall screen drops their school morning, bus countdown and Home's chore nag; the other kids are unchanged. It ends by itself at the household's midnight.",
        "Always send the household's timezone: today is the day on that clock. No school today for everyone is POST /api/departures/school-today instead. Ask before setting it: the family sees it on the wall screen.",
      ],
      endpoints: [
        { method: "GET", path: "/api/home-today", summary: "The household's kids (oldest first) and whether each is home today, plus whether today is a school day (not a weekend, a school day off or Calendar's one-tap No school today; on any other day Home today has no effect).", query: { timezone: "required: the household's own IANA zone, such as America/Chicago (UTC, Etc/GMT±N and offsets like +14:00 answer 400)" }, response: { today: "2026-12-22", schoolDay: true, kids: [{ id: "3", name: "Holden", color: "blue", home: true }, { id: "4", name: "Daphne", color: "pink", home: false }], canEdit: true, ready: true } },
        { method: "PUT", path: "/api/home-today/:memberId", summary: "Mark a kid home today ({home: true}) or going to school after all ({home: false}). 404 for anyone who isn't a kid in the family; 503 before the database update. timezone is required and must be the household's own IANA zone, such as America/Chicago: today is that zone's date, so UTC, Etc/GMT±N and offsets like +14:00 answer 400.", body: { home: true, timezone: "America/Chicago" } },
      ],
    },
  ],
};

/** Every documented endpoint as "METHOD /path" with the /api prefix removed. */
export function documentedRoutes(): string[] {
  return AGENT_DOCS.areas.flatMap(area => area.endpoints.map(endpoint => `${endpoint.method} ${endpoint.path.replace(/^\/api/, "")}`));
}

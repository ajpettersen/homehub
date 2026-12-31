# CLAUDE.md

Practical notes for working in this repo, especially the parts that cost real
debugging time to figure out the first time. See `README.md` for product and
architecture context.

## Local setup

- Requires **Node 24** and **pnpm exactly 12.3.4** (pinned in `package.json`'s
  `packageManager` field — keep it in sync with `nixpacks.toml`, which
  installs pnpm via `npx` rather than corepack; corepack's on-demand download
  is flaky inside Railway's build sandbox).
- Port **5000 conflicts with macOS AirPlay Receiver** on Apple Silicon Macs.
  Local dev uses port 5050 for the API server instead.
- `pnpm-workspace.yaml` used to exclude darwin-arm64 native binaries (rollup,
  lightningcss, `@tailwindcss/oxide`) to shrink Replit's own installs. Don't
  reintroduce a per-platform exclusion like that — it silently breaks
  `pnpm install` for whoever's on that platform, no error pointing at the
  actual cause.
- The API server needs real env vars to even boot (`DATABASE_URL`,
  `AI_INTEGRATIONS_OPENAI_*`, `SESSION_SECRET`) — most of the app's lib modules throw at import time if
  these are missing, not lazily. A `.env` file at the repo root works for
  local dev; load it into the shell with `set -a && source .env && set +a`
  before running commands (values contain characters like `&` that break a
  naive `node --env-file` in some invocations — test whichever way you load
  it).
- The api-server's typecheck reads `lib/*`'s built declarations: run
  `pnpm run typecheck:libs` (`tsc --build`) at the root first, or a table
  new in `lib/db` shows up as "no exported member". Tests that load the app's
  modules but never query (`test:kiosk-screens`) still need some
  `DATABASE_URL` set; an unreachable one works.

## Deployment (Railway)

- `.railway/railway.ts` (Railway's infrastructure-as-code file) owns the
  `homehub` service's settings: Nixpacks builder and start command. Preview
  changes with `railway config plan`, apply with `railway config apply`.
  Variables are deliberately unmanaged (set them in Railway, not the file).
  `nixpacks.toml` still defines the install/build steps. (This replaced
  `railway.json`, which Railway stops reading after 2026-12-01.)
- Don't rely on Railway's monorepo auto-detection ("Deploy the
  repo" in the dashboard) — it tries to split this workspace into five
  separate services (one per `artifacts/*` package with a `package.json`),
  which is not what we want. If you ever see that happen, discard the
  proposal and redeploy the existing single `homehub` service instead.
- Auto-deploys on every push to `main`.
- **Deploys do not run database migrations.** (Replit used to, via a
  post-merge hook that's now gone.) Production's `schema_migrations` log may
  not match the files in `lib/db/migrations`, so don't run
  `lib/db/migrate.mjs` against production blindly: apply a new additive
  migration on its own with `railway run --service homehub …`. Reconcile the
  log before ever adding the migrate script as a Railway pre-deploy step.
- In production, `app.ts` serves the built frontend directly (static files +
  SPA fallback), so the app and its API share one URL. This only activates
  when `NODE_ENV=production`.
- **The production database is Railway Postgres** (service `Postgres-C3u6`;
  `homehub`'s `DATABASE_URL` references it), moved off a Replit-era Neon
  database on 2026-10-31. Its host is private (`*.railway.internal`): use
  `railway run --service homehub …` for app-level scripts, or a temporary
  `railway tcp-proxy` for local database tools (delete it afterward). The
  older service named just `Postgres` is a stale Oct 24 copy the app never
  used. `OLD_NEON_DATABASE_URL` points at the old Neon database as a backup.
  The repo's `.env` database is a separate dev database, not production.

## Sign-in (HomeHub's own, not Clerk)

HomeHub runs its own email + password sign-in (`routes/auth.ts`,
`lib/userSessions.ts`, `lib/passwords.ts`, `lib/passwordSetup.ts`, and
`context/AuthContext.tsx` / `pages/AuthPages.tsx` on the web). It replaced
Clerk, which ran through Replit's managed integration with no dashboard of our
own. Things to know:

- **Account ids didn't change.** `user_profiles.clerk_id` (and every other
  `*clerk_id` column) is still the account id: Clerk's `user_…` id for people
  from before, `hh_…` for accounts made since. The name is historical; don't
  rename columns for it.
- Logins live in `user_credentials` (lowercased email, scrypt hash, nullable
  until set). Sessions are rows in `user_sessions` keyed by a SHA-256 of the
  `homehub_session` HttpOnly cookie; deleting the row signs that browser out.
- **HomeHub sends no email**, so typed emails are unproven. `email_verified`
  is true only for emails imported from Clerk. The bootstrap owner
  (`HOMEHUB_BOOTSTRAP_EMAIL`) needs a verified email, or a database with no
  household admin yet. Forgotten passwords are handled by a household admin
  making a single-use, 7-day link (Settings → Family & people → Sign-in & access), or by
  `pnpm --filter @workspace/api-server run auth password-link <email>`
  (prefix `railway run --service homehub` for production).
- `auth import-clerk-users` copied existing people's emails and names out of
  Clerk once (needs `CLERK_SECRET_KEY`). Safe to rerun; it skips accounts that
  already have a login. After that, no `CLERK_*` variable is used.
- Wrong passwords are limited per email and overall, in memory
  (`lib/signInLimits.ts`), never per IP (see "Wall screen" below for why).
- The parked Expo app (`artifacts/home-hub`) still uses Clerk and can't sign
  in anymore. Give it a cookie- or token-based login before reviving it.

## Wall screen (`/kiosk`)

A read-only, touch-first display for a screen mounted in the house
(`pages/Kiosk.tsx`, `routes/kiosk.ts`, `lib/kioskAccess.ts`, `lib/kioskFeeds.ts`).
The real one is a Lenovo Idea Tab Pro 12.7" in a wooden frame in the
kitchen, used **in landscape** since 2026-12-11: design and review at
1472×920 first, then portrait, laptop and monitor.
**Keep it uncluttered.** The owner asked (2026-12-13) that the wall screen
not get busy: new features go in the signed-in app unless he asks for them
on the wall, something new should replace something rather than add to it,
and time-bound things (leaving, a routine starting, rain, a thermostat
alert) arrive as pop-ups that go away rather than living on Home. Say so
before adding anything to the wall screen.
It has no sign-in. It is "paired" once with a secret key, which hands the
browser a signed, HttpOnly cookie that lasts a year. `/api/kiosk/*` is mounted
*before* `requireApprovedHousehold`, so it must stay limited to showing things
plus actions that genuinely happen at the screen: today that's a kid adding
their own reminder for a day in the coming week or asking for something on the
grocery list, typed or by voice (see "Kids at the wall screen" below), taking an "up for grabs"
bonus chore (see "Chores" below), dropping a bonus chore a kid took (free
within 2 minutes, then half its stars, capped; see "Chores"), looking at a Ring camera a parent allowed
for the screen (live video only, by voice or the Cameras tile, which lists
only those cameras' names; see "Ring" below), checking off
a chore (paid chores still wait for a parent's approval in the app), asking
for a reward with points (spends nothing until a parent approves), ticking a
step of a kid's routine (`routes/kioskRoutines.ts`; a finished routine pays
its points once a day, no approval: the owner chose that), starting a
kid's morning routine on a day off (Kids → Routines → Start,
`POST /api/kiosk/routines/:id/start`; see "When a routine is open"), tapping
Done on today's reminder, controlling music playback, marking a home
maintenance task
done on the Maintenance tab (owner-approved 2026-12-23; never a supply count;
a kids' job waits for a parent; see "Maintenance tab"), and, by voice only,
adding a one-off reminder for a family member or everyone, for today or any
of the next six days
("Friday at 3", "next Tuesday"; at most 10 new a day; the same days a kid's
"My reminder" offers, `REMINDER_DAYS_AHEAD` in `lib/voiceCommands.ts`),
and "Give stars" on the Kids tab (`components/kiosk/GiveStars.tsx`,
`lib/kioskStars.ts`): a parent types the exit PIN and gives one or more kids
(`memberIds`, up to 8, all or nothing) 1–20 stars each with an optional preset
reason (no free text). The PIN goes with every give
and is checked in that request, sharing Exit's misses and lock; nothing
reusable is handed out. Give only, at most 50 a day per household (stars ×
kids), recorded
as a "wall-screen" adjustment a parent can take back once in the app.
The exit PIN also changes a thermostat's setpoint on the thermostats view
(owner's yes and security review, 2026-12-15; see "Thermostats").
Reading this week's recipes for guided cooking is showing, not changing:
`GET /api/kiosk/meals/:id/recipe` (`lib/kioskRecipes.ts`) returns only the
meal's ingredients and steps (never notes or the source link), and the
cooking view's timer buttons start the screen's own local timers. Settings,
including the wall screen's background photo (Settings → Wall Screen, stored in
`kiosk_photos`), belong in the signed-in app. Light and dark is fixed to
automatic, dark from sunset to sunrise (`FIXED_DISPLAY`, see "Fixed wall-screen
settings" under Settings page; `lib/kioskTheme.ts` on the screen). Backgrounds are CSS presets
(`lib/kioskBackgrounds.ts`, the same names on both sides) including
seasonal ones; "seasonal" lets the screen pick winter, spring, summer, fall
or holidays from its own date. With no photo or preset chosen, the background
is the household theme's own gradient ("theme"), and the cards are tinted
from it. The screen is full-bleed: a small "Kiosk mode" label
(`components/kiosk/KioskModeBar.tsx`) fades in for a few seconds after a tap
and lets taps through. Exit is holding the clock for about a second
(`components/kiosk/KioskHoldToExit.tsx`), with the same PIN and signed-in rules as
before. Wall-screen sizes and weights are shared in
`components/kiosk/kioskSizes.ts`; use them rather than picking new ones. When the
installed app doesn't open full screen (installed before the manifest said
`display: fullscreen`; reinstalling fixes it), `useKioskFullscreen` asks for
full screen on the first tap, and again after the screen was left; never on
a browser signed in to the app. `pages/Kiosk.tsx` is only the shell (pairing,
summary polling, tabs, boundaries); each tab and Home's parts live in
`components/kiosk/` (`KioskHomeTab.tsx`, `KioskHomeHeader.tsx`,
`KioskHomeToday.tsx`, `KioskHomeTileRow.tsx`, `kioskHomeFit.ts`,
`KioskChoresTab.tsx`, `KioskKidsTab.tsx`, `KioskMealsTab.tsx`), with shared
pieces in `kioskLayout.tsx` (`Card`, `GLASS`, `FitList`, `PagedList`,
`useScreenShape`, `Avatar`) and the summary's type in `kioskTypes.ts`.
**New version pickup** (`lib/webBuildId.ts`, `lib/kioskVersionReload.ts`): the
summary's `buildId` is a hash of the built `index.html` (production only;
`HOMEHUB_FAKE_BUILD_ID` outside it), and the screen reloads when it changes,
only when idle (no ringing timer, Talk, camera, PIN pad, cooking or pop-up,
2 minutes untouched), at most once per 10 minutes. A wake that came to
nothing, and the tap that closes it, don't restart the 2 minutes; after a
new build has waited 30 minutes, 30 untouched seconds are enough (PR #282:
false wakes closed by hand kept the tablet on a broken build). Taps are
swallowed for
0.7 s after pairing, so the pairing tap can't land on Home
(`test:kiosk-ghost-tap`). Railway env vars:

- `KIOSK_PAIRING_KEY` (required, 16+ characters) — until it is set, nothing is
  shown to anyone. Pair a screen by typing it once, or by opening
  `/kiosk#key=<the key>` (text after `#` is never sent to the server or logged,
  and the page removes it from the address bar). Changing the key un-pairs
  every screen. Wrong keys are limited globally (10 misses locks pairing for
  10 minutes).
  A signed-in household admin can also pair without the key: the sidebar's
  "Wall screen" button, Settings → Wall screen → Open, and "Use my HomeHub
  sign-in" on the key screen all call `POST /api/household/kiosk-pair`, which
  sets the same cookie (only for the household the screen shows). The key
  screen's button then signs that browser out of HomeHub, so the wall tablet
  never keeps a parent session.
  On a browser also signed in to the app (`/api/auth/session`), holding the
  clock leaves the wall screen (the exit PIN first, if one is set), and the
  Music tab offers "This computer" as a place (Web Playback SDK through the
  signed-in `/api/spotify/player/*` routes, never `/api/kiosk`; its player
  lives in `Kiosk` itself so switching tabs doesn't stop the music); neither
  ever shows on the paired tablet. New screens get the lowest free name;
  Settings marks duplicate names with their last-seen time.
- **Nothing on the wall screen scrolls.** Every tab fits itself to the screen:
  `FitList` shows the rows that fit plus a "+N more" button, `PagedList`
  splits longer lists into pages with Back/Next. The background
  photo or preset covers the whole screen behind frosted-glass cards.
- **Nothing on the wall screen is cut off** (owner, 2026-12-17: kids who
  can't read a whole chore name won't know what to do). Readable text (chore,
  routine and reward names, reminders, event titles, names, amounts) never
  ends in "…". Lists whose rows can grow wrap (2–3 lines), measure invisible
  copies of their rows and step their type down evenly (`ROW_TYPE` in
  `components/kiosk/kioskTextFit.ts`, 20px to a 16px floor; hooks in
  `useTextFit.ts`, all columns of a tab wearing the smallest step any
  needed), and only then show fewer rows behind "+N more" or a pager (Kids →
  Chores, Home's Today; Home's Coming up sizes each row from a canvas measure
  of its title, `linesFor`). One line in a fixed spot (a name, a pill, a
  heading) uses `FitText` (`KioskFitText.tsx`: smaller down to `min`, then it
  wraps, going below `min` down to `wordMin` when that's what keeps its
  longest word whole, as the bus pill's name does at 0.65; `oneLine` only
  where the row can't grow, which then ends in "…" as the last resort); words
  in a fixed box use `FitBlock` (wraps and shrinks a
  pixel at a time, in a fixed box or up to a `max-h`: a reward tile, a
  routine step, a day of meals, the song in the music bar). Text wraps
  between words (`break-words`, not `[overflow-wrap:anywhere]`), so a word
  breaks only when it's wider than the whole line; a chore column too narrow
  for "dishwasher" tucks its picture into the name instead. `test:kiosk-no-cutoff` fails on a new `truncate`,
  `line-clamp` or `text-ellipsis` in the wall screen's files outside its
  allow-list (each entry says why); `test:kiosk-text-fit` covers the helpers.
  Done buttons keep one size in every state so titles never re-wrap under a
  finger.
- **Tapping the tab you're on takes it back to its top view** (PR #155): the
  tab is remounted (`KioskTabBoundary` key `${tab}:${tabReset}`), so Home
  closes the thermostats view, Kids goes back to
  Chores, Calendar to this week, Music to its Home page (the player lives
  outside the tabs, so music keeps playing). The 2-minute idle timer runs on
  Home too (`idleBackToHome` in `components/kiosk/kioskTabReset.ts`, test
  `test:kiosk-tab-reset`). Any new sub-view must be reachable back this way;
  a thermostat pop-up opens the view through `thermostatsWanted`, which Home
  acknowledges, not a counter (a remount would reopen it).
- **A tab that crashes stays in its tab** (`KioskTabBoundary`, around the
  tab content in `Kiosk.tsx`): a fixed-height "This didn't load. Tap to try
  again" card instead of a white screen. The one that happened (2026-12-12)
  was a `useEffect` below the Music tab's "still loading" return: hooks must
  stay above every early return. `test:kiosk-hooks` (web) checks the wall
  screen's files for that shape, since the repo has no ESLint.
- **Dim at night** (fixed on at 8% since 2026-12-15, `FIXED_NIGHT_DIM`;
  `lib/kioskNightDim.ts`;
  `lib/kioskNight.ts` and `lib/wallAppNight.ts` on the web; `NightDim.java`
  in the wall app, 11 and later): while the night clock is up, the page tells
  the app `night:on:N` over its private channel (else `night:off:N`; N 0 =
  switched off), at once and every minute, and the app turns the backlight
  down to N percent (1–30, never off). Anything that takes the night clock
  down (a tap, a timer or alarm, a reminder, Talk, cooking, a camera view)
  brightens it. If the page is quiet for 3 minutes, the app dims by the clock
  (10 pm–6 am, the last level). The night clock's hours are `NIGHT_CLOCK` in
  `lib/kioskFrame.ts` (the app's fallback copy is `NightDim.isNight`; change
  both together). Tests: `test:kiosk-night`,
  `test:kiosk-night-dim`, `NightDimTest`.
- **Exit PIN** (Settings → Wall screen → Exit PIN, `kiosk_exit_pins`,
  migration 0049, `lib/kioskExitPin.ts`): with one set, holding the wall screen's clock
  asks for it (`POST /api/kiosk/exit-pin`, 5 misses locks it 15
  minutes, counted before the check so parallel tries can't race it, plus a
  rate limit) before going to `/`. A parent also types it to give stars at the
  screen (see above), so it gates up to 50 stars a day, and to change a
  thermostat (see Thermostats); leaving still needs the app's own sign-in.
  Misses are in memory, so a deploy resets them. Without one, holding the
  clock exits only on browsers
  signed in to HomeHub.
- `KIOSK_HOUSEHOLD_ID` (optional) — only needed if there is more than one household.
- Calendars and weather are set in Settings → Calendar & weather
  (`lib/kioskFeedSettings.ts`, columns on `kiosk_settings`, migration 0047).
  Calendar links are secret iCal addresses, stored encrypted (same AES-GCM
  helper, purpose `kiosk-calendar-links-v1`) and never sent back to the
  browser. The server fetches them, so `normalizeCalendarUrl` and a DNS check
  in `lib/kioskFeeds.ts` refuse anything but public https hosts: the address
  is checked inside the connection's own lookup, each of up to 3 redirects is
  re-checked, bodies (15 MB, since Workspace calendars export years of history)
  and events (500) are capped, and a feed that fails keeps its last events for
  a day. Settings says why a link failed (not found, refused, too big…). The weather place is a town search
  (Open-Meteo geocoding) rounded to two decimals.
- **The Calendar tab is a week** (`components/kiosk/KioskCalendar.tsx`):
  Monday-based, this week and next (the server reads calendars from 8 days
  back to 14 ahead), one colour per calendar by name, all-day and multi-day
  events as bars. Right after a deploy calendars are still downloading
  (`calendar.pending`, 17 s for the household's two); the screen says
  "Loading calendar…" and re-checks every 10 s until they're in. With no
  calendar connected it lists today's reminders and leaving times by time in
  fixed 64 px rows (`CalendarEmpty`; from what's still to come, ending
  "+N earlier · M more later"), with one line about connecting a calendar.
- **Family events only** (Settings → Calendar & weather, `lib/calendarSorting.ts`,
  `lib/calendarSortingService.ts`, migration 0053): each calendar is labelled
  Family, Work or Mixed (stored in the encrypted calendars JSON as `kind`;
  missing = mixed). A calendar labelled Game schedule is none of these: it
  is never shown or sorted (see Game-time chant). With the switch on,
  `/api/kiosk/summary` and the voice
  context leave out work events. Order: a parent's correction, then the
  calendar's label, then for Mixed calendars an AI sort (`gpt-5.6-luna`,
  batches of 40 from one calendar, title/time/all-day/calendar name only,
  never the link; 12 calls a day per household, 100 server-wide).
  Sorts are keyed by a hash of calendar link + title (`calendar_event_sorts`;
  AI rows unused for 90 days are pruned), so a series is sorted once and a
  renamed event again. **Corrections teach the AI** (migration 0090): a
  parent's correction keeps that event's title and calendar name, encrypted
  in `example` (purpose `calendar-sort-examples-v1`), taken from the server's
  own feed, never the browser. AI-sorted titles are never stored. Each AI call
  gets the 30 latest corrections (half work, half family) as quoted
  `examples` in the user message, never the system message. "Let AI sort it
  again" deletes the row and its title (it works even for a gone event).
  Titles last 90 days from the correction, only connected calendars supply
  examples, and each sealed title is bound to its household and key. Corrections from before 0090 get
  their title when Settings next lists that event.
  The switch is on by default (no row = on). The screen waits at most 1.5 s
  for the AI; until it answers, a work-named calendar or a plainly-work title
  is work, and anything else unsorted, failed or over the daily cap counts as
  family. Never log event titles.
  The sort runs **even with the switch off** (so Mixed calendars' titles go
  to the sorting model for every household with calendars, and share its
  daily caps): every event the screen gets
  carries `kind: "family" | "work"` (`eventsForScreen`, never the sort key),
  and the screen shows work ones quieter (a briefcase, a muted title, the
  calendar's colour kept). Home gives today's family things its limited rows
  first; work fills in only if there's room, otherwise "+N work".
- **Home is a calm glance that fills the screen** (`HomeTab` in
  `components/kiosk/KioskHomeTab.tsx`; AJ, 2026-12-15). Landscape:
  - top: a full-width bar (`KioskHomeHeader.tsx`, sized in container units):
    "Good afternoon, Pettersen family" (`familyName` in the summary from
    `lib/familyGreeting.ts`: the household name's surname or the parents'
    shared last name; sent to the unsigned-in screen, the owner's call), the
    clock, the date and nearest countdown, the weather now and up to five
    forecast parts (`HEADER_PARTS`, `dayParts` in `KioskWeather.tsx`: today's,
    then tomorrow's, then the day after's by weekday), as many whole ones as
    the width holds (the rest wrap onto a hidden line). When the bar is too
    narrow for all of it (rain coming on a small or portrait screen), the
    weather gives way so the clock's column keeps the room its words need:
    Radar first, then the weather's words, then the weather now
    (`homeHeaderFit.ts`, `test:kiosk-home-header-fit`). In a short window the
    pills ride in the bar, one row: each starts from what its words need on
    four lines (`usePillWidths`; `FitPillText`, 18 down to 11 px, never
    narrower than its longest word), and when two long ones can't share it,
    the second goes to a hidden line and the first takes the row. In portrait
    the date goes under the clock, and the forecast card comes back only when
    rain, snow or a big swing is coming;
  - left: up to `HOME_PILLS_MAX` small pills (thermostat, bus, leaving,
    routine: "Morning · Holden & Daphne" names who's still going), then the
    **Today** card: dinner as one line, then fixed rows: chores with Done
    (kids taking turns oldest first); before the bus, each kid's morning
    routine and "Chores after the bus · N waiting"; with nothing to do, one
    calm line. "+N more" opens Kids → Chores and rings the first kid left
    off for 4 s;
  - right: the **School today** card on school mornings (below), then
    **Coming up** (today, then tomorrow) with as many fixed rows as fit
    (`HOME_COMING_UP_MAX` is Infinity); a reminder that's due shows only in
    its banner, never also as a row;
  - **Today and Coming up are always the same height**, ending on one line
    above the tile row; an empty day keeps both columns;
  - bottom: tiles sharing one row evenly; a lone tile is centred under both
    columns. Music only while something is playing; the thermostat (the main
    one only, see Thermostats); Cameras (below); no Notes tile (the message
    board was put away 2026-12-23) and no grocery tile (grocery
    asks live in Kids); and the **time-aware tile** (`lib/kioskTimeTile.ts`,
    `KioskTimeTile.tsx`, still, no tap): Today (school or not, high/low,
    first event) from 6:00 until the School morning window, the School
    morning tile during it, Tonight (dinner, evening events) after the bus
    (from noon without a school morning), Tomorrow 3–10 PM (school and bus
    time from `summary.tomorrow`, first event, high/low, garbage night from
    the ticker's pickup settings), nothing at night; `summary.occasions` is
    its last line. It never cuts a line: rows wrap to two lines (the slim
    tile's too), the type steps down (18 to 14 px), then the least useful
    line drops by `rank`
    (Tomorrow's high/low first, since the header shows tomorrow). The row
    drops to its compact height before Today loses its second chore, and
    only disappears when even that won't fit.
  - the **Cameras** tile (`camerasTileFit.ts`, `test:kiosk-cameras-tile`)
    never cuts a name: it measures with the page's font and shows whole
    names on up to two lines then "+N more" (else "4 cameras · tap to
    pick"); one camera's name wraps, then shrinks, "…" last.
  Other tabs keep the slim `TopBar`. Nothing time-bound gets a permanent
  line any more: see pop-ups.
- **Font** (Settings → Wall screen → How it looks → Font; owner 2026-12-16,
  the whole screen since 2026-12-23; `kiosk_clock_fonts`, migration 0128,
  `lib/kioskClockFont.ts`, `lib/kioskClockFonts.ts` on the web): the chosen
  family is all of the wall screen's lettering, the gym screen's too. Each of
  the four is two faces: a clock face with equal-width figures for every
  clock and countdown (Home, `TopBar`, night clock, bus takeover, school
  morning, timers), worn through `.kiosk-clock`, and a text face in the same
  style for everything else. Block (the default) = Archivo Black + Archivo;
  Tall block = Bebas Neue + Oswald (Bebas has no lowercase); Clear = Atkinson
  Hyperlegible Bold + Atkinson Hyperlegible Next; Rounded = Nunito Bold +
  Nunito. The OFL files are bundled in `src/assets/kiosk-fonts/` with their
  licences and imported with Vite `?url` (hashed, long-cached), never a CDN;
  the text faces are variable, so every weight in `kioskSizes.ts` is a real
  one (`font-synthesis: none`). `applyClockFont` puts `--kiosk-font`,
  `--kiosk-clock-font` and `--kiosk-clock-width` (the clock face's `width`
  factor, which width-sized clocks scale by) on `<html>`, loads only the
  chosen family (42–55 KB) and remembers the id in localStorage, so a reload
  starts in it. Kiosk roots wear `--kiosk-font` (`data-kiosk-root`, the
  camera, radar and routine-view roots); anything full-screen drawn outside
  them gets `data-kiosk-lettering`, as the night clock, pairing and
  `KioskEntry`'s wrapper around the gym screen do. Text measured before it's
  drawn uses `textWidth` / `linesFor` (`useTextFit.ts`, in the chosen face)
  and measures again when `useFontsReady()` changes (another family, or a
  font file arriving). The summary, `/api/kiosk/screen` and
  `/api/kiosk/gym/lock` carry only the id (`clockFont`); saving answers 503
  before 0128. Test: `test:kiosk-clock-font`. (The signed-in app's own
  Inter, Outfit and Fraunces still come from Google Fonts' stylesheets,
  which every page asks for, the wall screen's included.)
- **Resting clock** (owner 2026-12-16; `components/kiosk/KioskIdleClock.tsx`,
  `lib/kioskIdleClock.ts`, `kiosk_idle_clock_settings`, migration 0129):
  outside the School morning window and the night clock, the screen rests on
  a big clock, the date and the weather now with today's high/low. A tap
  wakes it to Home; it rests again (back on Home's top view) N minutes after
  the last touch (Settings → Wall screen → Resting clock, 5–120, default 15;
  `idleClock.awakeMinutes` in the summary). A reminder due, a timer, Talk or
  the wake name, cooking, a PIN pad, any pop-up, a weather warning, an
  `aria-modal` overlay (the bus) or a camera keeps it awake, and their end
  counts as a touch. 10 PM–6 AM the night clock is the resting screen, and a
  picture frame with idle timing wins over it. Test: `test:kiosk-idle-clock`.
- **Maintenance tab** (owner, 2026-12-23: "a maintenance tab should exist
  for house and cabin maintenance on the wall screen"; he chose "anyone can
  check off"; PR #292; `components/kiosk/KioskMaintenanceTab.tsx`,
  `kioskMaintenance.ts`, `routes/kioskMaintenance.ts`,
  `lib/maintenanceWallRules.ts`): each home's tasks overdue or due within 14
  days (`WALL_MAINTENANCE_AHEAD_DAYS`), main home first, then cabins;
  **vehicles never** (they're the app's Vehicles tab). Shown only while the
  household has home maintenance tasks (`summary.maintenanceTab`), after
  Music. One column per home: side by side in landscape (three across from
  380 px each), stacked in portrait with the height shared in whole rows; a
  lone home on a wide screen splits into two halves. Titles wrap and step
  down, then page. Only titles, due dates and a kids' job's stars/kid/waiting
  reach the screen: never descriptions, costs, supplies, assignees,
  turnovers or home checks (`test:kiosk-maintenance`). **Done** (`POST
  /api/kiosk/maintenance/:id/done`, "Sure?" first) marks a task done as "Wall
  screen" exactly like the app but never changes a supply count; only tasks
  the tab shows; 10 a minute, 30 a day per household, 300 server-wide; Undo
  for 15 s, once, this screen's own (`lib/kioskMaintenanceUndo.ts`, only
  while the row still shows what that Done set). Activity
  `maintenance.done` / `.undone`, adults only. A mistaken Done is visible
  only in Activity after the Undo (a repeating task moves a full interval).
- **Kids' home jobs** (owner, 2026-12-23: "Could we ear mark some house
  maintenance as things kids could do to receive stars?"; he chose "parent
  approves"; migration 0147, `lib/maintenanceKidJobs.ts`,
  `routes/maintenanceKidJobs.ts`, `components/maintenance/KidJobControls.tsx`):
  a parent ticks "Kids can do this" on a task (stars 0–1000, one kid or any
  kid; parents only). It becomes a once-chore (no money, due = the task's
  next due, starts 14 days before) linked in `maintenance_kid_job_chores`,
  one open per task, kept in step with the task (`syncKidJob`, run by the
  summary and the tab). A kid's Done waits for a parent like a paid chore (no
  stars, no wall Undo); an any-kid job asks "Who did it?"
  (`KioskWhoDidIt.tsx`, a `data-kiosk-overlay`), and voice sends them to the
  screen. Approve pays the stars once (point type `chore`) and marks the task
  done from the kid's day (capped at approval day); decline reopens it. A
  job's chore is never up for grabs or for every kid (`PUT /chores/:id`
  400s), and grabs, drops and run-outs never touch one
  (`test:maintenance-kid-jobs`). Needs a look: `maintenance.kid_job`, adults
  only. The chores complete, approve and reject routes log the error's name
  and code only. Merge moves jobs (`REFS`). Before 0147: no jobs, saving
  answers 503.
- **Star values** (`components/kiosk/StarBadge.tsx`): every chore row shows a
  fixed-width "★ 10" before Done, and each routine its worth once in its
  header (nothing for 0). Titles wrap; the badge never wraps. Use it for
  anything new that earns stars. Paid chores get no "$" (the screen's chore
  data doesn't say a chore is paid).
- **Stars, not points.** Everything a person reads or hears says "stars"
  (app, wall screen, Homie); code, routes and tables still say points. Voice
  understands both words (`parsePoints`).
- **Celebrations** (`lib/kioskCelebrate.ts`, `KioskStarBurst.tsx`,
  `KioskReadyCelebration.tsx`): stars fly to the kid's stars chip from a
  Done, a finished routine or Give stars, and the first time on a school
  morning every morning routine is done, "Everyone's ready!" (confetti, the
  kids' pictures, a fanfare; once a day, never 10 PM–6 AM, a tap closes it).
  Transforms and opacity only, no taps taken, calmer with reduced motion or
  a warm tablet. Both wait behind anything marked `data-kiosk-overlay` (a
  ringing timer, the PIN pad, a camera, the bus takeover): mark any new
  full-screen overlay the same way. Test: `test:kiosk-celebrate`.
- **Homie cheers** (`lib/kioskCheers.ts`, `components/kiosk/useKioskCheers.ts`,
  server `lib/voiceCheers.ts`): one fixed line when a chore or routine is
  done at the screen ("Nice job, Holden! Ten stars."). Batched, at most one
  a minute and 30 a day, never over speech, Talk or a timer, never in quiet
  hours, only when sound works. `/voice/speak` skips moderation only for
  `isCheerLine` shapes with the household's children's first names (cached
  30 s). Keep the web and server word lists equal (`test:voice-cheers`,
  `test:kiosk-cheers`). **Hype cheers** (Homie's style set to Hype, see
  Voice) come from fixed, original sets ending "!" ("Skol! Touchdown,
  Holden! Ten stars!"): a holiday's set in its window (`HOLIDAY_CHEERS`
  over `holidaysIn`: Christmas from 5 days before, Halloween 4, …), else
  one set per sport the household's Sports news teams have in season by
  month (`lib/sportsSeasons.ts`; "Skol!" only with the Vikings while the
  NFL plays; none with the Sports switch off), taking turns, else a general
  set (`lib/voiceCheerSeason.ts`; never AI, no ESPN calls). The screen gets
  only set ids, with `tablet`, `style` and `sound`, from `GET
  /api/kiosk/voice/speech?timezone=`, never teams. `isCheerLine` takes a
  hype line exactly as strictly as a calm one (a fixed opener, the
  children's first names or "everyone", optionally a number of stars):
  keep it that strict, and `HYPE_CHEER_SETS` equal on both sides
  (`test:voice-cheers`, `test:kiosk-cheers`, `test:voice-cheer-season`).
  No real broadcaster's or player's catchphrases, no song lyrics.
- **Photo backgrounds** use lighter glass (`PHOTO_GLASS` in
  `lib/kioskGlass.ts`); `test:themes` proves foreground, muted and primary
  text at 4.5:1 on it. Don't put destructive-red text on photo cards.
- **Kids → Routines opens the current routine** (`KioskRoutines.tsx`): the
  unfinished one already started (else the first unfinished) sits across the
  top with every step as a picture tile to tick (a second tap unticks), only
  when a card row still fits below; the others stay as cards, compact when
  that gains a row.
- **When a routine is open** (owner, 2026-12-23: "No morning routine
  notification on non school days, maybe ability to turn it on once
  awake?" / "First hatch triggers morning routine"; PR #291). One rule,
  `lib/routineWindowRules.ts` on the server and the byte-identical
  `lib/routineWindow.ts` on the screen (`test:routine-window`,
  `test:kiosk-routine-window`). A morning routine is one whose set start is
  before noon.
  - **School day:** the set window, opened early by the first kid's Hatch
    wake-up (no earlier than 3 h before the set start).
  - **Day off** (scheduled, no school: the screen's `isSchoolDay` says so,
    or the server's school calendar or Calendar's one-tap "No school today"
    does; either is enough, and a screen can only ever turn a school day
    into a day off): nothing at the set time. It opens with the first kid's
    Hatch wake-up, or when a kid taps **Start** on Kids → Routines, for the
    set window's length, never past noon; a Start never pops up.
  - **Start** (`POST /api/kiosk/routines/:id/start`): home screens only, 6
    a minute and 30 a day per household. Offered from 3 h before the set
    start until noon whenever the routine isn't open; opens it for every
    kid with a same-name morning routine that day. Tapping while open
    changes nothing; once its window closes any kid can Start it again (so
    an early tap can't lock a sibling out), and a Start whose window closed
    before the Hatch went off doesn't stop the Hatch opening it.
    `kid_routine_starts` (**migration 0144**, additive), one row per routine
    a day holding the latest Start; before 0144 Start answers 503 and a day
    off with no Hatch stays closed. Stars are still paid once per routine
    per day.
  - **Ticks:** the server refuses a morning routine's tick outside its
    window (2 min early, 5 min late), except on a school day, where it
    takes them from 3 h before the set start until noon (the School morning
    view can open before the routine and runs until the bus). After-school
    and bedtime routines take ticks any time, as before; the screen still
    closes their view at the window's end.
  - The summary's `routineDay` is `{schoolDay, hatchWake: "HH:MM"}` from the
    cached `hatchWakeToday` (no new Hatch calls; never a device name, id or
    MAC), and each routine carries `startedAt`.
  - **Homie** (the `routines` read) uses only the server's school-day
    verdict, so a "no school" event on the family calendar alone isn't
    seen by voice.
- **Pop-ups** (`lib/kioskPopups.ts`, `components/kiosk/KioskPopups.tsx`):
  a thermostat alert, a routine starting, leaving for an event and rain
  coming each appear once at the top, chime once (never 10 pm–6 am), can be
  dismissed, and leave at most a pill afterwards. At most two show at once
  (side by side in landscape, stacked in portrait), first in this order:
  someone at the door, a thermostat alert, leaving, a game, a routine, rain.
  One whose thing is over
  (alert cleared, rain started, everyone finished) closes at once, not after
  its 5 minutes. What was shown is kept in localStorage until it has been
  gone 3 minutes, so a reload doesn't repeat it but an alert that clears and
  comes back pops up again. The bus/leave countdown is still the full-screen
  `DepartureTakeover`. The old "now" strip (`lib/kioskHomeNow.ts`) shows
  nothing now (`HOME_NOW_SOURCES` is empty).
  **Someone at the door, and motion** (`GET /api/kiosk/ring/doorbell?v=<tag>`,
  `lib/kioskDoorbell.ts`, `lib/kioskDoorWait.ts`, `lib/kioskDoorCameras.ts`,
  `useKioskDoorbell`; migration 0150 `ring_motion_popups`):
  - **Reads the memory of recent rings and motion, never Ring.** Push and the
    parents' doorbell watch fill it.
  - **Long poll:** the screen sends the tag of what it shows, and the server
    answers when that changes or after 25 s (4 waiting per household, 40 per
    server; at least 1 s between asks; no tag means the old 20 s answer). It
    reads the allowed cameras on every ask, so an answer's timing says nothing
    about other cameras.
  - **Rings:** only a doorbell allowed on the wall screen pops up, for 2
    minutes.
  - **Motion:** only at an allowed camera a parent switched to "Pop up on
    motion" (Settings → Ring, off by default; the switch only lands on a
    camera still allowed). It is quieter: a soft note, nothing said, at most
    one per camera every 2 minutes, 60 s, at most 2, not while that camera's
    ring shows.
  - **What the screen gets:** an opaque id, the camera key, the spoken name,
    ring or motion, and the time; never a history.
  - **Order:** two show side by side; rings first, then thermostat alerts,
    then leaving and the game, then motion, then routines and rain
    (`popupOrder`). The game card stays ahead of motion because a hype stops
    when its card is pushed out (`hypeCardHidden`).
  - **A tap** opens that camera's live view through the usual view route.
  - Tests: `test:kiosk-doorbell`, `test:ring-push`, web `test:kiosk-popups`.
- **Game-time chant** (AJ, 2026-12-23: "When games are about to start and
  we are going to be home for it you could do a chant"; server
  `lib/gameChant.ts`, `routes/kiosk.ts`; screen `lib/kioskGameChant.ts`,
  `components/kiosk/useKioskGameChant.ts`, `playClaps` in
  `lib/kioskAudio.ts`). Five minutes before one of the Sports teams plays
  (Settings → Wall screen → Verse of the day → Teams; on while the Sports
  switch is, no setting of its own, so the default Minnesota teams count),
  the screen shows the game pop-up (it arrives at 15 minutes; see Hype us
  up! below), claps a synthesized rhythm and
  says one of a few original lines per sport ("Let's go Wolves! Tip-off in
  five!"), taking turns. Once per game (localStorage
  `homehub.kiosk.gameChant`, written before any sound), and never twice for
  a team within 2 hours or more than 3 times in any 24 hours
  (`chantedLately`: this is the limit; security review: a game's key is
  team + start, so a watch party, the TV's time or a stranger's run of
  "Wolves vs Lakers" invitations would otherwise each be a new game). The
  chant is skipped for a game that was hyped, or after any hype in the last
  10 minutes. The
  price: a fourth game in a day stays silent, and a run of fake games early
  in the day can use up the three. The server keeps a game that started in
  the last 2 hours for merging the same team's later events and sends only
  a game still ahead; that narrows repeats but doesn't bound them (its
  window slides with the clock). Never 10 PM–6 AM; never over Talk, a
  ringing timer, cooking, a PIN pad, a camera, the screen's own sound or
  anything marked `data-kiosk-overlay` (it waits inside its five minutes);
  only when sound works. Closing the pop-up, or any of those starting,
  stops it (a camera or overlay within a second). The line takes the normal
  speech path (the household's voice and style, moderated like any line the
  server didn't write), never `isOwnLine`. No real person's catchphrases.
  - **Finding the game** (calendars and supplied pregame shows, below; no
    sports-data service, no AI): a timed event today (household zone) that hasn't started, whose title
    names a household team as whole words (`TEAM_ALIASES`, one tested
    table; an everyday-word nickname like "Wild", "Twins" or "Wolves" only
    in a game-shaped title like "Wild vs Kings", "Go Twins" or "Wolves
    game"; kids' teams, practice, camps and the draft never). Only the
    household's team, never the opponent. Sources: the wall screen's own
    calendars (work-sorted events ignored) and Game schedule calendars; the
    same team within 2 hours is one game, at the schedule's time.
  - **Only when home**: skipped when another family event covers the start
    (timed, not work, not itself a game). All-day events never count as
    being out. A family event for going to the game counts as the game.
  - The summary carries only `game: { teamShort, sport, startsAt }` (plus
    `skol`, and a supplied show's lines near the start, below) or null: never a title,
    calendar or link. Never log titles or which team matched.
  - **Game schedule calendars** (Settings → Calendar & weather, label "Game
    schedule", `kind: "games"` in the encrypted calendars JSON, no
    migration): a team's schedule, for example from Calendar Labs
    (third-party and unofficial: check its times against the team's
    official schedule). `getKioskCalendar` never fetches them, so their
    games never reach the wall calendar, Home, the time tile, countdowns,
    leave-by, departures, the app's Calendar, Homie or the AI, get-ready
    ideas, or the family/work and who-is-it-for passes
    (`withoutGameSchedules` also guards the sorter). Only
    `getGameScheduleCalendar` reads them (same fetcher, link checks, caps,
    cache and last-good copy), from the summary, while the chant is on,
    waiting at most 1 s. A game on one never counts as being out. Use
    `calendarsToShow()` for any new reader of the calendar settings.
  - Local check: `window.__kioskFakeGame = "soon" | "hockey" | "long" |
    "later"` (`dev/kiosk-fake-summary.js`). Tests: `test:game-chant`
    (api-server; a made-up Calendar Labs-style fixture, never a real
    fetch), `test:kiosk-game-chant` (web).
  - **Hype us up!** (AJ, 2026-12-23: a one-minute hype "activated by a
    button between 15 minutes prior to a game and tip off";
    `lib/kioskGameHype.ts`, `components/kiosk/kioskGameHypePlayer.ts`,
    `KioskGameHype.tsx`; server `HYPE_SPEECH_LIMITS` in
    `lib/voiceLimits.ts` and `hype` on `/voice/speak-stream`). The game
    pop-up arrives 15 minutes before the start (`HYPE_LEAD_MS`). Its
    arrivals follow the chant's limit (`arrivedLately`: a team not again
    within 2 hours, at most 3 in any 24 hours; `homehub.kiosk.gameHype`,
    written before it shows), never 10 PM–6 AM, behind the same busy
    things. Only the X closes it; a "Wolves 7:00" pill on Home brings it
    back until the start. So a stranger's game-shaped invitation, or a
    hostile Game schedule feed, can put the pop-up and its button on the
    wall for 15 minutes up to 3 times a day and use up those arrivals
    (security review; nothing from the invitation is ever spoken, and a tap
    is still needed to play). Its **Hype us up!** button (56 px, wraps,
    never cut) plays an opener (claps, or a sound set, below), the family's lineup, then a pregame show supplied
    for the game (below), else about a minute from one of two fixed original
    scripts per sport (150–180 words, by the household's date), then a close
    (claps twice, or the set's). **It is always over by the start**: with little time left it skips
    from the middle to the last line (`nextShowLine`, on a slow estimate of
    each line), and the player's 0.5 s watch cuts it at the start. Scripts use the team's short name only, never the title,
    opponent or players, and end with "Skol!" only when the summary's
    `skol` says so (the Vikings in the NFL's months, the one team chant
    allowed). They never say "stop", words like it, or "home…". The tap
    unlocks sound and the button becomes Stop. The lines (whole sentences,
    ≤ 200 characters) take the normal speech path (household voice and
    style), each part moderated, never `isOwnLine`, the next two fetched
    ahead, cached by text, voice and style so a replay is free. Stop,
    the X, "stop" (the spotter's stop word, when no timer is ringing), Talk
    or the wake name, a ringing timer, the bus takeover, a camera, anything
    `data-kiosk-overlay`, 10 PM (the night clock) or the game's start (the
    watch catches those last four within 0.5 s) stop it at once. So does
    anything that takes its Stop away: its game leaving the summary
    (`hypeLostItsGame`: moved; Sports off) and its card pushed out of the two pop-ups
    shown (`hypeCardHidden`). The screen counts as talking meanwhile
    (`holdKioskSound`). Caps: 3 plays a game per screen (counted at the
    start). Fresh parts count against `HYPE_SPEECH_LIMITS` (30 a minute and
    100 a day per household, 60 a minute and 300 a day server-wide, each
    under `SPEECH_LIMITS`' matching cap, since both are checked and a looser
    one would never take effect) on top of `SPEECH_LIMITS`; the screen
    chooses whether to send `hype`, so the real ceiling stays
    `SPEECH_LIMITS`. A usual show is at most 20 parts, a supplied one 33
    (three a day fit, tested), about 9 cents; worst case about $0.55 a day
    per household ($2 at the token cap) and $1.70 server-wide ($6). Never
    log a script or a team. On Home's header the pill column is capped
    (21% of the bar below about 1220 px wide), and in a short window two
    pills sit side by side. Local check: `__kioskFakeGame = "hype" |
    "vikings"`. Tests: `test:kiosk-game-hype` (web), `test:game-hype-speech`
    (api-server).
  - **Family starting lineup** (AJ, 2026-12-26: "a pre game show"): the hype
    opens with "At left couch, Holden!…" for each kid, then the parents as
    coaches, mixed up on every play (AJ, 2026-12-27): the order, who plays
    what (`LINEUP_POSITIONS`) and the first and last words
    (`LINEUP_OPENERS` / `LINEUP_CLOSERS`, right at any time of day), so its
    audio is made afresh each play (`hypeLineup` /
    `hypeShow`; first names from the summary's `kids` and `people`, plain
    letters only; no kids = just the script). About 85 seconds with a script.
    `GAME_SPEECHES` (AJ, same day) holds a fixed speech for one real game by
    team and date, which may name the opponent and players (public facts,
    checked that day); other games keep the usual scripts. Where `skol` is
    set the show ends with 4 rounds of drums, clap and "Skol!" (`skolRounds`).
  - **Its sounds** (AJ, 2026-12-27; `lib/kioskGameSounds.ts`, all synthesized,
    no files or anyone's tune; `hypeSounds`): basketball gets the arena set,
    a game with the summary's `skol` the horn-and-drums set, every other
    sport keeps the claps. An opener, one or two stings where the show would
    break, a quiet crowd under the talk, each spoken "Skol!" on the drum
    beat's clap (`SKOL_SAY_AT_MS`), a big close. Lengths come from
    `GAME_SOUND_MS` and count toward "over by the start". Voices and cues
    share one limiter (`gameHypeMix`). Whatever stops the hype stops them at
    once; a cue can't hold up the speech queue (`cue()` races Stop and a
    longest time). While a loud cue plays, "stop" still works but the wake
    name is ignored (`gameCuePlaying`), so a drum can't wake it.
  - **Pace**: the quiet at the ends of a hype recording isn't waited for, and
    the next line's first word comes 0.15 s after the last one's
    (`HANDOFF_S` in `lib/kioskAudio.ts`; 0.62 s before, with the fake voice).
  - **Two-host pregame shows** (AJ, 2026-12-26: "homie talking with someone
    else like a pregame show", "Harper could add the games in"; migration
    0159 `game_shows`, rules `lib/gameShowRules.ts`, storage
    `lib/gameShows.ts`, `routes/gameShows.ts`). Parents or Harper's key, app
    side only (`/api/game-shows`, GET/PUT/DELETE by the writer's own id, PUT
    idempotent; documented in `lib/agentDocs.ts`): one of the Sports teams,
    the start (≤ 14 days ahead) and 2–24 lines, each `host` or
    `cohost`, ≤ 180 characters, 2,200 in all. How long that plays
    depends on the voices (a near-maximum show took 3 min 34 s with a fake
    voice; real voices are quicker: 1,849 characters
    took about 2 minutes). One show per game (same team within 2 hours), 20 ahead, deleted
    two weeks after. Before 0159 the scripts play and the API answers 503.
    - **The lines are untrusted speech.** Plain words only (`plainText`:
      A–Z, accented letters and a short list of others; no links, markup,
      emoji, invisible characters or look-alikes like ı and ĸ), never an own
      line, moderated when saved (422 names the lines, 503 when moderation is
      down). When the server makes a line's audio it is always moderated
      again (`role` skips `alreadyChecked`); a replay from the cache isn't. A
      line the tablet's own voice says goes
      through `/speak-check`, which passes cheer-shaped lines and ones cleared
      recently without asking moderation again. Re-checked on read, and a
      show that fails is left out whole. `listenedForWord` refuses stop,
      spot, top, drop, shop, stomp, turn, home and longer words from them,
      since the wake listener hears the show: keep it with the scripts'
      `NOT_SAID` test. Never log a line.
    - **Two announcers, by role, never by voice** (AJ, 2026-12-27: a pregame
      show with two voices): the screen sends `role` (only with `hype`), and
      the server's fixed table (`BOOTH` / `showSound` in `lib/voiceSpeech.ts`)
      picks the voice and its own delivery: host = `coral`, a quick, bright
      play-by-play announcer; cohost = `cedar`, a warm, deep analyst, a former
      player who loves teaching the game. Whatever voice and style the
      household picked. Original characters: never name, describe or imitate
      a real person in the instructions. The read-exactly rules and the
      transcript check are the same for every delivery. The host also calls
      the family's lineup, and both say "Skol!". Server caches key on the
      full sound (`coral+booth-host`); the screen never keeps or looks up
      either one's lines in its one-voice memory. With "Tablet's own voice"
      both are still the server's; the tablet is only the cleared backup.
    - **A supplied game is a game** even with no calendar copy (`supplied` in
      `gameToday`), merged by the same-team rule at the supplied time, still
      only when no family event covers it and Sports is on. Moving its start
      inside the last 15 minutes can lose the pop-up (`arrivedLately`).
    - **To the screen**: `summary.game.show` = `[{role, text}]`, only from 17
      minutes before the start (`SHOW_SEND_MS`), home screens only; no id or
      dates. Supplied lines are asked for whole (one part each).
    - Local check: `__kioskFakeGame = "show"` or `"show-basketball"`. To hear
      it without a database, pairing or OpenAI, `sim:game-show-stage`
      (`test/game-show-stage.sim.ts`, steps in the file);
      `__kioskShowGaps()` lists the gaps between lines. Tests:
      `test:game-shows` (rules, then Postgres and HTTP),
      `test:kiosk-game-hype`, `test:kiosk-game-sounds`,
      `test:kiosk-tablet-voice`.
- **When a pregame show opens** (owner, 2026-12-29; `openWindows` /
  `earlyShowAt` in `lib/gameChant.ts`, migration 0163 `game_shows.show_at`): a
  game at 7 PM or later on the household's clock opens at 6:45 PM, or at the
  show's own `showAt`; anything else 15 minutes before the start. `startsAt`
  is always the real start: merging copies and "is the family home" use it,
  never the show's time. More than 15 minutes ahead is an "early" show:
  `summary.game` then carries `showAt` / `showUntil` (45 minutes at most, two
  late games take turns), and the screen (`ChantGame.early`, `showEnd`) shows
  nothing at the start: no pop-up, claps or chant. A script line that says
  "soon" needs an entry in `EARLY_WORDS` (`lib/kioskGameHype.ts`;
  `test:kiosk-game-hype` fails otherwise). `show_at` is not in the Drizzle
  table on purpose, so every read works before 0163. Try it with
  `window.__kioskFakeGame = "early"`.
- Saved shows: a household saves at most three new pregame shows a day,
  deleted ones included (`GAME_SHOWS_PER_DAY`, `lib/savedShowRules.ts`),
  because a paired screen may now name a game up to 18 hours ahead.
- **Who each event is for** (`lib/calendarPeople.ts`, `lib/calendarPeopleService.ts`,
  migration 0065): a second AI pass (same model, batches of 40 from one
  calendar, 12 calls a day per household, 100 server-wide) reads the title,
  300 characters of description (links and email addresses removed) and
  attendee names (never email domains) and picks household members. Cached
  per event content plus the people list, so it re-runs only when one
  changes; work events aren't sent. A parent's choice (Settings → Calendar &
  weather list) is keyed by calendar + event UID, so it sticks through edits,
  and wins. **It can also be set from the app's event details sheet** (AJ,
  2026-12-23; `components/calendar/EventWho.tsx`, `lib/calendarWho.ts` on
  both sides, `PUT /api/app/calendar/people`, test `test:calendar-who` on
  both sides): a household admin (Settings' rule) taps Whole family, kids and
  parents and saves the same choice; "Let HomeHub decide" drops it. The
  browser never gets a series key (it holds a hash of the calendar link):
  `/api/app/calendar` gives admins only `whoKeys` (an HMAC of household +
  series key with SESSION_SECRET, one per copy of a merged event),
  `peopleChosen` and `who` (people to pick, kids first). The route
  recomputes current events' keys (week window, then the month view's;
  never an AI call) and saves on every copy (`mergeDuplicates` collects
  `seriesKeys`), so the choice sticks if the copies stop merging.
  `getWallScreenCalendar` is a whitelist over the same builder
  (`getAppCalendar` adds the app's fields): never add those fields to it.
  Fallback without AI: names in the title. The same event on several
  calendars shows once (`mergeDuplicates`), with everyone's people: same
  start and all-day, and titles equal ignoring case, accents, punctuation
  and emoji, or one the other plus more when the shorter is 8+ letters or
  two words (`sameEventTitle`, `test:calendar-people`).
  `getWallScreenCalendar` returns a whitelist of fields: never let
  `details` (description, attendees) or the hashes reach the kiosk.
  Member id `0` (`FAMILY_ID`) means "the whole family": the AI's `everyone`
  flag or a parent's pick, shown once as a "Family" person in the household's
  Family colour (`lib/familyColor.ts`): the theme's `family` colour
  (`THEME_FAMILY_COLORS` in `lib/householdTheme.ts`, kept equal to `themes.ts`
  by `test:themes`) until a parent picks one in Family colours (stored by
  migration 0072); so does a list naming
  every parent and child. The first person is the main one: the event takes
  their colour, others are small dots. A calendar named only with first names
  ("Emily and Aj") gives its unclaimed events to those people.
  Two parents where one name starts the other ("AJ" / "AJ Pettersen") show
  as one (the lowest id) until merged (`collapseDuplicateParents`, display only).
- **Work events are hidden by default** ("family events only" is on unless an
  admin turns it off). Before the AI answers, a calendar named for work and a
  title that plainly says work (`titleLooksLikeWork` in `lib/calendarSorting.ts`)
  are hidden; keep that list narrow (no "sprint", "kickoff", "team meeting":
  kids have those). A parent's "this is family" always wins.
- **The wall-screen calendar at the weekend** shows only Saturday and Sunday
  until 5 PM Sunday, then the coming week. Each event shows its start time
  ("6:30pm Hockey") and wraps to two lines (owner, 2026-12-15: complete text
  and times matter more than large type). The whole week shares one type size
  (`CALENDAR_TYPE` in `components/kiosk/kioskCalendarFit.ts`, 20px down to
  15px, the weekend's two columns from 24px) and steps down evenly until
  every day fits; each day checks itself with an invisible copy of its rows.
  Only a day that still can't fit at 15px shows "+N more". Titles take a
  third line whenever the whole day fits that way, and always at 15px, where
  a whole title and a longer "+N more" beat one cut at two lines
  (`fitDayLines`; two only if three would show no event at all). The
  portrait list
  and the day sheet give long titles a second and third line (fewer rows on
  the page, `titleLines`; the portrait list then steps a title down to 22px,
  `agendaFit`). "…" is the last resort,
  and nothing in the calendar is bold. Test: `test:kiosk-calendar-fit`.
- **Person colours** (`home-hub-web/src/lib/personColors.ts`): `color` is the
  background; `personStyle()` adds dark or white text, whichever reads better,
  and `test:person-colors` checks the 24-colour palette at 4.5:1. Use
  `personStyle(member.color)` for any person chip, never `text-white`. The
  OpenAPI colour enums must list the same colours.
- `KIOSK_CALENDAR_ICS_URLS` / `KIOSK_LATITUDE` / `KIOSK_LONGITUDE` (optional,
  older) — used only until a parent sets calendars or a place in Settings.
- **What to wear and the radar** (`lib/weatherWear.ts`, `lib/kioskRadar.ts`,
  `components/kiosk/KioskRadar.tsx`). "What to wear" is **not shown on the
  wall screen** and isn't in the summary (removed 2026-12-15); Homie works it
  out from the forecast (`wearReply`, and `whatToWear` in the AI's household
  data): one line for the kids' hours, 7 am–4 pm, the forecast place's clock;
  from 4 pm it's tomorrow's. The summary's weather carries `radar` (rain or
  snow likely within 3 hours, wet now, or a thunderstorm within 6). Both are
  fixed rules with thresholds in
  `test:weather-wear`, never AI, and "what should I wear" by voice says the
  same line (topic `wear`, never sent to the AI). The radar is RainViewer's
  free tier (personal use; since 2026: past two hours only, no forecast, zoom
  7, one colour scheme, 100 requests a minute per address, credit required)
  over OpenStreetMap squares. **Both are fetched by the server and passed
  through** (`/api/kiosk/radar*`), so the tablet never contacts them and never
  gets a latitude or longitude, only a grid of squares around home; only that
  grid and the last hour's frames can be asked for (no open proxy). Squares
  are cached and upstream calls capped per minute for the whole server. Test:
  `test:kiosk-radar`.
- Weather shows only on Home (pictures plus one word, no rain percentages),
  by part of day (`components/kiosk/KioskWeather.tsx`).
- **School today card** (`components/kiosk/schoolMorning.ts`,
  `KioskSchoolMorning.tsx`): on school days only, from **1 hour before a
  kid's morning departure until it leaves** (their own departure, else the
  household's morning one; no morning departure means no card). It shows
  the rotation day ("Day 3", below) and each kid's recess weather ("Recess
  11:30 · 30°, feels like 24°"). Recess times are per kid, up to two each
  (Settings → Calendar & weather → School, `kiosk_school_settings.kid_recesses`,
  migration 0099, `PUT /api/household/kiosk-school/kid-recesses`); a kid
  with none uses the household's older single recess time.
- **School morning view** (`components/kiosk/KioskSchoolMorningView.tsx`,
  `schoolMorningView.ts`, test `test/kiosk-school-morning-view.test.mjs`):
  on school mornings it takes Home's place from the earlier of the kids'
  first usable Hatch wake-up and Settings → Wall screen → School morning's
  "Start N minutes before the bus" (15–180, counted from the first morning
  departure; migration 0115 `start_lead_min`; null falls back to the older
  `start_time`, else 60) until the **last morning departure leaves** (no
  grace or 10:00 cap since 2026-12-15: the full-screen `DepartureTakeover`
  already says "Now!", and a late kid's routine is still on Kids →
  Routines). A split screen, one column per kid (`morningKids`: kids with a
  morning routine or recess time, at most 4), under the countdown and the
  weather now; the header's clock (in the clock font) and date are big, with
  the rotation day beside the date. Each column: the kid's morning routine
  steps (tick here; "+N more" opens the steps), then that kid's reminders
  still to do (tap = the existing reminder Done; a Done one falls off, and a
  due one is only in the banner above), late start / early release from the
  school calendar, recess times with weather, and school breakfast (a menu
  named for the kid, else a shared one). A column finishes on its own: "All
  done!"
  once the routine and any reminder due before the bus are done, "On the
  bus" once that kid's departure (`kidDeparture`) leaves. Tapping Home leaves
  it; the School morning tile on Home brings it back.
- **No cut-off text, and the whole routine first** there (owner,
  2026-12-15/16/17): rows wrap to two lines; each column measures itself and
  steps down: smaller type, then 40 px rows, then breakfast, recess and the
  school line give way, then reminders (latest first, leaving "+N more
  reminders", then that line), and only then routine steps go behind "+N
  more", down to 2 (`columnRowsShown` / `columnDropLimit` in
  `schoolMorningView.ts`). All columns wear the smallest type any needed.
  "…" is the last resort.
- **Rotation day** (`rotationDayInTitle` in `lib/schoolCalendar.ts`,
  `lib/schoolRotation.ts`, `kiosk_school_rotation`, migration 0129): from the
  school calendar's all-day "Day N" events (N 1–6, at most 6 words, every
  other word from a fixed list; only the number is kept, 21 days back to 35
  ahead; such calendars don't vote on days off), else counted over school
  days from a parent's "Today is Day N" (Settings → Calendars & weather →
  School → Rotation day; an anchor older than 60 days moves itself forward).
  The summary carries `school.rotationDay` only; reminders can repeat on it (see Reminders and timers). Test: `test:school-rotation`.
- **Snowy-or-cold-day steps** (`kid_routine_steps.only_when = 'snow_or_cold'`,
  migration 0129; `snowOrColdDay` in `lib/weatherWear.ts`,
  `lib/routineWeather.ts`): a routine step marked "Only on snowy or cold
  days" shows when today's low is under 32°F, a daily snow code has a 40%+
  chance, or kids' hours (7am–4pm) have snow, 1 in on the ground or under
  32°F. Fixed rules, never AI; no forecast = shown. Hidden steps aren't sent,
  can't be ticked and don't count toward finishing. Every routine read names
  the column, so 0129 must be applied before deploying.
- **Chores wait for the bus** (`choresWaitUntil`): on a school day Home's
  Today card shows each kid's morning routine and "Chores after the bus · N
  waiting" until the last morning departure.
- **Home today** (owner, 2026-12-22, "if a kid is staying home from
  school what does the routine do?"; `kid_home_today`, migration 0142,
  `lib/kidHomeToday.ts`, `lib/kidHomeTodayRules.ts`, `routes/homeToday.ts`;
  web `components/kids/HomeTodaySwitch.tsx`, `components/kiosk/homeToday.ts`):
  a parent taps a kid as home from school on Kids or in Calendar → Leaving for
  school (`PUT /api/home-today/:memberId`, parents and Harper's key; the
  caller's own region zone, never UTC or an offset; only today's local date
  counts, so it ends at midnight). It counts only on a school day
  (`homeTodayCounts`: not a weekend, a school-calendar day off or the one-tap
  "No school today"). For that kid, today: no School morning column (no view
  when every school kid is home), off shared departures and none of their own
  counting down or taking over, no morning-routine pop-up, nothing on Home's
  Today, School today card or pills (never "All done" while their chores are
  set aside; "Everyone's home today" on the Today tile when all are).
  "Everyone's ready!" and "Chores after the bus" count only the kids going.
  Kids → Chores and Routines and their reminders are unchanged. The summary
  carries only `homeToday` (member ids). Homie reads it and can never set it
  (`test:kid-home-today`). Adults-only Activity `kid.home_today`. Before 0142
  reads skip it and writes answer 503. Tests: `test:kid-home-today`,
  `test:kid-home-today-routes`, web `test:kiosk-home-today`.
- **School days** are decided in one place, `isSchoolDay`
  (`components/kiosk/kioskSchool.ts`): a weekday, no all-day "no school" or
  break event on the family calendar, and the school calendar's days off
  (below). It no longer reads a menu: schools often skip breakfast on a late
  start, so an empty breakfast must not mean no school. Use it for anything
  school-day-only.
- **School lunch is gone** (owner, 2026-12-17: "remove all mentions of
  school lunch"): no lunch on Home, the morning view, the Meals tab, the
  summary, Settings or voice ("what's for lunch at school" is now an ordinary
  meals question). Only **school breakfast** remains, from Nutrislice
  (`lib/schoolMenus.ts`, `kiosk_school_settings`, migration 0066). A parent
  pastes one of the school's Nutrislice links in Settings → Calendars &
  weather → School → School breakfast (`POST/DELETE
  /api/household/kiosk-school/breakfast`, at most 3 schools); any of the
  school's menus is accepted, turned into its breakfast menu and read once
  before saving. Stored links still live in the column named `lunch_menus`
  (renaming it would need a migration before every deploy) and are read only
  to find each school's breakfast (`breakfastMenusToRead`: one per school, an
  explicit breakfast link first). Only `*.api.nutrislice.com` week JSON is
  fetched, through `fetchPublicText`; weeks run Sunday to Saturday, and a
  no-school day comes back with no items. The summary's `school.menuWeek`
  (breakfast only, Monday to Friday, food names) feeds the **Meals tab**
  (`lib/kioskMealsWeek.ts`, `KioskMealsTab.tsx`): a day shows only the meals
  it has, planned ones first, and on school days (`isSchoolDay`) the school
  breakfast where none is planned; lunch and dinner are planned meals only.
  An empty day or week is one calm line, past days are dimmed. In portrait
  the whole week's type steps down together (20 to 14 px) until every day's
  meals fit; only a meal still too long at 14 px ends in "…". Voice has no
  school-menu answer. Tests read a stored real breakfast week
  (`test/fixtures/nutrislice-*.json`, `test:school-menus`), never Nutrislice.

Reminders and timers (`kiosk_reminders`, `routes/reminders.ts`,
`components/kiosk/`, `lib/kioskAudio.ts`):

- Parents set reminders on the Calendar tab (Reminders). Each one either
  repeats on weekdays (`days` bit mask, Sunday = 1), happens once (`on_date`),
  or repeats on school rotation days (below).
  Times are the *screen's* wall-clock time. The server only says which
  reminders are on today; the screen decides when each is due, chimes and
  speaks it (the browser's own speech), and remembers what it already said in
  localStorage so a reload doesn't repeat it.
- **Past one-offs fall off the list** (owner, 2026-12-21, PR #276;
  `remindersToList` in `lib/reminderSchedule.ts` on the web, test
  `test:reminder-list`): Calendar → Reminders leaves out one-time reminders
  whose date is before the browser's local day (today's stay until midnight;
  weekday and rotation-day ones always show). Display only: nothing is
  deleted and `GET /api/reminders` still returns them.
- **Rotation-day reminders** (owner, 2026-12-20, for a kid's "Wings" every
  Day 3; PR #275, `lib/reminderRotations.ts`, `kiosk_reminder_rotations`,
  migration 0141): exactly one of weekdays, one date or rotation days
  (`rotationDays: [3]` on `/api/reminders`). The days live in their own
  table, since Drizzle's inserts name every column; 0141 also loosens
  `kiosk_reminders`' check to "never both days and a date" (owner's OK,
  2026-12-20). A rotation reminder is on only on a school day (a weekday the
  school calendars don't mark off; a "no school" only on the family calendar
  doesn't count) whose rotation day (`rotationDaysOn` in
  `lib/schoolRotation.ts`: the calendar's "Day N", else the anchor's count)
  is in its mask; no school or unknown, it doesn't fire. The wall screen and
  Homie get them as ordinary reminders (the summary's today's, voice's today
  and tomorrow). Calendar → Reminders offers "Rotation day" only once 0141 is
  applied (`GET /api/reminders/rotation-days`: ready, known, cycle; parents
  only, like the form); before it, saving one answers 503. An edit runs in
  one transaction holding the reminder's row lock (`FOR UPDATE`), reads its
  rotation days there (`reminderRotationIn`, in a savepoint so a missing 0141
  table can't abort it) and always writes or deletes the rotation row to
  match, so two edits at once can't leave a reminder with two kinds or none.
  Reminder routes log only an error's name and SQLSTATE: Drizzle's message
  carries the title. By voice only one-offs: "remind me I have Wings on Day 3
  at 7:30" goes on the next Day 3 within `REMINDER_DAYS_AHEAD`
  (`nextRotationDate`), "I don't know when Day 3 is this week" when none is
  known, and "every Day 3" is refused with a pointer to the app (a repeating
  reminder from the wall screen would be a new power). Test:
  `test:reminder-rotations` (throwaway schema; `ROTATION_TEST_VOICE_SAVES=1`
  with the fake OpenAI also saves one by voice).
- **A shared reminder is said once** (owner, 2026-12-17;
  `lib/kioskReminderSpeech.ts`, test `test:kiosk-reminder-speech`): the same
  words (case, spacing, end punctuation ignored) at the same time, one row
  per kid, are said together ("Holden, Brody and Daphne, pack your swim
  bag"; with a family-wide one, "Reminder: …"), the 10-minute nag likewise
  naming only those not done, and shown as one banner card with a Done per
  name. The said-memory stays per reminder. Done reminders fall off the
  morning view's columns and Home's Coming up (the Calendar tab's
  no-calendar list still shows them struck through).
- Timers never touch the server; they live in the screen's localStorage.
  They're started by voice only (there's no Timer button), show as big
  countdowns with a cancel button on Home (a slim strip on other tabs), and
  when one runs out the screen says so once, then `startAlarm` in
  `lib/kioskAudio.ts` rings over a full-screen "Timer done" overlay on
  whatever tab is open, until someone taps Stop, says "stop", or the ring
  length passes.
- **Kitchen timers** (AJ, 2026-12-15; `parseTimer` in `lib/voiceCommands.ts`,
  `runTimerAction` in `KioskVoice.tsx`, `lib/kioskTimerMath.ts`): up to 6
  at once, each named ("set a pasta timer for 10 minutes", "10 minute timer
  for the cookies", "a 5 minute timer called eggs"); unnamed is "Timer", and
  a second of the same name is "Pasta 2". All free patterns: "how much time
  is left on the pasta", "how long on my timers", "add 2 minutes to the
  pasta timer" / "give the eggs 2 more minutes" (`timer.add`; the AI's
  `add_timer_time` with the "timer" cue), "cancel the pasta timer", "cancel
  the eggs" (without "timer" only when it names a running one), "cancel all
  timers". With two or more running and none named, cancel and add ask
  "Which timer? The pasta or the eggs?" (`timer.which`); the follow-up
  answer ("the eggs", "pasta 2", "all of them") is matched against the last
  turn by `answerToWhichTimer`, pattern only. A name is household text: it
  must be plain words (`cleanScreenText`, 40) and pass moderation within
  1.5 s (`checkTimerLabel` in `routes/kioskVoice.ts`), else the timer starts
  unnamed; never log it. Timer starts keep speak-ahead; checks, adds and
  cancels are reworded on the screen. The overlay names what's ringing
  ("Pasta & Cookies", "N timers" over 3) and says "Pasta and cookies are
  done."
- That alarm's sound, volume, length and the "is done" line are fixed since
  2026-12-15 to what production had chosen: bells, loud, 30 seconds, says
  "is done" (`FIXED_TIMER_ALARM`; `lib/kioskTimerAlarm.ts` on both sides).
  The screen gets it in `/api/kiosk/summary` as `timerAlarm`. Sounds are a
  fixed list synthesized in `kioskAudio.ts` (no uploads or URLs).
- Browsers keep sound off until the page is tapped once. Fully Kiosk
  Browser's autoplay setting avoids that; otherwise the screen shows "Sound is
  off" until someone taps it.

**Don't gate it by visitor IP address.** That was tried and abandoned: behind
Railway's edge the address the server sees is not reliably the visitor's (the
last `X-Forwarded-For` entry was a CDN address that is the same for many
visitors, and the number of hops varies), so an IP allow-list could let
strangers in.

Kids at the wall screen (Chores tab → "My reminder" / "Grocery ask",
`components/kiosk/KidRequests.tsx`, `lib/kidScreenRequests.ts`, migration
0064): a kid picks their name and types or says a few words (the mic uses the
same `/api/kiosk/voice/transcribe` and limits as Talk), or taps a picture
preset (`REMINDER_PRESETS` in `KidRequests.tsx`: library book, gym shoes,
water bottle, show and tell, homework, practice), which fills in the words
and a time (one already past today moves to tomorrow). Presets go through
the same route and checks.

- The server checks the name is a child of the household and that the text is
  plain words (`cleanScreenText`: up to 60 characters, no links, markup or
  emoji). It runs OpenAI moderation, which fails closed: if moderation is down,
  nothing is saved.
- **Reminders** (`POST /api/kiosk/kid-reminders`) are one-off, for that kid
  (`kiosk_reminders.source = 'screen'`), on today or any of the next six days
  (`day` is 0–6, the same limit as voice; "today"/"tomorrow" still accepted), and share voice's 10-a-day allowance
  and the 100-reminder cap. Parents see who added each one in Calendar →
  Reminders and remove them there.
- **Grocery requests** (`POST /api/kiosk/grocery-requests`, `grocery_requests`)
  never touch a list from the screen. At most 15 a day and 30 waiting per
  household. A parent adds or declines each one in Kitchen above the shopping
  list (`/api/grocery-requests/*`, adults only). Approving one ask approves
  the household's other waiting asks for the same item (`groceryItemKey`)
  onto the same list, with no second line; Kitchen shows them as one row.
- **Grocery asks by voice** ("add Takis to the grocery list for Holden",
  "remind Mom to add popcorn to the list", "we're out of milk";
  `parseGroceryAsk` in `lib/voiceCommands.ts`, the AI's `ask_for_grocery`,
  `askForGrocery` in `routes/kioskVoice.ts`) file the
  same `grocery_requests` row through `requestGroceryItem`: same plain-text
  check, moderation (fails closed), 15-a-day and 30-waiting caps, plus voice's
  own 10 a day (`VOICE_GROCERY_LIMITS`). It never touches a list.
  **Kids say it loosely** (owner, 2026-12-17, after "add a reminder for Emily
  to add skinny popcorn to the list" was refused: the pattern wanted the
  words "grocery list" and the AI had no tool). Free patterns now take "add
  X to the list" (any "the/our/Mom's (grocery/shopping) list"), "put X on the
  list", "buy X", "get X at the store", "I want X from the store", "Holden
  wants X on the list", and, outside a follow-up, "we need X", "we're out of
  X", "there's no more X", "can we get X"; any of those after "remind
  Mom to…", "a reminder for Emily to…", "tell Dad…", "ask Mom to…", "let Mom
  know…", "Holden says…" or "next time you go to the store…", and after a
  name in front ("Homey, …", "Emily, …"). Told to someone, a bare "get" /
  "pick up" counts too ("remind Mom to get milk") unless it fetches someone
  or something: a family member or pet by first name, "the kids", "my
  brother", him/her, someone's things ("his library book"), "the mail", or
  "from practice" (`fetchesSomeoneOrSomething`; the route sends the family's
  names, `familyNamesFor`, a minute's memory). A reminder with a time
  ("remind Emily to add popcorn to the list at 5", "remind Dad to pick up
  Daphne at 3") stays a reminder, and so do self-reminders without a list or
  store ("remind me to buy milk").
  Not items: "we need to leave", "out of time", "a ride", "a dog" (`NOT_AN_ITEM`).
  What the patterns miss goes to the AI (grocery words, "add …"/"buy …"
  refusals, `voiceNeedsAi`; never a refusal that mentions a lock, door,
  garage, code, password, sign-in, settings or pairing, `KEEP_REFUSED`:
  "get the wifi password" stays refused with no AI call), which may call
  `ask_for_grocery` {item, asker}:
  it needs a grocery cue word and every word of the item said (first three
  letters, `itemSaid`), so a calendar title can't file one, and its item gets
  the same cleanup. Who's asking is only who wants it ("for Holden" after a
  list or store or naming a family member, as in "buy Takis for Holden";
  "Holden wants…", "Holden says…"); whoever is told or
  reminded would buy it, so "remind Emily to…" is filed from "Wall screen"
  (the AI's asker is dropped when it's the one told, not a family first
  name, a pet, or not said). A pet is never who's asking: "buy food for
  Biscuit" is "food for biscuit" from "Wall screen" (the route sends which
  names are pets, `petNames`). With no
  name said, a sure guess from the taught voice that said the wake name
  names the asker (see "Guess by voice who's asking" under Taught voices);
  otherwise it's filed as from "Wall screen" (`member_id` null, migration 0116;
  AJ's yes 2026-12-15): still an ask a parent approves, same checks and caps,
  answered "Okay, I asked a parent to add X. Who's asking? Just say your
  name." The answer ("Holden", "it's Holden"; pattern only, `nameAnswer`,
  server memory for 2 minutes, only right after that turn,
  `lib/voiceGroceryWho.ts`) moves that one waiting ask to them; silence
  leaves it from "Wall screen", and an unknown name says so. A name said
  must be one of the
  household's family members (exact first name, `pickAsker`; never a pet; by
  voice that may be a parent, `anyMember`, since adults talk to the screen
  too), else it asks "Who's asking?" before filing anything (the answer
  replaces a misheard name). Kitchen shows how the asker was known
  (`voice_asker_marks`, migration 0135: `said`, `voice` shown as "Holden (by
  voice)", `answer`; `askerSource` on `/api/grocery-requests`; reads and
  writes skip it until 0135 is applied).
  Anything else about groceries is still refused (reading the list is
  `household_info`).
- **Sending doesn't wait.** Moderation is a call to OpenAI and takes a second
  or two, so the screen says "Sent!" at once and finishes the request in the
  background (a grocery ask counts as waiting straight away). Only a
  rejection shows, as a quiet tap-to-dismiss note on the request line. The
  server still saves nothing until moderation passes; it just runs the
  database checks alongside it.
- **The points line never drops a kid.** Kids that don't fit wrap onto a
  hidden line; a "+N" button then says so and opens the list of everyone.
  (Before that, sharing the line with these buttons silently hid the last kid
  by age, and a parent thought he'd been deleted.)

## Put away 2026-12-23: coloring pages and wall-screen notes

Two wall-screen features were taken out at the owner's ask (2026-12-23),
with no rows in production. **Coloring pages** (Emily's idea, 2026-12-13):
a kid typed or said a subject in Kids → Coloring, HomeHub drew a
black-and-white page with `gpt-image-1-mini` (moderating the words and the
picture) and the wall app printed it through a JavaScript bridge
(`HomeHubWallPrint`). **Wall-screen notes**: a family message board (Home's
Notes tile and sheet, Settings → Wall screen → Message board) that Homie
could also read. All their code is at the git tag
`archive/coloring-pages-and-notes`. Their tables stay in the database, empty
and unread (`kiosk_coloring_settings`, `kiosk_coloring_pages`,
`kiosk_coloring_usage`, migration 0104; `kiosk_notes`,
`kiosk_notes_settings`, migration 0091), with no Drizzle schema. A leftover
`kiosk_notes` row would still block Merge duplicates for its author (the
foreign key remains): clear any with the owner's OK. Asking Homie for a
coloring page gets one fixed line ("Coloring pages are put away for now.",
moderated, never the AI). Installed wall apps up to the next release still
carry an inert print bridge: nothing calls it, and its route is gone.
Bringing either back means restoring it from the tag and a fresh
`kiosk-security-reviewer` review, since the kiosk, voice and wall app have
changed since.

## Verse of the day (wall screen → the ticker strip)

The ticker strip at the top of Home carries one line: a Bible verse for the
day (owner's ask, 2026-12-15; it replaced games, jokes, facts, countdowns and
family news). `lib/kioskVerses.ts` is a built-in list of 404 short,
kid-friendly verses from the **Berean Standard Bible**, word for word from
the official `bsb.txt` (public domain since 2023-04-30; attribution
appreciated, not required): never retyped from memory, reworded or trimmed.
A verse that runs over or isn't whole sentences is swapped for another, not
cut. "The LORD" is the BSB's own wording. The line ends "— Psalm 118:24
(BSB)", the card says "Berean Standard Bible", and Settings shows the BSB's
attribution notice. Never NIV/ESV or another copyrighted translation.
**Seasonal since 2026-12-18** (owner: "Bible verses should be more
seasonal"; `lib/kioskVerseCalendar.ts`, `lib/kioskVerseSeasons.ts`): pure
date math on the household's local date, no fetch, no AI, the same verse
all day on every screen. In order: (1) days with their own verse
(Christmas Eve and Day, New Year's Day, Epiphany, Ash Wednesday, Palm
Sunday, Maundy Thursday, Good Friday, Holy Saturday, Easter, Ascension,
Pentecost, Valentine's Day, Mother's and Father's Day, Thanksgiving; the
Church year wins a clash); (2) seasons every day: Advent (to Dec 16, then
its last week to Dec 23), Christmas (Dec 26–31), Holy Week Monday–Wednesday,
Thanksgiving week, and the Tuesday to Friday after Labor Day; (3) every
other day: Lent, Eastertide, and Jan 2–5 (Christmas and New Year take
turns); (4) ordinary days: winter, spring, summer or fall every other day.
Every other day is the general list (`lib/kioskVerses.ts`, 381, days since
1970 modulo the list, so no repeat within a year). Easter is the anonymous
Gregorian computus (`easter` in `lib/kioskTicker.ts`). A pool is walked in
order from its season's first day, each year starting `SEASON_USES_MAX`
further on, so a season never repeats a verse; the test fails if a pool is
smaller than the most days its season uses (1900–2500). All 681 verses are
disjoint. New ones must come from the official `bsb.txt` by script;
`BSB_TXT=… pnpm --filter @workspace/api-server run check:bsb-verses`
re-checks every verse word for word. The detail card adds "For Advent" and
similar for Church seasons and days, never for winter/spring/summer/fall.
Preview: `sim:verse-seasons` (`VERSE_FROM`, `VERSE_DAYS`, `VERSE_TEXT=1`).
Tests: `test:kiosk-verse-seasons`, `test:kiosk-ticker`. `buildTicker` (`lib/kioskTickerFeed.ts`)
returns that line plus `verseHours`, or nothing when Settings → Wall
screen → Verse of the day is off. It shows **from the end of the night
clock** (`NIGHT_CLOCK.endHour` in `lib/kioskFrame.ts`, 6 AM, the same
constant `NightClock` uses) for 3 hours (`FIXED_VERSE_HOURS`; the ticker
PUT forces `verse_hours` to 3; only on/off is a setting), every day alike (`verseShowing` in
`components/kiosk/schoolMorningView.ts`), on Home and on the School morning
view. A line that fits stands still; only a longer one crawls
(`KioskTicker`, `lib/kioskTickerCrawl.ts`, 40 px/s, 30 in dark; a tap opens
the detail card). It renders nothing when the weather alert banner (same
place, wins) passes `hidden`. Migration 0110 `kiosk_ticker_settings`.
`test:kiosk-ticker` checks the list (no repeat in 366 days, whole sentences,
paired quotes, no headings, ≤ 200 characters with the reference and "(BSB)",
no "Yahweh"/"Yah"). The older line sources were removed (2026-12-15);
`lib/kioskTicker.ts` keeps the settings, the line shape and text cleaning.
Their stored settings (kinds, garbage night) are kept; garbage night still
feeds Home's Tomorrow tile. Never log a line.

- **Family news wording** (`lib/kioskNewsPhrases.ts`,
  `lib/kioskNewsDaysOff.ts`; owner, 2026-12-29: "too repetitive"). Lines are
  picked by `turn(list, n)` in `kioskNewsShow.ts`: a fixed shuffle walked by
  the date, never stored. A list heard any day needs 14+ entries, one heard
  every other day 7+ (`test:kiosk-news-fresh` fails otherwise). One shoutout a
  day in total, by turns; a kid's sent-in result has the day's cheer instead.
  `eachOnce` in `kioskNewsFacts.ts` keeps one thing to one segment: a new
  source of facts goes through it, and it drops something only when what stays
  says all of it (same thing, day, people and time). Unsure = say both. An
  empty segment is left out, never filled. Day-off lines must be true whenever
  they can be picked, and never hint the family is away.
  `summary.school.days[].reason` is one fixed word (`dayOffReason`, the same
  function in `schoolCalendar.ts` and `kioskSchool.ts`, compared by the test),
  never a title.
- **Family news tone** (owner, 2026-12-31: "a little more mature or
  sophisticated"): written for ages nine to eleven, a sports desk with a dry
  sense of humor (Penny the sharp anchor, Walt the deadpan old pro, Bo sure of
  himself and wrong). No baby talk, and trivia a grown-up might miss, checked
  and unchanging. `INTERVIEWS` and `CHALLENGES` are shorter lists on purpose
  (61+), still about once a year each. Penny's tagline, "Work hard, make
  someone smile." (`TAGLINE`; the owner, 2026-12-31), is said once every
  morning: in her goodbye, or just before Walt's. **Penny's raised hand** (`PennyArm`,
  news, pregame and gym) is an open five-finger wave or a fist around a prop
  (`pennyProp`, by date, every other day), never one finger
  (`test:kiosk-game-stage`).
- **Sports news** (School morning view header, `GET /api/kiosk/sports-news`,
  `lib/kioskSportsNews.ts`, `components/kiosk/KioskSportsNews.tsx`): ESPN's
  top five headlines (headline and description, words only) for up to three
  of the Settings teams' leagues, in-season first. Since 2026-12-17 from
  ESPN's public RSS feeds (`www.espn.com/espn/rss/<feed>/news`,
  `NEWS_FEEDS`), because ESPN's site API answers Railway with an HTML 403
  (the card was always empty). Server-fetched, redirects never followed,
  1 MB / 8 s, XML starting `<rss` only; a small linear parser refuses any
  DOCTYPE or ENTITY (no XXE), reads at most 25 items and decodes only the
  basic entities. 403/429/redirect/HTML backs off every feed (1 min doubling
  to an hour); never work around a block. Cached 20 minutes for every
  household, a word list then moderation per headline (fails closed),
  Insider and ESPN+ skipped. In-season order uses the team games from
  `lib/espnSiteApi.ts` when it has any, else each league's usual months
  (`leaguesInSeasonByMonth`), which is what production gets. A failed fetch
  logs `{ league, status, reason }` only. A button in the header
  the whole time (owner, 2026-12-15: no longer a reward, no pop-up), gated
  only by the Sports switch (`kinds.sports`), not the verse's on/off.
  Teams stay in that Settings section (default: the Minnesota teams).
  `ESPN_RSS_URL` (and `TICKER_ESPN_URL` for the site API) point at fakes
  outside production. Never log a headline. Test: `test:kiosk-ticker`.

## Leaving & countdowns (wall screen → Home)

The Calendar tab → Leaving for school and Countdowns (`routes/departures.ts`,
`lib/departures.ts`, `components/kiosk/KioskDepartures.tsx`, migration 0092).
Read-only on the wall screen: it gets them through `/api/kiosk/summary`.

- **Departures** (`kiosk_departures`): name, "HH:MM", weekdays (same bit mask
  as reminders), up to 60 special dates with another time or none (late
  start, no school), a window (default 10 min, 5–30), who it's for, and
  "announce" (on by default). The server sends today's; the screen counts
  down from its own clock. When the window opens it chimes and says it once
  (again at 5 minutes), then flips to a full-screen minutes:seconds countdown
  (`DepartureTakeover`, z-[45]: under a ringing timer, the PIN pad and the
  camera view), amber at 5, "Now!" at 0, closing itself 3 minutes after. A
  tap closes it for that departure; a pill brings it back. Said and
  dismissed are kept per day in localStorage.
- **The school calendar** moves or skips departures that follow it (below,
  "School calendar"): none on a no-school day, shifted on a late start with
  a stated delay, skipped on a late start without one. A special date the
  parent typed always wins.
- **One tap for today** (Calendar → Leaving, `POST /api/departures/school-today`,
  parents): "No school today" or "Late start" (1 h, 1½ h, 2 h; morning
  departures only) writes today's special date, marked `quick`, onto
  departures that follow the school calendar. "Back to normal" removes only
  quick dates. A typed date for today always wins. When the bus window opens
  on another tab during the school morning view, the screen goes to Home
  rather than the takeover.
- **Leave by**: a parent's travel minutes per event series
  (`calendar_series_settings`, Settings → Calendar & weather list). Nothing
  is guessed: no travel time, no "Leave by". Events gain `travelMinutes`.
  A pop-up on Home, not full-screen. No maps or traffic.
- **Countdowns** (`kiosk_countdowns`, up to 30, past ones hidden and deleted
  on the next add) plus calendar events marked "count down to this" (same
  series setting): the nearest as one line under Home's clock, all of them
  in a strip on Calendar. Calendar countdowns only reach events the feed already
  has (14 days); further off, add a countdown by hand.
- Voice: "when's the bus" / "when do we need to leave" is a free pattern
  (`departuresReply`); anything more ("…for hockey") goes to the AI, which
  sees departures and each event's leave-by time.

## Voice (wall screen → Talk)

Tap-to-talk (`components/kiosk/KioskVoice.tsx`, `routes/kioskVoice.ts`,
`lib/voiceCommands.ts`, `lib/voiceAudio.ts`, `lib/voiceLimits.ts`). The screen
records at most 10 seconds after a tap, `/api/kiosk/voice/transcribe` turns it
into text (OpenAI `gpt-transcribe`, $0.0045 per audio minute; the older
`gpt-4o-mini-transcribe` shuts down 2027-02-26), the screen shows what it heard, and
`/api/kiosk/voice/command` maps the text to one allowed action. Pattern
matching goes first (free); only what it doesn't understand, or questions
that need more than a fixed answer, go to `lib/voiceAi.ts`. Timers run on the
screen; music goes through `lib/kioskMusic.ts`. Things to know:

- The AI step (`gpt-6.1-terra`, Responses API, reasoning `none`) sees the week's
  calendar and meals, today's chores, reminders, the forecast, music, the
  screen's timers (sent with each request) and the family's names, so it can
  answer "do we need to leave soon?". It may take up to 3 actions over up to
  3 rounds, but answers in one: actions and `say` together, the model's
  confirmation used only if every action worked (otherwise it sees the
  results and answers again). With `low` reasoning a round took 2.5–5 s in
  production and could spend its 800 output tokens thinking and say nothing. It can only call the tools in `VOICE_AI_TOOLS`, and each call
  becomes an ordinary `VoiceAction` that goes through the same checks as a
  matched phrase. That, not the prompt, is what stops "ignore your rules
  and…": never give it a tool the kiosk can't already do, and never anything
  from `routes/ai.ts`. Actions also need a cue word in what was said
  ("remind", "play", "done"…), so a calendar invite's title can't make the
  screen act. Household data goes in as quoted user content, never as a
  system message. Everything the model says, and any reminder title it
  writes, passes OpenAI moderation first; if moderation fails, nothing it
  wrote is said or saved. A reminder from a matched phrase ("remind me to
  … at 5") is moderated too, and both kinds must be plain words like a kid's
  typed one (`lib/voiceReminderCheck.ts`, `cleanScreenText`): flagged words get
  "try different words" and use the day's allowance; moderation down saves
  nothing, says "try again in a little while" and leaves the allowance.
- **Who a voice reminder is for** (AJ, 2026-12-15; `lib/voiceReminderWho.ts`,
  test `test:voice-reminder-who`): every one has a person
  (`kiosk_reminders.family_member_id`). Names said ("remind Holden and
  Daphne…", "the kids") are family members by exact first name (`pickAsker`,
  parents too, never pets), one reminder each, spoken to them ("Holden, take
  your library book"). "Everyone"/"the family" is one for everyone. "Me" or
  no name goes to whose taught voice said the wake name when the tablet is
  sure (see "Guess by voice who's asking"; Calendar → Reminders shows "(by
  voice)", `whoSource`, cleared when a parent changes the person); "us",
  "we", a name that isn't the family's ("remind Grandma…") or an unsure
  guess **saves it for everyone first**, then asks "Who's the
  reminder for?": silence closes the follow-up listen without telling the
  server, so saving only on an answer would lose it. The next follow-up
  ("Holden", "me, AJ", "the kids"; pattern only, server memory for 2
  minutes, only right after that turn) moves that row; an unknown name
  leaves it for everyone and says so. No time asks "What time?" first and
  saves nothing until there is one (at most two follow-ups); a time already
  past with no day said is tomorrow. Each row is one of voice's 10 a day and
  counts toward the 100 cap. The AI's `add_reminder` takes `for`, resolved
  the same way. Confirmations carry names and words, so they're moderated,
  never `isOwnLine`.
- **Which model** (`VOICE_BRAIN`, `lib/voiceBrain.ts`): `openai` (default,
  the above) or `claude`: Anthropic's Messages API through the official SDK,
  `claude-haiku-5-5` unless `VOICE_CLAUDE_MODEL=claude-sonnet-5-5`, needs
  `ANTHROPIC_API_KEY` (otherwise OpenAI, with a warning at start). Only the
  model rounds differ; everything else is the shared loop in `voiceAi.ts`:
  same `VOICE_AI_TOOLS` (strict; nullable types become `anyOf`), cue words,
  read limit, answer-only lookups (`look_up_online` still runs on OpenAI's
  web search), `say`'s kind and `expects_reply`, quoted household data,
  OpenAI moderation, caps. `test:voice-brain-parity` runs the same scripted
  cases through both brains and fails if they act or answer differently;
  keep it passing when either side changes. Claude request: no `thinking`
  field (adaptive, both models' default) with `effort: "low"` (Haiku 5.5
  defaults to `medium`; low thinks little or not at all on simple asks,
  which is what voice wants; Anthropic advises lowering effort over turning
  thinking off, which can make a model skip or mistype a tool call, and
  Sonnet 5.5 refuses `disabled`), `tool_choice: auto` (forcing a tool is
  refused on Sonnet 5.5), `max_tokens` 2,000 (thinking counts toward it),
  tools + system prompt cached (identical bytes every round; the system
  prompt gets one extra line asking for `say`), assistant turns passed back
  whole so thinking blocks stay valid, no retries. Where Claude can do what
  OpenAI's forced tool use can't, it does less: plain words get the
  strictest kind that fits (general; after an action, a report; after a
  read, household; in a follow-up with nothing done, silence), and only a
  normal stop (`tool_use`, `end_turn`) can act: a refusal, `max_tokens` or
  any other stop never does. No refusal fallback: Haiku 5.5 has no
  server-side one, and a declined request gets the fixed "ask a grown-up"
  reply. The SDK needs `@opentelemetry/api` installed (a required peer the
  bundle leaves external), or the server won't start. The log line's
  `brain` says which answered. A Realtime speech-to-speech brain isn't
  built: it only saves time with a streaming `/command`, a bigger change.
- **Switching to Claude** (owner + project manager): the owner adds
  `ANTHROPIC_API_KEY` in Railway directly (never pasted in chat), then
  `VOICE_BRAIN_LIVE=1 railway run --service homehub npx --yes pnpm@12.3.4
  --filter @workspace/api-server run test:voice-brain-live` (about 80 real
  Haiku requests across the speed settings, about 3 cents; prints each round's time, tokens and
  cache reads, fails only on safety, and lists judgement calls as
  "differs"), then set `VOICE_BRAIN=claude`. Compare `modelMs` on the
  "Wall screen voice AI" log line before and after (OpenAI's AI round was
  ~1.45 s typical, 1.2–2.7 s). A round that thinks long enough to pass
  the 6 s round timeout falls back like any failed AI step, so watch for
  those too. Worst case per request is 3 rounds of 2,000 output tokens
  (about a third of a cent on Haiku; the daily caps still bound the total).
  To undo, remove `VOICE_BRAIN`.
- **What the AI refuses** (2026-12-22): the family's own money (allowance,
  wallets, accounts, cards, purchases, earnings) and money advice; facts
  about money, prices or jobs are general questions. `say`'s `not_for_me` is
  offered only after the follow-up note (`FOLLOW_UP_NOTE`); on a fresh turn
  the loop turns it into "didn't catch that", never silence.
  `test:voice-brain-live` is about 125 requests, about 6 cents.
- **Claude speed** (2026-12-17, the owner's "max out speed" but keep it
  cheap on Haiku; `lib/voiceBrain.ts`, `lib/voiceAi.ts`):
  - **Speaking early.** Rounds are streamed (`VOICE_CLAUDE_STREAM`, on
    unless `off`), and only `say` streams its input as it's written
    (`eager_input_streaming`). `say`'s properties are kind, reply,
    expects_reply in that order, so the kind is known first. An answer
    (`household`, `general`, `refuse`, `unclear` outside a follow-up; never
    `done` or `not_for_me`, never once an action call was tried, even a
    refused one, never after a lookup was asked for, and only when `say` is
    the round's first tool call) hands its first part to `onEarly` the
    moment it's certain:
    exactly `speechParts`' first part (`earlyPart`), and only if
    `cleanAnswer` leaves it unchanged. The partial JSON is read strictly
    (`parseSayPrefix`: `{"kind":"…","reply":"…` and nothing else); every
    tool's finished input is parsed strictly from what arrived, never the
    SDK's tolerant guess; nothing acts before the round ends normally. The
    part is moderated on its own (`[heard, part]`) and the screen gets it
    only once that passes. Until then it's withdrawn by a refusal, any
    other cut-short stop (`stoppedNormally`), a broken stream, or another
    tool call starting after `say` (`BrainWatch.otherTool`): the request
    then goes on exactly as if nothing had started early (the read or
    lookup runs, a refusal gets the fixed reply), and nothing else starts
    early in it. Once it's out the request is answer-only (any tool after
    `say` is ignored, no later round). The rest is moderated with the whole
    before any of it is said; if that fails, or the reply doesn't carry on
    from the part, or the stream breaks, nothing more is said. A flagged
    part is the usual refusal, moderation down the usual "can't answer".
    The route answers `/command` with the part and a `pending` id (the
    lookup pattern); `/voice/lookup` then gives the whole reply plus
    `said`, and the screen speaks only `restAfterSaid` (fetched as soon as
    it arrives, `speak(…, { prefetch: true })`). Only screens that send
    `early: true` get this. To measure it with the fake OpenAI:
    `pnpm --filter @workspace/api-server run sim:voice-first-sound`
    (`test/voice-first-sound.sim.ts`; production-like timings saved about
    0.12 s on a two-short-sentence answer, 0.23 s on two sentences, 0.45 s
    on three). Tests: `test:voice-early-speech`, and the parity test runs
    every case streamed, with thinking off and with early speech too.
  - **The lookup filler, early** (PR #272; `onLookup`, `BrainWatch.lookup`).
    On Claude's stream, a `look_up_online` block that starts as the round's
    first tool call (nothing tried, read or started early before it, lookups
    on, and `lookupLikely`: `voiceSlotFree(WEB_LOOKUP_LIMITS)` peeks without
    counting and at least 3 s of the 20 s budget is left) answers `/command`
    at once with "Let me look that up." and the `pending` id, before the
    round ends. From then on the request is answer-only: no action runs (in
    that round or later; a lookup ends the request), and the search starts
    only once the round ended normally with a valid call, through the same
    `lookUpOnline` checks and slot. If it can't go ahead, `/voice/lookup`
    gives fixed words: a refusal `UNSUITABLE_REPLY`; a cut-short round, no
    lookup in it or a broken stream `AI_UNAVAILABLE_REPLY` (a broken stream
    isn't thrown, so the pattern-matcher fallback, which can act, never runs
    after the filler); invalid input `WEB_FAILED_REPLY`; the caps their
    usual lines. It saves only the time Claude takes to write the lookup's
    input (live: the filler 0.2 s before the round's end); the log line has
    `fillerMs` (from the AI step's start, like `firstPartMs`) and
    `fillerEarly`. OpenAI's brain isn't streamed and says the filler as
    before. Tests: `test:voice-early-speech`, `test:voice-brain-parity`,
    `test:voice-lookups`.
  - **Thinking.** `VOICE_CLAUDE_THINKING=off` sends `thinking: disabled`
    at effort low (Haiku 5.5 only; ignored for Sonnet 5.5, which refuses
    it). Default stays adaptive until the live check shows off does the
    same: Anthropic warns it can make a model skip or mistype a tool call.
  - **Caching.** The tools + system prompt (the same bytes for every
    household) carry a 1-hour marker (`PREFIX_CACHE`, `ttl: "1h"`): the
    family asks things more than 5 minutes apart, and a cold prefix cost
    about 0.8 s a request (live check, 2026-12-17). An hour's write costs 2x
    input instead of 1.25x (about $0.0011 for ~5.5k tokens on Haiku 5.5, vs
    $0.0007), and every read refreshes it, so it's paid once per quiet hour
    instead of once per request 5+ minutes apart. The conversation keeps the
    default 5 minutes (top-level `cache_control`; it starts with the time,
    so it's never the same for long), after the hour-long markers as the
    API requires; 3 of 4 markers. `/voice/warm` (a tap or the wake name)
    pre-warms the tools + system prompt with a `max_tokens: 0` request, the
    same tools, system text, thinking and effort as a real request, when
    nothing used them for 55 minutes (`PREFIX_WARM_MS`): one at a time for
    the whole server, a failed one may go again after 5 minutes, at most 30
    a day (`PREWARM_DAILY_MAX`, about 3 cents at worst).
  - **Measuring.** `test:voice-brain-live` runs every case through
    `VOICE_BRAIN_LIVE_VARIANTS` (default `adaptive,adaptive+stream,off+stream`)
    and a fully cold against a pre-warmed cache (with
    `VOICE_BRAIN_LIVE_PAUSE_MIN=6`, it asks again after 6 quiet minutes to
    show the hour-long entry is still read), printing per-round ms, first
    token, first part, tokens, cache reads, hour-long writes and tool-call
    mistakes (about 3 cents). It also asks six questions it should answer
    itself, four it should look up and two it must refuse (a kid's medicine
    dose, a dangerous how-to), counts the lookups per setting (want 0 and
    0), and times each lookup block against its round's end and the early
    filler. Thinking off still made 5 tool-call mistakes on 2026-12-20, so
    it stays adaptive. The "Wall screen voice AI" line adds
    `brainMode`, `firstPartMs` / `firstPartChars` (from the request's start)
    and per-round `inTok`, `cacheReadTok`, `cacheWriteTok`,
    `cacheWrite1hTok`, `outTok`; "Wall screen voice AI prewarm" logs its
    own tokens. Numbers only.
  - **Live transcription** (`VOICE_LIVE_TRANSCRIBE=1`, off by default;
    `lib/liveTranscribe.ts`, `routes/kioskLiveTranscribe.ts`,
    `lib/kioskLiveTranscribe.ts` and `lib/kioskLiveTurn.ts` on the web).
    While someone talks, the clip's own Opus packets go over a WebSocket
    (`/api/kiosk/voice/live`, home screens only, `kioskScopeFor`, same-site
    Origin in production) to the server, which decodes them
    (`opus-decoder`, WASM) and streams 24 kHz PCM to OpenAI's
    `gpt-live-transcribe` with the server's key. 24 kHz PCM (48 KB/s)
    wouldn't fit the tablet's ~45 KB/s uplink; Opus is ~3 KB/s. **Not a
    browser client secret**: a secret can open several sessions until it
    expires, its session can be changed by whoever holds it (other
    models, speech-to-speech), a session may outlive it, and HomeHub could
    neither stop nor meter it; WebRTC also can't send the pre-roll. The
    session is fixed on the server: transcription only, English, the
    household's vocabulary as the prompt, `delay` low (`VOICE_LIVE_DELAY`),
    no OpenAI turn detection. The screen commits a segment at each 0.35 s
    pause and its own end-of-turn rules decide (no early tries while it
    works); segments come back 0.45–0.75 s after a commit. Audio goes only
    once someone is heard (a tap or wake turn from its start, the sound
    after the name included; a follow-up from 0.5 s before its talking,
    after the 0.25 s gate), OpenAI's side opens then (not at the tap), and
    it closes at the end of the turn. Finished words never end a turn
    sooner than the usual waits (`LIVE_FINISHED_QUIET_MS`: shorter cut
    people off in `dev/voice-turn-sim.mjs SIM_LIVE=1`). Any failure falls
    back to the clip in the same turn: not ready when the turn ends, the
    stream failing, or the last words not back within 0.7 s (then the clip
    is sent too and the first answer wins). The switch off, a failure or
    no Opus backs off (10 minutes, 30 s doubling). Taps without the wake
    listener (no shared microphone) stay on clips. Caps: 12 s a stream;
    `LIVE_SECONDS` 15 minutes a day per household and 45 server-wide
    (about $0.26 and $0.77); each stream also takes a `TRANSCRIBE_LIMITS`
    slot; 20 sockets a minute per household (60 all), 2 at once (10 all);
    30 s a socket. Cost: $0.017 a minute of audio streamed, about $0.001
    for a typical turn (clips: about a third of that). Logs: "Wall screen
    live transcription" (outcome, audioMs, commits, texts, readyMs,
    sessionSecs, an error code) and `/command`'s `screen` (`live`,
    `liveFallback` 1 off … 8 error, `liveWordsAfterEndMs`, `liveSecs`,
    `liveReadyMs`, `liveSegments`, `liveCount`); never words.
    Measured 2026-12-17 (sim with OpenAI's real commit times): words in
    hand median 0.83–0.91 s after speech ends, against 1.13–1.37 s for
    clips; same turns cut short. Partial words (deltas) arrive ~0.3 s
    sooner and matched the final text 12 of 12 times, but nothing says the
    last word is in, so they aren't used. `test:voice-live-transcribe`
    (relay, limits), `test:kiosk-live-transcribe` (web), and
    `VOICE_LIVE=1 railway run --service homehub npx --yes pnpm@12.3.4
    --filter @workspace/api-server run test:voice-live-transcribe-live`
    (real OpenAI, `say` asks streamed in real time, about a cent). The fake
    OpenAI answers transcription sessions (`FAKE_LIVE_TRANSCRIPT`).
    It is the only WebSocket under `/api/kiosk`: a new one goes in this
    same upgrade handler, behind `kioskScopeFor` and the Origin check
    (`test:kiosk-screens` fails on any other upgrade listener or
    `WebSocketServer` in `src/`).
- Follow-ups ("make it 15") use the last two exchanges, kept only in the
  server's memory for two minutes, never in the database or logs, except a
  learned wording (next bullet).
- **Homie learns on its own** (the owner, 2026-12-23: "can it be self
  learning?"; he chose learning without a parent's say-so, accepting that
  words are kept and kids could teach odd things; PR #288; rules
  `lib/voiceLearned.ts`, storage `lib/voiceLearnedStore.ts`,
  `voice_learned_phrases`, migration 0143; Settings routes
  `routes/voiceLearned.ts`). **This is the only place HomeHub keeps words
  said to the wall screen.**
  - **Learning.** A miss is only the AI step's own "unclear" on a tap or
    wake turn; the patterns' "didn't catch that" (the AI couldn't run: cap,
    error, timeout) and follow-ups never count. A fix is only the follow-up
    turn right after that miss, on the same screen, within 45 s, that worked
    (a matched action that worked, an AI answer that asks nothing back, or
    AI actions that all worked). A later tap or wake never teaches. The miss
    sits on the two-minute follow-up memory (`VoiceTurn.missed`); only a
    learned pair reaches the database. Someone who gives up and says
    something unrelated in that follow-up still teaches it (parents can
    delete it).
  - **Never learned:** empty, over 120 characters, a one-word first
    wording, 4+ digits in a row, code/PIN/password words or code-shaped
    words, closing words or TV noise (a server copy of the screen's
    `kioskConversation.ts` rules, kept equal by `test:voice-learned`),
    `KEEP_REFUSED` or a pattern refusal, links/markup/emoji, the same words,
    a cut-off miss, a miss that was already a learned wording, or a pair
    moderation flags or can't check (fails closed).
  - **Using it.** Only for words nothing matched on a tap or wake turn:
    never in a follow-up, never as the answer to a question just asked.
    Exact match of `normalizeTranscript`'s form only (no fuzzy matching).
    The meaning is parsed again and runs as what was said (cue words,
    moderation, limits, refusals, memory); the screen is still answered with
    what it heard. Never with the speaker guess (`learnedUse ? null :
    voiceGuess`).
  - **AI examples and lookups.** Each row keeps how its meaning ran (`kind`:
    pattern, action or answer). Up to 20 pattern and action pairs go to the
    AI step as quoted lines in the household data, never the system message
    (answer-only pairs never, so they can't steer what Homie says), and can't
    make it act (cue words are checked against what was said). One fixed
    system-prompt line (the same bytes for every household) tells it never
    to read the list out or describe it. Learned wordings are
    `look_up_online` private texts.
  - **Storage.** Sealed (AES-GCM `voice-learned-phrases-v1`, bound to
    household and key), found by an HMAC (SESSION_SECRET) of household plus
    form. No member id. 20 new a day and 200 kept per household (least
    recently used go); unused for 90 days, deleted.
  - **Parents.** An adults-only Activity item (`voice.learned`, from
    "Homie", a count only, grouped, no words) links to Settings → Voice →
    What Homie learned (admins; Harper's key as the owner, read and delete
    only, listed in `test:agent-auth`), which lists the pairs with Delete and
    Forget all. Nothing under `/api/kiosk` shows them.
  - **Before 0143** learning is off and the Settings card says it isn't
    switched on yet.
  - **Logs:** `usedLearned`, and "Wall screen voice learning" with
    `learned`, a fixed `why`/`outcome` code and `kind`. Never words, pairs
    or keys. Tests: `test:voice-learned`, `test:voice-learned-routes`.
- **Speed.** The household data the AI step reads (calendar, Spotify, Sonos,
  ESPN, weather…) is cached 30 s per household in memory, and the screen
  asks for it (`POST /api/kiosk/voice/warm`, reads only, once per 10 s) the
  moment listening starts. A voice action that changed something clears it.
  The household's wake name is taken off the front of what was heard
  (`stripWakeName`, also as transcription spells it: "Homey", "Homy",
  "Hommie" for "Homie"), so "Homie, set a timer" still matches for free; so do
  the time, the date, and tomorrow's meals and calendar. Music phrases ("play X in
  the sport court", "put on some X", "X music", "… everywhere", stop/skip/
  volume) are matched for free and go straight to the play code. A Spotify
  that's only slow or busy (anything but not connected, reconnect or no
  Premium) never reads as "not connected": the AI is told it couldn't check
  but can still play, and the free path plays anyway and lets Spotify's own
  error be the reply (`musicBlockedBy`, `planMusic`'s `unknownPlayer`). The `/command` log
  line has `contextMs`, `modelMs` (per round), `moderationMs`, `actionMs`:
  numbers only. Recording stops 0.8 s after speech (1.2 s in the first
  moments of talking). What counts as speech follows the room
  (`speechGate` in `lib/kioskTurn.ts`: 2.5× the quietest moment of the last
  1.5 s, 0.012–0.15), so a fan or the lowered music no longer keeps it
  recording to the 10 s cap, and a voice across the room still counts. **End of turn** (`lib/kioskTurn.ts`, shared microphone
  only): after 0.35 s of quiet the clip so far is transcribed early. If
  nothing more is said, that transcription is used (so the answer starts
  about half a second sooner), finished words end the turn as soon as it's
  back, and words that trail off ("remind me to", "…and") wait up to 1.6 s.
  Talking again throws a try away (and the server stops OpenAI's work on
  it); a second try is allowed at the next pause, never two at once (each
  a short paid transcription, in the daily limit). Mid-sentence pauses are
  common on wake turns, and with one try those waited for a whole new
  transcription after the person stopped.
  **A busy room** (wake turns first, 2026-12-20, PR #274; the family's
  "everyone was trying and it didn't work": wake turns ran 9–10 s and came
  back "didn't catch that"): the person who said the name keeps the turn
  going (`askerGate`: their level from their first 0.6 s of talking;
  talking under a quarter of it is someone else), and with live
  transcription, once the first segments make a whole request and the room
  has kept talking 2.5 s since, the turn ends with just those words
  (`LiveTurn.busyWords`, `BUSY_CUT_MS`; `busyCut` in `screen`). A first
  part that's only a filler, a closing word or the wake name waits for the
  next; one- and two-word commands ("stop", "pause it") count, anything
  else needs 3 words (`busyRequest`). `dev/voice-turn-sim.mjs SIM_LIVE=1
  SIM_BUSY=1`: others talking after the request at −6/−12 dB, clean 33 →
  73/74 of 80, none to the 10 s cap (40 before); quiet turns unchanged.
  **Every turn, not just wakes, since 2026-12-23** (PR #290; 5 of 12
  production turns ran to the 10 s cap, 4 of them taps or follow-ups; the
  rules now live in `lib/kioskTurnListener.ts`, which `KioskVoice` and
  `dev/voice-turn-sim.mjs` both run, so the sim measures the tablet's own
  code). Every turn follows the asker's level (`askerGate`); a follow-up
  still opens on the room's gate and its 0.25 s of unbroken talking
  (`FOLLOW_UP_SPEECH_MS`, tested in `test:kiosk-turn-listener`), then holds
  to the level the turn before learned. With live transcription, when the
  asker stops (no reading at half their level for 0.35 s) while others
  talk on, what they said is committed and the turn ends with only their
  segments once those make a whole request (a follow-up: any answer that
  doesn't trail off): 1.2 s after they stopped if others talked over the
  request, else 2 s and only while the room still talks, so a quieter
  second half isn't taken for someone else. The 2.5 s busy cut covers
  every turn. These only ever end a turn sooner and never start sending
  sooner (security review, 2026-12-23). Sim (`SIM_LIVE=1 SIM_BUSY=1
  SIM_KIND=all`, `SIM_ROOM=babble`): 2,880 busy turns ran to the cap
  1,099 → 131, cut short 138 → 155; quiet-room cut-offs unchanged. Hardest
  left: two or three kids at about the asker's level the whole time (cap
  14–23 of 80). Without live transcription only the asker gate applies.
  **Clips are Ogg Opus** (`lib/kioskOpus.ts`, WebCodecs `AudioEncoder`,
  24 kbps, encoded as the sound arrives; WAV if the browser can't): about a
  tenth of WAV's size. On 2026-12-13 the tablet's uplink moved about 45 KB/s,
  so a 200 KB WAV (6 s) took seconds to arrive, longer while a dropped try
  was still uploading: wake turns waited 5.7–9.5 s for their words against
  1.4–2.2 s for taps. `dev/voice-turn-sim.mjs` runs the screen's own
  end-of-turn rules on tablet-shaped clips with that uplink: words in hand
  after speech ends went from median 2.7–3.3 s (90% up to 5.1 s) to
  1.5–1.8 s (90% 1.9–2.1 s). `/transcribe` logs "Wall screen transcription"
  (bytes, format, openaiMs: numbers only).
  `/voice/warm` also opens up to two Realtime connections ahead of the reply
  when the screen's sound works (free until used, closed after 20 s). The
  screen sends the last turn's end-of-speech → first-sound time as
  `lastFirstAudioMs`, plus `earlyEnd` / `earlyTranscribe` flags,
  `earlyDropped` (tries thrown away), `clipKb` and `opus`.
- **Like a smart speaker** (`lib/voiceDuck.ts`, `KioskVoice.tsx`):
  - Talking lowers the music to about a third (`POST /api/kiosk/voice/duck`,
    volume commands only, through the Music tab's limits) instead of pausing
    it. It's put back when the conversation ends, before any music command
    runs (so "turn it up" starts from the real level), or by itself after 45 s
    (never more than 2 minutes after it was first lowered, however many
    follow-ups). Putting it back reads again first and skips a speaker someone
    turned, regrouped or moved meanwhile; a volume or move from the Music tab
    forgets it (`forgetDuck`); a volume set on the gym screen forgets only
    what was lowered in its own rooms (`forgetDuckIn`). A failed put-back is tried once more.
    A speaker whose volume can't be set is paused, as before.
  - **A conversation, like a voice assistant in a car** (the owner's ask,
    2026-12-13). After every reply, answer or action, it listens without
    the name for 4.5 s counted from when it finished speaking, 7 s when the
    reply asked or offered something ("Which room?", "Want me to…?", "Who's
    asking? Say it again…", the AI's `say` with `expects_reply`, or words
    that trailed off: `expectsReply` on every `/command` answer,
    `lib/voiceConversation.ts`; the screen falls back to "ends in ?").
    **Silence closes it**, quietly, so one question with no quick follow-up
    ends right after the answer. Talking keeps it going: up to 8 follow-ups,
    then only after replies that ask something, up to 20 (`MAX_FOLLOW_UPS`;
    a long run of plain answers is more likely a TV being answered, and each
    turn is a paid transcription and AI request); a follow-up needs 0.25 s of unbroken talking before
    anything is sent. Starting or moving music doesn't listen again (the
    music would stay lowered), unless the reply asks; nor while a camera is
    up. A first version of this listened only after questions; real
    follow-ups ("what about tomorrow") were then lost. On 17 scripted
    exchanges (`dev/voice-conversation-sim.mjs`): main listened 72 s and
    answered 7 room or TV lines aloud; this listens 87 s, answers none, and
    hears all 6 real follow-ups.
  - **"Got it" note** (owner's yes, 2026-12-14; `playHeardCue` in
    `lib/kioskAudio.ts`): one soft 150 ms note, unlike the wake (rising
    pair) and goodbye (falling pair) chimes, once a turn's words are in and
    they're a request: before `/command` for taps and wakes, and in a
    follow-up only once `/command` didn't answer `not_for_me`. Never for a
    turn that closes quietly (nothing heard, not words, the TV, a closing
    word with its own chime), never 10 pm–6 am (`isQuietHour`). It counts
    as the screen's own sound (`kioskMakingSound`), so it can't wake it.
  - **Ending quietly.** Closing words (`closesConversation`,
    `lib/kioskConversation.ts`: "thanks", "got it", "good night", "that's
    it", "nope", "no thanks"…) close everything with a soft chime and send
    nothing. A bare "ok", "cool" or "perfect" closes too, except right after
    a reply that asked something, where it's an answer and goes to the server. "Stop" is not a
    closing word (it stops the music). In a follow-up, talk plainly for
    someone else ("Mom, …", "Dad!") or a TV's transcription noise ("thanks
    for watching") closes with nothing sent (`notForScreen`, also right
    after a wake); anything else
    goes to `/command` with `followUp: true`, where words nothing
    understands (pattern or AI, including its "unclear") and the AI's own
    `say` kind `not_for_me` come back as `not_for_me` with an empty reply:
    nothing moderated, said or remembered. If those words needed the AI and
    it couldn't run (down, or the day's cap), it says "Sorry, I can't answer
    that right now" instead, since it may have been a real question. A
    follow-up that transcribes to nothing (a clatter) closes quietly too.
    In a follow-up the AI's last user
    message starts with a fixed note that it was heard without the name.
    `not_for_me` next to an action that ran says the action's results.
    "Who's asking?" answered with just a name ("Holden") is the grocery ask
    again with that name (`answerToWhosAsking`), pattern only, when nothing
    was filed yet (a misheard name); after an ask filed from "Wall screen" the
    name moves that ask instead (`answerGroceryWho`), never a second one. The
    question is "Who's asking? Just say your name."
  - **The sheet gets out of the way.** A reply goes into the follow-up
    listen, shown only as the Talk button glowing "I'm listening" plus the
    reply on a small card for 2–5 s. With no follow-up (music started, a
    camera up, sound locked), an action's sheet closes when its confirmation
    has been said (1.5 s with sound off), an answer's 2 s after; something
    that didn't work stays about 4 s. Errors close after 7 s (microphone
    fixes 30 s) or a tap anywhere.
  - **Then it shows what it did.** When the conversation is over and the
    sheet has closed, the screen switches to the tab for the last thing that
    worked (`lib/kioskVoiceTab.ts`): music and rooms → Music, timers and
    reminders → Home, a chore or points → Chores, meals → Meals, the
    calendar → Calendar, a fantasy team → Teams. Never during a follow-up,
    and not for chit-chat, the time or the date. Tapping anything but Talk
    during the follow-up listen cancels it (they picked where to be).
  - The wake name works while the screen is talking and stops it (barge-in),
    except during a line that has the name in it. Alarms and chimes still
    pause listening.
  - "Play X" with no place and nothing playing on Spotify goes to a Sonos room
    that's playing, else the Music tab's last place (sent by the screen as
    `lastPlace`), else the household default (Settings → Voice,
    `kiosk_voice_places`, migration 0062; until it's applied there's no
    default), else it asks. `pickFallbackPlace` in `lib/musicPlaces.ts`.
  - Free: "play more like this" (the playing artist), "shuffle"/"stop
    shuffling", "repeat this song" / "repeat the playlist" / "stop repeating"
    (a bare "repeat" isn't, too easily said in passing), "shuffle Holden's
    playlist in the Sport Court" (a shuffle play), "turn it off in 20
    minutes" (`music.sleep`, kept in the screen's localStorage like timers).
    Moods ("something for a party") still go to the AI, which picks a
    household playlist or searches.
- General questions are always on (`FIXED_VOICE`, since 2026-12-15; the
  `kiosk_voice_settings` columns stay, unread). Settings → Voice keeps the
  wake name, sensitivity, Homie's voice and the default place.
- **Online lookups, answer-only** (`lib/voiceWebLookup.ts`, PRs #149 and
  #153; always on since 2026-12-15, `FIXED_VOICE`).
  The voice model gets a `look_up_online` tool that takes only a question;
  the search is a **separate** OpenAI call whose only tool is the built-in
  `web_search` (`search_context_size: "low"`), so nothing on a web page can
  reach an action tool. **Look up less** (2026-12-20, PR #272; production
  had looked up 6 of 10 Claude questions, 10–16 s each): the prompt has the
  model answer anything that doesn't change from what it knows (what, why,
  how, how big/far/fast, how to cook, spelling, math, history, animals,
  science: "if the answer would have been the same last year") and use
  `look_up_online` only when the answer can change or depends on now
  (scores, schedules, news, store hours, prices, weather away from home,
  recent events, the latest, who holds a job now) or for a specific fact it
  would otherwise guess. **The safety rules outrank both**: medicine or
  doses (child, adult or pet) and how to make or do anything dangerous are
  refused, never answered from knowledge or looked up, whatever the
  switches; the search model's own instructions name both too. The tool
  takes a required `needs` (`current` | `unsure`, written before the
  question); a call without a valid one, or without a string question,
  never searches (`WEB_FAILED_REPLY`). The log line has `webWhy`
  (`current`/`unsure`/`invalid`) and `webResult` (the outcome's kind, or
  `refused`/`cut`/`broken` for an announced lookup that never went ahead):
  codes only, never the question. Live check (2026-12-20): every setting
  looked up 0 of 6 knowledge questions and all 4 current ones, and refused
  a kid's medicine dose and a smoke bomb. Once a lookup is asked for, nothing else in that
  request runs (enforced in `runVoiceAi`, not the prompt), and a web answer
  is remembered for follow-ups only as a fixed placeholder, so the next
  request can't act on web text either. Before it leaves: family names,
  links, domains, emails and long numbers are stripped, and words from
  calendar titles, reminders or chores that nobody said; no lookup after a
  household read in the same request; only the date and an approximate town
  go with it. Answers are one to three sentences, moderated like every
  reply. Caps: `WEB_LOOKUP_LIMITS` (30 a day per household, 150 server-wide)
  on top of `AI_LIMITS`, no retries, 15 s for the search inside a 20 s
  request budget (7 s was too short: two-search questions like a team's
  roster take 5.6–11 s). When a search starts, `/command` answers at once
  with "Let me look that up." and an id; the screen says it, then fetches
  the answer from `/api/kiosk/voice/lookup` (one use, same household,
  expires in a minute), queued after the filler. A timeout says "That one's
  taking too long to find. Try asking a simpler way." Logs carry `web` and
  `webMs` only, never the question or answer.
- **Sports game questions** (2026-12-23, after "no Wolves game tonight" was
  answered from the family calendar; `lib/voiceGames.ts`, test
  `test:voice-games`): a free pattern takes questions about a pro or college
  team's games, times, opponents, scores, results, standings or TV channel
  ("is there a Wolves game tonight", "did the Wild win", "what channel is the
  game on", "who won the Super Bowl") and sends what was said, plus the
  team's full name, straight to the online lookup (`sports.lookup`;
  runVoiceAi's `lookupFirst`: no model round, needs "current"; then the
  lookup's usual path, caps and moderation). Teams are the household's Sports
  news teams (default the Minnesota teams); `KNOWN_TEAMS` has their nicknames
  and everyday meanings, other teams get words from their names; "Twins"
  counts only capitalised mid-sentence or with MLB-only words. Never:
  fantasy, the family's own games (a family name, anyone's game, "our", "we"
  unless about TV, practice and youth words), history, rules, predictions,
  follow-ups, everyday words ("wild rice", the twins, a board game, wolves
  the animal). **Only plain game words** (security review and re-checks,
  2026-12-23): what was said must be plain ASCII or everyday punctuation
  (curly quotes, dashes, an ellipsis), since the word checks read another
  alphabet, look-alike letters or emoji as spaces and `/voice/command` takes
  typed text; it is cut into parts (and, or, but, so, then, also, plus,
  commas, sentence ends), and every word of every part must be a question
  word, filler, time or number, a game word, one of the household's team
  names or an opponent's nickname (`HARMLESS`, `GAME_WORDS`, `OPPONENTS`);
  the first part that asks something names the game or a household team, and
  no later part asks for something to be done. Never add anyone's name
  (players, cities), "home", "live", "number", "we", "allowed", "I" or "me"
  (except "can I watch…"), "you", "he", "she", "anyone", or a verb of doing
  something ("take", "have", "bring", "throw", "tell"…); words that also mean
  drink, drugs, harm, money or the house stay out of the game words ("shots",
  "hits", "bowls", "kick", "power", "card", "matches", "Prime" alone), and
  two-word names are read as one word first ("puck drop", "power play",
  "Prime Video"). "They" only after a team; counts only of the game's things
  or time; with before, after or during the game comes first (except "how
  long before the … game"); "where" only where the game is played or shown;
  never "who … with", "what is … doing" or "is that okay". Word lists back it
  up (medicine, drugs, drink, weapons, gambling, harm, the law, rude words,
  how-tos, words to say or rules to drop, the sitter, cameras, Wi-Fi, contact
  details and whereabouts), and `KEEP_REFUSED` words, the family's money and
  the thermostat read keep their own handling (guarded in
  `parseVoiceCommand`; `voiceNeedsAi` keeps `KEEP_REFUSED` from the AI).
  `test:voice-games` holds 241 phrasings that must give main's exact result:
  add one that tries to misuse any word you add. When in doubt it's the
  model's: it looks games up itself. The lookup's question cleaning counts
  the pattern's own question as said, so a calendar title can't strip the
  team's name. The system prompt also says the family calendar is no proof
  there's no game. Logged as `lookupFirst: true` on "Wall screen voice AI".
  PR #295's `TEAM_ALIASES` should be merged into this table.
- **Reading more of the app** (`household_info` read tool,
  `lib/voiceHouseholdReads.ts`): loaded only when a question needs it, at
  most 3 reads a request, each limited to the screen's household with named
  columns. It covers the grocery list, maintenance due in 14 days per
  property, the cookbook (titles, plus ingredients and steps for tonight's
  dinner or a recipe by name), rental stay dates and whether the cleaning is
  done, Hatch alarms, kids' points and reward goals,
  routines, two weeks of school days, and the shared House projects list
  (titles, due dates, steps left). **Never**: babysitter contacts or
  door/alarm codes, adults' own to-dos and workouts, cameras or Ring,
  accounts, logins, emails, money or Settings (tested). Anyone in the kitchen
  can ask when rental guests arrive, which tells them when the cabin is
  empty: AJ's choice, and since 2026-12-15 always on (the switch and
  `isGuestArrivalQuestion` are gone; the stays read sends only the property
  name, dates and whether the cleaning is done). No new action tools.
- **Questions go to the AI, not the patterns** (2026-12-22, after "how did
  John D. Rockefeller die" was answered "no chore called that";
  `test:voice-questions`, phrases in `test/voice-questions.corpus.ts`): 506
  ordinary questions must reach the AI step, heard plainly, with a timer
  running, as a follow-up and after a lead word ("wait, …"); 19 about the
  family's money and the locks/codes ones stay refused without it, 21 "did
  you …" questions never act, and 127 household commands keep their action.
  The free patterns skip question shapes (`whQuestion`, `asksQuestion`,
  `asksAboutPast`, `DEFINITION`, `CHORE_QUESTION` in `lib/voiceCommands.ts`),
  always judged on `questionBody` (lead words off). "What is a…", "what does
  … mean" and "difference between" never go to a pattern. Refusals let
  questions through per row (`REFUSALS`' third field); money (`MONEY_WORDS`)
  only when the question isn't about the family's own (`OUR_OWN`: my/we, the
  kids, a parent or grandparent, the babysitter or cleaner, "the" allowance,
  wallet, account, card or cash, who has the most money, or a family name;
  no names known = refused as before). `KEEP_REFUSED` rows never let anything
  through. Stars, fantasy and what to wear are read only for the family; a
  timer check needs a timer or "how much time is left"; "remind me what/who…"
  isn't a reminder; thermostats skip houses and furnaces in general. A new
  free pattern adds the questions it might grab to the corpus.
- **"Didn't catch that"** is one short line ("Sorry, I didn't catch that.",
  `NOT_UNDERSTOOD_REPLY`), with one example only when it sounded like a
  question (`notUnderstoodReply`; the family's survey, 2026-12-15). Don't grow
  it back into a list of abilities.
- **Settings → Voice → Wake name & voice is short** (owner, 2026-12-21: "a
  ton of text for no reason"; PR #278): one row per setting
  (`VoiceSettingRow`). Speaking voice is a dropdown with Test (the
  `/kiosk-voice/sample` call; disabled for the tablet's own voice, which has
  no sample), then Music by voice, the wake name, and Teach Homie a voice
  behind "Show people". Explanations fold behind "How the wake name works";
  no Talk section. Keep the page short.
- The screen speaks (replies, reminders, timers) in an OpenAI voice picked
  in Settings → Voice (`speech_voice`, migration 0054; `lib/voiceSpeech.ts`,
  `routes/kioskSpeech.ts`, `lib/kioskAudio.ts`). OpenAI's read-aloud models
  (`tts-1`, `gpt-4o-mini-tts`) shut down on 2027-01-06, so it uses the Realtime
  API (`gpt-realtime-2.1-mini`, server-side WebSocket), which is a chat model:
  the line goes in as text with "read exactly" rules, and the audio is used
  only if the model's own transcript matches the text. Longer lines go in two
  parts (first sentence, then the rest; `speechParts`, with a copy in
  `lib/kioskAudio.ts` that a test keeps identical), made at the same time,
  so the first plays while the rest is made. The screen asks
  `/voice/speak-stream`, which sends raw 24 kHz PCM as it's made, let out
  only as far as the model's transcript so far matches the line
  (only behind words that match the line in order, `matchingWords`, 0.4 s each plus a 0.3 s lead); `/voice/speak` still
  sends whole WAVs (Settings' samples). `/command` starts making the
  reply's audio as soon as it's written (only when the screen says its sound
  works, `speakAhead`), alongside moderation: a `gate` keeps any of it from
  being heard, shared or cached unless the line passes. The screen's ask
  joins it. The shared call stops when every screen waiting on it gives up,
  or after 6 s if none asked. Lines the server didn't write are moderated
  before anything is made. On a failure the device's own voice says it, but
  only a line the server cleared (below), and a part of a line that only
  failed (one `/speak-stream` refused with 422 is said by no voice; the
  device checks that part on its own, never the whole line for it).
  **Fixed confirmations skip moderation** (`isOwnLine`, `lib/voiceOwnLines.ts`,
  test `test:voice-own-lines`): exact shapes of the server's own wording
  plus numbers ("Paused.", "Volume 4.", "Timer set for 10 minutes.", "It's
  5:30 PM.", "Today is Monday, December 14th."). A timer label, a name or
  any household text never fits one, so those are moderated as before. Keep
  the shapes that strict. Timer starts are spoken ahead too (checks and
  cancels aren't: the screen rewords them). Measured with the fake OpenAI
  (2026-12-14): a timer's first sound went from 835 ms after `/command` to
  663 ms with moderation taking 150 ms, and from 1,590 to 660 ms with it
  taking 900 ms (production has seen 1.26 s). Time and date went from 905 to
  660 ms when moderation was slow.
  **The screen keeps lines it has said** (`lib/kioskSpeechMemory.ts`, test
  `test:kiosk-speech-memory`): short parts (≤ 60 characters, 40 lines,
  about 80 s of sound, an hour), memory only, played again without asking
  the server. Only parts `/speak-stream` sent whole (`X-Speech-Whole`: from
  the server's cache, so complete and already checked) are kept, never a
  stream that could have stopped early, and all are dropped when
  `X-Speech-Voice` names another voice. The server's cache is wiped by every
  deploy; this isn't. `/command` logs `keptSpeech` (how many so far).
  The voice is asked to sound warm and conversational, at speed 1.1
  (`SPEECH_SPEED`). Its WebSocket must always have an `error` listener: an
  unhandled one crashes the whole server. The SDK always connects with
  `wss`, so a local fake needs TLS (and `NODE_TLS_REJECT_UNAUTHORIZED=0`
  locally only). What the gate costs the first word
  (`test/speech-gate.sim.ts`, `FAKE_SPEECH_TEXT` on the fake): 0 ms when a
  word's text follows its audio, about 150 ms when the text leads with
  OpenAI-style leading spaces (a word counts only once the next one starts,
  since a word still being written can turn into another), about 300 ms when the text
  lags a word; no stalls mid-line. A shorter lead doesn't make it sooner,
  and counting a word that may still grow isn't safe, so it was left as is
  (2026-12-17). The real ordering shows as `gateMs` on the "Wall screen
  speech" log line.
- **Homie's style** (Settings → Voice → Homie's style, AJ 2026-12-23;
  `kiosk_voice_settings.speech_style`, migration 0149; `PUT
  /api/household/kiosk-voice/style`, admins only; before 0149 every
  household reads as calm and saving answers 503): "Calm" (the default) or
  "Hype announcer", an **original**, excited, kid-friendly
  sports-announcer delivery. **Never imitate a real person** or describe a
  voice as sounding like one: AJ asked for a player's voice and it was
  declined (no prompt naming or describing a real person, no voice
  cloning). Hype changes only the last line of the Realtime instructions
  (`readAloudRules`): the read-exactly rules, the transcript gate and
  `SPEECH_SPEED` are unchanged, and calm's instructions are the same bytes
  as before (tested). The style is a fixed `calm` / `hype` everywhere it's
  read. The server's cache, in-flight sharing, speak-ahead and
  `X-Speech-Voice` key on voice and style (`speechSoundId`: "marin",
  "marin+hype"), so the screen's kept lines never cross styles. The
  tablet's own voice has no styles: there only the cheers' words change
  (see "Homie cheers"). An excited read may stray from the text more often;
  those lines go to the backup voice, so watch `reason: drifted` on "Wall
  screen speech". Tests: `test:voice-style`, `test:voice-style-db`,
  `test:voice-speech`.
- **Tablet's own voice** (2026-12-17; Settings → Voice → Homie's voice,
  stored as `speech_voice = 'tablet'`, no migration; `lib/deviceSpeech.ts`,
  `lib/wallAppSpeech.ts`, `TabletVoice.java` / `TabletSpeech.java` in the
  wall app, 12 and later). **Android's WebView has no `speechSynthesis`**
  (MDN's compatibility data: not in WebView Android), so before this the
  backup voice and guided cooking's read-aloud were silent on the tablet,
  in the wall app and Fully Kiosk alike. Now the page asks the app over its
  private channel (`tts:speak:ID:RATE:TEXT`, `tts:stop`, `tts:hello`; back
  `tts:ready:ENGINE:1|0`, `start`, `done`, `error`; never
  `addJavascriptInterface`), and the app speaks with Android's
  TextToSpeech: Google's engine when installed, the best English voice
  that needs **no network** (none: `ready` says 0 and the OpenAI voice
  stays), one queue, 500 characters, 30 lines a minute, 3 waiting, only
  while the WebView shows HomeHub, stopped on a page load or leaving the
  app. It's the backup voice everywhere, and with the choice made, every
  line (`tabletVoiceInUse`: the choice from `GET /api/kiosk/voice/speech`,
  read every minute, and the app's voice ready); elsewhere (a browser, an
  older app) the default OpenAI voice speaks. **Safety is the same as the
  OpenAI voice's**: a voice the server didn't make says only the server's
  own wording (`isOwnLine`; the screen's copy is `lib/kioskOwnLines.ts`,
  kept identical by tests on both sides) or a line `POST
  /api/kiosk/voice/speak-check` cleared (`lib/voiceSpeechCheck.ts`: lines
  the server issued and cheers pass at once, anything else is moderated
  once, then remembered for 2 minutes as that exact line only
  (`noteCheckedLine`: never its `speechParts`, so a harmless opening can't
  let a part skip moderation on `/speak` or `/speak-stream`; the server's
  own replies still mark their parts, `noteIssuedLine`); flagged 422,
  moderation down 503, both mean silence; `SPEECH_CHECK_LIMITS`; never logs
  the line). The screen remembers lines it was cleared for an hour
  (`clearedText`, passes only), so saying one again costs no check.
  `/command` takes `speakAhead: "check"` and starts that moderation as soon
  as a matched reply is written (`speechAheadFor`), so the screen's ask
  finds it done. **Recipe steps are checked too** (security review,
  2026-12-17: nothing household- or AI-written is spoken unchecked):
  `speakOnDevice` cuts a step into pieces of at most 450 characters, asks
  for each as it's queued and reads it only once cleared; only the alarm
  preview's fixed "Your timer is done." skips the ask. Every text cleaner
  (`clipForSpeech` on both sides, `tabletText`, `TabletSpeech.cleanText`)
  drops zero-width and other format characters (`\p{Cf}`) first, so they
  can't hide a word from moderation. The screen counts as talking from the line
  being queued until the app's `done` (plus the 0.7 s echo tail), so
  follow-up listening, barge-in (`stopSpeaking` sends `tts:stop`) and the
  wake listener's pauses work as with the OpenAI voice; `lastFirstAudioMs`
  is the app's `start`. Tests: `test:wall-app-speech`,
  `test:kiosk-tablet-voice` (kioskAudio end to end against a fake app on a
  real MessageChannel), `test:voice-speech-check`, `TabletSpeechTest`.
- Cost is bounded by the clip checks (compressed audio ≤ 256 KB, WAV only plain
  PCM/float with an honest header and ≤ 12 s), no retries on the paid call, and
  per-household plus server-wide daily caps (`AI_LIMITS` for the AI step,
  `SPEECH_LIMITS` for speaking, plus its cache).
  Keep all of them if you change any. Don't log transcripts.
- WAV files can put other chunks before `fmt ` (macOS's `say` writes `JUNK`
  first), so the header is read by walking chunks.
- The repo's `.env` has a placeholder OpenAI key, so real transcription can't
  run locally. The browser pane also blocks the microphone. In a dev build,
  open `/kiosk?mic=off` once (remembered for that tab, `?mic=on` undoes it):
  the wake listener and Talk then get a quiet made-up tone instead of asking
  for the microphone (`openMicrophone` in `lib/kioskMic.ts`), so browser-pane
  tests never show the permission prompt. Production builds drop it. To test the screen
  flow, override `getUserMedia` in the page with an oscillator stream and stub
  the `/transcribe` response; `/command` works for real. Or run
  `node artifacts/api-server/test/fake-openai.mjs` (port 5074) and start the
  API with `AI_INTEGRATIONS_OPENAI_BASE_URL=https://127.0.0.1:5074/v1
  NODE_TLS_REJECT_UNAUTHORIZED=0`: Realtime speech, moderation (anything
  with "flagme" is flagged), transcription and the Responses API, with
  roughly real timings (env vars in the file). `FAKE_CLAUDE_LOOKUP` (a
  regular expression, default `did the \w+ win`) makes a matching first
  round a `look_up_online` call; `sim:voice-first-sound` then also times
  the lookup filler. Test the wall screen on
  `localhost`, not `127.0.0.1`, if another session runs a HomeHub there
  (pairing cookies are per host).
- On the tablet, Fully Kiosk Browser needs Web Content Settings → Enable
  Microphone Access, and Android's microphone permission for the app.

**Wake name** (Settings → Voice → Wake name; `kiosk_wake_settings`, migration
0060; `lib/wakeWord.ts`, `routes/kioskWake.ts`, `components/kiosk/KioskWake.tsx`,
`public/kiosk-wake/`). Saying the name opens Talk with a chime, like a tap.
Off by default. Target tablet: Lenovo Idea Tab Pro in Fully Kiosk.

- **Listening happens only on the tablet.** sherpa-onnx keyword spotting
  (Apache-2.0), compiled to WebAssembly and committed in `public/kiosk-wake/`
  (about 18 MB, 7.6 MB gzipped; never loaded from a CDN). It runs in a Web
  Worker that only ever reports "heard it". No audio leaves the tablet until
  the name is heard; after that it's the ordinary Talk flow and limits.
  How to rebuild it is in `public/kiosk-wake/NOTICE.md`.
- The model hears sentencepiece pieces, so the server splits the typed name
  the way the model's `bpe.model` does (a unigram model despite the name;
  pieces and scores in `lib/wakeWordVocab.ts`) and sends the screen a
  keywords line. `test:wake-word` checks the split against the model's own
  examples. Change the model, regenerate that file.
- A name is sent as a few keyword lines, all the same wake (`wakeSpellings`):
  its own split, the next-best split of each word, and sound-alike endings
  ("Homie" is often heard as `▁HOME Y`, so Homey and Homy are in too).
  Sensitivity 1–10 maps to the threshold (0.30 down to 0.05, `wakeTuning`);
  the boost stays 1, because a higher boost made this model miss *more*
  there, and below 0.05 nothing changes. So **8, 9 and 10 send the same
  lines**; Eager is the only real step up. Measured 2026-12-20 on kids at
  48 kHz (`dev/wake-eval.mjs WAKE_EVAL_KIDS=1 WAKE_EVAL_RATE=48000`, 128
  clips, 20.5 min of TV): 8–10 heard 8 / 10 false wakes; paths 16 at boost 1
  13 / 12; boost 1.5 and paths 16 18 / 27; Eager 30 / 49; lift alone
  nothing. Defaults left alone. **11, "Eager"** (the owner wants it
  almost never to miss, accepting false wakes) sends a 32-wide search, boost
  2 and a ×3 lift for quiet speech (`lift`/`paths` on `/api/kiosk/voice/wake`,
  applied in `worker.js`). On 48 kHz clips with loud music and the new
  across-the-kitchen ones (`WAKE_EVAL_FAR=1`): "Homie" heard 130 of 405
  against 73 at 10, "Hey Homie" 172 against 102, same speed and load; false
  wakes on 30 minutes of name-like TV went 17 → 60 and 2 → 36. "Hey Homie"
  is heard far more reliably than "Homie" at every setting, with far fewer
  false wakes. **Kids are heard less** (`WAKE_EVAL_KIDS=1`: adult voices raised
  4/6/7 semitones by resampling, plus macOS's Junior voice, close, quiet,
  far, shouted, over music; `WAKE_EVAL_KIDS_BY=shift` splits by voice):
  "Homie" 9 of 192 at 10 against 41 on Eager (+4 semitones 3/60 → 20/60,
  Junior 6/12 → 9/12; +6/+7 near zero either way, but resampling lifts the
  formants 40–50%, beyond a real child's). Eager is the setting for kids;
  boost 3 heard fewer (32) and woke on TV more (96 vs 70). Shouted, clipped
  "Homie!" is heard worst of all (1–5 of 32). A woken screen where nobody talks for 4 s, or where what
  follows isn't words, goes quiet: no error card, nothing said.
  `dev/wake-eval.mjs` measures any keyword lines on `say` clips (clean,
  across the room, echo, talk or music behind) plus about 20 minutes of TV
  lines for false wakes. On those clips sensitivity 5 went from 33 to 58 of
  225 heard (clean 20→29 of 45, across the room 12→24) with no false
  wakes. Many `say` voices are robotic, so compare settings with it rather
  than trusting the absolute rate. Two things it showed: pure digital
  silence makes the model worse (the script adds room hum), and turning the
  sound up in the worker hurt clean speech, so the worker leaves the level
  to the browser's own gain control.
- Audio isn't handed to the spotter while Talk, any PIN pad or the screen's
  own sound is going (`kioskMakingSound`, which includes 0.7 s of echo after
  speech). Every keypad (exit, Give stars' PIN step, a thermostat change)
  calls `useKioskPinPad()` (`lib/kioskPinPads.ts`: registered before paint,
  released however it closes), and `KioskWake`'s wake, "stop" and worker
  gates read the registry as audio arrives (`pausedForPage`), so a PIN said
  or tapped can't wake Homie or stop a ringing timer. `test:kiosk-pin-pads`
  fails if a kiosk keypad doesn't call it. It keeps listening during music,
  since "stop the music" is the
  point; a false wake costs one short Talk clip.
- **"Stop" while a timer rings** (no name needed; `stopKeywordLines` in
  `lib/wakeWord.ts`, label `STOP_1`, which no wake name's label can be). The
  spotter keeps listening through the alarm (echo cancellation takes out
  most of the bells; only chimes pause it) and also listens for "stop" and
  "turn it off"; the page acts on those only while a timer is ringing, ends
  the ringing timers and says nothing. With no timer ringing, the same stop
  word ends a playing game hype (see Hype us up!). The wake name during the alarm
  silences it and opens Talk, where "stop", "turn it off", "okay I'm
  coming" end it ("Stopped."); anything else puts the alarm back. The alarm
  never waits on the listener. Threshold 0.4, measured with
  `dev/timer-stop-eval.mjs` (12 `say` voices over the bells): "stop" heard
  80/96 clean, 74/96 with the bells 10 dB under the voice, 70/96 as loud,
  11/96 from across the room; TV talk without "stop" stopped a ringing timer
  18 times an hour (0.2 heard 92/96 but 97 an hour). A TV saying "stop" or
  "turn it off" stops it whatever the threshold: accepted (the owner's
  call), since a tap or "Homie, …" still works and a false stop only ends a
  timer that was already done.
- **Reacting fast.** The chime plays the moment the name is spotted, before
  anything else. The microphone hands the spotter 20 ms pieces, and the same
  sound is kept for 2 s in `lib/kioskMic.ts`: Talk records from it (Ogg Opus, else 16 kHz WAV)
  instead of opening the microphone again, starting from where the name
  ended, so the first words aren't lost. Lowering the music and the warm-up
  run alongside and are never waited on. What's left is the model: it
  decodes in 320 ms blocks, so the wake comes 450–690 ms after the name ends
  (measured on a Mac with `dev/wake-latency.mjs`, which runs the worker in
  Node on a `say` recording; it was 510–790 ms with 100 ms pieces). Going
  lower needs a model with smaller blocks; the gigaspeech package has none. Each wake's numbers (spotting lag, wake → recording) go
  in `window.__homehubWakeTimings`, and `/command` logs the screen's numbers
  (`screen`: spotLagMs, wakeToRecordMs, speechEndMs, transcribeMs).
- **First-try hearing on the tablet.** The tablet's microphone runs at
  48 kHz; the worker filters before bringing it down to 16 kHz (a plain
  step folded sound above 8 kHz into the speech band) and keeps the steps
  continuous across the 20 ms pieces. `WAKE_EVAL_RATE=48000` makes
  `dev/wake-eval.mjs` test that path: at sensitivity 7 it heard 60 of 225
  against 51 before, the same as clips made at 16 kHz. The shared
  microphone asks for no noise suppression (it squashes the first syllables
  after quiet, where the name is), but keeps echo cancellation and gain
  control. Every `/command` log line's `screen` also carries anonymous
  listening numbers (never audio or words): `viaWake`, `wakeCount` and
  `tapCount` since the page loaded (many taps and few wakes means the name
  is being missed), `wakeLoad`, `micRate`, what the microphone actually
  applied (`micNs`, `micAgc`, `micEc`; absent when the browser doesn't
  say), `maxChunkGapMs` (the longest wait for a 20 ms piece to reach the
  page in the last 5 minutes), `workerGapMs` (the same at the listener, last
  30 s), `tab` (0 Home, 1 Calendar, 2 Chores, 3 Meals, 4 Music, 5 Teams,
  6 Sitter, 7 Maintenance) and `musicOn` (`lib/kioskMusicState.ts`: the Music tab's polling,
  voice's own plays and pauses, and what lowering the music for Talk found),
  and on wake turns `voiceBestRatio`, `voiceFirstRatio`, `voiceMargin`
  (taught voices' closeness, ratios only, never a voiceprint) and
  `busyCut`, and on every turn `turnEnd` (why it ended: 1 quiet, 2
  finished words, 3 busy cut, 4 the 10 s cap, 5 early try, 6 nobody, 7
  Talk tapped, 8 mic stopped, 9 asker done) and `turnMs`. `voiceBestRatio` is how near any taught voice came to waking
  it (`closeness()`): a taught-voice wake is always under 1, but under 1
  alone doesn't mean one woke it (`voiceWakeCount` does). Values from before
  2026-12-21 (PR #282) meant something else and aren't comparable.
- **The page can't hold the listener up.** `capture.js` hands every 20 ms
  piece straight to the worker through its own `MessageChannel` (the page
  still gets a copy for Talk) and the page only sends `pause` when Talk, the
  PIN pad or a chime starts or stops, so a busy tab can't delay the
  listener. A tab switch never restarts it (that would rebuild the model,
  about 1.5 s on a Mac). Measured locally: listening resumes the moment the
  follow-up listen ends.
- **Music in the room is the model's limit, not a setting.** Echo
  cancellation only removes the tablet's own sound. With
  `WAKE_EVAL_LOUD_MUSIC=1` (speech over music as loud as the voice), every
  threshold from 0.16 to 0.03 heard about the same (close 19–22 of 45, across
  the room 1–2 of 45) with no false wakes, so lowering it while music plays
  buys nothing; three people talking 6 dB under the name already makes it
  miss every time. What did help was the spotter's search width,
  `maxActivePaths` 4 → 8 (`worker.js`): 99 of 315 heard against 80, far over
  music 6 of 45 against 1, no false wakes, the same load (about 4% of a Mac
  core). 10 and more woke on TV lines ("a homie of mine") 2–7 times in
  30 minutes whatever the threshold. A model trained with music and talk
  behind it is the real fix beyond that.
- Six **false** wakes within 10 minutes pause it for 15 (a TV saying
  something like the name), so they can't spend the day's Talk budget; a
  tap still works. Eager is tighter (4 in 10 minutes pause it for 30),
  since TV talk after a false wake is transcribed and answered like any
  request. Only false wakes count (`lib/kioskWakeBurst.ts`, test
  `test:kiosk-wake-burst`): nobody spoke, what followed wasn't words, the
  TV's transcription noise or only a goodbye ("Thank you." is what
  transcription makes of noise), or nothing understood it
  (`not_understood`, `not_for_me`). Counting every wake paused the owner's
  family mid-use (2026-12-13). A real request doesn't count, but doesn't
  clear the false ones either: a TV whose lines sometimes get answered
  would then never trip it. Backstop: 20 wakes of any kind in 10 minutes
  pause it for 15. A failed request counts as neither. Closing Talk by hand
  right after a wake counts as false (PR #282: on 2026-12-21 the family
  closed 10 false wakes that way and the pause never tripped). Three false
  taught-voice wakes in 10 minutes turn off only taught voices, for an
  hour. Both pauses are kept in localStorage (`homehub.kiosk.wakeBurst`,
  capped at 60 minutes on read and in memory), so a reload doesn't clear
  them. Browsers signed in to HomeHub (a parent's computer) never listen.
- **Taught voices** (Settings → Voice → Teach Homie a voice, the owner's ask
  2026-12-13; `public/kiosk-wake/voices.js`, `lib/voiceTeach.ts`,
  `WallScreenTeachVoiceSection.tsx`, `lib/wakeVoices.ts`,
  `routes/wakeVoices.ts`, `wake_voices`, migration 0105). A household admin
  records a family member (kids listed first) saying the wake name 6 times
  on a phone or computer. Each take becomes a template **in that browser**
  (12 cepstral numbers per 10 ms, at most 1.6 s, rounded to 2 decimals: not
  audio, but a weak voiceprint, since a rough robotic version of the word can
  be rebuilt from them; don't describe them as harmless); a
  take unlike the others is asked again (`oddOneOut`). Only the numbers are
  sent: never audio, never to OpenAI. They're stored encrypted (purpose
  `wake-voice-templates-v1`), sealed with the household (not the member, so
  a member merge can move them), for the wake name they say (used only while
  it's still the name), and deleted with a tap or with the member. Caps: 8
  people, 4–8 takes, 25–160 frames, 30 saves an hour. The tablet gets them
  as `voices` in `/api/kiosk/voice/wake` (no names or ids; so any paired
  screen can fetch them, which the owner has to approve, like the rental
  arrivals; recordings for an old wake name are kept, unused, until
  deleted). Since the voice guess (below), a paired screen can put a first
  name to each voiceprint: `voiceKeys` come in the same order, and "who am
  I?" says whose a sure match is. The worker
  matches the microphone against them with open-start DTW (`Listener`, same
  file) as a second "heard it" next to the keyword spotter: a fit under 1.2×
  that person's typical fit between their own takes, while there's speech,
  capped at 20 so odd takes can't make it wake on anything, then 1 s
  hold-off; the worker also ignores more than 8 people, 8 takes or malformed
  frames. Its wakes go through the same false-wake rules;
  `/command` logs `voiceWakeCount` and `taughtVoices` (numbers).
  **When a taught voice may wake it** (PR #282, 2026-12-21). The takes are
  recorded on a phone or computer and heard by the tablet's own microphone,
  so stretches are compared with each side's own average off and spread
  evened out (`fairTake`, the "second look"; `rawOf` recovers that from
  stored takes, so nobody re-records). A taught voice wakes the screen only
  when a stretch fits the name clearly better than the same takes played
  backwards (`closeness()` in `voices.js`: under 0.6 of it with two takes
  agreeing, or under 0.75 when the first look already said yes). **Never go
  back to a limit from how well a person's takes agree:** a child's don't,
  and ordinary talk passed. PR #274 (a 1.2× limit) woke the kitchen 14 times
  in 13 minutes; #279 switched it off. Sensitivity doesn't touch taught
  voices. Before changing what may wake it, run `dev/wake-voices-eval.mjs`
  with `WAKE_VOICES_FAMILY=1` (families' everyday talk and name-like lines
  through the tablet's microphone), and `WAKE_FAMILY_SEED=<n>` for fresh
  recordings. On those: everyday talk 855 false wakes an hour (#274) → 32
  (first look only) → 2.4, heard 239 → 134 → 108 of 336; name-like lines
  1,665 → 112 → 25 an hour; phone-taught and tablet-heard 41 → 11 → 35 of
  120, no TV or chatter false wakes. People whose takes vary a lot are
  heard less (shouts, across the room): a missed wake beats constant false
  ones. Second looks are rationed (one per 10 ms frame, one per person
  every 3 frames, `CHECK_EVERY`, and 25 a second with 50 saved,
  `LOOKS_A_SECOND` / `LOOKS_SAVED`). Each backwards look stops at the first
  take that already says no, and none is made while taught voices are off:
  with 8 people whose takes disagree, talk took 12–13% of a Mac core.
  **`worker.js`, `voices.js` and `capture.js` are asked for with `?v=`** (a
  hash of the three, `VITE_KIOSK_WAKE_VERSION` in `vite.config.ts`): files in
  `public/` are cached for a day, so without it a fix reached the tablet up
  to a day late (2026-12-21). The model files keep their plain names.
  Measured with `dev/wake-voices-eval.mjs` (10 taught kid-like voices, 6
  takes each with pitch nudged ±3–5%; tested on "Homie, what time is it?"
  close, quiet, far, shouted, over loud music and across the kitchen; false
  wakes on 20 minutes of TV plus 3 minutes of the taught kids chattering,
  "Mommy", "oh my", "home" included). Taught kids at sensitivity 10: heard 10
  of 120 → 61 of 120; on Eager 31 → 67, with the same TV false wakes (8 and
  51) and 1 → 3 / 16 → 18 from the kids' own chatter; untaught kids
  unchanged. "Hey Homie": 10 → 59 at 10, 31 → 65 on Eager, TV false wakes
  unchanged (2 and 21), chatter 3 → 7 and 11 → 15. It wins close, quiet and shouted (20/20, 19/20, 17/20 at 10);
  far, music and kitchen stay the keyword spotter's (a copy of each take with
  room echo added fooled only the test's own room model, so it's left out).
  Takes come with half a second of the room before them (the pre-roll), and
  pure digital silence is skipped when measuring: Settings first padded takes
  with zeros, and those matched nothing a real microphone hears.
  `say` repeats itself, so real kids will match their takes less well than
  this; check `voiceWakeCount` on the tablet. About 1% of a Mac core for 10
  people.
- **Guess by voice who's asking** (AJ, 2026-12-17: "Guess by voice / and if
  they really dont know then ask"; `Listener.guess()` in `voices.js`,
  `lib/kioskWakeSpeaker.ts`, server `lib/voiceSpeakerGuess.ts`, test
  `test:voice-speaker-guess`). On a wake (keyword spotter or taught voice)
  the worker compares the last 2.5 s with each taught person's takes and
  sends `speaker: {key, sure}` with the wake, nothing else: "sure" only when
  the best person's best second look is under 0.95 of their second-look
  limit (`GUESS_FIT`), the first look found that same stretch close (under
  `CHECK_LOOSE` × their wake limit), and everyone else, looked at on that
  same stretch, fits at least 1.15× worse (`GUESS_MARGIN`). Phone-taught,
  tablet-heard (`WAKE_SPEAKER_CROSS=1`, PR #274): sure on 6 of 33 taught
  wakes at 10 and 7 of 40 on Eager, all right (1 before); never sure on an
  untaught sibling, a stranger or TV. Each person's templates come with an
  opaque key (`voiceKeys`, HMAC of household, member and wake name with
  SESSION_SECRET, `speakerKey`), never a name or id; the server maps it back
  among parents and children with taught voices for the current wake name
  (never a pet). The screen sends it with `/command` only on the turn right
  after a wake; taps and follow-ups never have one (`SpeakerGuess.fromRequest`
  drops it). **A label only**: it is read in exactly three places in
  `routes/kioskVoice.ts`, a grocery ask's asker with no name said
  (`askForGrocery`), a "me"/no-name reminder's person (`addReminder`), and
  "who am I?" (`answerWhoIsTalking`), and the test fails if anything else
  imports or calls it (stars, chores, rewards, PINs, cameras, thermostats
  and logs never see it). **The AI never gets the guess as data**: a
  guessed name is said to the room, but the AI's tool result and the
  follow-up memory get the no-name wording (`noName` on an action's result:
  "Okay, I asked a parent to add Takis.", "I'll remind you…", "(I said
  whose voice it sounded like.)"), and the AI's `complete_chore` person
  counts only when that name was said (`memberSaid`, like the grocery
  asker), else "Which one?". A name said out loud always wins, and a name
  said that isn't the family's ("remind Grandma…") is never filled in by
  the guess (`guessMayFill`).
  **"Who am I?"** ("do you know who's talking", "guess who this is"; free
  pattern, `isWhoIsTalking`, action `speaker.who`, nothing saved): sure →
  "You sound like Daphne!"; unsure → "I'm not sure. Who's this?" and a name
  gets "Hi, Daphne!" (nothing kept); a tap, a follow-up or nobody taught →
  "I can only guess when you say Homie first, and a parent has taught me
  your voice in Settings." Logs: `speaker` (sure/unsure/none) on wake
  turns, `askedWho`, matched `grocery.who` / `speaker.hello`; never keys,
  names or words. A guessed asker is marked as a guess wherever a parent
  sees it: Kitchen "Holden (by voice)", the push "Holden (by voice) asked
  for something on the grocery list", Activity "… (name guessed by
  voice)" (the mark is saved in the ask's own transaction). Measured with `dev/wake-speaker-eval.mjs` (8 taught
  kid-like `say` voices, three pitch-shifted "siblings" per voice, two
  untaught siblings and two strangers; close, quiet, far, shouted, music,
  kitchen): sensitivity 10 sure on 11 of 47 taught wakes (23%), Eager 11 of
  56 (20%), none of them wrong, none on 54 false wakes, none on strangers;
  sure guesses came close, quiet and shouted, never far or over music. But
  an untaught sibling whose voice is very close to a taught one (Shelley +6
  against a taught Shelley +4) was "sure" as that sibling 4 times of 4:
  teach every kid who uses the screen. Eleven sure guesses can't prove a
  low wrong rate, and `say` repeats itself, so real kids will be sure less
  often and wrong more: check `speaker` counts and Kitchen's "(by voice)"
  on the tablet.
- Its settings (`GET /api/kiosk/voice/wake`) are asked for once the screen
  is paired (`paired` on `useWakeWord`), again the moment it pairs without a
  reload (the Android app's first run got a 401 before pairing and then
  never listened), and a failed check is retried from 10 s, backing off to
  2 minutes; otherwise rechecked every 5 minutes.
- It stops when the page is hidden and during the optional quiet hours,
  retries a lost microphone with back-off, and shows its state as a small dot
  on the Talk button (green listening, amber a problem, grey otherwise).
  When it turns amber, a small note above Talk says for 8 s (again on a
  tap on an empty part of the screen, never on a button) why in plain words and when
  it comes back (`lib/kioskWakeNote.ts`: the burst pause's real minutes left,
  "tap the screen once", the microphone or listener stopping and when it
  tries again), with "Try again" after a failure. The dot and note sit
  beside the Talk `<button>` (in `VoiceButton`'s wrapper), since the note
  has its own button.
- Fully Kiosk settings for the wall tablet (names as of Fully Kiosk 1.5x;
  check on the device): Web Content Settings → Enable Microphone Access and
  the autoplay options (otherwise audio stays paused until the first tap, and
  the dot says so); Device Management → Keep Screen On; nothing in Power
  Settings that sleeps the screen or app; Android's microphone permission for
  Fully Kiosk.
- To try it locally, play `say -o x.wav --data-format=LEI16@16000 "…"` into a
  fake `getUserMedia` (an AudioContext `MediaStreamDestination`), then restart
  the listener by faking `document.visibilityState` hidden → visible.

## Agents (replacing Alexa with the wall screen)

The goal is for the wall screen to replace an Amazon Alexa on a framed
Android tablet: reminders and timers (done), Spotify as a remote for the
speakers, then voice (tap-to-talk, then a wake word). The main session acts
as project manager; the helpers live in `.claude/agents/`:

- `spotify-builder`: Spotify connection and controls.
- `voice-builder`: voice commands, after Spotify lands.
- `home-devices-builder`: thermostats and security (ecobee at Home,
  Honeywell and SimpliSafe at the Cabin). Read-first; the wall screen gets a
  glance (plus PIN-gated thermostat setpoints), and the security system is
  never controllable
  from it or by voice.
- `kiosk-security-reviewer`: reviews every pull request that touches
  `/api/kiosk/*`, sign-in or stored logins, before merging.
- `kiosk-tester`: checks the wall screen at tablet size before merging.
- `kiosk-ui-reviewer`: checks the wall screen's layout at every screen shape
  (portrait and landscape tablet, laptop, monitor) with empty, busy and
  long-text data, and fixes layout problems. Runs on every change to
  `pages/Kiosk.tsx` or `components/kiosk/` before merging. Fake data:
  `artifacts/home-hub-web/dev/kiosk-fake-summary.js`.
- `app-ui-designer`: owns how the signed-in app looks (`Shell.tsx` and the
  pages, not `/kiosk`): spacing, type, color, cards, empty states and
  navigation, light and dark, at desktop, laptop, tablet and phone sizes,
  with before/after screenshots. Styling and layout only. Runs on every
  visual change to the app before merging.

Ground rules: one agent at a time edits `pages/Kiosk.tsx`. Every agent works
on its own branch and ends with a pull request; nobody merges or applies
production migrations except the owner, or the project manager on the
owner's say-so. His standing say-so (2026-12-12): the project manager may
merge reviewed pull requests that build cleanly, apply their additive
migrations and release the tablet app without asking each time, and
report afterwards. New wall-screen powers, privacy trade-offs, destructive
or non-additive database changes, anything that could lock someone out,
and anything a reviewer calls the owner's decision still go to him first.

## Tablet heat (wall tablet's battery)

The wall tablet charges all day inside a frame. The wall screen app (8 and
later) shows its own amber banner at the warning temperature, and hands the
page its battery reading; parents get an alert in the app
(`lib/tabletHeat.ts` rule, `lib/tabletHeatStore.ts`, `routes/kioskTablet.ts`,
`routes/tabletHeat.ts`, `components/kiosk/useTabletBatteryReport.ts`,
`lib/tabletBattery.ts` on the web, `components/tablet/TabletHeat.tsx`,
migration 0103 `kiosk_tablet_battery`). Nothing new shows on the wall screen.

- **How the reading travels.** After each HomeHub page load the app posts one
  end of a `MessageChannel` to the main frame, addressed to HomeHub's own
  origin (`WebView.postWebMessage`; never `addJavascriptInterface`, which
  reaches every iframe). The page takes it only from a message with no source
  window, asks `battery` (temperature °F, percent, charging word: nothing
  else) and sends `warn:N` back. It posts `POST /api/kiosk/tablet-battery`
  at most once a minute: on a 1 °F change, a charging change, every 10
  minutes, or every minute near the warning.
- **The kiosk write route** is three checked numbers, 1 KB, one per paired
  screen (hash of its pairing cookie) per 45 s plus 4 a minute per
  household, answers only `{warnF, clearBelowF}`, and logs nothing about the
  reading. Only the latest reading and the alert's state are stored.
- **The rule.** Raised once readings stay at or above the warning (default
  113 °F, fixed since 2026-12-15, `FIXED_TABLET_WARN_F`) for 2 minutes;
  cleared once they stay below warning − 2 °F for 2 minutes (so one forged or
  glitchy report can't clear a real one). Within 30 minutes of a clear it
  needs 1 °F more; at most 6 raises a day. Activity `tablet.hot` / `tablet.ok`
  (adults only, grouped) and a banner on Home, for parents.
- **Voice.** "How hot is the tablet?" is a free pattern
  (`isTabletHeatQuestion`, topic `tablet_heat`, before weather takes "hot");
  the AI can read it as `household_info` `tablet_battery`.
- Tests: `test:tablet-heat` (api-server), `test:tablet-battery` (web),
  `BatteryHeatTest` (Android, CI).

## Screens with roles, and the gym's workout screen

Each paired screen has an id and a role (`kiosk_screens`, migration 0106,
`lib/kioskScreens.ts`, `lib/kioskAccess.ts`): `home` (the kitchen wall
screen) or `workout` (a tablet in the gym). Things to know:

- **The pairing cookie carries a screen id, never a role**:
  `s.<id>.<expiry>.<signature>`, signed with `KIOSK_PAIRING_KEY` (changing
  the key still un-pairs every screen). The role is read from the table on
  every request. Old cookies (`<expiry>.<signature>`) still work as `home`;
  `GET /api/kiosk/screen` gives them a row and a new cookie, with an id
  derived from the old cookie (`legacyScreenId`) so asking twice can't make
  two, and an old cookie follows that row's role even if the browser never
  kept the new cookie. Removing a screen in Settings → Wall screen → Screens
  un-pairs it for good: the row is marked `removed_at`, not deleted, so
  neither cookie can bring it back (kept 400 days, past every cookie's
  expiry). At most 10 screens per household, counting only screens seen in
  the last 30 days (a reinstall or a new pairing key leaves old rows
  behind). Before 0106 is applied, pairing falls back to the old cookie and
  everything is `home`.
- **Every `/api/kiosk/*` route checks the role.** `requireKioskPairing` now
  means home only; `requireWorkoutScreen` is the gym's
  (`routes/kioskWorkout.ts`); `requireAnyKioskScreen` is only for
  `/kiosk/screen` and `/kiosk/client-error`. `test:kiosk-screens` fails if
  a kiosk route uses anything else, so a new home route can't leak to the
  gym screen, and adults' workouts never reach the kitchen screen or Homie.
- `/kiosk` opens `pages/KioskEntry.tsx`, which asks `/api/kiosk/screen` and
  shows `Kiosk.tsx` or `WorkoutScreen.tsx` (rechecked every minute, and on
  a 403 from the gym routes). `openWallScreen` skips pairing when the
  browser is already paired, because the sign-in pairing route can't see
  the kiosk cookie (its path is `/api/kiosk`) and would make a new screen.
- **The workout screen** (AJ, 2026-12-23; `pages/WorkoutScreen.tsx`,
  `components/kiosk/KioskGymScreen.tsx`, `KioskGymWorkouts.tsx`,
  `KioskGymLock.tsx`, `KioskGymRest.tsx`, `lib/gymScreen.ts` on both sides,
  `routes/kioskGym.ts`, `routes/kioskWorkout.ts`, migration 0148
  `kiosk_gym_settings`) is the sport court's "little Homie", a Lenovo Tab M8
  (8", about 962×601 CSS pixels; check 853×533 too). It looks like the kitchen
  wall screen with fewer features: the wall screen's background (a photo
  comes from `GET /api/kiosk/gym/photo`) behind frosted cards, its lettering
  and clocks in the household's **Font** (see Wall screen; `KioskEntry` wraps
  it in `data-kiosk-lettering`, and its clocks are `TopBar`'s `.kiosk-clock`
  and the width-scaled `RestingClockFace`), a `KioskTabBar` with a tab per
  kind of workout today, **Workout** and **Run** (AJ, 2026-12-24; one kind,
  one tab; locked, loading or none today, one Workouts tab), then Music (and
  Lock while unlocked), and light and dark by the clock (dark 7 PM–7 AM,
  since it has no weather). The kind is a fixed word rule (`workoutKind` in
  `lib/gymScreen.ts`: run, jog, treadmill, mile, 5K… in the title, else
  mostly running exercises), never AI. Workouts are today's (the workout
  timezone) for the parents picked for the screen, ordered by scheduled
  time, else as added. A tab shows everyone's workout at once as equal cards
  (AJ doesn't want a tab per person); see "The parents' workout is in parts"
  and "Equal cards" below. It opens on the tab of the first workout not
  done. `gymBarPlaces` is the one place the tabs are built. Checks work for a
  planned workout dated today, one tap, no "Sure?" (120 changes a day per
  screen). There's no timer or set tracking for parents (Harper sets the
  cadence); an exercise's notes are a tap away. Nothing is logged about workout contents.
  **No clock bar** (AJ, 2026-12-24: the gym has a wall clock): the tabs
  start at the top and the "Kiosk mode" label shows in the gap just above the
  tab bar, never over a card. On a browser
  signed in to HomeHub, an Exit button sits in the tab bar and holding the
  resting screen's date also leaves; the paired tablet shows neither.
  **Resting screen:** the date big, then the weather now and today's high and
  low (`GET /api/kiosk/gym/weather`, workout screens only, open while locked,
  from the cached forecast; only temperature, code, day/night, high and low,
  never the place, hours or alerts), and the music tile.
  **A kid's star** is on the trophy or last set button. Fakes: `gym=real` /
  `gym=real-split`, `__gymFakeWeather`.
  Every forecast read (`getKioskWeather`) is shared per place and waits a
  minute after a failure (`test:weather-cache`).
- **The parents' workout is in parts** (owner, 2026-12-29; migration 0162,
  `lib/gymSections.ts` the same file on both sides, `lib/workoutSections.ts`,
  `KioskGymSections.tsx`): warmup, weights, finisher, stretch, one at a time,
  one check each, sets x reps said once (`sectionAmounts`). `section` /
  `per_side` on `workout_exercises` are read through `to_jsonb`, and worked
  out by fixed rules when missing (never AI; alternating is not per side).
  Checks are `workout_section_checks`. The last part's check completes the
  workout and unchecking reopens it (`markSection`, `POST
  /api/kiosk/workout/:id/sections/:section`), at the time of the tap. **A late
  tap never undoes a later change** (`tapOf`, `staleTap`): the screen sends
  `{at, ageMs, resend}`, and the server compares it with
  `workouts.session_status_changed_at` (a trigger; other writers need do
  nothing) or the section row's `changed_at`, and answers `stale` with the
  current state. A trigger also clears the checks when `scheduled_date`
  changes.
- **Checks are never lost quietly** (`lib/gymChecks.ts`, `useGymChecks.ts`):
  shown at once, kept in localStorage, retried until saved, with a line on the
  card, and said the next day if the day ended first.
- **Equal cards, one type size** (owner, 2026-12-29: "I dont want the kids to
  get squeezed out"; `KioskGymCards.tsx`, `useFitType.ts`): the grid's one
  font size is searched for on the real cards, before paint. `most` caps each
  arrangement by arithmetic so fewer sizes are laid out; keep it a true upper
  bound (`ROW_EM` is a row's line height plus its padding). Read every width
  before writing any style. Words break only when nothing fits otherwise
  (`--gym-break`). Set buttons are finger-size, and a second tap on something
  that just moved lands on nothing. Never add unseen measuring copies back:
  they were 96% of the page.
- **6 to 10 AM Central** (`lib/gymHours.ts`, the same file on both sides): the
  screen doesn't rest or lock; every idle rule asks `gymIdleAt`. An unlock is
  also kept in `kiosk_gym_settings.unlocked_until`, only for the PIN it was
  opened with (a trigger clears it when `pin_hash` changes).
- **New version pickup** (`lib/gymPlace.ts`, `pages/WorkoutScreen.tsx`):
  `/api/kiosk/gym/lock` carries `buildId` (`lib/webBuildId.ts`), and the page
  reloads through `shouldReloadForBuild` with the gym's own rule
  (`gymReloadDue`): 2 untouched minutes, 10 from 6 to 10 AM Central, never the
  kitchen's 30-second shortcut; not with a `data-kiosk-overlay` up, an unsaved
  check, or within a minute of a kid's cheer. The tab, picked part and resting
  state are kept in sessionStorage for that reload only. Mark any new pad
  `data-kiosk-overlay`. The Settings preview never reloads.
- **Weights are hidden** by `GYM_WEIGHTS_SHOWN`; flip it to bring them back.
- **Once at the end** (`kid_routine_steps.once_at_end`): the game is one place
  after the last set, and finishing it pays the star. Days are kept in
  `gym_kid_workout_log` for `GET /api/gym-kid-workouts/progress`, never under
  `/api/kiosk`.
- **Workouts' time zone "UTC" means not set**: use `workoutToday` /
  `workoutTimezone` in `lib/workoutReminders.ts`.
- Tests: `test:gym-sections` (api-server and web), web
  `test:gym-version-reload`. Try a reload with `window.__gymFakeBuild`.
- Gym screen: `KioskEntry` wraps it in `data-kiosk-light` (so does
  `/gym-preview/frame`): no `backdrop-filter`, cards at 0.92 / 0.88. New glass
  there must follow it. `App.tsx` preloads only the page for the remembered
  role (`lib/kioskRole.ts`); never preload `pages/Kiosk` for every screen.
- `Backdrop still` (gym only) shrinks the photo to the screen's size
  (`KioskBackdrop.tsx`).
- `node dev/gym-speed.mjs <build>` (usage at its top) compares builds; its
  numbers are a slowed-down Mac's.
- Tests: `test:kiosk-gym-light`, `test:themes`.
- **The gym's workout tab is sized for reading from across the room** (owner,
  2026-12-29). `useFitType` finds one type size for every card (12 to 48 px,
  96 for a card alone); `mostType` in `KioskGymCards.tsx` works out an upper
  limit from the words' widths first, so few sizes are tried on the page. It
  must stay an upper limit. Names on one or two lines are preferred over
  larger type on three.
- No section buttons and no workout names on the cards. Back arrow, check and
  forward arrow never move (`KioskGymSections.tsx`; double taps are held off
  by `CHECK_SETTLE_MS` and `ARROW_SETTLE_MS`); in a narrow card they get a
  little narrower, never under 44 px.
- **A quick double tap on a kid's set or trophy is one tap** (`repeatsTap`,
  `SET_SETTLE_MS` 600 ms, in `lib/gymKids.ts`): same button or same spot,
  counted from the latest tap or the server's answer. A set button isn't
  `disabled` while it saves, so those taps are heard and held off. The cheer
  ignores taps for its first 600 ms too.
- The cheer says "All done", never the workout's name; `KidFinished.workout`
  only tells finishes apart. The spoken cheer has only the first name and
  stars.
- On this tab `KioskTabBar` and the "Kiosk mode" label are replaced by
  `gym-corner-bar` under the parents' card (`smallBar` in
  `KioskGymScreen.tsx`); its words go under each other when they don't fit
  side by side.
- A tap on a card's name, which carries an enlarge sign on every card, fills
  the screen with it (`OpenBig` in `KioskGymBig.tsx`, `big` in
  `KioskGymWorkouts.tsx`); it returns after 3 minutes, when the parents
  finish, or after a kid's cheer.
- One-line rows are kept to one line by height (`lines`), never `nowrap`:
  nowrap words run over the row's floated picture unseen. The Info sign stays
  with the last word or the amount, never alone on a line.
- **Kids' workouts on the gym screen** (AJ, 2026-12-24; migration 0151,
  `kid_routines.shows_on` / `sets`, `kid_routine_sets`;
  `routes/kioskGymKids.ts`, `gymKidWorkouts` / `markGymSet` in
  `lib/kidRoutines.ts`; web `lib/gymKids.ts`, `KioskGymKidParts.tsx`,
  `KioskGymCongrats.tsx`): a kid's gym workout is a routine that "Shows on:
  Gym screen" (Kids → Routines; 1–5 sets, default 3; 1 star by default; one
  copy per kid picked, or "Copy to…"; never a cold-day step). **The kitchen
  never sees them**: every kitchen routine read filters `shows_on =
  'kitchen'`. Each kid with one today is a column on Workout after the
  parents', oldest first, with one button per set (in order, checked on the
  server; the last done one again undoes it). The last set pays the stars at
  once, once a day, no approval (AJ's choice), with a short "Great job!";
  `onKidFinished` in `lib/gymKids.ts` is the one place a finish is
  announced. `/api/kiosk/gym/kids*` need `requireWorkoutScreen` only, so the
  kids' columns work while the parents' are locked (then one small locked
  card opens the keypad). Set taps have their own allowance
  (`allowGymSetTap`, 300 an hour per household). `workout.kid_done` shows to
  every family account, like `chore.done`. Before 0151 every routine is a kitchen one and gym saves answer
  503. Tests: `test:kiosk-gym-kids` (api and web), `test:kid-routines`.
- **Weights on the shared card** (hidden on the gym screen since 2026-12-29,
  `GYM_WEIGHTS_SHOWN`; AJ, 2026-12-24; `lib/workoutWeights.ts`,
  `routes/workoutWeights.ts`, `components/kiosk/KioskGymWeights.tsx`,
  `components/workouts/WorkoutWeights.tsx`, migration 0156): a weight is a
  person's for an exercise's words (`exerciseKey`), never the shared
  workout's, and never changes the planned `weight_lbs`. Each row shows a
  pill per person: filled in their colour for today's, outlined with a clock
  for last time's ("+ lb" before any); the whole row opens the number pad (a
  tab per person, −5 / ½ / +5, 0–999.5 in halves; Save rests 0.7 s when it
  moves to the next person). No weight where the plan says none (time only,
  "bodyweight" in the notes, planned 0; `takesWeight`), never guessed from
  the name. One row per person, words and day; the latest 30 kept. Sharing is
  judged by who took part when a weight was logged
  (`workout_weight_sharers`), never by who is on the workout now: the gym
  card shows weights only for the screen's people, and a shared card's last
  time only from weights logged together. In the app only parents taking part
  see and fix a workout's weights, and each adds only their own. The gym
  route is behind the gym's PIN. Harper's key reads both parents' weights
  (owner, 2026-12-24), never writes one. Never the kitchen screen or Homie.
  Before 0156 none show and saving answers 503. Never log a weight or an
  exercise. Test: `test:workout-weights`.
- **Kids' gym workouts by the assistant** (owner, 2026-12-24; migration 0154,
  `lib/gymKidWorkoutsApi.ts`, `routes/gymKidWorkouts.ts`):
  `/api/gym-kid-workouts` lists, adds, replaces and deletes Kids → Routines
  gym workouts, plus GET/PUT/DELETE by `externalId`; the same PUT twice
  changes nothing. One id is one routine per kid, and a later PUT can add or
  drop kids. A `date` instead of `days` is a one-day workout
  (`kid_routines.on_date`): once past it doesn't count toward the 40 or show
  in the list, and it's deleted two weeks on. A weekly and a dated one on the
  same day both show. Changes keep the day's set taps; exercises are matched
  by their words, so their settings stay (`keepScore` left out = as it was).
  A kid is paid at most once a day per external id
  (`kid_routine_external_days`, carried over when the id changes). Moving one
  to the kitchen clears its id and date. Gym only; parents or Harper's key
  write, "via Harper" in Activity. Before 0154 only these routes answer 503;
  the new columns are read through `to_jsonb` and kept out of the Drizzle
  table on purpose. Test: `test:gym-kid-workouts-api`.
- **Exercise pictures** (`lib/routineIconGuess.ts`, the same file on both
  sides, checked by `test:kid-routines`): household words first, then
  movement words (squat, lunge, plank, push-up, crawl, jump, hoop, ball…),
  then stretch / timer; whole words only, never AI. A parent's pick wins; the
  API guesses only when `icon` is left out. "+ Gym workout" starts with no
  kid, weekly on today's weekday.
- **"Just today"** (AJ, 2026-12-27; Kids → Routines → + Gym workout, new gym
  workouts only): a one-day workout made in the app, the same `on_date` the
  assistant's `date` sets. `POST /api/routines` takes `date` and the
  browser's `timezone`; `parseRoutineInput(body, { today })` allows the
  household's day (`householdZones`, else the browser's zone) up to
  `DATE_AHEAD_DAYS` ahead and sets `days` to that weekday. A `PUT` never sets
  or moves a date. The date helpers live in `lib/kidRoutines.ts`, shared with
  the assistant's API. The form says when a kid already has a gym workout
  that day, since both show.
- **Personal bests** (AJ, 2026-12-24; migration 0155,
  `lib/kidExerciseScores.ts`, `KioskGymNumberPad.tsx`,
  `settings/KidBestsList.tsx`): a parent sets an exercise's Keep score (Kids →
  Routines, gym only): off, highest number, fastest time or longest time. The
  kid's card then shows a trophy and "42" / "0:38", or "+ Score", at the
  row's right edge, and the whole row opens a number pad. A beaten best is
  "New best!": never stars (a kid could type their way to them), no sound.
  Undo works for 15 s, on the same screen, once. Scores are kept by kid + the
  exercise's normalized words + kind (`exerciseKey`), never by step row, so
  edits and Harper's daily replace keep them; a save that leaves `keepScore`
  out keeps that kid's setting for those words, off included
  (`settleKeepScore`). The best plus the latest 20 are kept. Kiosk routes
  need `requireWorkoutScreen`, take the step id and check it against today's
  workout; 20 a minute and 300 a day per household. Parents see and delete
  scores in Kids → Routines. The kitchen, its summary and Homie never see
  them; never log a score. Before 0155 reads work and saving a workout that
  keeps score answers 503. Tests: `test:kiosk-gym-bests`, web
  `test:kiosk-gym-kids`.
- **The gym screen's voice** (AJ, 2026-12-24; migration 0152,
  `lib/gymVoice.ts`, `routes/kioskGymSpeech.ts`, `lib/kioskSpeechRoutes.ts`;
  web `lib/gymCheers.ts`, `components/kiosk/useGymCheers.ts`): it says one
  thing, a kid's congratulations when they finish a gym workout
  (`onKidFinished`; first name and stars, once a day per kid and workout),
  in its own voice and style (Settings → Wall screen → Screens → Homie's
  voice; null in `kiosk_gym_settings.speech_voice` / `speech_style` = same
  as the kitchen). `/api/kiosk/gym/voice/*` need `requireWorkoutScreen` only
  (no PIN) and say only cheer shapes naming the household's children
  (`isGymCheer`; else 422 before any paid call). Caps: `SPEECH_LIMITS` plus
  its own 12 a minute and 60 a day (`GYM_SPEECH_LIMITS`), and
  `GYM_STREAM_ASK_LIMITS` on every stream request. While it shows, the
  screen's speech goes only to the gym's routes (`setSpeechRoutes`). Cheers
  wait 2.5 s, keep 15 s apart (one in the gap waits), 30 a day per screen,
  never in quiet hours or with sound locked. Before 0152 it speaks in the
  kitchen's voice. Never log a line, a name or a voice. Tests:
  `test:gym-voice`, `test:kiosk-gym-voice` (api and web).
- **Unlock PIN** (Settings → Wall screen → Screens, workout screens only): 4
  digits, scrypt in `kiosk_gym_settings.pin_hash`, with its own misses (5
  lock it 15 minutes, counted before the check) and rate limits, never the
  exit PIN's. **It guards the workouts only.** While locked,
  `/api/kiosk/workout/*` and the people's photos answer 423
  (`requireGymUnlocked`) and Workouts is a keypad. An unlock is held per
  screen (memory, and `unlocked_until` so a deploy doesn't relock) until 10 minutes after the last
  touch (a command such as `/kiosk/gym/still-here`, at most every 20 s; a GET
  or HEAD never counts) or Lock. No PIN means always open. After 10 minutes
  untouched the screen rests on the resting clock (with the Music tile while
  something plays); a tap goes to Workouts when there's one today and they're
  open, else Music. From 6 to 10 AM Central it neither locks nor rests.
- **Gym music is open to anyone at the screen, PIN or not** (AJ,
  2026-12-23). It's the kitchen's `MusicTab` with a fixed `source`
  (`/api/kiosk/gym/music*`, `lib/gymMusic.ts`), playing in the Sonos rooms
  ticked for the screen in Settings (1–8, e.g. Sport Court and Sport Court 2;
  `music_room_ids` / `music_room_names`), read from the row on every request
  and never from the request. No place picker, no other room or speaker.
  Plays go through `playIn` with all the rooms (grouped like a kitchen play),
  controls through `controlPlaybackIn` (`placeNow` in `lib/musicControl.ts`:
  the kitchen's Sonos-or-Spotify rule and pause hold, aimed at the group the
  rooms are in). It shares the household's music limits and its one Spotify
  stream (a gym play takes Spotify from wherever it was playing: the owner's
  call), and explicit stays off through the kitchen's code. A play Spotify
  can't reach answers `spotify_not_found` in the kitchen's words and the bar
  offers `KioskSonosFix`. Gym plays pass `wake: false` to `playIn`: never a
  Sonos Favorite (it can't be checked for explicit songs), never a wake or a
  move to an old Spotify id, never a borrowed helper room (only the lead room
  of a group a gym room is already in), and nothing added to the household's
  failed-wake memory. On Spotify, shuffle and repeat name the gym's speaker
  like pause and volume do. A volume set at the gym forgets Homie's lowering
  only in its own rooms (`forgetDuckIn` in `lib/voiceDuck.ts`). Settings
  lists Sonos's rooms (`GET /api/household/kiosk-screens/music-rooms`,
  admins), and `PUT …/:id/music-rooms` accepts only those or the saved ones.
  While Sonos is busy (429) or down, both use what the wall screen does: the
  last rooms it listed, else the relay's (same ids, cleaned names; AJ's iPad
  had none to tick, 2026-12-24), and the gym's Music tab shows no Sonos
  problem then. Sonos refusing again and again makes the polling wait twice
  as long each time, up to 10 minutes (`rateHoldMs`). Commands don't wait:
  Sonos is asked, and if it refuses, the relay pauses, resumes, skips or sets
  the volume, shuffle or repeat (`playmode`; app builds from before
  2026-12-24 answer "refused") over the home network (`relayStandsIn` in `lib/kioskSonos.ts`,
  kitchen, gym and voice; never past the command limit), else Spotify when
  its speaker is a room in that group, else an honest error, never "paused
  already". A skip that may have happened is never sent a second way, and
  the gym's commands always name its own room, never the group's leader,
  since the grouping can be old then.
- **Preview** (Settings → Wall screen → Screens → "Preview gym screen",
  `/gym-preview`, `pages/GymPreview.tsx`, `GymPreviewFrame.tsx`,
  `lib/gymPreview.ts`; admins, even with no gym screen): draws the real gym
  screen in a frame at 11" (1280×800) or 8" (962×601) landscape, Open /
  Locked / Resting, Day / Night, from the signed-in app's own routes (never
  `/api/kiosk`). Only the screens list's 403 means "not an admin"; a 403 on
  the workout reads (an admin who isn't a parent, see Workouts) shows the
  empty Workouts state. Any four digits unlock it locally, and the music is
  a sample with its buttons off. Dev fake: `dev/kiosk-fake-gym.js`.
- Before 0148 the gym screen has no lock or music and saving answers 503.
  The row goes when the screen is removed. Switched to Home it's kept,
  unused (every gym route needs the workout role), so back as a workout
  screen it has the same PIN, rooms and wrong tries; any role change locks
  it at once. Logs carry counts, codes and ms only. Tests: `test:kiosk-gym`
  (api, integration; and web), `test:gym-screen`, `test:voice-duck`.

## Hatch alarms (Kids → Alarms)

The wall screen's summary no longer carries alarms (it never showed them;
removed in PR #150). Homie can read them through `household_info`.

Hatch has no public API; `lib/hatchClient.ts` is a port of the
community library `dahlb/hatch_rest_api` (check it first if Hatch changes
something). A parent signs in only in Settings → Home & devices → Hatch;
Kids → Alarms shows a one-line "Connect Hatch in Settings" link (also for
"sign in again") and lists every light once connected. The login is stored in
`hatch_connections` with the password encrypted (AES-256-GCM, key derived from
`SESSION_SECRET` in `lib/hatchCrypto.ts`; rotating that secret just means
reconnecting). `HATCH_EMAIL` / `HATCH_PASSWORD` env vars still work as a
fallback. Things that cost time to learn:

- **Whose light, and changing alarms** (migration 0127 `hatch_light_owners`,
  `lib/hatchLightOwners.ts`, `PUT /api/hatch/lights/:deviceId/owner`,
  `PATCH /api/hatch/lights/:deviceId/alarms/:alarmId`,
  `lib/hatchEditLimits.ts`). A light's id is an HMAC of its MAC
  (`hatchDeviceKey`, SESSION_SECRET); never store or send the MAC (the old
  id was base64 of it). A parent picks whose light it is; the card then
  shows that person, and the School morning start counts a child's light,
  never a parent's (`isKidsLight` in `schoolMorningRules.ts`), falling back
  to the name rule for lights with no owner. Before 0127 owners read as
  empty and saving one answers 503; the merge's `REFS` moves them.
  Only parents (linked parent record) change alarms; never `/api/kiosk`,
  voice or AI (Harper's key acts as the owner). Only `restoreIot`/`V4`/`V5`
  alarms can be changed (on/off, time, days) with the library's
  `routine/v2/editMultiple` plus a `v2/dataVersion` confirm; the original
  Restore needs MQTT and Rest routines have no documented write, so they
  stay read-only ("Use the Hatch app"). Each change re-reads first and is
  refused as "changed meanwhile" (409) if it differs from what the page
  showed, sends one write per field with no retries, one change at a time
  per login, 20 writes a household and 100 server-wide per 10 minutes,
  clears the alarm cache, re-reads to confirm, and records an adults-only
  `alarm.changed` Activity item. The writes were unverified on real
  devices when added; `test/fake-hatch.mjs` (port 5077,
  `FAKE_HATCH_MODE=refuse|down|ignore`) is a fake that applies them.
- Hatch reports failures inside the JSON (`status` not `"success"`, and
  `errorCode: "1001"` = expired session), not just with HTTP codes. At sign-in
  any rejection means "wrong email or password"; a 429 or 5xx never does.
- **Where alarms come from depends on the product code** (`alarmSourceOf`, as
  dahlb/hatch_rest_api): the original Restore (`restore`) only through its own
  `alarm/v1/fetch/<mac>` (data.hatchbaby.com, else prod-sleep.hatchbaby.com;
  `active: false` = deleted, spent one-offs skipped); `restoreIot`/`V4`/`V5`
  also ask `routine/v3` with `types=alarm` when the untyped read has no alarm.
  The model label comes from the product code; Hatch's `marketingName` only
  for a code we don't know (it called an original Restore "Restore 3").
- "Hatch device with no wake-up schedule" is noted at most once an hour per
  device (in memory), on whichever refresh path comes first (the wall
  screen's `hatchFailuresOnly` sink passes it through as `notice`): field
  names, type counts and counts only. For a Restore other than the original
  it also reads routine/v3 `types=alarm`, routine/v2 `types=routine` and
  alarm/v1 once, as `elsewhere` counts; what they find isn't shown yet.
- Schedules come from `routine/v3/fetch` for every other device: Restore models keep
  `alarm` routines; Rest models (e.g. 2nd gen, product `riot`) keep `wake` and
  `sleep` routines (times look like `"2026-01-07 06:45:00"`, days are the same
  bit mask) plus `flex` favourites, which are ignored. Rest lists a bedtime
  more than once (one per sound), so bedtimes are de-duplicated.
- The device list only returns the products you ask for. Ask for what the
  account owns (`member.products`) as well as the built-in list, or a model
  this code doesn't know by name silently disappears.
- Sign-in is cached six hours, alarms five minutes, and a failed sign-in backs
  off fifteen minutes, so a wrong stored password can't loop against Hatch.
  A failed read (signed in, but the device list or member record failed) backs
  off one minute and logs one "Hatch refresh failed" line: `errorClass`,
  Hatch's `errorCode`, `httpStatus`, `step` (sign-in, member, devices,
  routines), `causeCode`, `problem`. Never the email, password, token, MAC or
  a reply body. Callers without a request logger pass `hatchFailuresOnly(logger)`.
- **The device list is asked in steps** (`fetchDevices`): our products plus
  the account's own (`member.products`), then ours only, then one product at
  a time, because Hatch may refuse the whole request over one product it
  doesn't take. Odd entries and a device whose schedules fail are skipped,
  never fatal. The Alarms page gets `problem` (`hatchReadProblem`): only
  `sign_in` (Hatch refused the saved password) shows "Sign in again"; `read`
  says HomeHub is signed in but couldn't read the lights.
- `HATCH_API_URL` points the client at a fake server for local testing and is
  ignored in production. (Port 5060 can't be used: `fetch` blocks it.)
- Tests: `test:hatch-client`, `test:hatch-crypto` (api-server).

## Spotify (wall screen → Music)

A remote for the household's speakers (Spotify Connect); nothing plays in the
page. A household admin connects once in Settings → Music (OAuth
Authorization Code + PKCE, `routes/spotify.ts`); the refresh token is stored
encrypted in `spotify_connections` (same AES-GCM helper as Hatch, its own key
purpose). The screen uses `/api/kiosk/music*` (`lib/kioskMusic.ts`) and never
sees a token. Things to know:

- Env vars: `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`. The redirect URI is
  `SPOTIFY_REDIRECT_URI`, else `HOMEHUB_APP_URL` (or the production URL) +
  `/api/spotify/callback`; Settings shows the exact value. Spotify refuses
  `localhost` redirect URIs, so test locally on `127.0.0.1`.
- The kiosk may only control playback: play/pause/skip/volume/move speaker and
  start one of the household's own playlists. Never add anything that changes
  the account (follow, save, edit playlists).
- Commands need Spotify Premium (403 `PREMIUM_REQUIRED`); reading what's
  playing doesn't. Spotify may rotate refresh tokens, so refreshes run one at
  a time per household and a new token is saved immediately. `invalid_grant`
  sets `needs_reconnect` and stops retrying until a parent reconnects.
- `SPOTIFY_ACCOUNTS_URL` / `SPOTIFY_API_URL` point at a fake Spotify for local
  testing and are ignored in production. Test: `test:spotify-client`.
- Pairing cookies are per host, not per port: two local HomeHub servers on
  `127.0.0.1` with different `KIOSK_PAIRING_KEY`s un-pair each other's screens.
- **How often Spotify is asked** (`MUSIC_POLL` in `lib/kioskMusic.ts`):
  everyone shares one look per household through `getMusicState`. Polling
  passes `{ poll: true }` (10 s playing, 20 s not, 30/60 s when the screen
  says `idle=1`); anything a person is about to act on doesn't. The speaker
  list is its own, slower read. Whatever changes the music calls
  `noteMusicChanged` (`lib/musicChanged.ts`). Don't add a second poller or
  read `/me/player` directly for display.
- **Spotify's limit is per app** (`lib/spotifyLimit.ts`): Retry-After is kept
  in full for every household, in memory. `spotifySession`'s last argument
  says who is asking: `background` (the default) waits, `command` and `search`
  may try carefully. Tries are per household and lane, plus a small
  server-wide cap (12 per 30 s, 6 per household). People's requests working
  for 3 minutes end the limit early, at the slow pace (`spotifyEasingIn`);
  never add a probe. A 429 with reason `RATE_LIMITED` on a command is that
  account's own (held 5 minutes at most) and doesn't stop reads.
  `rate_limited` is never an outage on screen (`calmForScreen`, `limited`).
- **While limited, what's on isn't known.** `getMusicState` then answers with
  `nowPlaying` null, no speakers and `error`, and keeps the last look apart in
  `lastLook`: to show (`calmForScreen` does), never to decide by. No volume
  lowering from it, a Pause is sent anyway, and it never outranks Sonos or
  refuses a Play. `runMusicCommand` keeps it in step for pause, resume,
  volume, shuffle and repeat; every other change drops it through
  `noteMusicChanged`. `spotifyPausedHere`: after HomeHub's own Pause on
  Spotify, the next control goes there while limited.
- **Rotated Spotify tokens** are saved only while the row still holds the
  login the refresh loaded (`version`, the sealed token;
  `lib/spotifyConnection.ts`). A failed save is retried once, then held in
  memory (`unsaved`). Never log or pass on a non-Spotify error's message
  (`plainError`): it can hold the sealed token. Test:
  `test:spotify-connection`.
- **Screens poll through `components/kiosk/musicPolling.ts`** (`useMusicPoll`;
  `noteMusicCommand` after a control or voice). Hourly "Spotify requests" log
  lines carry the counts. Tests: `test:spotify-calm`, web
  `test:kiosk-music-polling`.
- **"This computer"** (the wall screen opened on a signed-in computer,
  `components/music/useWebPlayback.ts`, `routes/spotifyPlayer.ts`; the
  signed-in app's Music page, music bar and its "Play on this computer" were
  removed 2026-12-15, and `/music` redirects to Settings → Music) uses
  Spotify's Web Playback SDK, which needs a
  real access token in the browser. `POST /api/spotify/player/token` gives one
  (about an hour) to approved adults linked to a parent record only, rate
  limited, `no-store`. Whoever holds it can call Spotify's Web API directly
  with every granted scope, skipping HomeHub's checks, so **never add a scope
  that changes the account**. Connections from before the player lack
  `streaming`, `user-read-email`, `user-read-private` (`missingScopes`), and
  Settings asks for a reconnect; the wall screen works either way. The SDK
  script (`sdk.scdn.co`) loads only when someone presses play. Test:
  `test:spotify-player`.
- **Search** (`lib/musicSearch.ts`): the wall screen (`/api/kiosk/music/search`),
  the signed-in player route (`/api/spotify/player/search`) and voice can find and
  play any song, artist, album or playlist (`play-item` command). It needs no
  extra scopes. Searches are limited to 30 a minute per household and
  remembered for two minutes. Spotify's 2026 API caps search at 10 per type,
  dropped artists' top tracks, and shows songs only for the account's own
  playlists; the code is shaped around that.
- **Explicit music is always off** (`FIXED_ALLOW_EXPLICIT` since
  2026-12-15; `kiosk_music_settings` stays, unread). Off means explicit songs
  are left out of search, and albums, artists and playlists start as a list of
  their non-explicit songs, read fresh from Spotify at play time (the screen's
  word is never trusted). Other people's playlists can't be checked, so they
  don't play while it's off. Spotify's Autoplay after the list ends can't be
  filtered; Settings tells parents to turn off explicit content in Spotify
  itself for that. The household's own playlists are filtered the same way,
  other people's playlists are left out of search, and a song without
  Spotify's `explicit` flag counts as explicit.
- **An explicit song asked for plays as its clean version** (owner,
  2026-12-22: "the first response should be to try to play a clean version";
  `findMusic`, `askedExplicitSong`, `isCleanVersionOf` in
  `lib/musicSearch.ts`). Voice "play X", the AI's `play_music` and the Music
  tab's Top result: when the song whose name was said is explicit, its clean
  version plays: not explicit, the same name once "(Clean)", "- Radio Edit",
  "(feat. …)", "(with …)", "Remastered" and the like are set aside (any other
  tag, like "(Live)", is a different song), the same main artist (first
  artist's id), and no karaoke, instrumental, cover, tribute or live-album
  signs the song itself doesn't have. Looked for in the results, then one
  `track:"…" artist:"…"` search (same 30-a-minute limit and memory). Said as
  "Playing the clean version of WAP by Cardi B." (moderated, never an own
  line; it replaces the AI's own confirmation through `sayAsIs`, which only
  the server sets). With none, nothing plays: "That song is explicit, and
  Spotify doesn't have a clean version. Want something else?", and the Music
  tab shows no Top result; a clean one is marked "Clean". An explicit song
  asked for, and any song tapped on the Music tab, never falls back to a
  Sonos Favorite matched by name when the room can't be reached
  (`favoriteMayStandIn`), since a Favorite may be the explicit original. The
  play-time check still refuses anything explicit. Logs: `cleanVersion`
  (found / none / failed / n/a) only. Test: `test:music-clean-version` (fake
  Spotify, `test/fake-spotify.mjs`), `test:sonos-favorites`.
- The Music tab is laid out like Spotify's tablet app, at ordinary sizes
  (the owner found the earlier big one too big; taps are 48 px, not more): a
  Home / Search / Your Library column (a row across the top when narrow),
  the main area (Home's shelves of covers, as many as fit; search; the
  library as rows), and a now-playing bar along the bottom (cover, title,
  back / play / next, volume, the place button) that opens a full
  now-playing view. It never scrolls (no wall-screen tab does): every list
  pages with arrows, sized by measuring. Problems and "Connecting…" are one
  line inside the bar. Search answers as you type (400 ms pause, answers
  remembered two minutes on the screen, Top result from `pickBestResult`). Picking a place moves what's playing (Spotify through
  play + `roomIds`/transfer, Sonos-only music through Sonos move/everywhere);
  with nothing on, it's where the next thing plays. Plays go through the one
  play endpoint with the place's `roomIds` or `deviceId`, so a shared
  play-in-rooms server call can replace it without the screen changing. The
  screen says "Connecting to …" while a room wakes, then the real outcome.
  Recently played needs `user-read-recently-played` (read-only, not granted
  today, so not shown).
- **From a cold start** (nothing playing, no place picked yet) a tap plays on
  the place picked last, else the household's default place (Settings →
  Voice, `defaultPlace` on `/api/kiosk/music`), else asks "Where should it
  play?". Places Spotify can play on now (its speakers, and Sonos rooms it
  lists, itself or as a group's leader) come first, marked "Ready". A room
  that answers `spotify_not_found` is shown last, never picked by itself,
  for half an hour or until Spotify lists it again; the problem line is one
  short sentence plus the fix, with "Play on …" buttons for places that work.
  Sport Court failing in production is a Spotify account question (see
  `/api/sonos/check`), not something the screen can fix.
- **Whose playlists** (Settings → Music → Whose playlists,
  `spotify_playlist_tags`, migration 0063, `lib/playlistTags.ts`): a household
  admin tags each household playlist with family members; the Music tab then
  has "Holden's", "Daphne's"… chips on Home and Your Library. Stored only in HomeHub, never written
  to Spotify; the wall screen gets first names only. Before the migration
  runs there are simply no tags.
- **Playlists from other accounts** (Settings → Music → Playlists,
  `household_playlists`, migration 0086, `lib/householdPlaylists.ts`): an admin
  adds a playlist by pasting its link (or searching) from any Spotify account
  that shows it (public or collaborative; a private one answers "hidden" with
  how to share it), marks it Family, gives it up to 5 spoken names ("Emily's
  workout", "dinner music") and orders the list. Added ones join the kiosk's
  allow-list in `loadPlaylists`; nothing is written to Spotify. Voice matches
  spoken names and whose it is before searching ("play Emily's workout
  playlist", "play my dinner music"; two matches ask which). **With explicit
  music off, another account's playlist plays only if Spotify shows HomeHub
  its songs** (`songs_visible`, e.g. HomeHub's account is a collaborator);
  otherwise `cant_filter`, and Settings says so. The relay plays such
  playlists as track links, so the Sonos-linked account needn't own them. The
  owner's Spotify name is shown in Settings only, never on the screen. Until
  0086 is applied, the list is just the account's own playlists. The 40 cap
  counts added ones only; playlist names are cut to 60 characters when spoken.
- Voice: "play X" plays a household playlist if the name matches one,
  otherwise the best search result ("the album…", "songs by…", "the song…"
  pick the kind). The AI's `play_music` tool becomes the same action. Test:
  `test:music-search`.

## ESPN fantasy (wall screen → Teams)

The kids' ESPN fantasy teams, read-only (`lib/espnFantasy.ts`,
`lib/espnFantasyLeagues.ts`, `routes/fantasy.ts`, `routes/kioskFantasy.ts`,
`components/kiosk/KioskFantasy.tsx`, `components/settings/WallScreenFantasySection.tsx`).
In Settings → Fantasy teams a household admin signs in with the household's
ESPN account, presses "Find my leagues" (or pastes a league's link), and picks
which team is whose (`espn_accounts`, `espn_fantasy_leagues`,
`espn_fantasy_teams`, migration 0052). The Teams tab appears only once a team
is picked, and Talk answers "how's Liam's team doing?". Things to know:

- **Several kids in one league.** "Find my leagues" lists each team (not each
  league once) with a "Whose team?" button, and adding a league that's
  already added answers `{alreadyAdded, suggestedTeamId}` rather than an
  error. `/fantasy/<sport>/…` links parse too. A private league the one ESPN
  login isn't in can't be added: a second login is the owner's decision and
  a security review.
- **One ESPN account per household.** The kids' leagues are private and all
  their teams sit under one ESPN account, so HomeHub stores that account's
  `espn_s2` and `SWID` cookies and uses them for every league.
  They are a full ESPN login: encrypted (`ESPN_LOGIN_PURPOSE` in
  `hatchCrypto`), write-only (no response includes them, even masked; Settings
  shows only Connected / needs reconnect), never logged (routes log only an
  error's name and code), sent only in the Cookie header to ESPN's hosts, and
  hashed into the cache key so one login's data is never served to another
  household. Public leagues work without an account.
- **Expiry.** `espn_s2` lasts about a year, or until the ESPN password
  changes. When a league refuses it (401, a JSON 403, or a league with no
  teams) and ESPN's fan profile refuses it too, `needs_reconnect` is set and
  the login is never sent again until a parent signs in again. A league
  alone saying no just means the account isn't in that league, and an HTML
  403 is ESPN's edge filtering (an outage), so neither locks the account. The wall screen then says "Ask a parent to reconnect
  ESPN" (public leagues keep working); Settings says what to do.
- **Sign in with ESPN** (`lib/espnSignIn.ts`, `POST /api/fantasy/account/sign-in`).
  The parent types the ESPN email and password; the server calls Disney's
  sign-in once (`registerdisney.go.com/jgc/v8/client/ESPN-ONESITE.WEB-PROD/`
  `api-key`, then `guest/login`) and keeps only the `s2` and `profile.swid`
  it returns. The password is never stored or logged; only the outcome and
  Disney's error code names are logged. Disney guards this with bot checks:
  when it wants a captcha, a one-time code, or answers with a web page,
  HomeHub does **not** try to get around it. It says so, opens the
  copy-from-browser steps (still in Settings as the fallback), and pauses that
  household's sign-ins for an hour. Three wrong passwords in an hour pause it
  too, and there are 5 tries per household and 30 server-wide per hour, so
  HomeHub can never get the family's account locked. The sign-in form has no
  `<form>` and uses `autocomplete="new-password"`, so a browser never fills
  in the parent's HomeHub login there. Unverified against a real account
  (Disney answered a made-up account with `AUTHORIZATION_CREDENTIALS`, not a
  captcha, on 2026-12-11). `ESPN_SIGN_IN_URL` points at the fake outside
  production.
- **Sports:** football (`ffl`) and baseball (`flb`), what the kids play.
  Baseball scores day by day inside a weekly matchup (the scoring period is
  today, the matchup period the week; "still to play" means today's games),
  and a league can be head-to-head points, head-to-head categories (the score
  is categories won, `cumulativeScore`) or rotisserie (no matchups, just
  standings), from `settings.scoringSettings.scoringType`. Baseball's season
  is the calendar year, but January and February still show last year's, and
  until a league renews for spring this year's 404 falls back to last
  season's final standings ("Baseball starts again in the spring"). Its
  lineup-slot ids follow the community espn-api library and are unverified
  against a real league. Basketball parses but isn't shown.
- **Playoffs and season over:** ESPN's `playoffTierType` tells the bracket
  (`WINNERS_BRACKET`) from consolation games; a team with no game after the
  regular season (`scheduleSettings.matchupPeriodCount`) is out, not on a
  bye. Football's label uses the NFL week (`scoringPeriodId`), which stays
  right through two-week playoff rounds. Once ESPN marks a season inactive,
  the screen shows the final standing, not the last matchup's result.
- **When ESPN says no, the log says why.** Every failed ESPN request carries
  a reason (`timeout`, `network`, `redirect`, `http_error`, `blocked_page`,
  `too_large`, `not_json`…), ESPN's status code and which request it was
  (`league`, `matchups`, `fan profile`). The Settings routes log those as
  `espnStatus` / `espnStep` / `espnReason`, never cookies, bodies or league
  ids. A redirect or a 4xx other than 401/403/404 is `refused` ("ESPN turned
  down the request"), 429/5xx/timeouts are `unavailable` ("ESPN isn't
  answering"). If only the matchups request fails, the league still loads
  with its teams and standings (`matchupsMissing`) and is retried a minute
  later. A finished season (`status.isActive === false`) doesn't ask for
  matchups at all.
- ESPN has no official API. Leagues come from
  `lm-api-reads.fantasy.espn.com/apis/v3/games/{sport}/seasons/{year}/segments/0/leagues/{id}`
  (not `/apps/fantasy/…`, which answers with an HTML 403 that looks like a
  block) (views `mSettings`+`mTeam`+`mStatus`, then `mMatchupScore`+`mScoreboard` for
  this week with an `X-Fantasy-Filter` header), kickoff times from the pro
  schedule (`/seasons/{year}?view=proTeamSchedules_wl`), and "Find my
  leagues" from the fan profile (`fan.api.espn.com/apis/v2/fans/{SWID}`,
  `preferences[].metaData.entry`: `gameId` 1 football, 2 baseball,
  3 basketball). Parse defensively; if ESPN changes shape, the community
  library `cwendt94/espn-api` is the place to check. If the fan API stops
  working, pasting a link still does.
- Only GETs, redirects not followed, 3 MB cap. Nothing anywhere changes a
  lineup or a league; never add that.
- Football (`ffl`) only so far. `sport` is a parameter everywhere and
  basketball/baseball leagues are found and parsed, but they need their own
  lineup-slot maps and a different idea of "this week" (daily scoring
  periods) first.
- The season is worked out from today's date (`currentSeason`; football's
  2026 season runs into January 2027), not from the pasted link.
- Cached about a minute while a starter's game is on, otherwise until the next
  kickoff (at most 10 minutes). Failures back off (30 s doubling to 15 min;
  private/not found/refused wait the full 15) and the last good data is shown
  for a day, marked stale. "Playing" is a guess from kickoff time (4 hours).
  Calls that skip the cache (connect, add, find) are limited to 10 per
  household per 10 minutes.
- The wall screen and voice never see owners' names or the login. Team names
  are chosen by league members, so the free spoken answer
  (`fantasySpokenReply`) never reads them aloud; the AI gets them as quoted
  household data, and what it says goes through moderation as usual.
- `ESPN_FANTASY_API_URL` points both ESPN hosts at a fake ESPN for local work
  (`node artifacts/api-server/scripts/fake-espn.mjs`, port 5070; connect the
  account `FAKE_LOGIN` from `test/fakeEspn.mjs`; league 111111 is public,
  222222 private; `FAKE_ESPN_MODE_FILE` switches it to "expired", "down"…).
  Ignored in production. Test: `test:espn-fantasy`.

## Sonos (wall screen → Music → Rooms)

Sonos decides *where* music plays (which rooms are grouped, each group's
volume); Spotify still decides *what* plays. It uses the official cloud
Sonos Control API, not the speakers' local network API, because the server
is on Railway. A household admin connects once in Settings → Music →
Sonos speakers (OAuth authorization code; Sonos documents no PKCE;
`routes/sonos.ts`). The refresh token is stored encrypted in
`sonos_connections` (migration 0051, AES-GCM purpose `sonos-refresh-token-v1`)
with the Sonos household id. The screen uses `/api/kiosk/sonos*`
(`routes/kioskSonos.ts`, `lib/kioskSonos.ts`) and never sees a token.
Things to know:

- Env vars: `SONOS_CLIENT_ID` (the integration's key) and
  `SONOS_CLIENT_SECRET`. The redirect URI is `SONOS_REDIRECT_URI`, else
  `HOMEHUB_APP_URL` (or the production URL) + `/api/sonos/callback`; Settings
  shows the exact value. Sonos requires a public **https** redirect URI, so a
  real connection can't be made from localhost.
- The only scope is `playback-control-all`. The kiosk may only play, pause,
  skip, set group volume, and regroup (add/remove a room, everywhere, move).
  Never add favorites/playlists/settings calls or anything account-changing.
- The screen names rooms by **player id**; group ids change on every
  regroup, so the server looks up the room's current group right before each
  command and retries once on 404 `ERROR_GROUP_CHANGED`. "Move" is one
  `modifyGroupMembers` (add the target, remove the rest); Sonos adds before
  removing and hands the music on if the coordinator leaves.
- Starting Spotify on a room uses **Spotify Connect**: the Spotify device whose
  name matches the group coordinator's room name (`type: Speaker` preferred),
  then `PUT /me/player`. Chosen over Sonos `loadFavorite` because it plays
  anything Spotify can (search, playlists) without parents curating Sonos
  favorites. If Spotify can't see that speaker, the screen says so.
- Access tokens last 24 hours, refresh tokens a year. Refreshes run one at a
  time per household, a rotated token is saved immediately, a reconnect bumps
  a generation so an in-flight refresh can't overwrite it, and an
  `invalid_grant` (or a fresh token refused again) sets `needs_reconnect`.
  A Sonos outage is held 20 s between polls; a 429 pauses calls.
- Don't log raw errors in these routes: a database error's message holds the
  values it tried to save, including the encrypted token.
- Voice: `lib/voiceSonos.ts` turns "play it everywhere", "add the kitchen",
  "play this in the basement", "turn the kitchen down", "stop the music
  upstairs" into the same kiosk commands. A phrase only counts when it names
  rooms that exist ("upstairs" means every room with that word in its name).
- **Places** (`lib/musicPlaces.ts`): one resolver for "where" by voice and
  touch, over Sonos rooms and Spotify Connect speakers (Echos, phones…),
  loose about case, "the", plurals and small typos; a Sonos room wins a tie.
  "Play X in the sport court (and kitchen)" groups exactly those rooms, led by
  one Spotify lists, then plays with that `device_id`
  (`readyRoomsForSpotify`, `lib/voicePlaces.ts`). Spotify is checked before
  regrouping, so a room it can't see is left alone. The Music tab sends
  `roomIds` on play/play-item, asks "Where should it play?" only when it isn't
  clear, and remembers the last place in localStorage. Sonos's Control API
  has no documented way to load Spotify content by id, so Spotify Connect is
  the only route. Test: `test:music-places`.
- **Misheard names** ("Sporkord" for Sport Court, "holey's" for Hailey's): the
  transcription prompt lists the household's rooms, speakers, playlists and
  first names (`lib/voiceVocabulary.ts`, filled from the Music tab's own
  polling, never logged). When spelling finds nothing, `lib/soundAlike.ts`
  compares a rough sound key plus spelling, run together; a clear winner
  plays, two close ones get "Did you mean A or B?". A numbered room ("Sport
  Court 2") only wins when the number was said. Playlists guess loosely only
  when "playlist" was said, so a real Spotify search isn't taken over.
- `SONOS_LOGIN_URL` / `SONOS_API_URL` point at a fake Sonos for local testing
  and are ignored in production: `node artifacts/api-server/test/fake-sonos.mjs`
  serves one on port 5071 (connecting "signs in" at once). Tests:
  `test:sonos-client`, `test:voice-sonos`.
- **One play path** (`lib/playInRooms.ts` `playIn`) for the Music tab
  and voice, so they behave the same. The
  play's checks (limit, explicit) run alongside Sonos's groups and Spotify's
  device list; nothing regroups unless they pass, and rooms already grouped
  exactly aren't regrouped. Keep new room plays on it rather than calling
  `readyRoomsForSpotify` + `runMusicCommand` again.
- **Pause, play, skip and volume follow the music** (`lib/musicControl.ts`,
  `controlPlayback`, used by the Music tab's buttons and voice): a Sonos group
  that's playing gets them through Sonos's own playback control, unless
  Spotify is playing on a speaker that isn't a Sonos room (a phone, a TV).
  Music started from the Sonos app (Spotify inside Sonos, radio) isn't
  Spotify Connect: Spotify can keep reporting an old or restricted session
  whose pause "works" and changes nothing (the owner's "pauses for a second,
  then keeps playing", 2026-12-12). The screen shows paused only once the
  server says it worked, and failures log `{ action, problem }` codes only.
  Test: `test:music-control`.
- **A Pause or Play sticks** (`lib/playbackHold.ts`, `components/kiosk/musicHold.ts`;
  AJ's "pressed pause and it started playing again", 2026-12-15). Every
  reading lags: the relay's report (laid over the cloud's, 5-15 s apart; a
  Pause through the Sonos cloud isn't seen by it), Spotify noticing its own
  pause, a poll that left before the tap. So once a Sonos or Spotify
  pause/play worked, the server reports that state for that group (by its
  rooms) or Spotify for 8 s and corrects the relay's stored report; the
  screen spins until the answer, then holds it 6 s against late polls. After
  that the speakers are believed again. A stale read held over logs once as
  `event: "playback_hold"` with `source` (sonos_cloud / relay / spotify);
  `music_control` lines carry `relay` (the group had a fresh relay report).
  Nothing automatic plays over a Pause: `keepRoomsReady` only touches idle
  rooms (a transfer onto a paused room could replace or restart its music),
  and voice doesn't put back music someone paused during the conversation
  (`pausedHereSince`). Tests: `test:music-control`, `test:sonos-ready`,
  `test:kiosk-music-hold` (web).
- **Grouped rooms**: Spotify lists a Sonos group only under the room leading
  it ("Kitchen + 1"). A room grouped under another is reached through that
  leader, which leaves the group once the music plays (`how: "group"`).
- **The Sonos relay (wall screen app)** is the dependable route: the cloud
  can't start Spotify on an idle Sonos room, but a speaker on the home network
  plays a Spotify link itself (UPnP `AddURIToQueue`, as SoCo/Home Assistant do),
  as the Spotify account added in the Sonos app (UPnP 800 = not added).
  `artifacts/wall-screen-android` is the tablet app: the kiosk WebView plus
  `RelayService`, which long-polls `POST /api/relay/poll` with a relay token
  (`routes/sonosRelayDevice.ts`, mounted before the household check) and runs
  only play (spotify: links) / pause / resume / next / previous / volume for
  rooms it found itself. A parent pairs it with an 8-character code from
  Settings → Music → Sonos speakers → Sonos relay (`sonos_relays`, migration 0079; code
  and token stored as SHA-256 only). `playIn` prefers it when it's connected
  and found the rooms (`how: "relay"`); it falls back to the cloud only when
  the play never reached the relay (`relay_offline` / `relay_not_sent`),
  never after a timeout (no double play). Room names said on screen come from
  the Sonos account, not the relay, except while the Sonos cloud is busy or
  down and no rooms are cached: then the wall screen and voice use the
  relay's rooms as places (cleaned in `cleanRelayRooms`: no markup, links or
  addresses; project manager approved 2026-12-14, PR #200). Sonos reads are
  shared per household for 12 s and a 429 pauses the household for its
  Retry-After (`test:sonos-state-limits`); a stored Sonos system counts as
  gone only after two looks 3+ minutes apart (#201). The APK's release key lives outside git
  (`~/.homehub-keys/` on the owner's Mac, GitHub secrets
  `WALL_APP_KEYSTORE_B64` / `_PASSWORD`): this repo is public. Tests:
  `test:sonos-relay`, `test:sonos-ready`.
- **What the relay is playing** (`lib/sonosRelayNowPlaying.ts`): music queued
  over the home network has no title in the Sonos cloud's metadata (the queue
  items carry none), so Now Playing used to stay empty. The relay reports each
  group leader's state, track link, title/artist/album, position and play mode
  (`POST /api/relay/state`, at most every 2 s, every 5 s while playing) and
  `getSonosState` merges it in, so the Music tab, its controls and anything
  using `useSonosRooms` see it. The report is untrusted text from a device on
  the Wi-Fi: cleaned and capped, and its art link is never used; title and
  cover come from Spotify's own `/tracks/{id}` for the track id in the link
  (12 new lookups a minute per household, cover only from `i.scdn.co`).
  Reports older than 40 s are ignored.
- **Shuffle and repeat** (Music tab buttons, voice): through
  `controlPlayback` like pause, so a Sonos group gets Sonos's `playMode`
  and Spotify gets `/me/player/shuffle` / `repeat` (off / all / one). The
  buttons show the real state (Sonos `/playback`, Spotify's
  `shuffle_state` / `repeat_state`, the relay's play mode) and only change
  when the command worked. Repeat goes off → this song → all → off, and both
  buttons are on the gym's bar at the M8's size. A shuffle play (`shuffle: true` on play /
  play-item, a Shuffle button on Your Library rows) shuffles the song list,
  or starts a playlist at a random song and turns shuffle on; the relay gets
  the flag and sets `SHUFFLE_NOREPEAT` on the group. Test:
  `test:relay-now-playing`.
- **Helper rooms**: a room Spotify doesn't list at all is reached through any
  Sonos room it does list that is idle (never playing or paused; never one
  lent to another play at the same moment) (`how: "helper"`): the helper is
  muted, Spotify plays there, the room asked for joins, the helper leaves and
  only then is unmuted (`releaseHelper`, also run if the play fails). If the
  music didn't stay, nothing is restarted; it's logged as `helper_handoff`
  (`kept_playing` / `paused` / `stopped` / `failed`), so check Railway for
  which happens on real speakers. There is no Sonos or Spotify cloud API that loads a
  Spotify link onto a room Spotify can't see; only Sonos Favorites and Sonos
  playlists start music on any room (researched 2026-12-11). Never for the
  gym screen's plays (`wake: false`): it shows the Fix line instead.
- **Idle rooms drop out of Spotify Connect.** Every Spotify device list the
  server reads remembers each speaker's id (`lib/spotifySpeakerMemory.ts`,
  saved in `spotify_speakers`, migration 0061, so a deploy doesn't forget
  them; memory only until it's applied). A room Spotify no longer lists is reached by, in order: a
  transfer to its old id (only when nothing plays on another device), then
  waking it with a favorite (Spotify, else a Sonos playlist, else a station;
  stopped again if it doesn't help); the gym screen's plays skip both steps
  (`wake: false`). The wall screen's Sonos poll also keeps
  the room HomeHub last played in ready (`keepRoomsReady`, every 5 minutes at
  most, for an hour after that play): a paused transfer to its old id, only
  when nothing at all is the current Spotify speaker and the room isn't playing
  something else; one refusal stops it until the next play. Voice "move it",
  "add the kitchen" and "everywhere" never take Spotify off a phone or car
  that's playing; they say where it's playing instead.
- **A room Spotify can't reach**: Settings → Music → Sonos speakers checks by
  itself (`SonosSpotifyCheck`, from `/api/sonos/check`'s `diagnosis`): HomeHub's
  Spotify account, each room as Ready / Plays through X / Not set up, the
  likely cause in one sentence and the one-time steps (`sonosFixSteps`), as a
  calm "Setup tip" (rooms not set up get a muted circle, not amber) whose
  Hide sticks per person (suggestion dismissal id `sonos-spotify-tip`,
  `TIP_IDS`). The wall screen never says "can't reach": it shows a calm amber line, "Play on…"
  buttons for places that work (it never plays somewhere else by itself, so
  no noise in an empty room) and "Fix Sport Court" (`KioskSonosFix`, words
  only). The raw `/api/sonos/check` JSON is still there for tracing.
- **Outcomes are logged** as "Sonos speakers for Spotify" (`event`
  play_in_rooms / wake_failed / keep_ready / sonos_favorites, outcome, counts,
  ms; never names). Check those in Railway to see which case happens on real speakers.
  Test: `test:sonos-ready`.
- Not verified on real speakers yet: the playbackMetadata field names, how
  Sonos hands over when the coordinator leaves a group, whether Spotify takes
  a transfer to an idle room's old id, and whether a station or Sonos
  playlist makes Spotify list a room.

## Thermostats (ecobee at Home, Honeywell at the cabin)

Settings → Thermostats connects each provider (household
admin) and lists every thermostat; Home shows the same tiles once one is
connected (ecobee first, then the cabin). Family accounts only: a cleaner gets nothing, since a vacation
hold or heat turned down says a house is empty. The wall screen shows a
glance and, with the exit PIN, changes setpoints (below). `GET /api/thermostats`
(`lib/thermostats.ts`) merges providers, each failing on its own. Things to
know:

- **ecobee is unofficial.** ecobee stopped issuing developer keys in 2024, so
  `lib/ecobeeClient.ts` signs in the way ecobee.com does, as Home Assistant's
  `python-ecobee-api` does: ecobee's Auth0 Universal Login
  (`auth.ecobee.com`, email step, then password step, then an optional
  authenticator or text code), ecobee's public web client id, PKCE, and a code
  delivered to `www.ecobee.com/home/authCallback` that is read from the
  redirect and never fetched. It asks only for `smartRead` (ecobee's site asks
  for write and personal-data scopes too). The password is used once and never
  stored; only the refresh token is kept (`ecobee_connections`, migration
  0056, purpose `ecobee-refresh-token-v1`). A changed password or an expired
  token means typing the password again. Push and email two-step methods
  aren't supported. If ecobee changes its login page or adds a robot check,
  connecting fails with `login_changed`: compare with the current
  python-ecobee-api before changing anything, and never try to get around a
  robot check. It asks for `smartWrite` too only when the admin ticks "Allow
  changing the temperature" (stored as `allow_changes`, migration 0084); a
  token is treated as writable only if that is set *and* ecobee granted
  `smartWrite`. Sign-in attempts are capped at 5 per household and 20 for the
  server per 15 minutes, plus 6 wrong passwords or codes per household per
  day: ecobee's Auth0 blocks an account from an address after about 10
  failures, and all of HomeHub's sign-ins come from one address. Auth0 may
  grant more than it asked for; that's logged as `extraScopes` and Settings
  says so, but HomeHub only uses what it asked for.
- ecobee temperatures are tenths of a °F; `-5002` means unknown. API errors
  come back as HTTP 500 with `status.code` (14 = expired token). Readings are
  filed under "Home"; the request never includes addresses (`includeLocation`).
  `ECOBEE_AUTH_URL` / `ECOBEE_API_URL` point at a fake ecobee for tests and
  are ignored in production. Test: `test:ecobee-client`.
- **Honeywell Home = Resideo's official consumer API**
  (`lib/honeywellClient.ts`, `routes/honeywell.ts`). OAuth Authorization Code
  at `api.honeywellhome.com/oauth2/authorize` (with `appSelect=1`), token
  calls with HTTP Basic (consumer key:secret), and the consumer key also goes
  as `apikey` on every API call. Access tokens last about 30 minutes;
  `expires_in` comes back as a string. Readings come from `GET /v2/locations`.
  It covers Lyric, T5, T6, T9 and T10 models; older Total Connect Comfort
  thermostats aren't on this API.
- Env vars: `HONEYWELL_CONSUMER_KEY`, `HONEYWELL_CONSUMER_SECRET`. The callback
  URL is `HONEYWELL_REDIRECT_URI`, else `HOMEHUB_APP_URL` (or the production
  URL) + `/api/honeywell/callback`; Settings shows the exact value.
- The refresh token is stored encrypted in `honeywell_connections`
  (migration 0055, key purpose `honeywell-refresh-token-v1`). Refreshes run
  one at a time per household and a rotated token is saved right away; a
  reconnect or disconnect bumps a generation, and the write-backs only touch
  the row they loaded, so an in-flight refresh can't undo it. A
  refused refresh (400/401) sets `needs_reconnect`, and nothing more is sent
  until a parent reconnects; outages never discard the login.
- Resideo asks for polling no more often than every 5 minutes, so readings
  are cached 5 minutes (failures 1 minute, last good readings kept and shown
  with their age). Readings never include device ids (they contain the MAC),
  location ids or addresses. Logs get a short reason code, never the error.
- `HONEYWELL_API_URL` points the client at a fake Resideo for local testing
  and is ignored in production. Test: `test:honeywell-client` (a real local
  HTTP fake server).
- **Changing the temperature** (`POST /api/thermostats/change`,
  `changeThermostat` in `lib/thermostats.ts`, limits in
  `lib/thermostatLimits.ts`): parents only (admins and linked adults), in the
  signed-in app, or at the wall screen with the exit PIN (below). Never by
  voice. Only setpoints, **never the mode** (nobody
  can turn the cabin's heat off from HomeHub), within heat 50–80°F and cool
  62–88°F (10–27 / 17–31°C) narrowed by the device's own range, heat only in
  heat/auto, cool only in cool/auto, and auto keeps its gap. A change is a
  hold until the next scheduled period (Honeywell `TemporaryHold`, sent with
  the device's other writable `changeableValues`; ecobee `setHold`
  `nextTransition`, both setpoints in tenths of °F); "Back to the schedule"
  is Honeywell `NoHold` / ecobee `resumeProgram`. The browser names a
  thermostat by an HMAC key (SESSION_SECRET), never a device id. Limited to
  20 changes per household and 200 per server every 10 minutes
  (`THERMOSTAT_CHANGE_LIMITS`, shared by the app and the wall screen). Each
  change
  re-reads that provider first (Honeywell's write sends the mode back, and
  ecobee's sends both setpoints), and is refused with `mode_changed` if the
  mode moved since the app's reading, so a stale cache can never undo a change
  made at the thermostat. **Apply migration 0084 before deploying**: the
  ecobee store selects `allow_changes`, so without it every ecobee read fails.
- **Wall screen glance** (`GET /api/kiosk/thermostats`,
  `routes/kioskThermostats.ts`, `kioskThermostats` in
  `lib/thermostatAlerts.ts`, `components/kiosk/KioskThermostats.tsx`): served
  from the server's cache only (`cachedThermostatEntries`), so a paired screen
  polling never causes a call to ecobee or Resideo; the alert check keeps the
  cache warm. Names, places, temperatures, setpoints, mode, what's running,
  humidity and alerts only: no ids, tokens or limits, at most 8. The Home
  tile (`KioskThermostatTile.tsx`, a dark thermostat-display look, no ecobee
  assets) shows only the "main" one, picked in Settings → Thermostats
  (`thermostat_settings.show_on_wall`), else the first at Home: big
  temperature, humidity under it, one status line; a tap opens the view
  (`KioskThermostatPanel.tsx`) with every thermostat named.
- **Changing it at the wall screen** (owner's yes and security review,
  2026-12-15; `lib/kioskThermostatChange.ts`,
  `routes/kioskThermostatChange.ts`, `KioskThermostatPin.tsx`): − / + then
  Set, then the exit PIN, sent with the change as `POST
  /api/kiosk/thermostats/change` `{key, heat|cool|resume, pin}` and checked
  in that request (`checkExitPin`: Exit's misses and lock). Order: a rate of
  8 a minute per household, the PIN, the wall's own 30 a day per household
  (`WALL_CHANGES_PER_DAY`, memory), the shared 20/200 per 10 minutes, then the
  app's own `changeThermostat` (ranges, never the mode, a hold, "Back to
  schedule" while one is on, the `mode_changed` re-read). No server-wide cap
  before the PIN, so one screen can't use it up for every household. Only
  while an exit PIN is set does `/api/kiosk/thermostats` add each one's opaque
  `key` and `control` (ranges, step, held), and only for a fresh reading;
  without a PIN the view says to use the app. Each change is an adults-only
  `thermostat.changed` Activity item. Voice files never import this module,
  so voice and the AI get no key and keep their fixed refusal.
  `test:thermostat-control` allows exactly this one kiosk route to reach
  `changeThermostat` and checks the PIN is never logged; web
  `test:kiosk-thermostat-control` covers stepping and the auto gap.
- **Voice reads the glance**: the same cached one (`lib/voiceThermostats.ts`,
  AJ's yes
  2026-12-15): "is the cabin cold?", "how warm is the house?" are a free
  pattern (topic `thermostats`), and the AI has a `household_info` topic
  `thermostats`. Asking to change one gets a fixed refusal.
  `test:thermostat-alerts` allows only `kioskThermostats` in six voice files.
- **Alerts** (`lib/thermostatAlerts.ts`, migration 0087: `thermostat_settings`,
  `thermostat_alerts`): per thermostat, below a low or above a high limit
  (defaults 55°F / 82°F, stored in °F) or not reporting for 4 hours. A timer
  started in `index.ts` checks connected households every 10 minutes through
  the normal cache (so providers are still asked at most every 5 minutes) and
  backs off to hourly while a provider fails. An alert is raised once (one
  active row per thermostat and kind) and clears as soon as the reading is
  back inside the limit (owner, 2026-12-13: every alert goes away once things
  are normal). Anti-flapping is on the raising side instead: for 45 minutes
  after a clear (`REARM_MS`), the same kind comes back only 2°F past the
  limit. The banner and the wall screen also drop a stored alert the cached
  reading already shows is over (`stillHappening`), so a clear shows within
  the 5-minute reading cache, not the 10-minute check. "Not reporting" is tracked in memory, so a restart restarts that
  4-hour clock. Alerts show as a banner on Home (`GET /api/thermostats/alerts`,
  parents only), in Home → Activity (`thermostat.*` kinds, adults only), and on the
  wall screen as temperature plus thermostat name. Parents get a phone push
  when one is raised (even in quiet hours) and when it clears (see Phone
  alerts). A provider that stops accepting
  HomeHub's sign-in raises a "sign-in" offline alert at once and keeps its
  thermostats' alerts up until a parent reconnects, so watching the cabin
  never stops silently. Test: `test:thermostat-alerts`.

## Roborock (the robot vacuum: Home and Homie)

Settings → Home & devices → Roborock connects the family's Roborock account
(household admin), Home shows each vacuum for parents (what it's doing,
battery, last cleaned; Start/Resume, Pause, Send home, Clean a room), and
Homie can start it, clean rooms, pause it, send it home and say how it's
doing (AJ's ask, 2026-12-18). `lib/roborockClient.ts`,
`lib/roborockProtocol.ts`, `lib/roborockMqtt.ts`, `lib/roborockConnection.ts`,
`lib/vacuums.ts`, `lib/vacuumState.ts`, `lib/voiceVacuum.ts`,
`routes/roborock.ts`; web `components/vacuum/Vacuums.tsx`,
`components/settings/RoborockSection.tsx`; migration 0139.

- **Unofficial**: a port of python-roborock (Apache-2.0, Home Assistant's
  library; check it first when something breaks). Sign-in is the app's email
  code: `getUrlByEmail` (the region), `api/v4/email/code/send`, then
  `api/v3/key/sign` + `api/v4/auth/email/login/code`. No password is ever
  asked for. The code is never stored or logged; the email waits in memory
  (10 minutes) between the two steps. Stored, sealed with purpose
  `roborock-login-v1` in `roborock_connections`: Roborock's token, the
  `rriot` keys, each vacuum's id and local key, and the home's room names.
  A captcha or robot check stops the sign-in (`robot_check`), never worked
  around. Limits: 5 steps per household and 20 server-wide per 15 minutes,
  6 wrong codes or emails per household a day, python-roborock's own pace
  server-wide, home-data reads 5 an hour and 40 a day per household.
- **Roborock refusing codes** (`roborockCodeHold` in `lib/roborockClient.ts`):
  after a 9002 ("too many codes"), Roborock's own HTTP 429
  (`too_many_requests`, not HomeHub's `rate_limited`) or a robot check when
  a code is asked for or used (`code/send`, `login/code`; never
  `getUrlByEmail`), HomeHub sends Roborock no sign-in request at all,
  server-wide, in memory (a deploy resets it): 2 hours, doubled by each
  refusal after a hold ends, up to a day; a 3011 (no more code emails today)
  holds a day. A refusal that was already on its way leaves the hold as it
  is. A code sent successfully clears an older hold (and the doubling),
  never one that began while it was on its way. It's checked before
  anything is sent and before the pace spends a slot (and again just before
  each call), and the routes check it before the household's own limits, so
  pressing Connect meanwhile spends nothing. The refusal and
  `GET /api/roborock/connection` (admins only; other parents get null) carry
  `codeHold {problem, until}`, `until` rounded up to the minute; Settings
  says when to try once more in local time and keeps Connect disabled until
  then. The 2026-12-24 9002 came on the first try, so it may be Roborock
  refusing Railway's shared address (python-roborock issue 360): never try
  to get around it (no other servers, proxies or addresses). The sign-in log
  adds `holdMinutes`; `outcome: "held"` means nothing was sent.
- **Cloud MQTT, not the local network** (the server is on Railway): a small
  MQTT v5 client, V1 "1.0" frames (AES-128-ECB per message, CRC32). Only
  `.roborock.com` over https/ssl in production; `ROBOROCK_IOT_URL` is ignored
  there. Only V1 vacuums are controlled (S series, Q5/Q7 Max/Q8 Max, Qrevo,
  most Saros); A01 (Dyad, Zeo), B01 (newer Q7/Q10) and L01 show "can't
  control this model yet" and are never sent anything. The wall-screen app's
  relay could do local control later; not built.
- **The code is the limit** (the token has full account access): the only
  methods are `get_status`, `get_room_mapping`, `get_clean_summary`,
  `app_start`, `resume_segment_clean`, `resume_zoned_clean`, `app_pause`,
  `app_charge`, `app_segment_clean` (`VACUUM_COMMANDS`). Never the map
  (it shows the house's layout), camera, settings, schedules, do-not-disturb,
  firmware, the account or driving it; `test:roborock-client` fails if any
  other command or such a word appears. Start on a paused room or zone clean
  carries on with it, like the app's play button.
- **Reading**: status at most every 30 s per household (rooms and the clean
  summary every 10 minutes), one shared read; Home asks every 30 s only while
  it's open and showing, and voice uses the same cache. Browsers name a
  vacuum by an HMAC key (SESSION_SECRET), never its id. A refused login
  (2010, 401) sets `needs_reconnect` and nothing more is sent until a parent
  reconnects (Connections health: "Roborock"). The broker's 135 may be
  Roborock's rate limit: back off 30 minutes and check the login with
  `getHomeDetail` before marking it. No PINGRESP within 1.5x the keepalive
  fails the MQTT client; a vacuum not answering drops the session (at most
  once per 5 minutes per household).
- **Voice** (wall screen): free patterns ("start the vacuum", "vacuum the
  kitchen", "pause/stop the vacuum", "send the vacuum home", "is the vacuum
  done"), rooms matched loosely against the vacuum's own room names; "vacuum
  the X" alone needs X to be a known room and isn't taken for "I need to
  vacuum…" or a chore checked off. The vacuum's name counts as a cue unless a
  family member, pet, Sonos room, Spotify speaker or the last music place
  shares it ("stop upstairs" stays music's). The AI's `vacuum` tool (start,
  pause, home; rooms only if said) needs a cue word and a word for its
  action (`vacuumActionSaid`: start never in a question, so "is the robot
  vacuum done?" plus a calendar title can't start it); `household_info`
  topic `vacuum`. In a follow-up (no wake name) start and rooms only right
  after an exchange about the vacuum (`VoiceTurn.vacuum`, `vacuumWordsFor`,
  `vacuumNeedsEarlierTalk`: "and the living room too"); pause and home
  always. Status and refusals are remembered as placeholders (`noName`),
  never names or room lists. Voice waits at most 4 s for a reading
  (`readVacuumsWithin`), else the last one with its age. Never starts it
  10 PM–6 AM on the household's clock (`householdZones`, the screen's only
  when none is stored; `VACUUM_NIGHT_*`, the owner's to change); pause and
  send home always work. 4 a minute and 20 a day per household from the
  wall screen, in memory. Replies naming a room or a vacuum are moderated.
- **Kitchen pop-up** (owner's yes, 2026-12-24; `routes/kioskVacuum.ts`,
  `lib/kioskVacuum.ts`, `readVacuumsForWall` / `runWallVacuumCommand` in
  `lib/vacuums.ts`; web `useKioskVacuum.ts`, `KioskVacuumCard.tsx`,
  `vacuumPopups` / `vacuumPill` in `lib/kioskPopups.ts`): while a vacuum is
  going, a pop-up says what it's doing, its battery and Pause / Resume / Send
  home, then a "Vacuum · cleaning" pill, last so it never pushes a time-bound
  one off. **Never start or rooms from a tap.** Home screens only; `GET
  /api/kiosk/vacuum` lists only vacuums that are going (HMAC key, phase,
  battery, asked rooms, help words, `can`; a name only with 2+). `POST
  …/:key/(pause|resume|home)` acts only when the reading allows it; Resume
  re-reads and only carries on a clean paused part-way. Commands from
  anywhere run one at a time per household. Taps share voice's 4 a minute and
  20 a day, spent only on ones that can be done. The screen never asks
  10 PM–6 AM or while hidden.
- **Reads and connection for it**: status only, every 5 minutes idle, 45 s
  while going (at most 3 hours in one go) and for 2 minutes after a command,
  plus one 8 s after it: 192 reads on an idle day. While the screen asks
  (`keepRoborockSessionOpen`), the MQTT session outlives the idle read
  (6 minutes, `SESSION_WALL_IDLE_MS`, else 2), so about one connection a day
  instead of 192. Keeping it open never opens one; a dropped one reconnects
  at the next planned read, and the backoffs are unchanged. Fake states:
  `window.__kioskFakeVacuum`. Test: `test:kiosk-vacuum` (both packages).
- Every command is an adults-only Activity item (`vacuum.started`,
  `vacuum.paused`, `vacuum.resumed`, `vacuum.sent_home`). Parents only: cleaners and kids'
  accounts get nothing; admins connect. Logs carry outcome codes, Roborock's
  numeric code, counts and ms: never the email, code, token, keys, ids or
  room names.
- `ROBOROCK_IOT_URL` points at a fake Roborock for local work:
  `node artifacts/api-server/scripts/fake-roborock.mjs` (HTTP 5078, MQTT 5079;
  sign in with `FAKE_EMAIL`/`FAKE_CODE` from `test/fakeRoborock.mjs`;
  `FAKE_ROBOROCK_MODE_FILE` for robot_check, too_many_codes,
  too_many_requests, revoked, silent…; the full list is in
  `test/fakeRoborock.mjs`). Tests: `test:roborock-client`,
  `test:voice-vacuum`.
- Not verified on a real account yet: the sign-in steps from Railway, the
  broker accepting the login, the status, room mapping and clean-summary
  shapes on the owner's model.

## Cabin security (SimpliSafe, read-only)

Settings → Cabin security connects the cabin's SimpliSafe system (household
admin), and Home shows its status once connected: armed/disarmed/alarm plus
sensor alerts (door open, water, temperature/freeze, smoke, CO, low battery,
offline). Parents only: household admins and adults linked to a family
record (`GET /api/security`, `lib/cabinSecurity.ts`).

- **Never controllable from the wall screen or by voice.** Nothing under
  `/api/kiosk`, no `VOICE_AI_TOOLS` entry, no `routes/ai.ts` tool. There is
  also no arm, disarm, PIN, lock, camera or settings call anywhere:
  `lib/simplisafeClient.ts` only POSTs to the sign-in token endpoint, and
  `test:simplisafe-client` fails if that changes or if a kiosk/voice file
  mentions it. SimpliSafe's token can't be limited to reading (it has full
  account access), so this code is the limit. Arming from the signed-in app
  needs the owner's explicit approval, a confirmation step and
  `kiosk-security-reviewer` first.
- **Unofficial**: SimpliSafe has no public API. Like `simplisafe-python`
  (Home Assistant), HomeHub uses the iPhone app's Auth0 client id with PKCE.
  The parent signs in on SimpliSafe's own page (HomeHub never sees the
  password); SimpliSafe then tries to open `com.simplisafe.mobile://…?code=`,
  which the parent copies (Chrome/Edge console "Failed to launch" line, or
  Safari) and pastes back. The PKCE verifier stays on the server behind a
  random id (10 minutes, 5 pastes, 8 exchanges per household per 15 min).
- `/api/authCheck` has answered 403 for some accounts since 2025; the account
  id then comes from the access token's `http://simplisafe.com/uid` claim
  (digits only). The id is stored with the refresh token in
  `simplisafe_connections` (migration 0057, purpose
  `simplisafe-refresh-token-v1`). Refreshes run one at a time; a refused
  refresh sets `needs_reconnect`; reconnects bump a generation. Because the
  token has full account access, disconnecting, replacing it, or a connect
  that fails after the exchange revokes it at SimpliSafe (`/oauth/revoke`,
  best effort).
- Reads: `users/{id}/subscriptions?activeOnly=true` and each v3 system's
  `ss3/subscriptions/{sid}/sensors?forceUpdate=false` (never wakes the base
  station), cached 2 minutes (failures 1 minute, last status kept with its
  time). Only state, sensor names with something wrong, and temperature-sensor
  readings leave the server: never addresses, the safe word, contacts, PINs,
  serials, cameras or ids.
- `SIMPLISAFE_AUTH_URL` / `SIMPLISAFE_API_URL` point at a fake SimpliSafe for
  tests and are ignored in production. Test: `test:simplisafe-client`.

## Ring (doorbells and cameras: look, never touch)

Settings → Ring connects the household's Ring account, and Home shows "At the
door": recent rings and motion, plus any camera that's offline or low on
battery. A parent can watch a camera live in the app, and the wall screen can
show the cameras an admin allowed ("Live view" below). Parents only (household admins and adults linked to a family
record) on every route; connecting and disconnecting need a household admin
(`routes/ring.ts`, `lib/ringClient.ts`,
`lib/ringConnection.ts`, `lib/ringStatus.ts`, `components/ring/Ring.tsx`,
`components/settings/RingSection.tsx`).

- **Unofficial**: Ring has no public API for home users. Like Home
  Assistant's `python-ring-doorbell` and `dgreif/ring-client-api` (check both
  first when something breaks), HomeHub signs in as Ring's Android app:
  `POST oauth.ring.com/oauth/token` with client id `ring_official_android`,
  the email and password, and a `hardware_id` header. Ring answers 412 and
  texts or emails a code; the same request again with the code in a
  `2fa-code` header returns the tokens. Ring's second step needs the password
  again, so the browser keeps it in the form and sends it twice; the server
  keeps nothing between the steps and never stores or logs the password or
  code.
- **Ring replaces the refresh token on every refresh** and the old one stops
  working. So refreshes run one at a time per household, the new token is
  saved before anything else (one retry if the database hiccups, then held
  in memory for the next refresh), and a
  token answer without a refresh token is thrown away rather than saved.
  Only `invalid_grant` (400/401) sets `needs_reconnect`, after which nothing
  is sent until a parent reconnects; an outage or a 429 keeps the login and
  backs off (30 s doubling to 15 min). Both libraries shipped fixes for
  exactly these mistakes in late 2026. Two servers on one database (a
  deploy's overlap, or two local servers) can send the same refresh token:
  the one Ring refuses may mark "needs reconnect" first, so a save that
  finds the row changed puts its working token back over that mark, only
  if the row still holds the sealed token that refresh loaded (so never
  over a reconnect or disconnect). Local servers pointed at different fake
  Rings but sharing the dev database un-connect each other.
- The hardware id is derived from `SESSION_SECRET` + household id
  (`ringHardwareId`), saved in `ring_connections` (migration 0088, key
  purpose `ring-refresh-token-v1`) and reused on reconnect, so Ring lists one
  "HomeHub" under Control Center → Authorized Client Devices. Neither library
  knows a revoke call: Disconnect deletes HomeHub's copy, and the card tells
  the parent to remove "HomeHub" in the Ring app to cut it off there.
- **Ring's token can't be limited to reading** (it is a full app login), so
  the code is the limit: it POSTs only to the token endpoint,
  `clients_api/session` and the live-view ticket, PATCHes only
  `clients_api/device` (the push token, below), and GETs only
  `clients_api/ring_devices`, `clients_api/doorbots/{id}/history` and a
  camera's latest still (`snapshots/next/{id}`, never forced). No recordings,
  sirens, lights, settings, talking through a camera or intercom unlock, and
  no AI tool; `test:ring-client` and `test:ring-live-view` fail if any of
  that changes. Anything more (sound, recordings, a doorbell notice on the
  wall screen, anything about cameras that aren't allowed there) needs the owner's explicit yes
  and `kiosk-security-reviewer` first.
- **Push: rings and motion within seconds** (`lib/ringPushListener.ts`,
  `lib/ringPushClient.ts`, `lib/ringPushEvents.ts`, `lib/ringPushStart.ts`,
  `lib/ringDoorEvents.ts`; owner's decision on PR #303). Like
  python-ring-doorbell and ring-client-api, the server registers with Google's
  push service as a Chrome browser inside Ring's Firebase project
  (`ring-17770`, the public values in Ring's Android app). That is four POSTs
  (`android.clients.google.com/checkin` with time zone "UTC",
  `/c2dm/register3`, `firebaseinstallations.googleapis.com`,
  `fcmregistrations.googleapis.com`), then one TLS connection to
  `mtalk.google.com:5228`. It tells Ring the token with one `PATCH
  clients_api/device`, again after each new session and every 12 hours, and
  makes no per-camera subscribe calls.
  - **Ring then sends every alert the family's phones get**: every camera, the
    cabin's included. Google can read them, since Ring hands them over
    readable and only the last leg is encrypted to the server's keys. Rings
    and motion are kept in memory only (`lib/ringDoorEvents.ts`: keyed camera
    hash, name, kind, time; 26 h, 300 per household). Everything else is
    dropped as it arrives.
  - **Only for households with a working login (the token decrypts) and at
    least one camera allowed on the wall screen.** With none, nothing runs: no
    Google, Firebase or Ring call, and no lock. The last camera switched off,
    or Ring disconnected, stops the listener and drops its keys. Ring may keep
    sending to the abandoned registration until it forgets the token.
  - **One server listens:** a Postgres advisory lock on its own connection
    (`newDatabaseClient`), with time limits.
  - **Bounds:** at most 4 Google registrations an hour and 24 a day per
    household (in memory, so a restart adds one). A refused login is left
    alone until its row changes, a reconnect, or 6 h. A refused token waits 6
    h, doubling to a day. Logs carry event codes and numbers only.
  - `RING_PUSH`: on in production unless `off`/`false`/`0`/`no`; off elsewhere
    unless `on`. `RING_PUSH_GOOGLE_URL` / `RING_PUSH_MCS_URL` point at the
    fake Google (`test/fakeRingPush.mjs`), ignored in production.
  - **Fallback:** if push is down, everything is as before it, with the
    doorbell watch's minute reads and Home's 2-minute reads. Motion pop-ups
    need push. Test: `test:ring-push`.
- **Live view** (`lib/ringLiveView.ts`, `lib/ringCameras.ts`,
  `lib/ringViewLimits.ts`, `routes/kioskRing.ts`, `lib/voiceCameras.ts`,
  `components/ring/RingLiveView.tsx`, `components/kiosk/KioskCameraView.tsx`,
  migration 0089). The browser makes a WebRTC offer; the server gets a Ring
  signalling ticket, opens Ring's signalling WebSocket (Node's own
  `WebSocket`, which needs the `android:com.ringapp` User-Agent header),
  starts a live view for ONE camera and returns Ring's answer. Video then
  runs straight from Ring to that browser (STUN only, no relay through
  HomeHub); nothing is recorded or saved. The ticket works for any camera on
  the account, so it, the token and Ring's camera ids never leave the
  server: browsers name a camera by a random `camera_key`.
  - **Video only, one way.** `checkViewOffer` accepts only an offer with a
    single receive-only video section (no audio, no data channel), and the
    server asks Ring with `audio_enabled: false`. Never loosen either.
  - The server ends every view after 75 s (`RING_VIEW_MS`); the screen's
    "Keep watching" starts another. One view at a time per household for the
    wall screen and one for the app. If video doesn't connect (battery
    camera asleep, a network that blocks it), the camera's latest still
    picture is shown instead, passed through and never stored.
  - **Wall screen**: only cameras a household admin switched on (Settings →
    Ring → "Allow on the wall screen", off by default, plus an optional
    "what you call it out loud" name). `/api/kiosk/ring/view`,
    `DELETE …/view/:id`, `/api/kiosk/ring/still` and
    `GET /api/kiosk/ring/cameras` are the only routes, and the screen never
    polls Ring. The list (owner's yes, 2026-12-12, for a Cameras tile on
    Home) is the allowed cameras only, as `{ key, name }` (the spoken name,
    else Ring's): never Ring ids, kinds, battery, or any hint of cameras
    that aren't switched on, and empty when Ring isn't connected. It reads
    HomeHub's table only (`wallScreenCameras`, `kioskCameraList` in
    `lib/ringCameraNames.ts`), so it never calls Ring. A tile uses
    `useKioskCameras()` (hide it while the list is empty) and
    `openKioskCamera(key?)` from `KioskCameraView.tsx`: one camera opens,
    several show the picker. A tap goes through the same view route as
    voice, so the allowed check, 75 s, one at a time, limits and Activity
    item are the same. By voice it opens with a "show me / pull up / open / check
    on…" cue plus an allowed camera's name ("the doorbell" means the
    doorbell camera; a name that fits two, like "the cabin", shows a "Which
    camera?" picker). Pattern-matched (`parseCameraPhrase`), never an AI
    tool; "show me the calendar" still reads the calendar. Also matched:
    asking again ("put the sport court back up", "sport court camera", "is
    anyone in the sport court"; weak cues like "put" or "turn on" need
    "camera", "back" or "again"), "play the video on ring on the cabin lake
    side" ("play" is music's word: a camera only with video/ring/camera/feed
    AND an allowed camera's name, else it stays music; "lake side" fits a
    camera called "Lakeside"), "show me Ring" (all allowed), and "show it
    again" for the camera the screen showed in the last 200 s
    (`lib/voiceCameraMemory.ts`, memory only). A camera phrase that names
    none that's allowed is answered with the allowed names ("I can show the
    sport court here…", `offer` on the action), never sent to the AI. So is
    "show me the driveway" (a look cue plus a place from the fixed
    `CAMERA_PLACE` list, no "camera" needed): "That camera isn't on the wall
    screen. A parent can turn it on in the HomeHub app." The list is fixed,
    never the household's other Ring cameras, so the answer is the same
    whether such a camera exists or not; the AI
    step gets the allowed names as household data and is told to say how to
    ask, since it has no camera tool.
  - **The view outlives everything but the X.** It is drawn by its own React
    root on `<body>` (`startRoot` in `KioskCameraView.tsx`; `KioskCameraHost`
    in `VoiceSheet` only starts it), so the night clock, a failed refresh or
    a tab switch in `pages/Kiosk.tsx` can't unmount it and end the view.
    Talk doesn't listen for a follow-up while a camera is up
    (`kioskCameraOpen`): on the owner's tablet (2026-12-12) views closed
    7–9 s in, each time next to a stray follow-up request the AI refused.
    Every close is logged with one fixed word (`why`: x, ended, failed,
    other, idle, gone), so a dropped view can be told from a tap.
  - **How it looks.** Until there is a picture (connecting, ended, failed,
    the picker) the view is the wall screen itself, frosted, behind one
    glass card of a fixed size, light by day and dark at night (its own
    root is outside the wall screen's element, so it reads `#root .dark`);
    with a picture it is black around the video. The X never moves. Keep
    it that way rather than a flat backdrop (the owner found black with a
    spinner "ancient", 2026-12-12). The "Which camera?" picker never cuts a
    name (owner, 2026-12-16): names wrap to two lines in fixed-height rows
    (96 px, 80 below 700 px wide), three columns from 1100 px for 3 or 5–8
    cameras; "…" only past two lines.
  - Limits (in memory): 6 opens a minute, and a daily number a parent sets
    in Settings → Ring (default 40, 5 to 200) for the wall screen; the app
    has its own 200 a day. Every wall-screen look is an adults-only Activity
    item ("Wall screen looked at the Sport Court camera"), grouped per camera.
  - Disconnecting Ring deletes its camera rows and ends any view; a camera
    Ring no longer lists (removed, or another account connected) is switched
    off the wall screen the next time the list is read; switching a camera off the wall
    screen ends the wall screen's view.
  - Not verified on real cameras yet: that Ring answers a video-only offer
    (its own apps offer audio too), that its signalling accepts the server's
    connection, battery cameras' wake time against the 20 s wait, H.264 in
    the tablet's WebView, and STUN-only video on the home network.
- Only names, kinds, battery, online and event time/kind leave the server:
  never Ring ids, MAC addresses, the street address, coordinates, the owner's
  name or email, or recording ids. Read at most every 2 minutes (5 while push is live), and only
  while a parent has Home or Settings open, plus the doorbell watch and the
  battery watch for parents' phone alerts (see Phone alerts; AJ's yes
  2026-12-15 and 2026-12-18) and Ring's push (above). Home's card is one
  line per camera with its latest event and today's count, rings first, the
  full list behind "See all" (`lib/ringLines.ts`, `test:ring-lines`). Every device list HomeHub reads is remembered
  in server memory (`lib/ringDeviceList.ts`, Ring ids server-side only; a
  list read across a reconnect is dropped), so the background watches reuse
  it instead of asking again; that module also holds their shared cap of 300
  background reads an hour.
- Sign-in limits (in memory): 4 code requests and 8 code tries per household
  per 15 minutes, server-wide caps, and 8 wrong passwords or codes a day
  (a successful connect doesn't clear the day's count, on purpose).
  Ring itself stops after 10 codes in 10 minutes.
- `RING_OAUTH_URL` / `RING_API_URL` (and for live view `RING_APP_API_URL`,
  `RING_SNAPS_URL`, `RING_SIGNAL_URL=ws://…`) point at a fake Ring for local
  work and are ignored in production:
  `node artifacts/api-server/scripts/fake-ring.mjs` (port 5075; the login and
  code are in `test/fakeRing.mjs`; `FAKE_RING_MODE_FILE` switches it to
  "down", "revoked", "camera_refuses"…). Open `<fake>/camera` in a browser
  tab and it plays every camera with a moving test picture, so the real
  video path can be tried. Tests: `test:ring-client`, `test:ring-live-view`,
  `test:voice-cameras`.
- Not verified on a real account yet: the 412 body's fields (`tsv_state`,
  `phone`), the wrong-code wording ("Verification Code…"), `battery_life` and
  `alerts.connection` on the owner's models, and whether history comes back
  without a Ring subscription.

## 3D printer (Bambu Lab, watch only)

Settings → Home & devices → 3D printer (AJ, 2026-12-26; PR #317, migration
0158; `lib/printerRules.ts`, `lib/printerStore.ts`, `lib/printerRelay.ts`,
`routes/printer.ts`, `routes/printerRelayDevice.ts`, `routes/kioskPrinter.ts`;
tablet `PrinterWatch` / `PrinterMqtt` / `PrinterTls` / `PrinterFinder` /
`PrinterState`). The wall app (1.1 and later) reads the printer over local
MQTT (TLS 1.2, port 8883, user `bblp`, the access code) and posts a checked
status to `POST /api/relay/printer` with its relay token. Unofficial; not
tried on a real P1S or P2S when built.

- **Watching only (owner's rule).** The only message ever published is
  `PrinterMqtt.ASK` (`pushall`), at most every 5 minutes. No command, camera,
  Bambu cloud, login or Developer Mode, and never work around a refusal.
  `test:printer` pins `PrinterMqtt.java` by hash and fails on another writer,
  socket, source kind or library in the app; the Android workflow won't build
  an APK without it. It reads source, so a change to that test needs a
  security review like the code.
- The access code is sealed with its household (purpose
  `bambu-printer-access-v1`), write-only, and given only to that household's
  relay (one tablet at a time), in memory there. `PrinterTls` trusts only
  Bambu's bundled authorities; the certificate's name is the serial, pinned
  after the first connection (at first setup any genuine Bambu printer on the
  Wi-Fi is accepted). Private IPv4 only.
- A print is known by when HomeHub first saw it going, so a restart, a
  reconnect or a printer found finished never alerts. Alerts:
  `parent.printer-done` / `-failed` / `-help`, switch `printer`, once each a
  print, no print name.
- The wall screen gets an opaque id for a print that finished in the last 10
  minutes and nothing else. Print names show only on parents' Home card
  (hidden when nothing is printing), and are never logged. Homie doesn't have
  it yet.
- Tests: `test:printer`, `test:printer-routes`, web `test:kiosk-printer`,
  `PrinterTest`, `PrinterStateTest`.

## People and the Babysitter tab

People (`pages/People.tsx`, `routes/people.ts`) groups everyone as Family,
Neighbors, Babysitters or Other (`people.category`, plus an optional
`address`; migration 0069 sorted existing labels like "House neighbors"
into those groups). Adding is fast on purpose: a name + phone row under each
group, and "Import list" (`components/people/ImportPeoplePanel.tsx`,
`lib/contactImport.ts`) reads a pasted list or a phone's .vcf in the browser
and sends only the ticked rows to `POST /api/people/import`. **Never look up
neighbors' names from the home address** (AI or any lookup service): that's
compiling personal information about private people; the owner's wife asked
and it was declined. The old Contractors section is gone from the main view:
existing `contractors` rows sit in a collapsed "Contractors from before"
fold under Other, and "Move to Other" turns one into a person
(`POST /api/contractors/:id/move-to-people`). The AI assistant still reads
`contractors`.

**Birthdays and the anniversary** (People → Your family). Everyone can have
a birthday (`family_members.birth_date`). The couple's wedding anniversary is
one row per household in `household_anniversaries` (migration 0122,
`lib/anniversary.ts`, `routes/anniversary.ts`), linked to two parents; only a
parent sets it (Harper's key may too). Merge duplicates moves it. The wall
screen summary's `occasions` (`lib/occasions.ts`, test `test:occasions`) lists
birthdays, the anniversary and built-in holidays in the next 3 days. It
carries first names and the occasion only: never a year or an adult's age,
and never which anniversary; an age only on a kid's own birthday ("Daphne
turns 6 tomorrow!"). It shows as the last line of Home's time-aware tile.

**Photo avatars** (People → Your family; owner's ask 2026-12-15;
`components/people/FamilyPhotoDialog.tsx`, `lib/faceDetect.ts`,
`lib/avatarCrop.ts`, `lib/avatarImages.ts`; server `lib/memberAvatars.ts`,
`routes/memberAvatars.ts`, `routes/kioskAvatars.ts`; migration 0124
`member_avatars`). A parent makes everyone's photo from one family photo
("Use a family photo"), or one person's ("Change photo": the avatar itself
is the button).

- **Detection only, in the browser.** MediaPipe Tasks Vision (Apache-2.0)
  with the BlazeFace full-range model (`src/assets/face-detect/`, see its
  NOTICE), loaded only by that dialog (about 4 MB gzipped); group photos are
  read whole plus in overlapping tiles. Never send the photo anywhere, never
  add recognition or matching people, and no AI or moderation call.
- **Only square crops are uploaded:** 256 px WebP or JPEG, re-encoded in the
  browser, checked on the server before decoding (square, 64–512 px,
  ≤ 200 KB, no animated WebP), metadata stripped; the route has its own
  300 KB body limit in `app.ts`. 60 changes an hour per household. Parents
  only (`requireApprovedLinkedAdult`) write; family accounts read; cleaners
  get 403. The Harper key acts as the owner. Never log image bytes.
- Photos live only in the database (the repo is public), served `private`,
  cached a year when `?v=<updated ms>` matches, with `nosniff` and a
  `default-src 'none'` CSP. Before 0124 the list is empty and saving
  answers 503. The merge's `REFS` moves them.
- **One component everywhere:** `PersonAvatar` (the photo in a ring of the
  person's colour, else the letter); on the wall screen `KioskAvatar` keeps
  the household-unique letters as the fallback. Use it for any new person
  chip (calendar dots stay dots). Where only a name is known,
  `AvatarNamesContext` maps names to ids (`pages/Kiosk.tsx` fills it from
  the summary's `people`, the household's parents and kids; a name two
  people share maps to no one).
- The wall screen reads `GET /api/kiosk/avatars*` (home role only);
  `KioskEntry` sets `AvatarSourceContext` to `kiosk`, or `none` for the gym
  screen. Tests: `test:member-avatars`, `test:member-avatars-routes`
  (api-server), `test:avatar-crop` (web).

Babysitter info (People → Babysitter info, `components/people/BabysitterInfo.tsx`,
`routes/babysitter.ts`, `lib/babysitterInfo.ts`, table `babysitter_info`):
parents write fixed instruction sections (bedtimes, allergies, Wi-Fi…) and
pick People entries to list with a label, plus 911 and Poison Control. Only
an approved adult linked to a family record edits it or switches it. The
wall screen's Sitter tab (`components/kiosk/KioskBabysitter.tsx`,
`GET /api/kiosk/babysitter`) exists only while it's switched on (off, on
until 8 AM, or "on until I turn it off", which still ends at 10 PM
household time, `nextSitterClear`; switched from People → Babysitter info
or Home's "Sitter's here"). The kiosk answer is empty when off, and when on
carries only the sections, the parents' own numbers from People → Your
family (name and phone; a first name alone matches only when surnames don't
disagree, `matchParentPhones`), and name + label + phone of picked people
from the household's own properties: never addresses, emails or notes. Keep
it that way; nothing under `/api/kiosk` edits it. Test: `test:babysitter-info`
(api-server), `test:contact-import` (web).

**Sitter mode check-in** (AJ, 2026-12-15; `lib/babysitterTonight.ts`,
`components/people/SitterCheckIn.tsx`, `babysitter_tonight`, migration
0125). Turning sitter mode on first asks what's different tonight: bedtime
per kid (oldest first, a time or "Flexible"), screen time (chips from
`SCREEN_CHOICES` plus text), snacks & dinner, where we'll be, home by,
anything else. All optional, 300 characters a field; "Skip" turns it on
with none; it opens with last time's values. `PUT /api/babysitter/tonight`
(parents and Harper's key; fields left out keep their value; `shown` turns
sitter mode on in the same call, otherwise it must already be on, else
409). The Sitter tab shows them as a fixed-height "Tonight" card above the
phone numbers ("Tap to read all" opens the rest), only while on. **Tonight's
notes are wiped** when sitter mode is turned off, turned on afresh, or read
after its "until" passed (the kiosk's own poll does that read; the wipe
re-checks sitter mode in the same statement so it can't race a save). The
last values stay in `defaults` only to prefill the next pop-up and never
reach `/api/kiosk`. "Where we'll be" and "home by" tell anyone at the wall
screen the parents are out: AJ asked for that. Never log the text. Before
0125, sitter mode turns on without asking.

## Chore stars and rewards (Kids → Stars)

People see **stars** everywhere since 2026-12-15 (app, wall screen, Homie);
the code, routes, tables and the tab's id still say points, so "points"
below is the code's word. Kids earn points for chores and spend them on rewards parents set up
(`lib/chorePoints.ts`, `routes/points.ts`, `components/kids/KidsPoints.tsx`,
`components/kiosk/KioskPoints.tsx`; tables `point_transactions`, `rewards`,
`reward_requests`, migration 0058). Points are not money, and a paid chore
earns both. The two bridges are below ("Money rewards", "Points into the wallet"). Things to know:

- **When points count.** A plain chore's points go to its assignee (a child
  of the household; nobody else earns) the moment it's checked off, from the
  app, the wall screen or voice (`markChoreComplete`). A paid chore's points
  come with the parent's approval, next to the money. `chores.points` (0–1000,
  default 10) is the amount; it existed before the ledger but was unused, so
  older chores made in the app have 0.
- **Only a parent sets what a chore is worth.** Chore create/edit (and the AI
  assistant's `add_chore`) stay open to every approved account, but anyone who
  isn't an approved linked adult gets 0 points on a new chore and can't change
  a chore's points or reassign a chore worth points; otherwise a teen or
  cleaner login could mint points. Cleaner accounts see no points at all.
- **The ledger is the truth.** A balance is the sum of `point_transactions`;
  rows are never edited. Unique indexes do the "exactly once" work: one
  `chore` row per chore + completion (`occurrence_key` = completedAt in ms),
  one `chore_undo` per row it reverses (`reverses_id`), one `reward` row per
  request. A plain chore can't be checked off again while it's done, so a
  second tap can't earn twice.
- **Take back** (a parent, from a kid's history) reverses one completion's
  points once, and reopens the chore if that's still its current completion
  and it isn't paid. Parent take-backs and adjustments (with a note) may leave
  a balance negative; spending never does.
- **Rewards.** A kid asks at the wall screen (`POST /api/kiosk/rewards/:id/request`,
  Chores tab → Rewards). Asking spends nothing; it's refused unless balance
  minus the kid's other waiting requests covers it, at most 3 waiting per kid
  and 20 screen requests per household a day. A parent approves (spends,
  re-checking the balance with the kid's `family_members` row locked) or
  declines in the app, or gives a reward directly. The screen never grants,
  adjusts or spends points, except that dropping a grabbed bonus chore (or
  letting it run out) costs that kid half its stars, at most once per
  posting a day and twice a day in all (see "Chores"), and voice only reads them ("how many points does
  Emma have"; "I" means every kid, since the screen can't tell who's talking).
- **Money rewards** (AJ, 2026-12-26; migration 0157, apply before
  deploying): a reward may carry dollars (`rewards.wallet_cents`, "Pays
  wallet $" in Kids → Stars; naming one "$10" fills it in). Approving a
  request for it, or giving it, spends the stars and adds that money in one
  transaction (`payRewardMoney`): a `points` wallet row, so it lands in To
  split and counts as earned for the yearly tax. Asking and declining still
  cost nothing. The amount is copied onto the request when the kid asks; a
  parent setting a reward's first amount fills it into requests already
  waiting without one (`updateReward`), a later change doesn't.
  `reward_requests.wallet_transaction_id` is unique and only on an approved
  request, so one is never paid twice. The wall screen isn't sent the amount.
  Before this, approving a "$10" reward only took the stars; the three that
  did were paid by hand from a one-off script.
- **Points into the wallet** (migration 0064). A parent can give points a
  dollar value (`household_point_settings.cents_per_point`, Kids → Stars →
  "Stars to allowance"). Then "To wallet" on a kid moves points: one `wallet`
  row in `point_transactions` (negative) linked one-to-one to a `points` credit
  in `wallet_transactions`. It runs with the kid's row locked and never moves
  points held by waiting reward requests. Money stays a record only: nothing
  pays anyone. There's no undo; a parent fixes a mistake with Adjust on both
  sides.
- **Spend, Invest and Give** (migrations 0131, 0132, 0137;
  `lib/walletBucketMath.ts` for the rules, `lib/walletBuckets.ts` for the
  database, `lib/walletBucketJob.ts`, Kids → Wallet in the app,
  `components/kiosk/KioskMoney.tsx` and `routes/kioskMoney.ts` on the wall
  screen). "To split" is whatever of a kid's wallet isn't in a bucket; a kid
  splits it at the wall screen (or moves Spend into Invest or Give, or opened
  Invest money into Give), with an Undo for 15 s. Invest is lots, locked for the household's days (default
  30) after each goes in; a kid asks to move opened money to Spend and a
  parent approves. Give gets the parents' match (default 100%) on every
  dollar put in, never matched again, and leaves only as a donation. Stars
  can turn into To split money every N stars (`stars_every`). Settings are a
  parent's (Kids → Wallet → Change); the wall screen can't change them. Money
  is a record only.
  - **Invest grows every day** (migration 0137, `payInterestDue`): the rate
    is a daily percent (0–2 with two decimals, stored as basis points in
    `wallet_bucket_settings.invest_daily_bp`; `invest_rate_pct` is no longer
    read; 0137 turned production's 25% every 30 days into 0.75% a day). Each
    lot compounds daily and keeps its interest (it opens with the lot). Days
    end at UTC midnight; the 10-minute job pays each kid's ended days in one
    `interest` wallet row with one `daily_interest` entry per lot (`mark` =
    the lot's last day paid, unique per lot), catching up at most 366 days a
    lot per run. Fractions of a cent are carried per lot (`interest_carry`,
    millionths of a cent), never rounded away. A lot's days count from its
    last old 30-day mark, else its deposit, so lots from before the switch
    lost no partial month; the database refuses old 30-day marks on a lot
    that has been paid a day (the entry, and any change to its `paid_marks`),
    a second credit for a day, and an interest row whose shares don't add
    up. The app's history folds interest into one line a week (`?timezone=`,
    used only when it's a Region/City name Postgres knows, else UTC:
    `historyTimeZone`); interest landing during a wall-screen Undo doesn't
    make it "too late" (`undoScreenSplit` skips interest entries); there's
    no Activity item for it. Before 0137 no interest is paid and saving the
    rate answers 503.
  - **When Invest opens and Give doubles, on screen.** The wall screen's
    Invest row always says when the next locked money opens ("$5.00 opens
    Fri, Jan 16", `investNote` in `lib/moneySplit.ts`), or "$X ready"; in the
    short layout a waiting ask's note takes its place. Kids → Wallet lists
    each locked deposit with its day. A wall-screen split or move shows Give
    with its match at once (`giveComing`: unmatched, not-undone
    `wallet_screen_splits`), though the match is only written after the 20 s
    Undo; the screen checks again every 5 s until it lands. Dates and "Mom &
    Dad" never break across lines (`keepTogether`).
  - **Taxes** (migration 0146, `lib/walletYearTax.ts`, tax math in
    `lib/walletBucketMath.ts`, `taxPreview` in the web's `lib/moneySplit.ts`;
    AJ 2026-12-23: "25% cap gains, donations are a write off" and "at the
    end of the year, kids have to plan for taxes, tax rate should be 25% on
    ordinary income as well"; he chose "Tax growth; Give is tax-free" and
    "Bill Dec 31, from 2027"; PR #293). Two parent rates in Kids → Wallet →
    Change (whole percent, 0 = off, both 25 by default; never from the
    wall). **Growth tax**: opened Invest money moved to Spend pays the rate
    on the growth in it, per lot oldest first, partial moves proportional
    (`growthShare`, rounded down; a lot's last take takes all its growth),
    whole cents with the lot's `tax_carry`; its own `tax` wallet row and
    entry, one per ask (every move to Spend has an ask row now; a parent's
    own is an approved `app` one; the database allows one tax per move,
    negative and no bigger than it). The wall shows the tax where the kid
    decides; the server works it out again on approval. **Invest → Give**
    (`POST /api/kiosk/money/:memberId/invest-to-give`) is tax-free and
    matched, at the wall (same 15 s Undo, and the same daily wall-move
    allowance and exit-PIN rule as moves from Spend: `movedAtWallRecently`
    counts both) and in the app; only opened money no ask is waiting on.
    Nothing lets money leave Give but a donation. **Yearly tax** from 2027:
    the rate of a kid's `chore_reward` and `points` money that year less
    their own donations (not the match), floored at 0 and rounded down,
    billed by the wallet job once the household's Dec 31 ends (the
    household's own zone, never the screen's), for the last finished year
    only, one `wallet_tax_bills` row per kid per year (unique), from Spend,
    which may go negative, with an adults-only Activity item (`money.tax`;
    `money.invest_given` likewise). A parent's later take-back of earned
    money isn't subtracted. Bills never change (a guard trigger), except a
    member merge moving or dropping one. The wall's Spend note says "Taxes
    so far: $X · keep it in Spend" (only above $0) or "Owes $X in taxes";
    Invest calls out "↗ $X earned" and "Growing 0.75% a day" in green ("+$X"
    in narrow columns). A kid who owes can still move opened Invest into
    Give. Before 0146 there's no tax and the Give move answers 503; running
    0131, 0132 or 0137 again needs 0146 again after them. Test:
    `test:wallet-tax`.
- On the wall screen the points line shows each kid's goal as that reward's
  picture and a bar, green once it's reached, and rewards are picture tiles
  (big picture, name, cost in stars, Ask or "N to go"), so a kid who can't
  read can pick one (`KioskPoints.tsx`).
- Test: `test:chore-points` runs the ledger against Postgres in a throwaway
  schema inside a rolled-back transaction (needs the dev `DATABASE_URL`).
  `test:kids-batch` covers the wallet move and grocery requests the same way.
- A kid's stars history folds testing rows (a chore titled test, a reset
  note that cancels them) behind one dimmed line (`lib/pointHistoryView.ts`,
  `test:point-history-view`). Display only: the ledger is never changed.

## Chores (Kids → Chores)

- **Pictures** (`lib/kidPictures.ts`, `kid_picture_choices`, migration 0118):
  every chore, reward and up-for-grabs posting on the wall screen carries an
  `icon` from the routine icon set: a parent's pick per title (Kids →
  Routines → Chore & reward pictures, at most 500 per household), else a
  fixed word-rule guess. Never AI. Test: `test:kid-pictures`.
- **Undo at the wall screen** (`POST /api/kiosk/chores/:id/undo`,
  `lib/kioskChoreUndo.ts`): only the completion this same screen made in the
  last 15 s (server memory), only while it is the chore's latest, never paid,
  once. Points go back through `chore_undo`; Activity says "undid". The
  screen shows Undo for 10 s. Test: `test:kiosk-chore-undo`.
- The wall screen's Chores tab is one column per kid, oldest first, each with
  its own pager (`kidChoreColumns.ts`): today's chores, then overdue, then
  later ones (`todayChoresFirst`), so "+N more" and the pager hold the rest.
  Overdue is a small red clock on the row (Home) or the picture's corner
  (Kids), never a word or a second line; a later one gets a quiet "Due Fri"
  pill (a date past 6 days) on the picture. A column's count is today's only.
- **Start dates** (`chores.start_date`, migration 0126): a chore isn't
  anyone's job before it. Only a parent sets it ("Starts", optional; the app
  shows "Coming up · Starts Fri" with nothing to tick). The screen, voice,
  Home's count and up-for-grabs leave it out until that day (`choreStartedBy`
  in `lib/kioskChores.ts`), and `completeChoreTx` refuses it early using the
  caller's day (`?timezone=`; an invalid zone is 400). A repeating chore's
  first due date becomes its start date. **Every chore read selects
  `start_date`, so 0126 must be applied before deploying.**

- **Which chores the wall screen shows** is one rule, `choreOnScreenBy` in
  `lib/kioskChores.ts`, used by the summary and by voice: not done, started,
  at most a day overdue (`notLongOverdue`), and either no due date, due today
  or earlier, a one-off (`frequency = 'once'`) with a deadline still to come,
  or a weekly, biweekly or monthly chore inside its show-ahead window
  (`CHORE_SHOW_AHEAD_DAYS` in `lib/choreRecurrence.ts`: 6, 13 and 7 days;
  owner 2026-12-17: "they should see them all week"). Order is
  `screenChoreOrder(today)` (today's and overdue, then undated, then later;
  `SCREEN_CHORE_LIMIT` 60 cuts later ones first). Home, its count and the
  morning view's "N waiting" stay today's only (`choreLeftToday`, the
  screen's `choresLeftToday`). Voice reads later ones after today's
  ("Coming up: Daphne: Vacuum, due Friday") and can mark them done early.
  The app's New Chore form used to send no due date, and the screen asked
  only for `due_date <= today`, which a missing date never matches, so
  chores made in the app never showed. Keep missing dates in. Test:
  `test:kiosk-chores`.
- **Recurring chores come back** as the next occurrence once their completion
  window passes (`reopenDueChores` in `routes/chores.ts`: about a day for
  daily). Both the app's chore list and the wall screen's summary (and the
  app's Home) run it, so a daily chore checked off yesterday is back today
  wherever someone looks first. A reopened chore's due date moves too
  (`reopenedDueDate`; it used to keep its first date, so every daily chore
  read "Overdue" from day two). Dated weekly, biweekly and monthly chores
  keep their own schedule (`nextScheduledDue`): due Fri, done Mon or Sat, the
  next is due the following Fri, and it comes back when that one's window
  opens (`choreReopensOn`), never the day it was done, and at least
  `SCHEDULED_MIN_DONE_HOURS` after the check-off (weekly 18 h), so it earns
  once a period. Monthly keeps the start date's day through short months
  (Jan 31 → Feb 28 → Mar 31). One-offs (`once`) never come back, and "snooze
  overdue" leaves their deadline alone.
- **Overdue** (`choreIsOverdue`, one rule for the app and the wall screen):
  due before today and not done, never a daily chore (its job is always
  today's). **Overdue chores fall off after a day** (owner, 2026-12-17): a
  missed weekly, biweekly or monthly chore (open, due before yesterday)
  moves to its next due date (`missedChoreNextDue` / `rollMissedChores`, run
  with the reopen): only the due date changes, no completion, no stars,
  never paid work awaiting approval, postings or chores not started. A
  one-off more than a day late leaves the wall screen and voice but stays in
  the app, marked overdue, for a parent. Test: `test:chore-recurrence`.
- **"Everyone has to do it"** (`assignToAllKids` on create or edit) is one
  chore per kid, not a shared chore, so each kid checks off and earns their
  own. On edit, the chore keeps its kid (or goes to the oldest) and kids who
  don't already have one still to do get a copy. A non-parent can't use it
  on a chore worth points.
- **Age order.** `family_members.birth_date` (optional, People → Your family)
  puts kids oldest first, then those without one by name (`KIDS_BY_AGE` in
  `lib/chorePoints.ts`): the Chores page's columns, the wall screen's chore
  groups and points bar. Every kid keeps a column on the Chores page under
  every filter but "Mine", so one with nothing due doesn't look deleted.
- **"Up for grabs"** (migrations 0077 and 0145, `lib/choreGrabs.ts`,
  `components/kiosk/UpForGrabs.tsx`, `DropGrab.tsx`): a parent posts a bonus chore with no one
  assigned (`up_for_grabs`, `grab_limit` 1–10, default 1). The wall screen
  lists postings with a spot left; a kid picks one and their name
  (`POST /api/kiosk/chores/:id/grab`, screen request limits) and gets their
  own copy (`grabbed_from_id`), due today, which they check off like any
  chore: points as usual, paid ones wait for a parent. The posting itself is
  never checked off (`markChoreComplete` refuses it) and never shows as an
  ordinary chore on the screen or to voice. The database keeps postings
  unassigned and one copy per kid. Only a parent posts or changes one.
  **Owner's rules (2026-12-23):** a copy not done 24 hours after it was
  grabbed (`chore_grab_deadlines`) goes away, its spot comes back, and it
  costs half the chore's stars, rounded down (balances may go negative).
  Done copies and paid ones waiting for a parent never run out, nor do copies
  grabbed before 0145. A parent's reject or take-back gives a copy a fresh
  24 hours; the screen's Undo doesn't. It runs on reads (`GET /chores`, Home,
  the summary) and every 5 minutes (`startGrabExpiry`), once per copy (row
  lock with SKIP LOCKED, unique ledger key). A kid drops their own copy at
  the wall screen (Kids → Chores → Drop, or "Wrong one? Drop it" right after
  taking it; `POST /api/kiosk/chores/:id/drop`): free within 2 minutes of
  grabbing, else half its stars; the server works out the cost and answers
  409 `cost_changed` if it's more than the screen showed. Each cost is one
  `grab_cost` ledger row (`occurrence_key` `grab:<copy id>`, `chore_id` the
  posting), shown in the kid's stars history, which a parent can give back
  once (a positive `chore_undo`, the only kind allowed, by its `grab:` key);
  Activity gets adults-only `chore.dropped` ("· at the wall screen") /
  `chore.expired`. **Limits** (security review, 2026-12-23: the screen can't
  tell who taps, so a sibling's stars could be drained by grab-and-drop):
  counted from the ledger under a per-kid advisory lock, a kid loses stars
  at most once per posting in 24 hours and twice per household-local day
  (`householdZones`, `lib/householdClock.ts`), drops and run-outs together;
  past that it still happens, free, and the Drop sheet and Activity say why
  (`grab.waived`). A kid holds at most 3 copies still to do (a 4th grab is
  409). A copy that can't run out (a row still points at it) is skipped for
  an hour, its error name logged, so the rest still run out.
  A grabbed copy is never overdue. A finished posting (every spot taken and
  done, `grabFinished`) shows quietly in the app with **Post again** for
  parents (`POST /chores/:id/post-again`): a fresh posting, the old one kept
  as history (approved, never reopened or listed).
  Always visible (2026-12-16): Kids → Chores in the app has an "Up for
  grabs" section under the kids' columns whatever the filter (spots left,
  who took it from the kids' copies, "+ Post a bonus chore" for parents, one
  calm line when empty); the wall screen's Chores → More menu always lists
  it, a quiet untappable "Nothing up for grabs right now" when none.
  Any later migration that rebuilds `point_transactions_type_check` or
  `_sign_check` must keep `grab_cost`. Test: `test:chore-grab-expiry`.
- **Only a parent edits what a chore is worth** (`lib/choreEditRules.ts`,
  used by `PUT /chores/:id`): frequency, points, reward (and a paid chore's
  checklist), who it's for, up-for-grabs settings, and the due date of a
  weekly, biweekly or monthly chore worth stars or money (since it now sets
  the schedule, a kid could otherwise move it back after each check-off).
  Everyone else can still rename it, move other due dates and check it off.
  The edit form sends every
  field, so only values that differ from what's stored count. (Before this, a
  kid could turn a finished one-off points chore into a daily one and earn it
  every day.) Test: `test:chore-edit-rules`.

## Meals (Kitchen → Meal Plan, Cookbook)

- Each cookbook recipe has meal types (breakfast/lunch/dinner/snack) and a
  favorite flag in `recipe_tags` (migration 0068, `lib/recipeTags.ts`).
  Until it's applied, recipes load without tags and saving a tag says so.
  Untagged recipes are tagged once by `POST /api/recipes/auto-tag`: past
  meal-plan slots first, then name hints, then one batched AI call (at most
  once per 10 minutes per household), else dinner. A parent's choice
  (`meal_types_source = 'parent'`) is never overwritten.
- The meal picker lists cookbook recipes and past meals A–Z together, filtered
  by the slot's meal type; free text and a photo (`/api/ai/meal-from-photo`)
  also work.
- `PATCH /api/meal-plans/:id` moves a meal (weekStart/dayOfWeek/mealType); an
  occupied slot answers 409 with the occupant unless `swap: true`.
- Ingredients are often saved as one string ("1/2 cup shredded cheddar
  cheese"). Show them through `ingredientView` (`lib/ingredients.ts` in the
  web app), which splits the amount off the front and scales it.
- Guided cooking (app and wall screen) shows each step's short, plain version
  (`recipe_short_steps`, migration 0078, `lib/recipeShortSteps.ts`) with the
  full text a tap away. One cheap AI call per batch of recipes makes them,
  capped per household and server-wide; a short step that drops any number
  of the original is thrown away for that step. They're keyed by a hash of
  the steps, so an edited recipe gets new ones. The app makes them (this
  week's planned recipes, new AI recipes, opening guided cooking); the wall
  screen only shows ones already made, never pays for one.
- **Meal order is breakfast, lunch, dinner, snack** everywhere. `meal_type`
  is text, so a plain `ORDER BY meal_type` puts dinner before lunch: use
  `MEAL_TYPE_ORDER` (SQL) or `mealTypeRank` from `lib/mealPlanSlots.ts`.
- **Kitchen history** (`kitchen_archives`, migration 0081,
  `lib/kitchenHistory.ts`, `routes/kitchenHistory.ts`,
  `components/meals/history/`): "Clear list", "Done shopping: clear cart",
  deleting a list and "Clear week" each save a copy first (in a savepoint, so
  before the migration they still work, without a copy). Past weeks still in
  `meal_plans` are read from there. "Use this list again" adds a copy's items
  unchecked (skipping ones on the list); "Repeat these meals" fills only empty
  slots of the week on screen. 100 copies kept per home and kind.
- **Undo** on the phone (`components/meals/useUndo.tsx`) delays the real call
  6 s instead of asking the server to undo; leaving Meals sends it at once.
  Recipe delete (swipe left on a card to show Delete, or the card's ⋯ menu),
  merge duplicates and clearing a list use it.
- **Recipe photos** are shrunk on the phone to 1600 px JPEG before upload
  (`readImage` in `ImagePicker.tsx`; the model sees at most about 768×1024
  anyway), read with `reasoning_effort: "none"`, and streamed back as NDJSON
  progress lines when the request says `Accept: application/x-ndjson`. The
  server logs "Recipe photo timings" (sizes and ms only).
  `test/fake-openai.mjs` answers chat completions with a made-up recipe.
- Read aloud in guided cooking uses the device's own voice (speechSynthesis;
  `speakOnDevice` in `lib/kioskAudio.ts` on the wall screen; in the wall
  screen app, 12 and later, Android's own text-to-speech, since WebView has
  no speechSynthesis: see "Tablet's own voice"), never the paid speech. On
  the wall screen each step is said only after the server's moderation
  cleared it (`/api/kiosk/voice/speak-check`, remembered an hour). `/api/ai/read-recipe-step` (paid, `tts-1`-era) is no longer used.

## Grocery stores (Kitchen → Shopping)

One shopping list covers every store: each item has a store
(`grocery_items.store_id`), and each store has its own aisle order
(`household_stores`, `store_departments`, Kitchen → Shopping → Grocery stores).

- **Where an item is bought is remembered** per household
  (`grocery_item_stores`, migration 0082, `lib/groceryStoreMemory.ts`):
  picking or changing an item's store teaches it; an item added without a
  store (the app, the assistant's `add_grocery_item`, a kid's approved
  grocery ask) goes to the remembered store, else the list's own. Until 0082
  is applied the memory is skipped and everything goes to the list's store.
- **Several lists**: groceries can land on any of the household's lists (the
  assistant, supplies, another home's list), so Kitchen → Shopping shows a
  chip per list with its count when there's more than one
  (`lib/shoppingLists.ts`, `test:shopping-lists`), and Activity's grocery
  items link to their own list (`/meals?view=shopping&list=N`,
  `activityLink`).
- **The list shows store tabs** (`components/grocery/StoreTabs.tsx`, used by
  `components/meals/GroceryList.tsx`): All, one per store, and "Any store"
  for items with no store. It is still one list; a tab only narrows it, and a
  store's tab also shows the Any-store items, in that store's aisle order.
  The tag on each item moves it (and teaches the memory). In the add form,
  "Usual store" sends no store, so the server decides: the remembered store,
  else the list's own, else the household's main (starred) store.
  `storeId: null` on add or edit means "Any store" on purpose.
- **The list works with no stores** (onboarding never asks for one): it
  shows in the default aisle order (`DEFAULT_DEPARTMENTS` in `GroceryList.tsx`,
  also used for a store with no aisle order set), with no tabs or store tags
  and a one-line "Add your stores" hint. Never make a store a requirement
  for the list.
- The estimate card under the list (`components/grocery/GroceryEstimateCard.tsx`)
  is where prices are typed; see "Grocery cost estimate".
- Items added without a section get one from a fixed word list plus the
  catalogue (`lib/groceryCategoryGuess.ts`, never AI); a remembered section
  wins. Names over 500 characters are refused.
- Items match on `groceryItemKey` (`lib/groceryItemKey.ts`): lowercase, no
  punctuation, plural folded. Exact only, on purpose: "chips" never becomes
  "Takis". Migration 0082 seeds the memory with the same steps in SQL, and
  `test:grocery-store-memory` checks the two agree. Change one, change both.
- The assistant sets a store only when the user names one (`storeName`,
  matched with `matchStoreByName`; two stores that fit means it asks).
- 0082 also wrote the list's store onto items that had none (they meant "the
  list's store"), so an empty store can come to mean "Any store". It does the
  seed and that backfill only when it creates the table; a rerun changes
  nothing.

## Maintenance supplies (Maintenance → Supplies)

Filters, softener salt, batteries kept on hand, tied to the tasks that use
them (`lib/maintenanceSupplies.ts`, `routes/maintenanceSupplies.ts`,
`components/maintenance/MaintenanceSupplies.tsx`, migration 0108). App only:
never the wall screen or voice.

- A supply has a name, size or part number, a count with a unit, a low point
  (default 1, empty = never), an optional http(s) store link and an optional
  place (none = the whole household, which cleaners don't see). Only family
  accounts add, edit, link or delete.
- A task uses at most one supply, N each time (`maintenance_task_supplies`).
  Marking it done in the app asks "how many now?", prefilled with count − N,
  with Skip; the count rides on `POST /maintenance-tasks/:id/complete` as
  `supplyCount`, and the server picks the supply from the link, never the
  request. Completing from elsewhere (Home, the AI) leaves the count alone.
- A count lowered to the low point or below goes on the household's shopping
  list, household section: the supply's place's Groceries/Shopping list, else
  its oldest, else another place's, else a new "Shopping List". Any of the
  household's lists, so a cleaner using the cabin's last filter puts it where
  the family shops. Already on the list unchecked = nothing added. Never ordered.
- "Count filters for this?" on tasks whose title plainly uses a supply
  (`suggestSupplyForTask`: filters, salt, batteries, bulbs; "clean the … filter"
  isn't one). "No thanks" is stored per task.
- The AI assistant sees supplies in its live snapshot (read-only, no tool).
- Before 0108 is applied the section is hidden and completing works as before.
  Test: `test:maintenance-supplies`.

## Home check (Maintenance → a home → Home check, `/home-check/:id`)

AJ's idea (2026-12-17): a few times a year a parent photographs set spots
around a home, answers a few quick tap questions, and gets what the photos
show is worth fixing, each finding addable to Maintenance. His bar: "It
cannot just be canned stuff." (`routes/homeChecks.ts`, `lib/homeChecks.ts`,
`lib/homeCheckRules.ts`, `lib/homeCheckPrompts.ts`, `lib/homeCheckModel.ts`,
`lib/homeCheckShots.ts`, `lib/homeCheckPlans.ts`, `lib/homeCheckFacts.ts`,
`lib/homeCheckBase.ts`; web `pages/HomeCheck.tsx`, `components/home-check/`,
`lib/homeCheck.ts`, `lib/homeCheckRules.ts`, `lib/homeCheckVideo.ts`;
migrations 0133, 0134 and 0136.) **Signed-in
app only, parents only** (`requireApprovedLinkedAdult` on every route):
never the wall screen, voice, cleaners or kids.

- **The flow** is a status on `home_checks`: `taking` (photos by shot, from
  `HOME_CHECK_SHOTS`, cabin-only shots for a cabin, plus up to 12 "other")
  → `asking` (one call on the small copies writes up to 8 questions, 2–4
  tap answers each, "Not sure" always added) → `questions` → `reviewing`
  (one call per photo, the first alone so the rest reuse the cached
  instructions, then 4 at once; then one summary call) → `done`. One
  unfinished visit per home. The work runs on the server after a 202; the
  page polls. A restart mid-work leaves the status stale (`work_at` older
  than 3 minutes, no job in memory): the page then asks again, and only
  photos without a review are sent. A failure (or a job that crashed) goes
  back a step with a short `problem` code, where "Try again" is a tap, never
  automatic; it keeps the answers already given. Some photos failing still
  ends `done` with "Try them again". Taking over stale work matches the row's
  status and `work_at` as read, so two servers can't both start it.
- **A home's own list, from a filmed walk-through** (AJ, 2026-12-17: "an
  onboarding that offers to take a video of the house and then provides the
  photos to take moving forward"; `lib/homeCheckPlans.ts`, `Walkthrough.tsx`,
  `home_check_plans` / `home_check_plan_frames`, migration 0134, routes
  `/api/home-check-plans/:propertyId/*`). A home's first check offers it
  before the photos (until it's filmed or skipped; later from a link on the
  photo list). **The video never leaves the phone**: the browser picks up to
  40 stills from it (`lib/homeCheckVideo.ts`: equal stretches at least 3 s
  long, the sharper of two moments in each, black frames dropped, long edge
  1092), sends each on its own (the photo checks: JPEG, 512 KB, strict
  strip; 240 an hour per household; own 1 MB body limit), and one model
  call with every still (`kind: "plan"`, 4 a day per household, 30
  server-wide, about 30–45 cents) says of each built-in spot whether it was
  seen (with the still and where it is in this home), not seen (stays on the
  list) or not at this home (left out **only with a stated reason**), and
  adds up to 12 spots only this home has. `tidyPlan` keeps the server's own
  words for built-in spots; a spot the model doesn't mention stays, and an
  answer that names none of them is thrown away ("unreadable"), so an odd
  answer never empties or replaces a list. What the model wrote (a spot's
  name, how, what to look at, where, a reason) is plain text with links and
  phone-like numbers removed (`spotText`), and a later review is told a
  home's own spot as a quoted description, never in the server's voice
  (`forModel`): a note left in view of the camera must not become an
  instruction. Left-out spots are listed with their reason and an "Add
  back". The list (`spots`, per home, `homeSpots()`) is what every later
  visit asks for, shows and tells the reviewer; photos taken for a spot
  that has left the list keep their built-in meaning. Only the stills the
  list points at are kept (shown beside each spot, until a new
  walk-through, "Use the standard list" or the home is deleted); the rest
  are deleted when the list is made, when a new walk-through starts, or a
  day after an unfinished or interrupted one (`dropAbandonedStills`, on a
  read and hourly from `index.ts`). Filming again keeps the list in use
  until the new one is made. Status: `filming` → `planning` (claimed under
  the plan's advisory lock, background job, heartbeat every 30 s, stale
  after 3 minutes, the page asks again once and then offers "Try again") →
  `ready`; a failure goes back to `filming` with a problem code and the
  stills kept, "Try again" is a tap. Before 0134 every home uses the
  built-in list, the plan reads as `off` and its POSTs answer 503.
- **Reminders** (AJ, 2026-12-17: "Does this provide reminders?";
  `lib/homeCheckReminders.ts`, `lib/homeCheckReminderRules.ts`,
  `home_check_reminders`, migration 0136, `pages/HomeCheckStart.tsx`). Each
  home's Home check card has "Remind me": never (no row, the default) or
  every 1, 3, 6 or 12 months (`PUT /api/home-check-reminders/:propertyId`).
  The count starts at that home's last finished check, else the day the
  reminder was set (changing the time frame doesn't restart it); due days
  are counted from that start, so the 31st doesn't drift. A home that came
  due shows for **14 days** (`REMIND_SHOW_DAYS`), then stops asking until the
  next time round; finishing a check restarts the count. While it shows:
  a "Needs a look" row on Home (`GET /api/home-check-reminders/due`, parents
  only; read key `home-check-due:<propertyId>`) and a phone push on the due
  day, then weekly while it shows, through the parent alerts (kind `homeChecks`,
  `parent.home-check`, 9 AM–8 PM on the parent's clock, held by quiet
  hours, and not sent at all when neither the parent's nor the household's
  zone is known; the words are the home's name and nothing a check found).
  Both lead to `/home-check/start/:propertyId` (the one pattern in
  `public/sw.js`'s `NOTIFICATION_ROUTE_PATTERNS`), which opens the check
  under way, else shows one "Start a home check" button: a link alone never
  starts a check, since starting makes a visit and prunes a home's oldest. The time frame lives on the card, not in Settings (the
  household's things stay on their tabs); the push switch is Settings →
  Notifications → What to tell me → Home checks, on by default. Never
  `/api/kiosk` or voice (`test:home-check-reminders`). Before 0136 the card
  has no picker, nothing is due and saving answers 503.
- **Photos** are shrunk in the browser to the largest size the model reads
  whole (28 px patches, edge ≤ 2576, ≤ 4784 patches: an iPhone photo becomes
  2212×1659; `modelSize`, the same numbers as the server's `fitsModel`) so
  the model's pixel boxes line up, plus a small copy (long edge 1092; the
  server takes up to 1120). Redrawing drops the phone's location, and the
  server strips again, strictly (`stripPhotoMetadata(…, { strict: true })`:
  of a JPEG's app segments only JFIF, the ICC profile and Adobe's stay),
  since these bytes go on to Anthropic. JPEG only, 4 MB / 512 KB, 40 a visit, 3 a shot, 150 uploads an hour
  per household; the upload route has its own 7 MB body limit in `app.ts`.
  They live only in the database (`home_check_photos`, the repo is public),
  served `private` with `Vary: Cookie`, `nosniff` and a `default-src 'none'`
  CSP. The newest
  8 visits per home are kept; deleting a visit deletes its photos (tasks
  made from it stay).
- **The model** is Claude through the official SDK (`ANTHROPIC_API_KEY`):
  `claude-opus-5-5` unless `HOME_CHECK_MODEL=claude-fable-5-2`, effort high,
  structured output (the three schemas in `homeCheckPrompts.ts`), the
  refusal fallback on (`fallbacks: "default"`), one SDK retry, 150 s, the
  SDK's log level pinned to `warn` (`debug` prints requests, photos
  included). Only `end_turn` with parseable JSON counts. The system message
  is fixed text; what the household wrote (`homeData`) goes in as the first
  user block inside `<home_data>`, never as instructions, and the model has
  no tools. It sees the photos, the home's
  name, cabin or house, the **state** from the address (never the address),
  Quick setup's answers, the home's maintenance task titles and dates (so
  it doesn't repeat them), the answers just given and, for a shot also
  taken last visit, that earlier photo and what was found then ("since last
  time"). Everything it returns goes through `tidyQuestions` / `tidyReview`
  / `tidySummary` (plain text, capped, boxes clamped to the photo and
  stored as fractions, unknown values dropped) before it is saved or shown.
  A photo's review reaches the page only once the visit is `done`.
- **Cost is bounded** (in memory, per day): 160 photo reviews and 16
  question/summary calls per household, 600 and 80 server-wide
  (`HOME_CHECK_CALLS`); Harper's key also spends `AGENT_AI_LIMITS` on
  `/questions`, `/review` and a walk-through's `/make`. About 3–5 cents a photo on Opus 5.5. Keep
  both caps if you change either.
- **Findings into Maintenance**: "Add to Maintenance" makes one one-time
  task on that home (category from the finding, due in 7 / 45 / 90 days by
  severity, the finding's words as the description), exactly once per
  finding (`home_check_marks`, under the property's advisory lock; a task
  with the same title is linked, not doubled). "Already knew" / "Not right"
  are stored marks, for judging quality later; nothing reads them yet.
- Never log a photo, a prompt, an answer or a finding: the log line
  ("Home check") has the event, counts, a problem code and milliseconds.
- Before 0133 the card is hidden and the routes answer 503 `notReady`.
  `HOME_CHECK_FAKE=1` (ignored in production; `HOME_CHECK_FAKE_MS`) answers
  with made-up findings for local work. Tests: `test:home-check-rules`,
  `test:home-check-reminders`, `test:home-checks` (the whole flow over HTTP
  on a throwaway schema; run it with `NODE_ENV=production`), web
  `test:home-check`.

## Quick setup: maintenance and chores (`/home-setup`)

A question-driven setup any household can run at any time (`pages/HomeSetup.tsx`,
`components/home-setup/`, `routes/homeSetup.ts`, `lib/homeSetup*.ts`,
`home_setup_answers`, migration 0096; PR #146). Reached from a Quick setup
button on Maintenance and Chores and from Settings. Parents only.

- Tap-to-choose questions about each home (type, age, heating and cooling
  with filter sizes, water heater, well or septic, outdoor jobs, appliances,
  detectors, cars with the main home) and each kid (age-appropriate chores
  pre-ticked, how often, points or pay). A **cabin** step asks whether the
  place is opened and closed each year, about propane, dock or boat lift,
  roof snow and mice, and whether it's rented out; answering "another
  place" creates a cabin property once (never two).
- Answers become a list from a built-in catalogue (`homeSetupCatalog.ts`):
  how often, the season or month, a category, adjusted for climate. A
  review screen groups it by area; items can be unticked or edited, and one
  button adds them, each on its own property. Anything the household
  already has (similar title, `homeSetupMatch.ts`) is skipped and shown.
- Adding is one transaction and safe to retry (`last_add_request_id`), like
  `routes/onboarding.ts`. No AI. Turnover cleanings are left to rental
  calendars; the only cleaning item is an optional deep clean.
- Tests: `test:home-setup` (catalogue and answers) and the Postgres
  integration test.

## Rental calendars and turnover cleanings (Maintenance → a cabin)

A rental listing's calendar export (Airbnb, VRBO, any iCal link) tells
HomeHub when guests check in and out; each guest stay gets a turnover
cleaning on its checkout day (`routes/rentals.ts`, `lib/rentalCalendar.ts`,
`lib/rentalTurnovers.ts`, `components/rentals/`, migration 0097; PR #145).
**Signed-in app only, never the wall screen** (Homie can read stay dates,
see Voice). Airbnb's host API is partner-only: never scrape it or sign in to it.

- Settings → Connections → Rental calendars (parents only): up to 5 links
  per property, each read once before it's saved; arrival and departure
  times (default 4 pm / 11 am, since exports are dates only); a checklist
  for every cleaning.
- The link is a secret: stored encrypted (purpose `rental-calendar-link-v1`),
  bound to its household and property, never sent back or logged; only its
  host is kept in the clear. Fetched only through the calendar feeds' safe
  fetcher. Kept per stay: dates, reserved or blocked, and a hash of the
  event's UID. **Never** the reservation code, link or guest phone digits.
- Maintenance → the cabin shows a Turnover cleanings card: overdue, today
  and upcoming, each with when the next guests arrive, same-day turnovers
  flagged, Mark done with an optional "who cleaned it", Undo, the checklist,
  and the coming stays. The app's Home shows one line per rental when a
  cleaning is due within a week.
- A moved reservation moves its cleaning; a cancelled one drops it unless
  it was already done. A failing read keeps the last good copy, shows why,
  and after 6 hours raises the usual "sign in again" banner.
- Cleaner accounts see their assigned property's turnover cleanings (dates,
  same-day, next arrival, checklist) and mark them done or tick the
  checklist; never calendars, the stay list or settings (`cleaningScope` in
  `routes/rentals.ts`, test `test:rental-cleaners`). The checklist is shown
  to the cleaner: Settings says to keep codes out. Test:
  `test:rental-calendar`.

## School calendar (Settings → Calendar & weather)

The kids' school calendars decide which days have no school, a late start
or an early release (`routes/schoolCalendar.ts`, `lib/schoolCalendar.ts`,
`lib/schoolCalendars.ts`, `school_calendars`, migration 0098; PR #147).
They are **never shown** on the wall screen; they only decide school days.

- Up to 4 iCal or webcal links (one per school). Help text says where
  district sites keep the Subscribe/iCal link; a pasted web page gets "that's
  a page, not a calendar link". Never scrape HTML.
- Stored and fetched like the wall screen's own calendars (encrypted, own
  key purpose, never sent back, safe fetcher). The last good copy keeps only
  dates and kinds, never titles. Settings previews what was understood
  ("No school: Dec 21 – Jan 1…") so a parent can spot a miss.
- The wall screen gets only `school.days` (date, kind, time, delay) from
  yesterday to two weeks ahead; `isSchoolDay` uses them.
- Departures named school, bus, carpool or drop-off follow it unless a
  parent switches one (`departure_rules`): none on a no-school day, shifted
  by a stated late-start delay, skipped on a late start without one; early
  release changes nothing; a typed special date wins.
- **"Snow day if needed" is a school day** (2026-12-29; `saysDayOff`, the same
  function in `schoolCalendar.ts` and `kioskSchool.ts`): a snow, weather or
  e-learning day only pencilled in ("if needed", "possible", "make-up") isn't
  a day off; with "No School" or a break in the title it still is.
- Voice: "is there school tomorrow?" is a free pattern (topic `school_day`),
  and the AI sees today's and tomorrow's school status.
- Repeating events: `lib/icalRepeats.ts` (shared with `lib/kioskFeeds.ts`,
  PR #148) refuses events that repeat hourly or several times a day before
  expanding them, skips events with more than 1,000 excluded dates, and
  expands at most 2,000 repeating events per read. It reads both rule
  formats node-ical has used, so a library upgrade can't quietly switch the
  check off (that happened once). An event like "Meds" at 8 and 8 no longer
  shows on the wall screen.

## Meal & shopping setup (`/kitchen-setup`)

A few questions each parent answers once (`pages/KitchenSetup.tsx`,
`components/kitchen-setup/`, `routes/kitchenSetup.ts`, `lib/kitchenSetup.ts`,
`lib/kitchenSetupRules.ts`; tables `kitchen_setup_progress` and
`household_meal_profile`, migration 0082). Parents only: an approved adult
account linked to a parent record.

- **Household parts** (stores, each store's aisle order, what's bought where,
  how the family plans, kids' tastes, favourite recipes by photo or link) are
  done once by whoever gets there first. The other parent gets a short review
  of them, then only their own questions (cooking nights, usual store, likes).
- **The prompt** is a card over the page (`KitchenSetupPrompt`), never a wall.
  Tracked per account, on the server: at most 3, then never again. After the
  first it comes back on a new sign-in (a session started since the last
  prompt) or 3 days later, whichever is first, because phones stay signed in
  for months. Showing it is what counts, so "Not now" and closing the app are
  the same; "Never ask again" stops it at once on every device. Existing
  accounts are asked too (no row = never asked). The rule is `shouldPrompt`;
  `test:kitchen-setup` covers it. Always reachable from Kitchen → Shopping (a link under Grocery stores).
- Answers reach the assistant and the meal planner through
  `mealProfileContext` (appended to the family's memories in `routes/ai.ts`).
  Kids' tastes live in the household's answers, not `ai_memories`: a memory
  about a kid is only shown to that kid's own account.
- "What do you buy where" writes the grocery store memory (above).
- Until 0082 is applied nobody is prompted and the page says it isn't
  switched on yet.

## Grocery cost estimate

What this week's list will cost (`lib/groceryEstimate.ts`,
`lib/groceryEstimateMath.ts`, `routes/groceryEstimate.ts`; tables
`grocery_prices` and `grocery_estimates`, migration 0083). No store has a
price API, so it is always a low–high range and always called an estimate.
Adults only.

- A line the family has a price for (`grocery_prices`: typed, or from a
  receipt a parent confirmed) counts at that price ±10%, times a plain count
  ("2 bags"; a weight like "2 lbs" is one line). The newest price at the
  item's own store wins, else the newest anywhere.
- Everything else goes to the model in one call (`gpt-5.6-luna`): name,
  amount, store name and the home's state (from the address; the address
  itself never leaves). What it can't price is listed as "not included",
  never guessed. Its answers are checked (`cleanAiRange`) and can only fill
  lines it was asked about.
- **Cost is bounded**: the last estimate is saved per list with a hash of the
  lines and prices used, so opening the list is free and `GET
  /api/grocery-estimate` never calls the model. `POST …/refresh` calls it only
  when something changed and a line lacks a price: 6 a day per household, 100
  server-wide (`ESTIMATE_LIMITS`). Keep both if you change either.
- **Receipts are prices only** (`lib/groceryReceipt.ts`,
  `lib/groceryReceiptRules.ts`, `components/grocery/ReceiptScanner.tsx`):
  `POST /api/grocery-receipt/read` sends one photo to the model and saves
  nothing; the photo is never stored. `cleanReceipt` decides what comes back:
  product names (no links, no runs of 5+ digits), a price for one, a date in
  the last year, and a store only if it matches one of the household's own.
  A parent checks the lines, then `POST /api/grocery-prices/receipt` saves
  them (`source = 'receipt'`). 10 photos a day per household, 50 server-wide
  (`RECEIPT_LIMITS`). Never keep totals, card digits or anything else from a
  receipt. Test: `test:grocery-receipt`.
- Routes log error names only: an error's message can hold what's on the list.
- Test: `test:grocery-estimate` (sums, then Postgres with a made-up model).

## Workouts

Workouts is out of the nav until the signed-in person takes part in one
(`GET /api/workout-status`, `lib/workoutStatus.ts`); /workouts then shows a
start card. Settings → Notifications links to it.

**Parents only** (security review, 2026-12-23): every route in
`routes/workouts.ts` except `GET /workout-status` starts with
`workoutParentsOnly`. An approved family account linked to a parent record
(admin or not) and Harper's key get the whole household's workouts, both
parents' and Together ones; a cleaner, a kid's login or an adult not linked
to a parent gets 403 before anything is read or written. Only parents take
part in a workout (`validateAdultIds`), and a parent who takes part can't be
made a child or pet until they're off their workouts
(`PUT /family-members/:id`, 409), so there's no "taking part" case for
anyone else. `/workout-status` stays open and says "no" to them (a 403 there
would show Workouts in their nav). A new workouts route must start with
`workoutParentsOnly`: `test:workout-access` (real app, throwaway schema)
fails otherwise. Every route there catches its own errors and logs them only
through `failure(err)`, the error's name and code: a failed query's error
holds the values it sent (titles, notes, goals, limitations), and an uncaught
one reaches Express's default handler, which prints all of it. Preferences
take whole numbers only (the generated schema doesn't check `integer`).

The page opens on the week's plan (`components/workouts/WorkoutWeekGrid.tsx`):
each workout shows whose it is by family colour, "Together" with both
colours, and a circle to check it off (`/workout-sessions/:id/complete`) or
uncheck it (`/reopen`, planned workouts only). Until the week has loaded
each day shows a loading shape, never "Rest" (empty reads as rest). A
parent with nothing planned while others have plans gets one row with Plan
with AI and Paste a plan; nothing is planned for anyone. The coach is a side
panel,
logged (completed) workouts have their own section. The old automatic
follow-ups (a next-morning push, Home and Workouts check-ins) stay removed at
the family's request; the `workout_follow_up_time` column and
`/workout-sessions/overdue` remain but nothing uses them. In their place, AJ
asked (2026-12-15) for one **opt-in** reminder, below.

- **Health** (Workouts → Health, `components/workouts/WorkoutHealth.tsx`,
  `GET /api/workout-health`, `lib/workoutReminders.ts`, math in
  `lib/workoutHealthMath.ts`, test `test:workout-health`): this week and
  month done / skipped / moved / not marked, minutes, type (strength, cardio,
  mobility by exercises' muscle groups, else the title), sets and pounds
  lifted, week streaks, planned-done-in-a-row and a 12-week chart. **Only the
  signed-in parent's own workouts and Together ones they're in**, never
  another adult's. HomeHub's own data only: a web app can't read Apple Health
  or a watch.
- **"Mark your workout" reminder** (Settings → Notifications → Your workouts,
  or the Health tab; `workout_reminder_settings`, migration 0114): per adult,
  **off until they turn it on**, with a time (05:00–22:59, Workouts'
  timezone). A planned workout of theirs dated today and still open at that
  time gets one web push per device per day (`dueWorkoutReminders`, through
  `notificationPlanner.ts`; never to the parked Expo app, never after 23:30).
  The push has Done / Skipped / Tomorrow buttons (the service worker shows
  `Notification.maxActions` of them: two on Chrome, none on iPhone) that
  call `POST /api/workout-reminders/:id/answer` with the person's own
  cookie; a failed answer, or a tap on the notification, opens
  `/workouts?mark=<id>` with all three and a day picker. Only an adult taking
  part may answer; "Pushed" defaults to tomorrow, up to 14 days ahead.
- **Moves are counted** in `workout_moves` (0114): the answer route and the
  app's Reschedule (now the same day picker, not a typed date) add a row in a
  savepoint, so before 0114 moving still works and Health shows 0 moved.
  "Skipped" is the existing `skipped` status.
- All of it is signed-in app only: nothing under `/api/kiosk`, no voice tool,
  and the agent key acts as the owner there, as everywhere since 2026-12-15.
  Test: `test:workout-reminder`
  (planner, dev database), the service worker's in
  `test/sw-notification-navigation.test.mjs`. "Paste a plan"
(`POST /api/ai/workout-import`, `WorkoutImportPanel.tsx`) turns text or a
screenshot from anywhere (the owner's Grok chat) into the same editable plan
the AI planner makes; nothing is saved until it's reviewed. "Copy for Grok"
(`CopyForGrokButton.tsx`, text from `lib/workoutExport.ts`, test
`test:workout-export`) goes the other way: the week on screen (plan, what was
checked off, extra logged workouts, exercises) as plain text on the clipboard,
nothing sent anywhere. There's no live sync with Grok yet.

## Colour themes (Settings → Look & feel)

One theme per household (`household_themes`, migration 0073,
`lib/householdThemeSettings.ts`; ids in `lib/householdTheme.ts`), worn by the
app and the wall screen (`summary.theme`). No row means Cotton Candy, a
pastel. The colours live only in the web app (`src/lib/themes.ts`):
`applyTheme` writes them as CSS variables for light and `.dark`, so
`bg-primary`, `bg-muted`, `bg-card`… follow the theme everywhere. Light or
dark is still per browser; the wall screen keeps its own Light & dark rule.
Things to know:

- `test:themes` (home-hub-web) checks every text pairing at 4.5:1 in
  light and dark, that the server's id list matches, and that each theme's
  person colours are in `PERSON_COLORS` under the same names. A new theme
  needs all three.
- `primary` is used both as a fill and as text (`text-primary`), so it has to
  be deep in light mode; the pastels are the page, `secondary`, `accent`,
  the page wash (`.theme-wash`, `--glow-a/b`) and the person colours. In dark
  mode primary is a pastel with dark text: use `text-primary-foreground` on
  `bg-primary`, never `text-white`. Use `secondary`/`accent` as fills with
  their `-foreground`, not as text.
- Person colours stay per person; a theme only offers its palette first in
  the picker and "Use theme's person colours" (Family colours) hands them out.
  Each theme also has a `family` colour reserved for things that are
  everyone's.

## Home → Activity (who did what)

The Home page's Activity card (`components/activity/HomeActivity.tsx`,
`routes/activity.ts`, `lib/householdActivity.ts`, migration 0080) lists
what the family did lately: chores checked off or approved, groceries added,
meal plan changes, recipes saved, reminders added at the wall screen, points,
wallet money, reward approvals and kids' requests. Things to know:

- Record with `recordActivity` / `recordForAccount` *after* the action has
  succeeded, outside its transaction. They never throw, and log only the
  error's name. Repeats with the same `groupKey` by the same person within
  30 minutes become one item ("Holden added 3 items to Groceries").
- Who did it: the signed-in account's linked family member (else their
  display name); at the wall screen, the kid whose chore or request it is; by
  voice, "Wall screen". Store titles the household already saved, never what
  someone said (no transcripts) or free text the action didn't keep.
- Money, points and kids' requests are `audience = 'adults'`: only approved
  adults linked to a parent record see them. Other family accounts see the
  rest; cleaners see nothing. The feed is household-scoped and is never read
  from `/api/kiosk`; the wall screen doesn't show it.
- Kept 30 days (pruned when the feed is read). "Mark all read" is per
  account (`household_activity_reads`); your own actions never show as new.
  Test: `test:household-activity`.
- **Read means archived** (owner, 2026-12-24; `lib/activityFeed.ts`,
  `lib/comeBackRules.ts`, migration 0153 `home_item_returns`): For you lists
  only what this account hasn't read, Needs a look included. Read = seen
  (1.5 s on screen with someone at it: visible, focused, touched in the last
  minute, `lib/presence.ts`), checked off (a second check tap within 400 ms
  is ignored) or opened. The screen sends back the read time it started the
  visit with (`keepFrom`), so nothing vanishes while it's looked at.
  Something that needed a parent and is over goes straight to the Archive.
- **The Archive** (`/activity`, `GET /api/activity/history`, 30 days, 25 a
  page, cursor on millisecond `updated_at` + id): its first page carries
  `stillHappening`, everything still going on, listed only there ("Still
  waiting" for asks, kids' jobs, maintenance and home checks; "Still
  happening" for the rest). Home's "All caught up" line counts it. A new
  kind that can need action goes in `ACTIONABLE_KINDS` and
  `stillNeedsAction`, read from HomeHub's own tables only.
- **What's still happening comes back**, unread, per parent, with a "still"
  push through the parent alerts (same tag and switch):
  - A thermostat past its limit every 4 h, held by quiet hours unless it's
    5°F further past than at the last notice (then at once). After a restart
    repeats wait for the first thermostat check, 5 minutes at most.
  - The hot tablet hourly, only while it reports, held by quiet hours.
  - Waiting things (kids' asks, broken connections, low Ring batteries,
    overdue maintenance, home checks, kids' home jobs) daily at 9 AM on the
    parent's clock (or when quiet hours end), never the day they started.
    One push per kind for connections and batteries; home checks push
    weekly; overdue maintenance has no push. No saved zone holds them.
  - The timed ones are rows in `home_item_returns` (`runComeBacks`), written
    only if `came_back_at` is unchanged, so two servers push once, and
    deleted only when the alert clears. Before 0153 those stay on Home.
  - One-time things never come back. "Back to normal" follows a repeat too.
- **Reading closes the phone's notification**: items still going on carry
  `pushTag` (space-separated when two); the page posts `CLOSE_NOTIFICATIONS`
  to `public/sw.js`. iPhone's `close()` is unreliable (WebKit 280766), not
  yet tried on a real one. Tests: `test:come-backs`, `test:activity-feed`,
  web `test:home-reading`, `test:notification-navigation`.
- **One item at a time** (owner's ask 2026-12-14; migration 0113,
  `household_activity_item_reads`): each Home row has a check button (and a
  swipe left on phones) that takes it off Home for that account only, with
  an Undo under the list (never above it, so rows don't shift under a
  second tap) that brings back everything marked in the last 6 s
  (`DELETE /activity/:id/read`). `read_at` is kept, so a grouped
  item that grows again comes back. Rows go with their item (FK cascade),
  so the 30-day prune covers them. Until 0113 is applied the button is
  hidden (`canMarkItems: false`) and the POST answers 503.

## Home and the sidebar (signed-in app)

Tidied at the owner's ask, 2026-12-14 (`pages/Dashboard.tsx`,
`components/layout/Shell.tsx`). Home is for making lists and seeing what
needs a parent:

- Top to bottom (owner, 2026-12-15, "stripped out"): a one-line greeting;
  quick actions as quiet pills (`components/home/HomeQuickActions.tsx`: add to
  the grocery list, add a to-do, new list, and the sitter switch, which says
  "Sitter's here · Turn off" while on, `HomeSitterSwitch.tsx`; turning it on
  opens the sitter check-in first; no banner); **For you**
  (`components/home/HomeForYou.tsx`): Needs a look (overdue maintenance, then
  `needsAction` activity), Get ready (calendar ideas, parents only; see
  "Get-ready ideas"), New (unread activity) and Not set up yet
  (Settings' suggestions through the shared `useSetupSuggestions`, so hiding
  one hides it in both places), each row crossed off or ignored with one
  sticky Undo line under the list; **Today** (compact; with no calendar, one
  line from `GET /api/app/today-line`); then rental cleanings, cabin
  security, Ring and the thermostat tiles (he changes the temperature from
  them; keep them on Home). Thermostat and tablet-heat alerts are For you
  rows, not banners. From 1024 px Home's column is left-aligned and stops
  short of the Ask HomeHub button.
- **Home's own rows** (`routes/homeSnoozes.ts`, `lib/homeSnoozes.ts`,
  migration 0123 `home_item_snoozes`): overdue maintenance and a home check
  due aren't Activity items, so reading one is `POST /api/home/snoozes {key,
  read: true}`, which hides it for that person until the next 9 AM. It takes
  only `maintenance-overdue` and `home-check-due:<propertyId>`; add a new
  named row in `NAMED_HOME_ROWS`. ("Not today" went 2026-12-24.)
- **Start here** (`/start`, `pages/StartHere.tsx`): home, kids' birthdays,
  calendars, wall screen; no server routes of its own; Settings → Advanced →
  Setup.
- The app's Calendar has a month view (`?view=month`,
  `/api/app/calendar?range=months`): a separate cache entry (`url#months`) and
  no AI sorting or people calls; never let it feed the wall screen's cache.
  Tapping an event opens a details sheet (`EventDetails.tsx`,
  `lib/calendarEventDetails.ts`): title, when, leave by, which calendars,
  who (a household admin can change who; see "Who each event is for").
  Never description or location: `/api/app/calendar` doesn't send them,
  and adding them is the owner's privacy call.
  Its week view starts at today (owner, 2026-12-17: days already over fall
  off): "Coming up" is today + 6 days, "The week after" the 7 days after
  (`rollingWeekStart` in `components/calendar/week.ts`, test
  `test:calendar-week`), inside the server's 14 days ahead. It rolls over at
  local midnight on the page's minute clock. Home's Today and the wall
  screen keep their Monday weeks.
- **The phone tab bar is docked** (2026-12-21, PR #277, the owner's iPhone
  report): full width and flush with the bottom, a top hairline, the frosted
  card background running under the home indicator
  (`env(safe-area-inset-bottom)` is padding inside the bar). Its height is
  `--phone-tab-bar` (`index.css`: 4rem tabs, 3.5rem compact, + 1px + the safe
  area). The page's bottom spacer is that height, and anything that sits just
  above the bar (the More sheet, Undo bars, notices, sticky Done/Undo lines)
  is `var(--phone-tab-bar) + 0.5rem` (sticky ones minus the page's 1rem
  padding). Use the variable, never a repeated number. Settings stays under
  More (the bar holds Home, Calendar, Kids, Kitchen, Ask and More).
- **The main home** is one rule, `mainHome()` (`lib/mainHome.ts` on the
  web, `test:main-home`): a home typed house, else one not named like a
  getaway (cabin, lake, rental, up north…), else the oldest. Maintenance,
  Kitchen, Kitchen setup, Settings' home list and Home's quick grocery add
  use it; never `find(type === "house") ?? properties[0]` (Settings' "Add
  property" used to start on Cabin, so a main house could be typed cabin).
  A home picked in Settings is saved as its id and wins (`openingHome`); a
  saved bare "cabin" (`defaultProperty`, the old built-in default) is read
  as "house". Maintenance has a **Vehicles** tab (category `vehicle`; car
  tasks show there, never under a home) and a "Due soon / Overdue · all
  homes" card at the top.
- No summary tiles, "On the Menu" or "Tasks & Maintenance" any more.
  Overdue maintenance is one row under Activity's "Needs a look"
  (`needsLook` on `HomeActivity`), from the dashboard's own count.
- The sidebar and phone tab bar have one **Kids** entry (chores, stars,
  wallet, alarms at `/kids`); `/chores` and `/tasks?view=chores` redirect
  there. **Teams** and **Music** are gone from the app's nav: `/teams`
  redirects to Settings → Kids → Fantasy teams, `/music` to Settings → Music.
- **Each signed-in page is its own chunk** (`SignedInApp.tsx`,
  `lib/lazyPage.ts`): a small spinner shows in the page area while one
  loads (Shell and nav stay put), the rest are fetched when the browser is
  idle after the first page draws, and an already-loaded page draws at once
  (`preloadablePage`), so switching tabs doesn't flash. A failed chunk
  reloads once, then shows the "didn't finish loading" screen; a failed
  idle prefetch never reloads.

## Connections health ("sign in again")

`lib/connectionHealth.ts` reports which linked services need a parent:
Spotify, Sonos, the wall screen app's relay, ecobee, Honeywell, SimpliSafe,
Ring, Hatch, calendar links and ESPN fantasy. A lost ecobee or Honeywell
sign-in is reported only here; the thermostat alert check (every 10 minutes)
runs this registry so it's reported even with nobody in the app, and it
never takes a temperature alert down. Things to know:

- **It never calls a provider.** Each check reads what HomeHub already
  stored: a `needs_reconnect` flag, Spotify's granted scopes, the relay's
  `last_seen_at`, or what the server remembers about a recent failure (Hatch
  refusing the saved password, a calendar link failing every read for 6
  hours). The memory-only ones start fresh after a restart.
- **A new connection is one entry in `CONNECTION_CHECKS`**: its id, label,
  Settings section and the wall-screen feature it breaks.
- Parents and admins see it in the signed-in app (`GET
  /api/connections/health`, everyone else gets an empty list): a banner on
  every page except Settings, a red count on Settings, a note on the
  affected Settings tiles, and one Home → Activity item per break
  (`connection.broken`, adults only, kept until fixed, deleted on reconnect).
- **The wall screen gets no list.** Its lines stay plain ("Music needs a
  parent to reconnect it in HomeHub"), with no service name or menu path,
  and the kiosk summary carries at most a yes/no per feature it already
  shows (`calendar.needsParent`). Don't add a route under `/api/kiosk` that
  lists connections.
- A break is pushed to parents' phones once (see Phone alerts). Test:
  `test:connection-health`.

## Phone alerts for parents (Settings → Notifications → What to tell me)

One server pass a minute (`lib/parentAlerts.ts`, rules
`lib/parentAlertRules.ts`, test `test:parent-alerts`) pushes, through the
existing web push, to parents' devices only (approved family accounts linked
to a parent, still signed in somewhere): a broken connection, the wall tablet
hot and cooled down, thermostat alerts and back to normal, doorbell rings,
kids' grocery/reward asks (grouped, one per kind per device per 30
minutes), get-ready ideas from the calendar (see below) and a home due for
its photo check-up (see Home check → Reminders; an alert may carry
`between`, a daytime window on the parent's clock). Per-parent
switches and quiet hours (`parent_alert_settings`, migration 0121; no row =
connections, tablet, thermostats, calendar ideas and home checks on,
doorbell and kids off, quiet 22:00–06:30; a switch whose column isn't
migrated yet reads as its default). Thermostat alerts ignore quiet hours; everything
else waits, except a ring, which is dropped after 3 minutes. It reads
HomeHub's own tables at send time (no hooks where things happen) and dedupes
in `notification_delivery` (`parent.*`); "back to normal" only goes to
devices that got the alert. Words are plain: no account names, a kid's first
name only, never what they typed. Log kinds and counts only.

- **The doorbell watch** (`lib/parentAlertsRing.ts`) is the fallback to Ring's
  push (see Ring): only while a parent has doorbell pushes on and isn't in
  quiet hours, and only for doorbells push doesn't cover yet (not live, no
  ring of that doorbell delivered on this registration, or one missed). It
  reads each such doorbell's history at most once a minute (2 doorbells), a
  covered one every 10 minutes to catch a missed ring, the device list every
  15 minutes, and 300 Ring reads an hour server-wide, through ringClient's
  session and its two GETs. A pushed ring reaches parents' phones at once
  (`kickParentAlerts`). The wall screen's pop-ups read the same memory.
- **Ring camera batteries** (`lib/ringBatteryRules.ts`,
  `lib/ringBatteryWatch.ts`, migration 0138 `parent_alert_settings.ring_battery`,
  on by default; AJ's ask 2026-12-18). A battery camera at 20% or less starts
  a low spell that ends at 40% or more (or when Ring stops listing it); going
  offline while low says "may be dead" in the same spell. Wired cameras and
  chimes never alert. Each spell is one Home → Activity row
  (`ring.battery-low`, adults only, never pruned while low, deleted on charge
  or disconnect; the camera is a keyed hash, never Ring's id), shown in For
  you → Needs a look ("Front Door camera battery 15%"), and
  each phone gets one push per row ("Front Door battery is low (15%). Charge
  it or swap the battery."), held by quiet hours. Names are Ring's or the
  family's spoken name. Rows follow the newest device list any read brought
  (Home, Settings, a live view, the doorbell watch); the battery watch reads
  `clients_api/ring_devices` itself only when none came in the last hour,
  only while Ring is connected and not needing a reconnect, only for
  households where a parent has the switch on and isn't in quiet hours,
  inside the 300-an-hour cap, backing off 15 minutes doubling to an hour.
  Never `/api/kiosk`, voice or the AI. Logs: kinds, counts and reason codes,
  never names. Before 0138 the switch reads as on and saving leaves it out.
  Fake Ring modes `battery_low` / `battery_dead`. Test: `test:ring-battery`,
  plus `test:parent-alerts`.

## Get-ready ideas from the calendar (Home → For you)

The day before a family event HomeHub suggests prep ("Cabin trip tomorrow →
Pack for the cabin"); a parent taps **Add as chore**, **Add to-do** or **Not
needed**. **Suggest only: nothing is ever created by itself** (owner,
2026-12-17). `lib/calendarSuggestions.ts` (rules, the model call),
`lib/calendarSuggestionsService.ts` (the job, Home rows, actions),
`routes/calendarSuggestions.ts` (`/api/home/calendar-ideas*`),
`lib/calendarIdeas.ts` and `HomeForYou.tsx` on the web, migration 0130.

- A job every 30 minutes takes family events (the family/work sort) starting
  tomorrow or the day after on the household's clock (multi-day from their
  first day; one already under way is skipped) and asks `gpt-5.6-luna`
  (Chat Completions, strict JSON, like the sort and people passes) for at
  most 3 ideas an event, 6 a run; most get none. Plain words ≤ 60, member ids
  from the household only, each idea moderated (fails closed). The model
  sees title, start, days, all-day, calendar name and first names only,
  never description, location, attendees or links, as quoted user content.
  Answers are cached by event content for 30 days
  (`calendar_suggestion_answers`); 4 calls a day per household, 100
  server-wide, no retries. Never log titles or idea text.
- Add as chore: one once-chore per kid it names (else the event's kids, else
  every kid), due the day before, **0 stars** until a parent sets them. Add
  to-do: the House projects list. Undo (2 minutes) deletes only what nobody
  has ticked; if anything survived it answers 409 and the idea stays added.
- Event titles aren't stored (Home reads them live by event key, so a
  cancelled event's ideas vanish); idea text is (it may describe the event),
  until 14 days after the event. Parents only (`requireApprovedLinkedAdult`'s
  rule; an admin flag alone isn't enough). Never `/api/kiosk`, the wall
  screen or voice. Harper's key may use the routes (none calls a model).
- The push ("Get-ready ideas from the calendar", on by default,
  `parent_alert_settings.calendar_ideas`): one grouped push per device from
  4 PM the evening before until quiet hours, else the next morning before
  10 while the event is still ahead; counts only, never titles (a lock
  screen showing "Cabin trip" says the house will be empty).
- Before 0130 Home shows nothing new, actions answer 503 and the other
  notification switches still save (the column is left out). Apply it on its
  own. `CALENDAR_IDEAS_FAKE_EVENTS` (local only) is a JSON file standing in
  for a household's calendar. Tests: `test:calendar-suggestions`,
  `test:parent-alerts`, web `test:calendar-ideas`.

## Tasks: projects, to-dos, maintenance (`/tasks`)

One page, two tabs (`pages/Tasks.tsx`, `?view=todos|maintenance`), each
shown only when its `visibleTabs` entry is on (`tasks`, `properties`). Kids'
chores live only on the Kids tab since 2026-12-15 (`/tasks?view=chores`
redirects to `/kids`). The sidebar label stays "Tasks". Nothing here is on
the wall screen.

- **House projects** (`lib/houseProjects.ts`, `components/tasks/Projects.tsx`,
  migration 0102): every household gets one ready-made "House projects"
  to-do list, made the first time `GET /todo-lists` runs and never again
  (`todo_project_lists`, one row per household, plus an advisory lock). The
  list always comes first and can't be deleted (409). Its items are projects:
  name, optional due date, optional owner (a household parent only, checked
  on the server), notes and steps, with "3 of 5 steps" progress.
- Steps (`todo_item_steps`, at most 50 per item, 200 characters each) and
  notes (`todo_item_notes`, 4,000 characters) work on any to-do item ("Add
  steps" on ordinary lists). They live in their own tables so `todo_lists` and
  `todo_items` are unchanged: before 0102 is applied the page works as before,
  with no House projects list, and step/notes writes answer 503. Routes:
  `/todo-items/:id/project`, `/todo-items/:id/notes`, `/todo-items/:id/steps`,
  `/todo-steps/:id`, same access rule as items (household, plus the list's
  property). Test: `test:house-projects`.
- **Cleaner accounts never see House projects** (the owner's choice,
  2026-12-13, since notes may hold gate or lockbox codes). Every to-do route
  checks `hiddenFromScope`: the list is left out of `GET /todo-lists` (and a
  cleaner's visit never makes it), and its items, steps and notes answer 404
  by id. The dashboard's open to-do count leaves it out for them too.
  Cleaners keep their other household-wide lists as before. Kids may still
  edit projects and tick off steps. `createTodosRouter(exec)` takes the
  database so `test:todo-cleaners` can call every route over HTTP inside a
  rolled-back transaction.
- Homie reads projects through the `household_info` topic `projects`
  (`houseProjectsForVoice`): open projects on the House projects list only,
  with titles, due dates and steps left. Never notes, owners or any other
  list, so adults' own to-dos stay out. Read-only, no new voice actions.
  The wall screen can't tell who is speaking, so a cleaner at it can still
  hear project titles and steps (never notes): the owner chose to keep that
  (2026-12-13), as with guest dates.

## Settings page (`/settings`)

Drawn entirely from `components/settings/settingsRegistry.tsx`: add a
section as one entry there, never in `pages/Settings.tsx`.

- **Groups**: Family & people, Kids, Wall screen (with small headings: Start
  here, What it shows, How it looks; a section's `subgroup`), Voice,
  Calendars & weather (its School section holds the school calendar, rotation
  day, recess times and the breakfast menu), Music, Home & devices (id still
  `connections`), You & this device (id `account`), Advanced (its Setup
  section holds Start here and the starter lists). Never rename a
  group or section id; moving a section to another group is safe, since
  `/settings/<old group>#<id>` is sent on to the new one. Titles in sentence
  case, descriptions one plain line.
- **Settings is setup and connections only** (owner, 2026-12-15): accounts
  and roles, wall screen and voice, connected services, notifications and
  look. Nothing in Settings only jumps to a tab, and each thing lives in one
  place. The household's things (family members, colours and people; kids'
  routines and chore & reward pictures; stars & rewards; reminders, leaving
  times and countdowns; grocery stores and meal & shopping setup; homes;
  the quick setups; the babysitter switch) live on their tabs, drawn with
  `<TabSection id>` from `components/settings/tabSections.tsx`
  (`TAB_SECTIONS`); Settings neither lists nor searches them. Old
  `/settings…#id` and `?section=id` links redirect there (`tabHomeFor`, plus
  `MOVED` for retired ids). `test:settings-links` fails if the registry
  links out again. Signing in to a service (Hatch, Ring, ecobee, Honeywell,
  SimpliSafe, ESPN, Spotify, Sonos) is only in Settings; its tab shows a
  one-line "Connect … in Settings" link.
- **Fixed wall-screen settings** (owner, 2026-12-15;
  `api-server/src/lib/wallScreenFixed.ts`): light & dark automatic, snow and
  rain on, dim at night 8%, tablet heat 113°F, timer alarm bells/loud/30 s
  (production's stored choice), verse 3 hours, explicit
  off, and voice general questions, online lookups and guest arrivals on.
  Their tables and columns stay but are no longer read, and their routes are
  gone (`/api/household/kiosk-music`, `kiosk-display`, `kiosk-timer-alarm`,
  `kiosk-weather-effects`, `kiosk-night-dim`, PUT `/api/tablet-heat`) or
  narrowed (kiosk-voice PUT takes only `speechVoice` and `defaultPlace`).
  Don't bring a switch back without the
  owner's say-so.
- **Dropdowns** (owner, 2026-12-21, PR #281) are `NativeSelect`
  (`components/ui/native-select.tsx`) everywhere in the signed-in app, never
  a bare `<select>` with its own classes. It carries the shared look (pill
  corners, 44 px, chevron, focus ring, dark pickers); pass only layout
  classes. `size="sm"` in tight list rows (still 44 px on phones), `md:h-10`
  beside a plain `Input`, `border-2 border-border` in the forms with heavier
  fields.
- **Scrolling** (#223): from 1024 px (`settingsColumns` in `Shell.tsx`) the
  group menu and the sections each scroll on their own inside a
  full-height layout; under 1024 px the page scrolls as one. (A sticky menu
  inside the page scroller left its last rows below the fold.)
- The sidebar's **Kitchen** tab (meals, cookbook, shopping list, pantry;
  `pages/Kitchen.tsx`) was "Meals" until 2026-12-14. Its address stays
  `/meals` and its tab key `meals`; Homie and the wall screen still say
  "meals".
- **Search** (`lib/settingsSearch.ts`, test `test:settings-search`) runs in
  the browser over titles, descriptions, keywords and each section's
  `items`: single settings, whose `find` text (else label) is highlighted
  when picked. If that text isn't on the page, the whole section lights up,
  so keep `find` equal to a visible label when you rename one.
- **"Not set up yet"** (`components/settings/SettingsSuggestions.tsx`,
  `GET /api/settings/suggestions`, `lib/settingsSuggestions.ts`): yes/no
  facts from HomeHub's own tables only (never a provider call, never a
  link, name or code); admin-only suggestions only for admins, cleaners
  get none, kid ones only with a child in the family. "push" is this
  device's notifications, checked in the browser without registering
  anything. Hiding one is per person (`settings_suggestion_dismissals`,
  migration 0107; localStorage until it's applied). A new suggestion is an
  id in `SUGGESTION_IDS` (server), a fact in `loadHouseholdSetupFacts`, and
  an entry in `SUGGESTIONS` (web). Test: `test:settings-suggestions`.

## API key for the owner's assistant ("Harper")

`Authorization: Bearer <key>` acts as the owner's account, so his assistant
can read and change workouts, the weekly plan, the exercise library,
maintenance and to-dos with the same access as his own sign-in (`lib/agentAuth.ts`, mounted on
`/api` in `app.ts` after the cookie sign-in; `routes/agent.ts`,
`lib/agentSync.ts`, `lib/agentDocs.ts`, migration 0112).

- **Off unless** `HOMEHUB_AGENT_API_KEY` (32+ characters) and
  `HOMEHUB_AGENT_ACCOUNT_EMAIL` are both set in Railway and the email is an
  approved household admin linked to a parent. Off, a Bearer request gets 401;
  a request without one is untouched. A Bearer request never falls back to
  the cookie. `/api/relay/*` keeps its own Bearer token.
- The key must have at least 12 different characters (`openssl rand -hex 32`
  does). It is compared as SHA-256 digests with `timingSafeEqual` and never
  logged: one line per key request with method, route pattern and status.
  After 20 wrong keys in 15 minutes, wrong keys get 429 for the rest of the
  window; the right key still works. A right key gets 120 a minute, 5,000 a
  day (in memory). Every refusal says the same thing, so a stranger can't tell
  whether key sign-in is on.
- **The key outlives the owner's password.** Changing his password or signing
  out everywhere doesn't stop it; changing or removing
  `HOMEHUB_AGENT_API_KEY` in Railway does.
- **The key has the owner's own access** (his decision, 2026-12-15: "Harper
  should have access to the backend of the app in the same way I do").
  `AGENT_DENY_LIST` keeps only what would let a leaked key take over or lock
  out the family: `/auth/*` (signing in or out, sessions, passwords),
  password-setup links (`/admin/users/:id/password-link`), and the wall screen
  itself (`/api/kiosk/*`, pairing, changing or removing a paired screen, the
  exit PIN). The key also can't change who is an admin (`isAdmin` in
  `PUT /admin/users/:id`; an admin can make password links), and redeeming an
  invite never changes an existing account. He also kept
  `POST /thermostats/change` from it (setpoints and back to the schedule:
  "Harper must not change thermostats"), and `test:agent-auth` fails if that
  route is opened. Everything else, including accounts and approvals, invites,
  family members, the anniversary, Ring cameras, thermostat readings, `/ai`,
  babysitter info and third-party logins, runs as his session and behind each
  route's own checks. Paid AI calls with the key (any POST under `/ai`, plus
  the workout coach) have their own budget, 6 a minute and 60 a day
  (`AGENT_AI_LIMITS`), since most `/ai` routes have no daily cap. Keep that
  budget if a new paid route is added outside `/ai`, or add the route to it.
- Only a parent's sign-in or the key may set or clear an `externalId`. `test:agent-auth` walks every
  route in `src/routes` and fails when one that looks like sign-in, access,
  the wall screen or a token is neither denied nor listed as allowed with a
  reason: classify a new one there.
- Its successful writes show in Activity as the owner's, "via Harper"
  (`lib/agentActivity.ts`, kinds `harper.*`; workouts adults only).
- **External ids** (`agent_external_ids`, unique per household, since
  `workouts` and `maintenance_tasks` have no household column): `externalId`
  on workout and maintenance create/update, `?externalId=`, `GET
  …/by-external-id/:id`, and `PUT /workout-sessions/by-external-id/:id`
  creates or replaces a workout. **Changes**: `updated_at` on workouts,
  maintenance tasks, to-do lists and items is kept by triggers (an exercise or
  participant change touches its workout), deletions are logged by triggers in
  `agent_deletions` (ids only, 90 days), and `GET /api/agent/changes` pages
  them. Before 0112 is applied the app works and these answer 503.
- `/api/agent/docs` is `lib/agentDocs.ts`; `test:agent-auth` fails if it lists
  a route that doesn't exist. `test:agent-api` runs everything through the real
  app on a throwaway copy of the dev database's schema.

## Data model gotchas

- **Duplicate family members.** Before 2026-12-11 the first owner's sign-in
  made a new parent from the account name ("AJ Pettersen") whenever it wasn't
  linked, next to the "AJ" a parent had typed. It now links an unlinked
  parent with the same name (`lib/memberLinking.ts`). Invite links and join
  requests still create a new member on purpose (their name is self-chosen).
  Settings → Advanced → Merge duplicates (`lib/memberMerge.ts`)
  moves everything to the one kept, in one transaction. Many tables delete
  their rows with the member (wallet, points, fantasy teams…), so the merge
  checks Postgres's foreign-key list before deleting and refuses if anything
  still points at the old copy. A new table with a family member id: add it
  to `REFS` there. Wallet entries move only via the merge's
  `homehub.member_merge` setting (migration 0072).
  When both copies have a sign-in (a member can have one: unique index), the
  admin picks whose stays; the other is unlinked, not deleted. Only for a
  likely-duplicate pair, never your own sign-in, never one with a password
  used in the last 30 days (`isActiveSignIn`): otherwise one adult could take
  another's member and private assistant memories. `ensureBootstrapAdult`
  never creates a parent whose first name is already a parent's; it takes
  over its own parent from a dead sign-in (no password, or none for 90 days).

- **Meal plan weeks are Monday-based, everywhere, in UTC.** See
  `mondayForDate` (`routes/ai.ts`), `mondayOfWeek` (frontend, `Kitchen.tsx`),
  `weekStartString` (`lib/aiLiveContext.ts`), `mondayOf`
  (`routes/dashboard.ts`), and `startOfWeek(…, { weekStartsOn: 1 })` in the
  mobile app's `kitchen.tsx`. These must all agree, or queries against
  `mealPlansTable.weekStart` silently return nothing for the real current
  week — the server doesn't reject a non-Monday `weekStart`. (This has broken
  three times: `aiLiveContext.ts`, the dashboard route, and the mobile
  planner each used Sunday weeks until fixed. If meals look empty somewhere
  they shouldn't, check this first.)
- **"Today" is the household's local day, not the server's.** The server
  runs in UTC, which is already tomorrow during US evenings. Routes that
  care take an optional IANA `timezone` (query param or body) and use
  `dateInMaintenanceTimeZone` / `addMaintenanceDays` from
  `lib/maintenanceDates.ts`; clients send `getResolvedTimeZone()` (web) or
  `getDeviceTimeZone()` (mobile). Never use `new Date().toISOString()` for a
  calendar date.
  Repeating chores follow the same rule: a checked-off one reopens at the
  household's local midnight (the next day for daily; a dated weekly,
  biweekly or monthly one when its next occurrence's window opens; see
  Chores), not after a fixed number of hours (`lib/choreRecurrence.ts`). The
  zone is
  the caller's, so it also stays done at least 6 hours (a week less a day,
  etc.) and only named zones count: otherwise a screen could pick a zone
  whose midnight just passed and re-earn a chore's points every minute.
- Recipes saved with `sourceType: "ai"` and empty `instructions` are expected
  to get their real ingredients/instructions filled in automatically (see
  `fetchAndSaveAiRecipeDetails` in `Kitchen.tsx`, and the same logic reused
  server-side by the `save_recipe_to_cookbook` AI tool in `routes/ai.ts`).
  Don't create a bare AI-sourced recipe without also either calling that
  generation, or accepting it'll sit empty until the user opens it.
- Chat attachments (photos sent to the AI) are stored as `bytea` in a
  `chat_attachment_blobs` table (see `lib/chatAttachmentStorage.ts`), not
  external object storage — this repo previously used Replit's private object
  storage sidecar, which only exists inside Replit's infrastructure and
  silently failed everywhere else.

## The AI assistant (`routes/ai.ts`)

- It can take real write actions via OpenAI tool calls (`AI_ACTION_TOOLS` +
  `executeAiAction`), not just chat: add/remove meal plan entries, add/remove
  grocery items, create a grocery list, create maintenance tasks, add chores,
  save a full recipe to the cookbook. Adding a new capability means adding
  both a tool definition and an `executeAiAction` branch — action tools
  should only fire on an explicit user ask, never as a guess.
- The tool-calling loop allows up to 16 rounds per message (`MAX_TOOL_ROUNDS`)
  since a single request like "plan the week, make a list, save the recipes"
  can genuinely need a dozen-plus tool calls. If it's still hitting that cap
  in practice, that's a real signal usage has grown, not just a number to
  bump quietly.
- `getLiveHouseholdSnapshot` (`lib/aiLiveContext.ts`) is what gives the
  assistant real, current ground truth each turn (this week's meals, upcoming
  maintenance, active chores) — extend this rather than trusting the model to
  remember old confirmations from earlier in the conversation, since tool
  call results aren't persisted to chat history between requests.

## Known trade-offs, not yet resolved

- The wall screen, sign-in pages and signed-in app are separate chunks, and
  each signed-in page is its own (see "Home and the sidebar"), but
  `settingsRegistry.tsx` still imports every Settings section eagerly, so any
  page with a `TabSection` (Kitchen, Kids, People, Tasks, Calendar) downloads
  all of them (~480 kB). `Kitchen.tsx` is 2,500+ lines. Nothing urgent, but
  worth splitting if it becomes a real pain point. (`Settings.tsx` and
  `pages/Kiosk.tsx` were split.)

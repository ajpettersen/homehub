// Dev only, for layout checks of the gym screen (pages/WorkoutScreen.tsx → components/kiosk/KioskGymScreen.tsx)
// and its preview in the signed-in app (pages/GymPreview.tsx, pages/GymPreviewFrame.tsx). It answers the gym
// screen's routes in this tab only, so no screen needs pairing (the dev household is at its 10-screen limit) and
// nothing reaches the server, Spotify or a speaker.
//   On /kiosk: paste it into the console (or a javascript tool). It says this browser is a workout screen and
//   answers /api/kiosk/gym/*, /api/kiosk/workout/*; the page switches within a second.
//   The preview's screen is a frame: open /gym-preview/frame?view=open (or view=locked, view=rest, time=night)
//   on its own and paste it there, or inject it before the page loads (a browser tool's "add init script"),
//   which also covers /gym-preview's frame. It answers the signed-in routes the preview reads.
//   window.__gymFake = "today" (default) the day the gym screen really has (2026-12-24): AJ's strength workout at
//                      6:00 (9 exercises, notes up to about 46 letters) and his run at 5:30 PM (4 exercises): a
//                      Workout tab and a Run tab, one card each · "typical" AJ's strength workout (8 exercises)
//                      and a Together one with Emily (no time): two cards on Workout, no Run tab · "one" only the
//                      strength workout · "both" AJ's and Emily's days, a strength workout and a run each: two
//                      cards side by side on each tab · "five" five cards side by side on Workout, the most that
//                      fit at 853 px: AJ's 9 exercises, Emily's 6 and three kids' (__gymFakeKids defaults to 3
//                      here), and AJ's run · "busy" five workouts, all on Workout
//                      (one logged) · "many" twelve, the most the server sends: ten on Workout (more than fit
//                      across: they page as a group), two on Run · "long" very long names, titles and notes ·
//                      "huge" a strength workout of 16 exercises with long notes, and the run · "empty" nothing
//                      planned today (Rest day) · "nobody" no people picked for the screen · "real" the shape AJ
//                      tried on the iPad (2026-12-24), with made-up values: one Together workout for AJ and Emily
//                      ("W9 Lift – Total Body", 6:30 AM, 45 min, 11 exercises of 2 sets, nine with short notes),
//                      Holden and Brody on the same 5 exercises (2 sets, 1 star) and Daphne on 5 others (2 sets)
//                      · "real-split" the same, but AJ and Emily each on their own 11-exercise workout
//                      · "bests" personal bests: the real Together workout beside Holden, Brody and Daphne with 8
//                      exercises each (__gymFakeKidExercises up to 12), every one keeping score, some with a best
//                      · "sections" the four parts (2026-12-29), with made-up people: one Together workout of a
//                      warm-up (2 plyos), weights (5), finishers (2) and stretching (3), beside three kids whose
//                      workouts end in one scored game (basketball, baseball, a beanbag toss)
//                      · "sections-many" the same with 9 exercises in Weights, mixed sets and reps, long names
//   window.__gymFakeSections = {"101:warmup": "2026-01-05T12:00:00Z"}  parts that start checked off
//   window.__gymFakeBuild = "a"  the server's web build: change it and an untouched screen reloads (lib/gymPlace.ts)
//   window.__gymFakeCheckFails = true  a check can't be saved (503): "Not saved yet. Trying again…"
//   window.__gymFakeScores = false  no exercise keeps score (to compare "bests" without its chips)
//   window.__gymFakeScores = true   every kid's exercise keeps score (highest, fastest or longest), in any mode; scores save in
//                      this tab (a first score is the best, a tie isn't a new one) and Undo works for 15 s
//   window.__gymFakeExercises = N   the strength workout has N exercises (its list again, numbered), in any mode
//   window.__gymFakeLongNotes = true  every exercise of the strength workout has a long note (about 120 letters)
//   window.__gymFakeDone = ["101"]  these workouts start checked off (the first not done is the screen's default)
//   window.__gymFakeLocked = true   a PIN is set and the workouts are locked; the fake PIN is 2468
//   window.__gymFakePin = false     no PIN (no lock, no Lock button)
//   window.__gymFakeMusic = "playing" (default) · "paused" · "off" (nothing playing) · "noroom" (no music rooms
//                           ticked) · "nospotify" (nothing on, and a play answers as the server does when Spotify
//                           can't reach the rooms: AJ's two Sport Court rooms before Spotify is set up in the Sonos app)
//   window.__gymFakeRooms = 1 (only "Sport Court") · 2 (default: "Sport Court" and "Sport Court 2")
//   window.__gymFakeWeather = "snow" (default: light snow, 28°, high 31 and low 18) · "sun" · false (no weather place
//                             set: the resting screen shows only the date)
//   window.__gymFakeTheme = "light" | "dark" (else automatic, dark 7 PM to 7 AM)
//   window.__gymFakeBackground = a preset ("aurora", "winter", "seasonal"…) or "theme"; default "forest".
//     A photo background needs the photo route itself (/api/kiosk/gym/photo is an <img>, not a fetch).
//   The kids' workouts (Kids → Routines → Shows on: Gym screen; /api/kiosk/gym/kids, open while locked):
//   window.__gymFakeKids = 2 (default) how many kids have one today, 0 to 4, oldest first: Holden, Brody, Daphne,
//                          Juniper · "busy" four kids, 12 exercises each with long words and long sentences
//   window.__gymFakeKidExercises = 4 (default) exercises each, 1 to 12 · window.__gymFakeKidSets = 3 (default) 1 to 5
//   window.__gymFakeKidsLong = true  long words and sentences in every exercise (also with __gymFake = "long")
//   window.__gymFakeKidsDone = "some"  the first kid has a set done, the second has finished (else none done) ·
//                          "last" everyone is one set away from finishing
//   window.__gymFakeKidName = "…"  the first kid's name (a long one, say)
//   The cartoon characters (lib/gymCharacters.ts) come by for about one finish in three, and all three when every kid
//   is done, once a day. To see one for sure, before the last set: localStorage.removeItem("homehub.gym.characters")
//   and Math.random = () => 0.
//   Set taps work as the server's do (in order, the last one done comes back, the last set finishes and pays).
// Done, Undo, Lock, the PIN pad and the music's buttons all work, in this tab only. Reload to go back to real data.
(() => {
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const mode = () => window.__gymFake || "today";
  const long = () => mode() === "long";
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const partsMode = () => mode() === "sections" || mode() === "sections-many";
  const AJ = { id: "1", name: partsMode() ? "Sam" : long() ? "Adam-Jonathan" : "AJ", color: "#1D4ED8" };
  const EMILY = { id: "2", name: partsMode() ? "Alex" : long() ? "Emily-Margaret" : "Emily", color: "#C2185B" };
  const ex = (id, name, sets, reps, weightLbs, durationSeconds, notes = null) => ({ id: String(id), name, sets, reps, weightLbs, durationSeconds, notes });
  const LONG_NOTE = "Keep your chest up and your core braced the whole time, breathe out on the way up, and rest a full two minutes between sets";
  // The strength workout's list at N exercises (`__gymFakeExercises`): again from the top, numbered, as long as needed.
  const sized = list => {
    const wanted = Number(window.__gymFakeExercises) || list.length;
    const out = Array.from({ length: wanted }, (_, i) => {
      const base = list[i % list.length];
      const round = Math.floor(i / list.length);
      return { ...base, id: `${base.id}-${i}`, name: round ? `${base.name} (${round + 1})` : base.name };
    });
    return window.__gymFakeLongNotes ? out.map(exercise => ({ ...exercise, notes: LONG_NOTE })) : out;
  };

  function workoutsFor(kind) {
    if (kind === "empty" || kind === "nobody") return [];
    // Today's real shape (2026-12-24): a strength workout of 9 exercises with short notes, then a run of 4.
    const fullBody = (id, who, time) => ({
      id, title: "Full body strength", scheduledTime: time, planned: true, done: false, status: "scheduled", durationMinutes: 50, participants: [who],
      exercises: sized([
        ex(`${id}1`, "Goblet squat", 3, 10, 50, null, "Sit back, chest tall, pause at the bottom"),
        ex(`${id}2`, "Dumbbell bench press", 3, 10, 45, null, "Two seconds down, press up fast"),
        ex(`${id}3`, "Romanian deadlift", 3, 8, 135, null, "Hinge at the hips, soft knees, flat back"),
        ex(`${id}4`, "Single-arm dumbbell row", 3, 10, 50, null, "Each side; pull to the hip, squeeze at the top"),
        ex(`${id}5`, "Walking lunges", 3, 12, 25, null, "Each leg; long steps, back knee near the floor"),
        ex(`${id}6`, "Overhead press", 3, 8, 30, null, "Brace your core, don't arch your lower back"),
        ex(`${id}7`, "Lat pulldown", 3, 12, 100, null),
        ex(`${id}8`, "Plank", 3, null, null, 45, "Squeeze glutes, straight line head to heels"),
        ex(`${id}9`, "Dead bug", 3, 10, null, null, "Slow and controlled, low back on the floor"),
      ]),
    });
    const easyRun = (id, who, time, title = "Easy run") => ({
      id, title, scheduledTime: time, planned: true, done: false, status: "scheduled", durationMinutes: 40, participants: [who],
      exercises: [
        ex(`${id}1`, "Warm-up walk", null, null, null, 300, "Brisk, swing your arms"),
        ex(`${id}2`, "Easy run, 3 miles", null, null, null, 1800, "Conversational pace, breathe through your nose"),
        ex(`${id}3`, "Strides", 4, null, null, 20, "Fast but relaxed; walk back between them"),
        ex(`${id}4`, "Cool-down walk", null, null, null, 300),
      ],
    });
    if (kind === "today" || kind === "one" || kind === "huge") {
      const strength = fullBody("101", AJ, "06:00");
      if (kind === "huge" && !window.__gymFakeExercises) {
        strength.exercises = sized([...strength.exercises, ...strength.exercises.slice(0, 7).map((e, i) => ({ ...e, id: `${e.id}b${i}`, name: `${e.name} (2)` }))])
          .map(exercise => ({ ...exercise, notes: LONG_NOTE }));
      }
      return kind === "one" ? [strength] : [strength, easyRun("102", AJ, "17:30")];
    }
    if (kind === "real" || kind === "real-split" || kind === "bests") {
      // Made-up values in the real day's shape: 11 exercises of 2 sets, nine with notes of up to 16 letters.
      const lift = prefix => [
        ex(`${prefix}1`, "Goblet squat", 2, 10, null, null, "3 sec down"),
        ex(`${prefix}2`, "Standing single-arm shoulder press", 2, 8, null, null, "8 each side"),
        ex(`${prefix}3`, "Box jump", 2, 6, null, null, "Plyo"),
        ex(`${prefix}4`, "Romanian deadlift", 2, 10, null, null, "Squeeze each rep"),
        ex(`${prefix}5`, "Bulgarian split squat", 2, 8, null, null, "8 each side"),
        ex(`${prefix}6`, "Push-up", 2, 12, null, null),
        ex(`${prefix}7`, "Single-arm dumbbell row", 2, 10, null, null, "10 each side"),
        ex(`${prefix}8`, "Lateral bound", 2, 6, null, null, "Plyo"),
        ex(`${prefix}9`, "Glute bridge", 2, 12, null, null, "Squeeze at top"),
        ex(`${prefix}10`, "Pallof press", 2, 10, null, null, "Each side"),
        ex(`${prefix}11`, "Dead bug", 2, 10, null, null),
      ];
      // Weights (__gymFakeWeights, default on in "bests"): each person's today or last, none on bodyweight moves.
      const WEIGHTS = { Goblet: [[50, null], [25, null]], Standing: [[null, 30], [null, 15]], Romanian: [[95, null], [null, 45]], Bulgarian: [[null, null], [null, null]], Single: [[40, null], [20, null]], Pallof: [[null, 20], [null, 10]], Glute: [[135, null], [95, null]] };
      const weightsOn = () => window.__gymFakeWeights ?? mode() === "bests";
      const withWeights = (exercises, participants) => !weightsOn() ? exercises : exercises.map(exercise => {
        // Like the server: every exercise the plan doesn't mark bodyweight or time-only gets a chip ("+ lb" when empty).
        const row = WEIGHTS[exercise.name.split(" ")[0]] ?? [[null, null], [null, null]];
        const key = exercise.id;
        return { ...exercise, weights: participants.map((person, i) => {
          const saved = state.weights?.[`${key}|${person.id}`];
          const [today, last] = row[i] ?? [null, null];
          return { memberId: person.id, today: saved !== undefined ? saved : today, last };
        }) };
      });
      const workout = (id, participants) => ({
        id, title: "W9 Lift – Total Body", scheduledTime: "06:30", planned: true, done: false, status: "scheduled", durationMinutes: 45,
        participants, exercises: withWeights(lift(id), participants),
      });
      return kind !== "real-split" ? [workout("101", [AJ, EMILY])] : [workout("101", [AJ]), workout("103", [EMILY])];
    }
    if (partsMode()) {
      const part = (section, list) => list.map(([name, sets, reps, seconds, notes, perSide]) => ({ ...ex(`101${name.replace(/\W/g, "")}`, name, sets, reps, null, seconds ?? null, notes ?? null), section, perSide: !!perSide }));
      const many = kind === "sections-many";
      return [{
        id: "101", title: "Lower body day", scheduledTime: "06:30", planned: true, done: false, status: "scheduled", durationMinutes: 45, participants: [AJ, EMILY],
        exercises: [
          ...part("warmup", [["Box jump", 2, 6, null, "Land soft, step down"], ["Lateral bound", 2, 6, null, "Stick each landing for a second", true]]),
          ...part("weights", many ? [
            ["Barbell back squat with a pause at the bottom", 3, 8, null, "Chest up"], ["Single-leg Romanian deadlift", 3, 10, null, null, true], ["Dumbbell bench press", 3, 10], ["Single-arm dumbbell row", 3, 12, null, null, true],
            ["Standing overhead press", 3, 8], ["Bulgarian split squat", 3, 8, null, null, true], ["Lat pulldown", 3, 12], ["Farmer's carry", 3, null, 40], ["Cable face pull", 2, 15],
          ] : [["Goblet squat", 3, 10, null, "Three seconds down, one second at the bottom, then drive up through the whole foot. Rest 60 to 90 seconds between sets."], ["Romanian deadlift", 3, 10], ["Single-arm dumbbell row", 3, 10, null, "Pull to the hip", true], ["Bulgarian split squat", 3, 10, null, null, true], ["Glute bridge", 3, 10]]),
          ...part("finisher", [["Pallof press", 2, 12, null, null, true], ["Side plank", 2, 12, null, null, true]]),
          ...part("stretch", [["Hip flexor stretch", 1, null, 30, null, true], ["Hamstring stretch", 1, null, 30, null, true], ["Pigeon pose", 1, null, 30, null, true]]),
        ],
      }];
    }
    if (kind === "five") {
      const card = (id, title, who, time, exercises) => ({ id, title, scheduledTime: time, planned: true, done: false, status: "scheduled", durationMinutes: 20, participants: [who], exercises });
      const upper = { ...card("103", "Upper body push", EMILY, "07:30", ["Push-up", "Dumbbell bench press", "Overhead press", "Triceps dip", "Lateral raise", "Face pull"].map((name, i) => ex(`103${i}`, name, 3, 10, i % 2 ? 20 : null, null))), durationMinutes: 35 };
      return [
        fullBody("101", AJ, "06:00"), upper,
        easyRun("102", AJ, "17:30"),
      ];
    }
    if (kind === "both") {
      const upper = {
        id: "103", title: "Upper body push", scheduledTime: "07:30", planned: true, done: false, status: "scheduled", durationMinutes: 35, participants: [EMILY],
        exercises: ["Push-up", "Dumbbell bench press", "Overhead press", "Triceps dip", "Lateral raise", "Face pull"].map((name, i) => ex(`103${i}`, name, 3, 10, i % 2 ? 20 : null, null)),
      };
      const tempo = {
        id: "104", title: "Tempo 5K", scheduledTime: "18:00", planned: true, done: false, status: "scheduled", durationMinutes: 35, participants: [EMILY],
        exercises: [ex("1041", "Jog warm-up", null, null, null, 600), ex("1042", "Tempo mile", 3, null, null, 480, "Comfortably hard; 2 min easy between"), ex("1043", "Cool-down jog", null, null, null, 300)],
      };
      return [fullBody("101", AJ, "06:00"), upper, easyRun("102", AJ, "17:30"), tempo];
    }
    const strength = {
      id: "101", title: long() ? "Lower body strength day with heavy squats and a long cool-down stretch" : "Lower body strength",
      scheduledTime: "06:00", planned: true, done: false, status: "scheduled", durationMinutes: 55, participants: [AJ],
      exercises: sized([
        ex(1, long() ? "Barbell back squat with a pause at the bottom of every rep" : "Back squat", 5, 5, 225, null, long() ? "Keep your chest up, brace before each rep and drive through the whole foot; rest two to three minutes between the heavy sets" : "Rest 2–3 min"),
        ex(2, "Romanian deadlift", 3, 8, 185, null),
        ex(3, long() ? "Bulgarian split squat (rear foot elevated on the bench)" : "Bulgarian split squat", 3, 10, 40, null, long() ? "Each leg; hold a dumbbell in each hand" : "Each leg"),
        ex(4, "Walking lunges", 3, 12, null, null),
        ex(5, "Leg curl", 3, 12, 70, null),
        ex(6, "Standing calf raise", 4, 15, 90, null),
        ex(7, "Plank", 3, null, null, 60),
        ex(8, long() ? "Hip flexor and hamstring stretch, slow and easy" : "Stretch", null, null, null, 300),
      ]),
    };
    const together = {
      id: "102", title: long() ? "Together: intervals on the bikes and a full-body mobility circuit" : "Bike intervals + mobility",
      scheduledTime: null, planned: true, done: false, status: "scheduled", durationMinutes: 40, participants: [EMILY, AJ],
      exercises: [
        ex(11, "Warm-up ride", null, null, null, 600),
        ex(12, long() ? "Hard intervals: 30 seconds all out, 90 seconds easy spinning" : "Intervals 30 s on / 90 s easy", 8, null, null, 120),
        ex(13, "World's greatest stretch", 2, 5, null, null, "Each side"),
        ex(14, "Cat-cow", 2, 10, null, null),
        ex(15, "Cool-down ride", null, null, null, 300),
      ],
    };
    if (kind !== "busy" && kind !== "many") return [strength, together];
    const more = (id, title, who, time, names) => ({
      id, title, scheduledTime: time, planned: true, done: false, status: "scheduled", durationMinutes: 30, participants: who,
      exercises: names.map((name, i) => ex(Number(id) * 10 + i, name, 3, 10, i % 2 ? 25 : null, null)),
    });
    const busy = [
      strength, together,
      more("103", "Upper body push", [EMILY], "07:30", ["Push-up", "Dumbbell bench press", "Overhead press", "Triceps dip", "Lateral raise", "Face pull"]),
      more("104", "Core", [AJ], "17:00", ["Dead bug", "Side plank", "Hollow hold", "Bird dog"]),
      { ...more("105", "Morning walk", [EMILY], null, []), planned: false, done: true, status: "completed" },
    ];
    if (kind === "busy") return busy;
    return [
      ...busy,
      more("106", "Evening stretch and foam rolling for sore legs after a long day", [EMILY], "20:00", ["Foam roll quads", "Pigeon pose", "Child's pose"]),
      more("107", "Easy run", [AJ], "12:00", ["Easy run, 2 miles", "Strides"]),
      more("108", "Tempo run", [EMILY], "18:00", ["Jog warm-up", "Tempo mile", "Cool-down jog"]),
      more("109", "Pull-up practice", [AJ], null, ["Dead hang", "Negative pull-up", "Band pull-up"]),
      more("110", "Kettlebell swings", [AJ], null, ["Two-hand swing", "Goblet squat"]),
      more("111", "Yoga", [EMILY, AJ], null, ["Sun salutation", "Warrior two"]),
      more("112", "Balance work", [EMILY], null, ["Single-leg stand", "Bosu squat"]),
    ];
  }

  const state = window.__gymFakeState || (window.__gymFakeState = {
    locked: window.__gymFakeLocked === true,
    done: Object.fromEntries((window.__gymFakeDone || []).map(id => [String(id), true])),
    music: null,
  });
  if (!state.sections) state.sections = { ...(window.__gymFakeSections || {}) };
  const partsOf = w => ["warmup", "weights", "finisher", "stretch"].filter(section => w.exercises.some(exercise => exercise.section === section))
    .map(section => ({ section, checkedAt: state.sections[`${w.id}:${section}`] ?? null }));
  const pinSet = () => window.__gymFakePin !== false;
  const display = () => ({ themeMode: window.__gymFakeTheme || "auto", darkFrom: null, darkUntil: null });
  const look = () => ({ display: display(), theme: "cotton-candy", clockFont: "block", background: window.__gymFakeBackground || "forest", photoVersion: "1" });

  // The household's Sonos rooms; the ones ticked in Settings, and their one name (as the server's placeLabel).
  const ALL_ROOMS = [["RINCON_FAKE1", "Sport Court"], ["RINCON_FAKE2", "Sport Court 2"], ["RINCON_FAKE3", "Kitchen"], ["RINCON_FAKE4", "Basement"]];
  const rooms = () => state.rooms ?? ALL_ROOMS.slice(0, Number(window.__gymFakeRooms) === 1 ? 1 : 2);
  const placeName = () => rooms().map(([, name]) => name).join(" and ");
  // What playIn answers when Spotify can't see the rooms (lib/favoriteMatch.ts roomUnreachableReply, the kitchen's words).
  const spokenPlace = () => rooms().map(([, name]) => `the ${name}`).join(" and ");
  const unreachable = () => { const place = spokenPlace(); return `${place.charAt(0).toUpperCase()}${place.slice(1)} ${rooms().length > 1 ? "aren't" : "isn't"} set up for Spotify yet. A parent can fix it once in Settings → Music → Sonos speakers.`; };

  function music() {
    const musicMode = window.__gymFakeMusic || "playing";
    if (musicMode === "noroom") return { problem: "no_place", message: "Pick this screen's music rooms in HomeHub: Settings → Wall screen → Screens.", nowPlaying: null, speakers: [], playlists: [], place: null, defaultPlace: null };
    if (!state.music) {
      const here = { id: "here", name: placeName(), type: "Speaker", isActive: true, volumePercent: 35, supportsVolume: true };
      state.music = {
        playing: musicMode === "playing", song: 0, volume: 35, modes: { shuffle: false, repeat: "off" }, here,
        on: musicMode !== "off" && musicMode !== "nospotify",
      };
    }
    const songs = long()
      ? [["The Longest Song Title Anyone Has Ever Put On A Workout Playlist (Extended Gym Remix)", "Somebody And The Very Long Band Name Orchestra"], ["Second Song", "Another Artist"]]
      : [["Eye of the Tiger", "Survivor"], ["Stronger", "Kelly Clarkson"], ["Can't Hold Us", "Macklemore & Ryan Lewis"]];
    const [title, subtitle] = songs[state.music.song % songs.length];
    const here = { ...state.music.here, volumePercent: state.music.volume };
    const playlist = (id, name, count, people) => ({ id, name, imageUrl: null, trackCount: count, ...(people ? { people } : {}) });
    return {
      problem: null, message: null, defaultPlace: null, place: { name: placeName() },
      nowPlaying: state.music.on ? { isPlaying: state.music.playing, title, subtitle, imageUrl: null, durationMs: 214_000, progressMs: 61_000, speaker: here, canSkip: true, playModes: state.music.modes } : null,
      speakers: [here],
      playlists: [
        playlist("p1", long() ? "Saturday morning garage gym bangers for the whole family to lift to" : "Gym bangers", 48),
        playlist("p2", "Holden's pump-up mix", 22, ["Holden"]),
        playlist("p3", "Daphne's dance party", 31, ["Daphne"]),
        playlist("p4", "Cool-down", 15),
        playlist("p5", "Family favorites", 120),
        playlist("p6", long() ? "Emily's long run playlist with every single song she likes for a half marathon" : "Emily's run", 64, ["Emily"]),
        playlist("p7", "Brody's hockey warm-up", 18, ["Brody"]),
        playlist("p8", "Throwbacks", 77),
      ],
    };
  }

  const search = query => {
    const item = (type, id, name, subtitle) => ({ type, id, name, subtitle, imageUrl: null, explicit: false });
    const q = query.trim();
    const tracks = [1, 2, 3, 4, 5].map(n => item("track", `t${n}`, `${q} song ${n}${long() ? " (a remastered version with a very long title)" : ""}`, `Artist ${n}`));
    return {
      problem: null, message: null, allowExplicit: false, top: tracks[0],
      results: { tracks, artists: [item("artist", "a1", `${q} band`, "Artist")], albums: [item("album", "al1", `${q} album`, "Album")], playlists: [item("playlist", "pl1", `${q} workout`, "Playlist")], hiddenExplicit: 2 },
    };
  };

  // ── the kids' gym workouts ──
  const KIDS = [
    { id: "3", name: "Holden", color: "#2D6A4F", birthDate: "2015-06-01" },
    { id: "4", name: "Brody", color: "#EF6C00", birthDate: "2017-03-14" },
    { id: "5", name: "Daphne", color: "#C2185B", birthDate: "2020-04-02" },
    { id: "6", name: "Juniper", color: "#6A1B9A", birthDate: "2021-09-30" },
  ];
  if (partsMode()) KIDS.forEach((kid, i) => { kid.name = ["Riley", "Jordan", "Casey", "Quinn"][i]; });
  if (window.__gymFakeKidName) KIDS[0].name = String(window.__gymFakeKidName);
  const KID_EXERCISES = [
    ["10 push-ups", "push-up"], ["20 jumping jacks", "jump"], ["10 squats", "squat"], ["30-second plank", "plank"], ["10 lunges each leg", "lunge"],
    ["15 sit-ups", "sit-up"], ["20 high knees", "run"], ["5 burpees", "jump"], ["Bear crawl to the wall and back", "crawl"], ["30-second wall sit", "squat"],
    ["10 bicycle crunches each side", "bike"], ["1 minute of jump rope", "jump"],
  ];
  const KID_EXERCISES_LONG = [
    ["Jumping jacks with your arms all the way up over your head, twenty of them", "jump"],
    ["Superman holds on your tummy: lift your arms and legs and count slowly to ten", "stretch"],
    ["Shoulder-strengthening resistance-band pull-aparts", "dumbbell"],
    ["Extraordinarily slow squats, counting to five on the way down", "squat"],
    ["Counterclockwise arm circles, then clockwise ones", "heart"],
    ["Plank with a shoulder tap on every count, thirty seconds", "timer"],
    ["Crab walk across the whole sport court and back again", "run"],
    ["Ten frog jumps as far forward as you can go", "jump"],
    ["Wall sit while you say the alphabet out loud", "timer"],
    ["Bicycle crunches, elbow to the opposite knee, fifteen each side", "bike"],
    ["Skater hops side to side, landing softly on one foot", "jump"],
    ["Cool-down stretch: touch your toes and hold it", "stretch"],
  ];
  const kidsBusy = () => window.__gymFakeKids === "busy";
  const kidsLong = () => kidsBusy() || window.__gymFakeKidsLong === true || long();
  const kidCount = () => (kidsBusy() ? 4 : Math.max(0, Math.min(4, window.__gymFakeKids === undefined ? (window.__gymFake === "five" ? 3 : 2) : Number(window.__gymFakeKids) || 0)));
  const kidExerciseCount = () => (kidsBusy() ? 12 : Math.max(1, Math.min(12, Number(window.__gymFakeKidExercises) || 4)));
  const kidSets = () => Math.max(1, Math.min(5, Number(window.__gymFakeKidSets) || 3));
  const KID_WORKOUT_NAMES = ["After-school workout", "Hockey strength", "Little workout", "Wiggle workout"];
  const KID_WORKOUT_NAMES_LONG = ["After-school strength and conditioning circuit", "Hockey off-ice strength and balance training", "Daphne's super-duper wiggle workout", "Juniper's first workout"];
  // Personal bests: what each exercise keeps score of, and some bests already set (seconds for a time).
  const SCORE_EXERCISES = [
    ["Make 10 free throws", "ball", "highest", 6], ["Sprint to the cone and back", "run", "fastest", 38],
    ["Throw the ball against the wall 100 times", "ball", "fastest", null], ["Dribble with your left hand for 2 minutes", "ball", "highest", 41],
    ["Jump rope without stopping", "jump", "highest", 57], ["Plank as long as you can", "timer", "longest", 65],
    ["Push-ups in one minute", "dumbbell", "highest", 14], ["Wall sit", "timer", "longest", null],
    ["Layups in a row", "ball", "highest", 9], ["Run around the court 3 times", "run", "fastest", 95],
    ["Sit-ups in one minute", "heart", "highest", null], ["Bear crawl to the wall and back", "stretch", "fastest", 21],
  ];
  const scoresOn = () => window.__gymFakeScores !== false && (mode() === "bests" || window.__gymFakeScores === true);
  if (!state.bests) state.bests = {};
  function kidRoutines() {
    if (partsMode() && window.__gymFakeKids === undefined) {
      const lists = [
        [["Dribble with your left hand, 1 minute", "ball"], ["10 defensive slides", "run"], ["10 squat jumps", "jump"], ["Free throws made in 60 seconds", "hoop", "highest", 7]],
        [["10 dry swings each side", "baseball"], ["10 ground balls", "baseball"], ["20-second plank", "plank"], ["Strikes out of 10 pitches", "baseball", "highest", null]],
        [["10 jumping jacks", "jump"], ["5 frog jumps", "jump"], ["Bear crawl to the wall", "crawl"], ["Beanbags in the bucket", "star", "highest", 4]],
      ];
      // More before the game: __gymFakeKidExercises, one number or one a kid ([5, 6, 6]).
      const extra = [
        [["Toe-touch stretch", "stretch"], ["15 mountain climbers", "run"], ["Wall sit, 30 seconds", "timer"], ["10 push-ups", "pushup"], ["Side shuffles", "run"]],
        [["8 lunges each leg", "lunge"], ["Crow hops, 5 each way", "jump"], ["Arm circles", "stretch"], ["10 push-ups", "pushup"], ["Quick feet, 20 seconds", "run"]],
        [["Balance on one foot", "stretch"], ["10 star jumps", "jump"], ["Crab walk to the line", "crawl"], ["Touch your toes 5 times", "stretch"], ["Jump the line 10 times", "jump"]],
      ];
      const counts = window.__gymFakeKidExercises;
      if (counts) lists.forEach((list, k) => list.splice(-1, 0, ...extra[k].slice(0, (Array.isArray(counts) ? counts[k] : counts) - list.length)));
      return lists.map((list, k) => ({
        id: String(201 + k), kid: KIDS[k], name: ["Hoops workout", "Baseball workout", "Wiggle workout"][k], points: 1, sets: 3,
        steps: list.map(([text, icon, keepScore, best], i) => ({ id: String((201 + k) * 100 + i), text, icon, onlyWhen: null, keepScore: keepScore ?? null, best: best ?? null, onceAtEnd: i === list.length - 1 })),
      }));
    }
    if (mode() === "bests" && window.__gymFakeKids === undefined) {
      const count = Math.max(1, Math.min(12, Number(window.__gymFakeKidExercises) || 8));
      const routine = (k, name, offset) => ({
        id: String(201 + k), kid: KIDS[k], name, points: 1, sets: 2,
        steps: Array.from({ length: count }, (_, i) => {
          const [text, icon, keepScore, best] = SCORE_EXERCISES[(i + offset) % SCORE_EXERCISES.length];
          return { id: String((201 + k) * 100 + i), text, icon, onlyWhen: null, keepScore, best: k === 2 ? null : best };
        }),
      });
      return [routine(0, "Boys Gym Test – Speed & Strength", 0), routine(1, "Boys Gym Test – Speed & Strength", 0), routine(2, "Daphne's workout", 4)];
    }
    if ((mode() === "real" || mode() === "real-split") && window.__gymFakeKids === undefined) {
      const boys = [["Sprint to the cone and back", "run"], ["10 squat jumps", "jump"], ["20-second plank", "plank"], ["10 push-ups", "push-up"], ["Bear crawl to the wall", "crawl"]];
      const daphne = [["10 jumping jacks", "jump"], ["5 frog jumps", "jump"], ["Crab walk", "crawl"], ["10 sit-ups", "sit-up"], ["Toe touches", "stretch"]];
      const routine = (k, name, list) => ({
        id: String(201 + k), kid: KIDS[k], name, points: 1, sets: 2,
        steps: list.map(([text, icon], i) => ({ id: String((201 + k) * 100 + i), text, icon, onlyWhen: null })),
      });
      return [routine(0, "Boys Gym Test – Speed & Strength", boys), routine(1, "Boys Gym Test – Speed & Strength", boys), routine(2, "Daphne's workout", daphne)];
    }
    const list = kidsLong() ? KID_EXERCISES_LONG : KID_EXERCISES;
    return KIDS.slice(0, kidCount()).map((kid, k) => ({
      id: String(201 + k), kid, name: (kidsLong() ? KID_WORKOUT_NAMES_LONG : KID_WORKOUT_NAMES)[k], points: k === 1 ? 5 : 1, sets: kidSets(),
      steps: Array.from({ length: kidExerciseCount() }, (_, i) => ({ id: String((201 + k) * 100 + i), text: list[(i + k) % list.length][0], icon: list[(i + k) % list.length][1], onlyWhen: null })),
    }));
  }
  if (!state.kidSets) {
    state.kidSets = {};
    if (window.__gymFakeKidsDone === "last") for (const r of kidRoutines()) state.kidSets[r.id] = r.sets - 1;
    if (window.__gymFakeKidsDone === "some") { state.kidSets["201"] = 1; state.kidSets["202"] = kidSets(); }
  }
  const endsInGame = r => r.steps.some(step => step.onceAtEnd);
  const kidWorkouts = () => kidRoutines().map(r => {
    const done = state.kidSets[r.id] ?? 0;
    return {
      id: r.id, kidName: r.kid.name, kidColor: r.kid.color, name: r.name, points: r.points, sets: r.sets,
      setsDone: done >= r.sets ? r.sets : done, finished: done >= r.sets + (endsInGame(r) ? 1 : 0),
      exercises: r.steps.map((step, i) => {
        const atEnd = step.onceAtEnd ? { atEnd: true } : {};
        const keepScore = partsMode() ? step.keepScore : !scoresOn() ? null : step.keepScore ?? (i % 3 === 1 ? "fastest" : "highest");
        if (!keepScore) return { id: step.id, text: step.text, icon: step.icon, ...atEnd };
        const key = `${r.id}|${step.id}`;
        const best = key in state.bests ? state.bests[key] : partsMode() ? step.best : step.best ?? (i % 2 === 0 ? (keepScore === "fastest" ? 45 : 12) : null);
        return { id: step.id, text: step.text, icon: step.icon, score: { kind: keepScore, best }, ...atEnd };
      }),
    };
  });

  const real = window.__gymRealFetch || window.fetch;
  window.__gymRealFetch = real;
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url, window.location.href);
    const path = url.pathname.replace(/^\/[^/]+(?=\/api\/)/, "");
    const method = (init.method || (typeof input === "string" ? "GET" : input.method) || "GET").toUpperCase();
    const body = () => { try { return JSON.parse(init.body || "{}"); } catch { return {}; } };

    // ── the screen (/kiosk) ──
    if (path === "/api/kiosk/screen") return json(200, { id: "fake-gym", name: "Sport Court", role: "workout" });
    if (path === "/api/kiosk/gym/lock" && method === "GET") {
      return json(200, { pinSet: pinSet(), locked: pinSet() && state.locked, remainingMs: pinSet() && !state.locked ? 600_000 : null, unlockMs: 600_000, buildId: window.__gymFakeBuild ?? null, ...look() });
    }
    if (path === "/api/kiosk/gym/unlock") {
      if (!pinSet()) return json(200, { ok: true, remainingMs: null });
      if (body().pin !== "2468") return json(401, { error: "That PIN isn't right." });
      state.locked = false;
      return json(200, { ok: true, remainingMs: 600_000 });
    }
    if (path === "/api/kiosk/gym/lock" && method === "POST") { state.locked = true; return json(200, { ok: true }); }
    if (path === "/api/kiosk/gym/still-here") return pinSet() && state.locked ? json(423, { error: "Locked." }) : json(200, { locked: false, remainingMs: 600_000 });
    if (path === "/api/kiosk/gym/avatars") return json(200, { avatars: [] });
    if (path === "/api/kiosk/gym/weather") {
      const kind = window.__gymFakeWeather ?? "snow";
      if (kind === false || kind === "none") return json(200, { weather: null });
      return json(200, { weather: kind === "sun" ? { temperatureF: 64, code: 0, isDay: true, highF: 71, lowF: 48 } : { temperatureF: 28, code: 71, isDay: true, highF: 31, lowF: 18 } });
    }
    if (path === "/api/kiosk/workout/today") {
      if (pinSet() && state.locked) return json(423, { error: "Locked." });
      const people = mode() === "nobody" ? [] : [AJ, EMILY];
      // In the server's order: by time of day where there is one, then the rest as added.
      const order = (a, b) => (!a.scheduledTime !== !b.scheduledTime ? (a.scheduledTime ? -1 : 1) : (a.scheduledTime ?? "").localeCompare(b.scheduledTime ?? "") || Number(a.id) - Number(b.id));
      const workouts = workoutsFor(mode()).sort(order).map(w => (w.id in state.done ? { ...w, done: state.done[w.id], status: state.done[w.id] ? "completed" : "scheduled" } : w))
        .map(w => (w.exercises.some(exercise => exercise.section) ? { ...w, sections: partsOf(w) } : w));
      return json(200, { screenName: "Sport Court", date: today(), people, workouts, ...look() });
    }
    const part = /^\/api\/kiosk\/workout\/(\d+)\/sections\/(warmup|weights|finisher|stretch)$/.exec(path);
    if (part && method === "POST") {
      if (pinSet() && state.locked) return json(423, { error: "Locked." });
      if (window.__gymFakeCheckFails) return json(503, { error: "Not now." });
      const w = workoutsFor(mode()).find(entry => entry.id === part[1]);
      if (!w) return json(404, { error: "That workout is gone." });
      const { done, at } = body();
      state.sections[`${part[1]}:${part[2]}`] = done ? at || new Date().toISOString() : null;
      // The last part's check is the workout's. Without sections in the data the screen works them out, so take its word.
      const list = partsOf(w);
      if (!list.length || list[list.length - 1].section === part[2]) state.done[w.id] = done === true;
      return json(200, { done: !!state.done[w.id], ...(list.length ? { sections: list } : {}) });
    }
    const check = /^\/api\/kiosk\/workout\/(\d+)\/(complete|reopen)$/.exec(path);
    if (check) {
      if (pinSet() && state.locked) return json(423, { error: "Locked." });
      state.done[check[1]] = check[2] === "complete";
      return json(200, { ok: true });
    }
    const weigh = /^\/api\/kiosk\/workout\/(\d+)\/exercises\/([\w]+)\/weights$/.exec(path);
    if (weigh && method === "POST") {
      if (pinSet() && state.locked) return json(423, { error: "Locked." });
      const { memberId, lbs } = body();
      if (lbs !== null && !(typeof lbs === "number" && lbs >= 0 && lbs <= 999.5 && Number.isInteger(lbs * 2))) return json(400, { error: "That weight won't fit." });
      state.weights = { ...(state.weights || {}), [`${weigh[2]}|${memberId}`]: lbs };
      return json(200, { ok: true, memberId, lbs });
    }
    if (path === "/api/kiosk/gym/music") return json(200, music());
    if (path === "/api/kiosk/gym/music/search") return json(200, search(url.searchParams.get("q") || ""));
    const action = /^\/api\/kiosk\/gym\/music\/([a-z-]+)$/.exec(path);
    if (action && method === "POST") {
      music();
      const m = state.music, b = body();
      if ((window.__gymFakeMusic || "playing") === "noroom") return json(200, { ok: false, problem: "no_place", error: "Pick this screen's music rooms in HomeHub: Settings → Wall screen → Screens." });
      if (window.__gymFakeMusic === "nospotify" && (action[1] === "play" || action[1] === "play-item") && (b.playlistId || b.id)) {
        return json(200, { ok: false, problem: "spotify_not_found", error: unreachable() });
      }
      if (action[1] === "pause") m.playing = false;
      else if (action[1] === "play" || action[1] === "play-item") { if (!m.on && action[1] === "play" && !b.playlistId) return json(200, { ok: false, problem: "nothing_here", error: "Pick a playlist or a song to play." }); m.on = true; m.playing = true; if (b.playlistId || b.id) m.song += 1; }
      else if (action[1] === "next") m.song += 1;
      else if (action[1] === "previous") m.song = Math.max(0, m.song - 1);
      else if (action[1] === "volume") m.volume = Math.max(0, Math.min(100, Number(b.volumePercent ?? b.percent ?? m.volume)));
      else if (action[1] === "shuffle") m.modes = { ...m.modes, shuffle: !!b.on };
      else if (action[1] === "repeat") m.modes = { ...m.modes, repeat: b.mode || "off" };
      return json(200, { ok: true, playModes: m.modes });
    }
    // The kids' workouts: open while locked, like the server's.
    if (path === "/api/kiosk/gym/kids" && method === "GET") return json(200, { today: today(), workouts: kidWorkouts() });
    const kidSet = /^\/api\/kiosk\/gym\/kids\/(\d+)\/sets\/(\d+)$/.exec(path);
    if (kidSet && method === "POST") {
      const routine = kidRoutines().find(r => r.id === kidSet[1]);
      if (!routine) return json(404, { error: "That workout is gone." });
      const set = Number(kidSet[2]), wanted = body().done === true;
      const done = state.kidSets[routine.id] ?? 0;
      const total = routine.sets + (endsInGame(routine) ? 1 : 0);
      const reply = (count, extra = {}) => json(200, { ok: true, sets: routine.sets, setsDone: Math.min(count, routine.sets), finished: count >= total, justFinished: false, pointsEarned: 0, ...extra });
      if (done >= total) return wanted ? reply(total) : json(409, { code: "finished", error: "Already finished today." });
      if (wanted ? set <= done : set > done) return reply(done);
      if (set !== (wanted ? done + 1 : done)) return json(409, { code: "order", error: "Do the sets in order." });
      state.kidSets[routine.id] = wanted ? done + 1 : done - 1;
      if (state.kidSets[routine.id] >= total) return reply(total, { justFinished: true, pointsEarned: routine.points });
      return reply(state.kidSets[routine.id]);
    }

    // Personal bests: a score saves here (the server's rules); Undo for the last one, 15 s.
    const kidScore = /^\/api\/kiosk\/gym\/kids\/(\d+)\/exercises\/(\d+)\/score$/.exec(path);
    if (kidScore && method === "POST") {
      const workout = kidWorkouts().find(w => w.id === kidScore[1]);
      const exercise = workout?.exercises.find(e => e.id === kidScore[2]);
      if (!exercise?.score) return json(404, { error: "That exercise doesn't keep score today." });
      const value = body().value, kind = exercise.score.kind, best = exercise.score.best;
      if (!Number.isInteger(value) || (kind === "highest" ? value < 0 || value > 9999 : value < 1 || value > 3599)) return json(400, { error: "That number won't fit." });
      const newBest = best === null || (kind === "fastest" ? value < best : value > best);
      const key = `${workout.id}|${exercise.id}`;
      state.lastScore = { id: String(Date.now()), key, before: best, at: Date.now() };
      if (newBest) state.bests[key] = value;
      return json(200, { ok: true, scoreId: state.lastScore.id, kind, value, previousBest: best, best: newBest ? value : best, newBest });
    }
    const undo = /^\/api\/kiosk\/gym\/kids\/scores\/(\d+)\/undo$/.exec(path);
    if (undo && method === "POST") {
      const last = state.lastScore;
      if (!last || last.id !== undo[1] || Date.now() - last.at > 15_000) return json(409, { error: "It's too late to undo that." });
      state.lastScore = null;
      state.bests[last.key] = last.before;
      return json(200, { ok: true, best: last.before });
    }

    // ── the preview and Settings → Wall screen → Screens (signed in) ──
    const screens = () => ({ gymReady: true, screens: [{ id: "fake-gym", name: "Sport Court", role: "workout", memberIds: mode() === "nobody" ? [] : [1, 2], createdAt: new Date().toISOString(), lastSeenAt: new Date().toISOString(), gym: { pinSet: pinSet(), musicRooms: rooms().map(([id, name]) => ({ id, name })) } }] });
    if (path === "/api/household/kiosk-screens") return json(200, screens());
    if (path === "/api/household/kiosk-screens/music-rooms") return json(200, { problem: null, rooms: ALL_ROOMS.map(([id, name]) => ({ id, name })) });
    if (path === "/api/household/kiosk-screens/fake-gym/music-rooms" && method === "PUT") {
      const wanted = body().roomIds || [];
      state.rooms = ALL_ROOMS.filter(([id]) => wanted.includes(id));
      state.music = null;
      return json(200, screens());
    }
    if (path === "/api/family-members") return json(200, [{ ...AJ, id: 1, role: "parent" }, { ...EMILY, id: 2, role: "parent" }, ...KIDS.map(kid => ({ ...kid, id: Number(kid.id), role: "child" }))]);
    // Kids → Routines' list, for the preview's kids' workouts (every day of the week).
    if (path === "/api/routines") {
      return json(200, kidRoutines().map(r => ({ id: r.id, memberId: r.kid.id, name: r.name, days: 127, startsAt: "00:00", endsAt: "23:59", points: r.points, showsOn: "gym", sets: r.sets, steps: r.steps })));
    }
    if (path === "/api/household/kiosk-background") return json(200, { background: look().background, photoVersion: "1" });
    if (path === "/api/household/theme") return json(200, { theme: look().theme });
    if (path === "/api/household/kiosk-clock-font") return json(200, { font: look().clockFont, fonts: [], defaultFont: "block" });
    if (path === "/api/workout-sessions") {
      return json(200, workoutsFor(mode()).map(w => ({
        id: w.id, title: w.title, participants: w.participants, workoutDate: w.planned ? null : today(), scheduledDate: w.planned ? today() : null,
        scheduledTime: w.scheduledTime ? `${w.scheduledTime}:00` : null, sessionStatus: w.status, durationMinutes: w.durationMinutes,
        createdAt: new Date(Date.now() - Number(w.id) * 1000).toISOString(), exerciseCount: w.exercises.length,
      })));
    }
    const one = /^\/api\/workouts\/(\d+)$/.exec(path);
    if (one) {
      const w = workoutsFor(mode()).find(entry => entry.id === one[1]);
      if (!w) return json(404, { error: "Not found" });
      return json(200, { id: w.id, title: w.title, participants: w.participants, workoutDate: w.planned ? null : today(), scheduledDate: w.planned ? today() : null,
        scheduledTime: w.scheduledTime ? `${w.scheduledTime}:00` : null, sessionStatus: w.status, durationMinutes: w.durationMinutes,
        createdAt: new Date(Date.now() - Number(w.id) * 1000).toISOString(), exercises: w.exercises });
    }
    return real(input, init);
  };
  // Ask again now: /kiosk re-checks its role, and every screen reloads its data when the window is visible again.
  window.dispatchEvent(new Event("homehub:kiosk-role-check"));
  document.dispatchEvent(new Event("visibilitychange"));
  return "patched";
})();

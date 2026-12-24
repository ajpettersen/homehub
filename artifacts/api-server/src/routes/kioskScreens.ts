import { Router, type Request, type Response } from "express";
import { and, eq, inArray } from "drizzle-orm";
import { db, familyMembersTable } from "@workspace/db";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import {
  KIOSK_ROLES,
  KioskScreensNeedMigration,
  MAX_SCREEN_MEMBERS,
  SCREEN_NAME_MAX,
  deleteKioskScreen,
  listKioskScreens,
  updateKioskScreen,
} from "../lib/kioskScreens";
import { SCREEN_ID_PATTERN, type KioskRole } from "../lib/kioskAccess";
import { GYM_MAX_ROOMS, GymSettingsNeedMigration, forgetGymScreen, gymPinProblem, listGymSettings, lockGymScreen, readGymSettings, saveGymMusicPlace, saveGymPin } from "../lib/gymScreen";
import { GymVoiceNeedsMigration, SAME_AS_KITCHEN, listGymVoices, saveGymVoice, type GymVoiceChoice } from "../lib/gymVoice";
import { getVoiceSettings } from "../lib/kioskVoiceSettings";
import { SPEECH_STYLES, SPEECH_VOICES, TABLET_VOICE, isSpeechChoice, isSpeechStyle } from "../lib/voiceSpeech";
import { sonosConfig } from "../lib/sonosClient";
import { sonosTokenStore } from "../lib/sonosConnection";
import { getSonosState } from "../lib/kioskSonos";

// Settings → Wall screen → Screens: a household admin names each paired
// screen, picks its role (home or workout) and, for a workout screen, whose
// workouts it shows, its unlock PIN and the Sonos rooms its music plays in
// (lib/gymScreen.ts, migration 0148) and its voice and style (lib/gymVoice.ts,
// 0152); or removes it, which un-pairs it. Signed-in app only.
// Never log a PIN or an error object here: a database error's message holds
// the values it tried to save (the PIN's hash).

const router = Router();

function adminScope(res: Response) {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household admin can change the screens." });
    return null;
  }
  return scope;
}

function needsMigration(res: Response) {
  res.status(503).json({ code: "needs_migration", error: "Screens aren't switched on yet (migration 0106)." });
}

function gymNeedsMigration(res: Response) {
  res.status(503).json({ code: "needs_migration", error: "The gym screen's lock and music aren't switched on yet (migration 0148)." });
}

function gymVoiceNeedsMigration(res: Response) {
  res.status(503).json({ code: "needs_migration", error: "The gym screen's voice isn't switched on yet (migration 0152)." });
}

/**
 * The screens, each workout screen with `gym`: whether it has an unlock PIN
 * (never the PIN or its hash), its music rooms (Sonos player id and the saved
 * name) and, once 0152 is applied, its `voice` and `style` (null: "Same as
 * the kitchen"). `gymReady` is false until 0148 is applied (Settings then
 * hides those controls). With a workout screen, `gymVoice` says what can be
 * picked (the kitchen's lists, Settings → Voice), what the kitchen has now
 * (what "Same as the kitchen" is) and `ready` (0152).
 */
async function screensReply(householdId: number) {
  const screens = await listKioskScreens(householdId);
  let gym: Awaited<ReturnType<typeof listGymSettings>> | null = null;
  try {
    gym = await listGymSettings(householdId);
  } catch (err) {
    if (!(err instanceof GymSettingsNeedMigration)) throw err;
  }
  const voices = gym && screens.some(screen => screen.role === "workout") ? await gymVoiceOptions(householdId) : null;
  return {
    gymReady: gym !== null,
    ...(voices ? { gymVoice: voices.options } : {}),
    screens: screens.map(screen => {
      if (screen.role !== "workout") return screen;
      const settings = gym?.get(screen.id);
      const place = settings?.place ?? null;
      const musicRooms = place ? place.roomIds.map((id, index) => ({ id, name: place.roomNames[index] })) : [];
      const voice = voices?.options.ready ? voices.picks.get(screen.id) ?? SAME_AS_KITCHEN : null;
      return { ...screen, gym: { pinSet: !!settings?.pinSet, musicRooms, ...(voice ? { voice: voice.voice, style: voice.style } : {}) } };
    }),
  };
}

/** What a gym screen's voice can be: the kitchen's lists and its choice now. */
async function gymVoiceOptions(householdId: number) {
  const [kitchen, { ready, voices: picks }] = await Promise.all([getVoiceSettings(householdId), listGymVoices(householdId)]);
  return {
    options: {
      ready,
      voices: SPEECH_VOICES,
      tabletVoice: TABLET_VOICE,
      styles: SPEECH_STYLES,
      kitchen: { voice: kitchen.speechChoice, style: kitchen.speechStyle },
    },
    picks,
  };
}

router.get("/household/kiosk-screens", async (req, res) => {
  const scope = adminScope(res);
  if (!scope) return;
  try {
    res.json(await screensReply(scope.householdId));
  } catch (err) {
    if (err instanceof KioskScreensNeedMigration) return needsMigration(res);
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to list screens");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.patch("/household/kiosk-screens/:id", async (req, res) => {
  const scope = adminScope(res);
  if (!scope) return;
  const screenId = req.params.id;
  if (!SCREEN_ID_PATTERN.test(screenId)) {
    res.status(404).json({ error: "Screen not found." });
    return;
  }
  const body = req.body ?? {};
  const changes: { name?: string; role?: KioskRole; memberIds?: number[] } = {};
  if (body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim() : "";
    if (!name || name.length > SCREEN_NAME_MAX) {
      res.status(400).json({ error: `Give the screen a name (up to ${SCREEN_NAME_MAX} characters).` });
      return;
    }
    changes.name = name;
  }
  if (body.role !== undefined) {
    if (!KIOSK_ROLES.includes(body.role)) {
      res.status(400).json({ error: "Pick Home or Workout." });
      return;
    }
    changes.role = body.role;
  }
  if (body.memberIds !== undefined) {
    const ids = Array.isArray(body.memberIds) ? body.memberIds.map(Number) : null;
    if (!ids || ids.length > MAX_SCREEN_MEMBERS || ids.some((id: number) => !Number.isInteger(id) || id <= 0 || id > 2_147_483_647) || new Set(ids).size !== ids.length) {
      res.status(400).json({ error: "Pick up to six people." });
      return;
    }
    if (ids.length) {
      // Only parents of this household: kids' and other households' ids are refused.
      const parents = await db.select({ id: familyMembersTable.id }).from(familyMembersTable)
        .where(and(eq(familyMembersTable.householdId, scope.householdId), eq(familyMembersTable.role, "parent"), inArray(familyMembersTable.id, ids)));
      if (parents.length !== ids.length) {
        res.status(400).json({ error: "A workout screen can only show parents' workouts." });
        return;
      }
    }
    changes.memberIds = ids;
  }
  if (!Object.keys(changes).length) {
    res.status(400).json({ error: "Nothing to change." });
    return;
  }
  try {
    if (!(await updateKioskScreen(scope.householdId, screenId, changes))) {
      res.status(404).json({ error: "Screen not found." });
      return;
    }
    // A new role locks its workouts at once. Its PIN, music rooms and wrong tries are kept: back as a
    // workout screen, it asks for the same PIN (only a parent setting the PIN starts the tries over).
    if (changes.role !== undefined) lockGymScreen(screenId);
    res.json(await screensReply(scope.householdId));
  } catch (err) {
    if (err instanceof KioskScreensNeedMigration) return needsMigration(res);
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to change a screen");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/household/kiosk-screens/:id", async (req, res) => {
  const scope = adminScope(res);
  if (!scope) return;
  const screenId = req.params.id;
  try {
    if (!SCREEN_ID_PATTERN.test(screenId) || !(await deleteKioskScreen(scope.householdId, screenId))) {
      res.status(404).json({ error: "Screen not found." });
      return;
    }
    forgetGymScreen(screenId);
    res.json(await screensReply(scope.householdId));
  } catch (err) {
    if (err instanceof KioskScreensNeedMigration) return needsMigration(res);
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to remove a screen");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** Sets (4 digits) or clears a workout screen's unlock PIN. Either way the screen locks again at once. */
async function setGymPin(req: Request<{ id: string }>, res: Response, pin: string | null) {
  const scope = adminScope(res);
  if (!scope) return;
  const screenId = req.params.id;
  if (pin !== null) {
    const problem = gymPinProblem(pin);
    if (problem) {
      res.status(400).json({ error: problem });
      return;
    }
  }
  try {
    if (!SCREEN_ID_PATTERN.test(screenId) || !(await saveGymPin(scope.householdId, screenId, pin))) {
      res.status(404).json({ error: "That isn't a workout screen of this household." });
      return;
    }
    req.log.info({ event: "gym_pin", outcome: pin === null ? "cleared" : "set" }, "Gym screen PIN changed");
    res.json(await screensReply(scope.householdId));
  } catch (err) {
    if (err instanceof GymSettingsNeedMigration) return gymNeedsMigration(res);
    if (err instanceof KioskScreensNeedMigration) return needsMigration(res);
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to save a gym screen PIN");
    res.status(500).json({ error: "Internal server error" });
  }
}

/** PUT {pin}: a 4-digit unlock PIN for a workout screen. */
router.put("/household/kiosk-screens/:id/gym-pin", (req, res) => {
  const pin = req.body?.pin;
  return setGymPin(req, res, typeof pin === "string" ? pin : "");
});

/** DELETE: no PIN, so the workout screen works unlocked. */
router.delete("/household/kiosk-screens/:id/gym-pin", (req, res) => setGymPin(req, res, null));

/**
 * PUT {voice?, style?}: a workout screen's own voice (one of the kitchen's voices, or "tablet", the
 * wall screen app's own) and Homie's style ("calm" or "hype"). null in either is "Same as the kitchen";
 * a key left out stays as it is. The screen hears it within a minute.
 */
router.put("/household/kiosk-screens/:id/gym-voice", async (req, res) => {
  const scope = adminScope(res);
  if (!scope) return;
  const screenId = req.params.id;
  const body: Record<string, unknown> = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
  const change: Partial<GymVoiceChoice> = {};
  if (Object.hasOwn(body, "voice")) {
    if (body.voice !== null && !isSpeechChoice(body.voice)) {
      res.status(400).json({ error: "Pick a voice from the list." });
      return;
    }
    change.voice = body.voice;
  }
  if (Object.hasOwn(body, "style")) {
    if (body.style !== null && !isSpeechStyle(body.style)) {
      res.status(400).json({ error: "Pick a style from the list." });
      return;
    }
    change.style = body.style;
  }
  if (!Object.keys(change).length) {
    res.status(400).json({ error: "Nothing to change." });
    return;
  }
  try {
    if (!SCREEN_ID_PATTERN.test(screenId) || !(await saveGymVoice(scope.householdId, screenId, change))) {
      res.status(404).json({ error: "That isn't a workout screen of this household." });
      return;
    }
    // Which parts changed, never to what.
    req.log.info({ event: "gym_voice", voice: "voice" in change, style: "style" in change }, "Gym screen voice changed");
    res.json(await screensReply(scope.householdId));
  } catch (err) {
    if (err instanceof GymVoiceNeedsMigration) return gymVoiceNeedsMigration(res);
    if (err instanceof KioskScreensNeedMigration) return needsMigration(res);
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to save a gym screen's voice");
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * The Sonos rooms a workout screen's music can play in (player id and Sonos's own name), read from the
 * Sonos cloud now, so a room saved is always a real one. Not the relay's rooms (what a device on the
 * Wi-Fi reports) while Sonos is down: then nothing new can be picked, and the saved rooms stay.
 */
async function sonosRoomsNow(householdId: number): Promise<{ rooms: Array<{ id: string; name: string }>; problem: "not_set_up" | "reconnect" | "busy" | "none_found" | null }> {
  const config = sonosConfig();
  if (!config) return { rooms: [], problem: "not_set_up" };
  const state = await getSonosState(householdId, config, sonosTokenStore).catch(() => null);
  const problem = state ? state.error?.problem : "unavailable";
  if (problem === "not_connected") return { rooms: [], problem: "not_set_up" };
  if (problem === "reconnect") return { rooms: [], problem: "reconnect" };
  // Sonos busy (it rate-limits HomeHub) or down for a moment: the last rooms it listed, else the ones the wall
  // screen app's relay found at home (the same ids, names cleaned), exactly what the wall screen plays in then.
  if (!state || (problem && !state.rooms.length)) return { rooms: [], problem: "busy" };
  const rooms = state.rooms.slice(0, 60).map(room => ({ id: room.id, name: room.name }));
  return { rooms, problem: rooms.length ? null : "none_found" };
}

/** GET: the Sonos rooms to tick (id and name), or why there are none. */
router.get("/household/kiosk-screens/music-rooms", async (req, res) => {
  const scope = adminScope(res);
  if (!scope) return;
  try {
    res.json(await sonosRoomsNow(scope.householdId));
  } catch (err) {
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to list gym music rooms");
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * PUT {roomIds}: the Sonos rooms a workout screen plays music in, together (at most 8); [] clears them.
 * Each one must be a room Sonos lists for this household now, or one already saved for this screen (so a
 * room can be unticked while Sonos is down). Names are Sonos's (else the saved ones), never the browser's.
 */
router.put("/household/kiosk-screens/:id/music-rooms", async (req, res) => {
  const scope = adminScope(res);
  if (!scope) return;
  const screenId = req.params.id;
  const asked = req.body?.roomIds;
  if (!Array.isArray(asked) || asked.some(id => typeof id !== "string" || !id || id.length > 128)) {
    res.status(400).json({ error: "Pick rooms from the list." });
    return;
  }
  const wanted = [...new Set(asked as string[])];
  if (wanted.length > GYM_MAX_ROOMS) {
    res.status(400).json({ error: `Pick at most ${GYM_MAX_ROOMS} rooms.` });
    return;
  }
  try {
    if (!SCREEN_ID_PATTERN.test(screenId)) {
      res.status(404).json({ error: "That isn't a workout screen of this household." });
      return;
    }
    let roomIds: string[] = [];
    let roomNames: string[] = [];
    if (wanted.length) {
      const [{ rooms }, saved] = await Promise.all([sonosRoomsNow(scope.householdId), readGymSettings(screenId, scope.householdId)]);
      const kept = saved?.place ?? null;
      // In Sonos's own order; saved rooms Sonos doesn't list just now after them.
      const listed = rooms.filter(room => wanted.includes(room.id));
      const unlisted = wanted.filter(id => !rooms.some(room => room.id === id));
      const keptOnly = unlisted.map(id => {
        const index = kept ? kept.roomIds.indexOf(id) : -1;
        return index >= 0 && kept ? { id, name: kept.roomNames[index] } : null;
      });
      if (keptOnly.some(room => room === null)) {
        res.status(400).json({ error: "That room isn't available right now. Refresh the list and pick again." });
        return;
      }
      const chosen = [...listed, ...(keptOnly as Array<{ id: string; name: string }>)];
      roomIds = chosen.map(room => room.id);
      roomNames = chosen.map(room => room.name);
    }
    const place = roomIds.length ? { roomIds, roomNames } : null;
    if (!(await saveGymMusicPlace(scope.householdId, screenId, place))) {
      res.status(404).json({ error: "That isn't a workout screen of this household." });
      return;
    }
    req.log.info({ event: "gym_music_rooms", outcome: place ? "set" : "cleared", rooms: roomIds.length }, "Gym screen music rooms changed");
    res.json(await screensReply(scope.householdId));
  } catch (err) {
    if (err instanceof GymSettingsNeedMigration) return gymNeedsMigration(res);
    if (err instanceof KioskScreensNeedMigration) return needsMigration(res);
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to save a gym screen's music rooms");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

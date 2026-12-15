import { Router, type Response } from "express";
import {
  db,
  HOMEHUB_WEB_TABS,
  householdsTable,
  kioskPhotosTable,
  kioskSettingsTable,
  familyMembersTable,
  userProfilesTable,
  type HomeHubWebTab,
} from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import { getAllowExplicit, saveAllowExplicit } from "../lib/kioskMusicSettings";
import { DefaultPlaceNeedsMigration, cleanPlaceName, getDefaultPlace, saveDefaultPlace } from "../lib/voiceDefaultPlace";
import { forgetPlaylistList, getMusicState } from "../lib/kioskMusic";
import {
  HouseholdPlaylistsNeedMigration, MAX_HOUSEHOLD_PLAYLISTS, TooManyPlaylists, cleanSpokenNames, getHouseholdPlaylists, isPlaylistId,
  lookupPlaylist, parsePlaylistLink, removeHouseholdPlaylist, saveAddedPlaylist, saveHouseholdPlaylistOrder, saveSpokenDetails,
  searchPlaylistsForSettings,
} from "../lib/householdPlaylists";
import { PlaylistTagsNeedMigration, getPlaylistTags, parsePlaylistTagUpdate, savePlaylistTags } from "../lib/playlistTags";
import { getSonosState } from "../lib/kioskSonos";
import { SpotifyError, problemMessage, spotifyConfig, spotifySession } from "../lib/spotifyClient";
import { sonosConfig } from "../lib/sonosClient";
import { spotifyTokenStore } from "../lib/spotifyConnection";
import { sonosTokenStore } from "../lib/sonosConnection";
import { EXPLICIT_LIMITS, forgetSearchCache } from "../lib/musicSearch";
import { clearNotes, deleteNote, listNotes, notesEnabled, notesNeedMigration, setNotesEnabled } from "../lib/kioskNotes";
import { GuestArrivalsNeedMigration, VoiceSettingsNeedMigration, WebLookupsNeedMigration, getVoiceSettings, saveVoiceGeneralQuestions, saveVoiceGuestArrivals, saveVoiceSpeechVoice, saveVoiceWebLookups } from "../lib/kioskVoiceSettings";
import { SAMPLE_LINE, SPEECH_VOICES, isSpeechVoice } from "../lib/voiceSpeech";
import { SPEECH_SAMPLE_LIMITS } from "../lib/voiceLimits";
import { sendSpeech, speakLine } from "./kioskSpeech";
import { WakeSettingsNeedMigration, getWakeSettings, saveWakeSettings } from "../lib/kioskWakeSettings";
import { normalizeClock, normalizeWakeName, WAKE_SENSITIVITY_EAGER, wakeKeywordLine, wakeNameAdvice } from "../lib/wakeWord";
import { exitPinProblem, getExitPinHash, saveExitPin } from "../lib/kioskExitPin";
import { isKioskBackground, resolveKioskBackground } from "../lib/kioskBackgrounds";
import { HouseholdThemeNeedsMigration, getHouseholdTheme, isThemeId, saveHouseholdTheme } from "../lib/householdThemeSettings";
import { CUSTOM_DEFAULTS, DisplaySettingsNeedMigration, getDisplaySettings, parseDisplaySettings, saveDisplaySettings } from "../lib/kioskDisplaySettings";
import { WeatherEffectsNeedMigration, getWeatherEffectsEnabled, saveWeatherEffectsEnabled } from "../lib/kioskWeatherEffects";
import { NightDimNeedsMigration, getNightDim, parseNightDim, saveNightDim } from "../lib/kioskNightDim";
import { SchoolMorningNeedsMigration, getSchoolMorningSettings, parseSchoolMorningSettings, saveSchoolMorningSettings } from "../lib/schoolMorningSettings";
import { COLORING_DAILY_MAX, ColoringNeedsMigration, getColoringSettings, parseColoringSettings, saveColoringSettings } from "../lib/coloringPages";
import { TimerAlarmNeedsMigration, getTimerAlarmSettings, parseTimerAlarmSettings, saveTimerAlarmSettings } from "../lib/kioskTimerAlarmSettings";
import { FRAME_IDLE_CHOICES, FrameNeedsMigration, getFramePhoto, getFrameSettings, parseIdleMinutes, parseSchedule, removeFramePhoto, saveFramePhoto, saveFrameTiming } from "../lib/kioskFrameSettings";
import { stripPhotoMetadata } from "../lib/photoMetadata";
import { CALENDAR_KINDS, SORT_KEY_PATTERN, calendarKind, type CalendarKind } from "../lib/calendarSorting";
import { calendarSorter, getFamilyOnly, findCurrentEvent, isCurrentSeriesKey, listSortedEvents, saveFamilyOnly } from "../lib/calendarSortingService";
import { FAMILY_ID, PEOPLE_KEY_PATTERN } from "../lib/calendarPeople";
import { FamilyColorNeedsMigration, HEX_COLOR, clearFamilyColor, getFamilyColor, getFamilyColorSetting, saveFamilyColor } from "../lib/familyColor";
import { explainMergeError, likelyDuplicates, mergeMembers, previewMemberMerge, type MergeOptions, type MergePlan, type MergeSignIn } from "../lib/memberMerge";
import { householdPeople, peopleAssigner } from "../lib/calendarPeopleService";
import { KIDS_BY_AGE } from "../lib/chorePoints";
import { CalendarFetchError, fetchCalendarEvents, forgetCalendarFailure, normalizeCalendarUrl, type CalendarProblem } from "../lib/kioskFeeds";
import {
  MAX_LUNCH_MENUS, RECESS_TIME, fetchLunchWeek, getSchoolSettings, lunchMenuOf, lunchWeekKind, nutrisliceWebUrl, parseNutrisliceUrl, saveLunchMenus, saveKidRecesses, recessTimesFor, cleanRecessTimes, KidRecessesNotReady, MAX_KID_RECESSES, type SchoolSettings,
} from "../lib/schoolLunch";
import { dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { saveSeriesSettings } from "../lib/calendarSeriesSettings";
import { parseTravelMinutes } from "../lib/departures";
import {
  MAX_CALENDARS,
  getKioskFeedConfig,
  saveKioskCalendars,
  saveKioskLocation,
  searchPlaces,
  validLocation,
} from "../lib/kioskFeedSettings";
import {
  KIOSK_COOKIE_NAME,
  KIOSK_COOKIE_OPTIONS,
  getPairingKey,
  pairingCookieFor,
  resolveKioskHousehold,
} from "../lib/kioskAccess";
import { TooManyScreens } from "../lib/kioskScreens";

async function saveKioskBackground(householdId: number, background: string) {
  const updatedAt = new Date();
  await db.insert(kioskSettingsTable)
    .values({ householdId, background, updatedAt })
    .onConflictDoUpdate({ target: kioskSettingsTable.householdId, set: { background, updatedAt } });
}

const router = Router();
const VALID_WEB_TABS = new Set<string>(HOMEHUB_WEB_TABS);
const REQUIRED_WEB_TABS = ["home", "settings"] satisfies HomeHubWebTab[];

/** PATCH /api/household — rename the household and/or mark onboarding complete (admin only) */
router.patch("/household", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);

    if (scope.role !== "family" || !scope.isAdmin) {
      res.status(403).json({ error: "Household administrator access required" });
      return;
    }

    const { name, onboardingCompleted } = req.body as {
      name?: string;
      onboardingCompleted?: boolean;
    };

    const updates: Partial<typeof householdsTable.$inferInsert> = {};
    if (name !== undefined) {
      if (typeof name !== "string" || !name.trim()) {
        res.status(400).json({ error: "Household name cannot be empty" });
        return;
      }
      updates.name = name.trim();
    }
    if (onboardingCompleted === true) {
      updates.onboardingCompletedAt = new Date();
    }

    if (Object.keys(updates).length === 0) {
      res.status(400).json({ error: "No fields to update" });
      return;
    }

    const [updated] = await db.transaction(async (tx) => {
      const rows = await tx.update(householdsTable).set(updates)
        .where(eq(householdsTable.id, scope.householdId)).returning();
      if (onboardingCompleted === true && scope.linkedFamilyMemberId) {
        await tx.update(userProfilesTable).set({ personalSetupCompletedAt: new Date() }).where(and(
          eq(userProfilesTable.clerkId, scope.clerkId),
          eq(userProfilesTable.householdId, scope.householdId),
          eq(userProfilesTable.linkedFamilyMemberId, scope.linkedFamilyMemberId),
        ));
      }
      return rows;
    });

    if (!updated) {
      res.status(404).json({ error: "Household not found" });
      return;
    }

    res.json({
      id: String(updated.id),
      name: updated.name,
      onboardingCompleted: updated.onboardingCompletedAt !== null,
    });
  } catch (err) {
    req.log.error({ err }, "Failed to update household");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/tab-visibility — update household-wide web tab visibility (admin only) */
router.put("/household/tab-visibility", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);

    if (scope.role !== "family" || !scope.isAdmin) {
      res.status(403).json({ error: "Household administrator access required" });
      return;
    }

    const { visibleTabs } = req.body as { visibleTabs?: unknown };
    if (
      !Array.isArray(visibleTabs)
      || visibleTabs.some(tab => typeof tab !== "string" || !VALID_WEB_TABS.has(tab))
      || new Set(visibleTabs).size !== visibleTabs.length
    ) {
      res.status(400).json({ error: "visibleTabs must contain unique supported tab names" });
      return;
    }

    if (REQUIRED_WEB_TABS.some(tab => !visibleTabs.includes(tab))) {
      res.status(400).json({ error: "Home and Settings must remain visible" });
      return;
    }

    // Store tabs in the canonical navigation order, independent of request order.
    const normalizedTabs = HOMEHUB_WEB_TABS.filter(tab => visibleTabs.includes(tab));
    const [updated] = await db
      .update(householdsTable)
      .set({ visibleTabs: normalizedTabs })
      .where(eq(householdsTable.id, scope.householdId))
      .returning({ visibleTabs: householdsTable.visibleTabs });

    if (!updated) {
      res.status(404).json({ error: "Household not found" });
      return;
    }

    res.json({ visibleTabs: updated.visibleTabs });
  } catch (err) {
    req.log.error({ err }, "Failed to update household tab visibility");
    res.status(500).json({ error: "Internal server error" });
  }
});

const KIOSK_PHOTO_MAX_BYTES = 5 * 1024 * 1024;
const KIOSK_PHOTO_TYPES: Record<string, (bytes: Buffer) => boolean> = {
  "image/jpeg": bytes => bytes[0] === 0xff && bytes[1] === 0xd8,
  "image/png": bytes => bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
  "image/webp": bytes => bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP",
};

/** Checks an uploaded wall screen photo (a base64 data URL) is a real, reasonably sized image. */
export function parseKioskPhoto(image: unknown):
  | { ok: true; mimeType: string; bytes: Buffer }
  | { ok: false; status: 400 | 413; error: string } {
  const match = typeof image === "string" ? /^data:(image\/[a-z]+);base64,(.+)$/.exec(image) : null;
  const looksRight = match ? KIOSK_PHOTO_TYPES[match[1]] : undefined;
  const bytes = match ? Buffer.from(match[2], "base64") : null;
  if (!match || !looksRight || !bytes || !looksRight(bytes)) {
    return { ok: false, status: 400, error: "Send a JPEG, PNG or WebP photo." };
  }
  if (bytes.length > KIOSK_PHOTO_MAX_BYTES) {
    return { ok: false, status: 413, error: "That photo is too large. Keep it under 5 MB." };
  }
  return { ok: true, mimeType: match[1], bytes };
}

/** GET /api/household/kiosk-photo — the wall screen's background photo, for the Settings preview */
router.get("/household/kiosk-photo", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const [photo] = await db.select({ mimeType: kioskPhotosTable.mimeType, bytes: kioskPhotosTable.bytes })
      .from(kioskPhotosTable).where(eq(kioskPhotosTable.householdId, scope.householdId));
    if (!photo) {
      res.status(404).json({ error: "No wall screen photo yet" });
      return;
    }
    res.set("Cache-Control", "private, no-cache");
    res.type(photo.mimeType).send(photo.bytes);
  } catch (err) {
    req.log.error({ err }, "Failed to load wall screen photo");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/kiosk-photo — set the wall screen's background photo (admin only). Body: { image: data URL } */
router.put("/household/kiosk-photo", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family" || !scope.isAdmin) {
      res.status(403).json({ error: "Household administrator access required" });
      return;
    }
    const photo = parseKioskPhoto(req.body?.image);
    if (!photo.ok) {
      res.status(photo.status).json({ error: photo.error });
      return;
    }
    const { mimeType, bytes } = photo;
    const updatedAt = new Date();
    await db.insert(kioskPhotosTable)
      .values({ householdId: scope.householdId, mimeType, bytes, updatedAt })
      .onConflictDoUpdate({ target: kioskPhotosTable.householdId, set: { mimeType, bytes, updatedAt } });
    // Uploading a photo means "show my photo".
    await saveKioskBackground(scope.householdId, "photo");
    res.json({ ok: true, updatedAt: updatedAt.toISOString() });
  } catch (err) {
    req.log.error({ err }, "Failed to save wall screen photo");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** DELETE /api/household/kiosk-photo — go back to the plain sky background (admin only) */
router.delete("/household/kiosk-photo", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family" || !scope.isAdmin) {
      res.status(403).json({ error: "Household administrator access required" });
      return;
    }
    await db.delete(kioskPhotosTable).where(eq(kioskPhotosTable.householdId, scope.householdId));
    const [settings] = await db.select({ background: kioskSettingsTable.background }).from(kioskSettingsTable)
      .where(eq(kioskSettingsTable.householdId, scope.householdId));
    if (!settings || settings.background === "photo") await saveKioskBackground(scope.householdId, "sky");
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err }, "Failed to remove wall screen photo");
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * POST /api/household/kiosk-pair — pair this browser as a wall screen using
 * the HomeHub sign-in instead of typing the screen key. Any family member of
 * the household the screen shows… but only a household admin, like the other
 * wall-screen settings: the cookie lasts a year and can only be revoked by
 * changing KIOSK_PAIRING_KEY.
 */
router.post("/household/kiosk-pair", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family" || !scope.isAdmin) {
      res.status(403).json({ error: "Only a household admin can open the wall screen this way. Use the screen key instead." });
      return;
    }
    const key = getPairingKey();
    if (!key) {
      res.status(503).json({ code: "not_configured", error: "The wall screen isn't set up yet. Add KIOSK_PAIRING_KEY (16+ characters) in Railway." });
      return;
    }
    const kioskHousehold = await resolveKioskHousehold();
    if (!kioskHousehold || kioskHousehold.id !== scope.householdId) {
      res.status(403).json({ error: "The wall screen shows a different household." });
      return;
    }
    // The kiosk cookie's path is /api/kiosk, so it isn't sent here: each
    // pairing this way is a new screen. openWallScreen (lib/wallScreen.ts)
    // skips this for a browser that's already paired.
    const cookie = await pairingCookieFor(key, kioskHousehold.id, undefined);
    res.cookie(KIOSK_COOKIE_NAME, cookie, KIOSK_COOKIE_OPTIONS);
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof TooManyScreens) {
      res.status(409).json({ error: "This home already has 10 paired screens. Remove one in Settings → Wall screen → Screens first." });
      return;
    }
    req.log.error({ err }, "Failed to pair the wall screen by sign-in");
    res.status(500).json({ error: "Internal server error" });
  }
});

const CALENDAR_PROBLEM_MESSAGES: Record<CalendarProblem, string> = {
  not_found: "That calendar link doesn't work anymore (the calendar said \"not found\"). Copy the secret iCal address again; if it was reset, the old link stops working.",
  denied: "That calendar refused HomeHub. For a work (Google Workspace) calendar, the organization may block sharing calendars outside it.",
  too_large: "That calendar is too big to read (over 15 MB). Use a smaller calendar, such as a family one, instead of a busy work calendar.",
  timeout: "That calendar took too long to answer. Try again in a minute.",
  not_ical: "That link opens a web page, not a calendar. Copy the iCal or \"Subscribe\" link instead.",
  blocked: "HomeHub won't open that link. Use the calendar's public https iCal link.",
  unreachable: "HomeHub couldn't reach that calendar's site. Check the link and try again.",
  failed: "Couldn't read that calendar. Check you copied the whole iCal link.",
};

function requireWallScreenAdmin(res: Response) {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household admin can change the wall screen." });
    return null;
  }
  return scope;
}

/** Calendar links are secret, so Settings only ever sees where they point. */
function describeCalendar(source: { label: string; url: string; kind?: unknown }) {
  let host = "calendar";
  try { host = new URL(source.url).hostname; } catch { /* keep the default */ }
  return { label: source.label, host, kind: calendarKind(source.kind) };
}

/** GET /api/household/kiosk-exit-pin — whether leaving the wall screen asks for a PIN (never the PIN). */
router.get("/household/kiosk-exit-pin", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    res.json({ set: (await getExitPinHash(scope.householdId)) !== null });
  } catch (err) {
    req.log.error({ err }, "Failed to load the wall screen exit PIN");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/kiosk-exit-pin {pin} — set or change the exit PIN (admin only). */
router.put("/household/kiosk-exit-pin", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const problem = exitPinProblem(req.body?.pin);
    if (problem) { res.status(400).json({ error: problem }); return; }
    await saveExitPin(scope.householdId, req.body.pin as string);
    res.json({ set: true });
  } catch (err) {
    // Never log `err` itself: Drizzle puts the query's values, the PIN's hash, in its message.
    req.log.error({ code: (err as { code?: string; cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code ?? (err as Error)?.name },
      "Failed to save the wall screen exit PIN");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** DELETE /api/household/kiosk-exit-pin — remove the exit PIN (admin only). */
router.delete("/household/kiosk-exit-pin", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    await saveExitPin(scope.householdId, null);
    res.json({ set: false });
  } catch (err) {
    req.log.error({ err }, "Failed to remove the wall screen exit PIN");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/household/kiosk-music — whether music may include explicit songs (wall screen, desktop player, voice). */
router.get("/household/kiosk-music", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    res.json({ allowExplicit: await getAllowExplicit(scope.householdId), explicitLimits: EXPLICIT_LIMITS });
  } catch (err) {
    req.log.error({ err }, "Failed to load music settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/kiosk-music {allowExplicit} — admin only. Off (kid-safe) by default. */
router.put("/household/kiosk-music", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const allowExplicit = req.body?.allowExplicit;
    if (typeof allowExplicit !== "boolean") {
      res.status(400).json({ error: "Send { allowExplicit: true or false }." });
      return;
    }
    await saveAllowExplicit(scope.householdId, allowExplicit);
    // Searches remembered with the old setting shouldn't be shown again.
    forgetSearchCache(scope.householdId);
    res.json({ allowExplicit, explicitLimits: EXPLICIT_LIMITS });
  } catch (err) {
    req.log.error({ err }, "Failed to save music settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * GET /api/household/playlist-tags — the household's Spotify playlists, the
 * family, and whose each playlist is (admin only). Tags stay in HomeHub.
 */
router.get("/household/playlist-tags", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const spotify = spotifyConfig();
    const [music, people, tags, rows, allowExplicit] = await Promise.all([
      spotify ? getMusicState(scope.householdId, spotify, spotifyTokenStore).catch(() => null) : null,
      db.select({ id: familyMembersTable.id, name: familyMembersTable.name, role: familyMembersTable.role, color: familyMembersTable.color })
        .from(familyMembersTable).where(eq(familyMembersTable.householdId, scope.householdId)),
      getPlaylistTags(scope.householdId),
      getHouseholdPlaylists(scope.householdId),
      getAllowExplicit(scope.householdId),
    ]);
    const rowOf = new Map(rows.map(row => [row.playlistId, row]));
    res.json({
      connected: !!music && !music.error,
      allowExplicit,
      maxPlaylists: MAX_HOUSEHOLD_PLAYLISTS,
      playlists: (music?.playlists ?? []).map(({ people: _people, aliases: _aliases, ...playlist }) => {
        const row = rowOf.get(playlist.id);
        return {
          ...playlist,
          memberIds: tags.get(playlist.id) ?? [],
          added: row?.added ?? false,
          ownerName: row?.added ? row.ownerName : null,
          songsVisible: row?.added ? row.songsVisible : true,
          forFamily: row?.forFamily ?? false,
          spokenNames: row?.spokenNames ?? [],
        };
      }),
      people: people.filter(person => person.role !== "pet").sort((a, b) => a.name.localeCompare(b.name)),
    });
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name }, "Failed to load playlist tags");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/playlist-tags/:playlistId {memberIds} — whose one playlist is (admin only). */
router.put("/household/playlist-tags/:playlistId", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const update = parsePlaylistTagUpdate(req.params.playlistId, req.body?.memberIds);
    if (!update) {
      res.status(400).json({ error: "Send { memberIds: [...] } for one of your playlists." });
      return;
    }
    const spotify = spotifyConfig();
    const music = spotify ? await getMusicState(scope.householdId, spotify, spotifyTokenStore).catch(() => null) : null;
    if (!music?.playlists.some(playlist => playlist.id === update.playlistId)) {
      res.status(404).json({ error: "That playlist isn't one of the household's." });
      return;
    }
    if (update.memberIds.length) {
      const members = await db.select({ id: familyMembersTable.id, role: familyMembersTable.role }).from(familyMembersTable)
        .where(eq(familyMembersTable.householdId, scope.householdId));
      const ours = new Set(members.filter(member => member.role !== "pet").map(member => member.id));
      if (!update.memberIds.every(id => ours.has(id))) {
        res.status(400).json({ error: "Pick people from your family." });
        return;
      }
    }
    await savePlaylistTags(scope.householdId, update.playlistId, update.memberIds);
    forgetPlaylistList(scope.householdId);
    res.json({ playlistId: update.playlistId, memberIds: update.memberIds });
  } catch (err) {
    if (err instanceof PlaylistTagsNeedMigration) {
      res.status(503).json({ error: "Playlist tags need a database update first (migration 0063)." });
      return;
    }
    req.log.error({ errName: (err as Error)?.name }, "Failed to save playlist tags");
    res.status(500).json({ error: "Internal server error" });
  }
});

// ── Settings → Music → Playlists: add by link or search, spoken names, order ──
// Admin only. Each add or search reads Spotify, so they're limited per household.
const PLAYLIST_LOOKUPS = { max: 30, windowMs: 10 * 60_000 };
const playlistLookups = new Map<number, number[]>();
function takePlaylistLookup(householdId: number): boolean {
  const now = Date.now();
  const recent = (playlistLookups.get(householdId) ?? []).filter(at => now - at < PLAYLIST_LOOKUPS.windowMs);
  if (recent.length >= PLAYLIST_LOOKUPS.max) return false;
  playlistLookups.set(householdId, [...recent, now]);
  return true;
}

const PLAYLIST_ERRORS = {
  bad_link: "That doesn't look like a Spotify playlist link. In Spotify, open the playlist, tap ⋯ → Share → Copy link, and paste it here.",
  short_link: "That's a short spotify.link address. Open it in a browser first, then paste the full open.spotify.com address it goes to.",
  hidden: "Spotify won't show that playlist to HomeHub's Spotify account, so it's probably private. Whoever made it can open it in Spotify, tap ⋯ → Make public (or add HomeHub's account as a collaborator), then paste the link again.",
  limit: `That's the most playlists HomeHub keeps (${MAX_HOUSEHOLD_PLAYLISTS}). Remove one first.`,
  busy: "That's a lot of looking up at once. Try again in a few minutes.",
  migration: "Adding playlists needs a database update first (migration 0086).",
} as const;

function playlistProblem(res: Response, status: number, problem: keyof typeof PLAYLIST_ERRORS) {
  res.status(status).json({ problem, error: PLAYLIST_ERRORS[problem] });
}

function spotifyFailure(res: Response, err: unknown) {
  const problem = err instanceof SpotifyError ? err.problem : "unavailable";
  res.status(502).json({ problem, error: problemMessage(problem) });
}

/** POST /api/household/playlists {link} — add a playlist by its Spotify link (any account's, if Spotify shows it). */
router.post("/household/playlists", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const parsed = parsePlaylistLink(req.body?.link);
    if ("problem" in parsed) return playlistProblem(res, 400, parsed.problem);
    const spotify = spotifyConfig();
    if (!spotify) {
      res.status(409).json({ problem: "not_connected", error: problemMessage("not_connected") });
      return;
    }
    if (!takePlaylistLookup(scope.householdId)) return playlistProblem(res, 429, "busy");
    const music = await getMusicState(scope.householdId, spotify, spotifyTokenStore);
    if (music.error && (music.error.problem === "not_connected" || music.error.problem === "reconnect")) return spotifyFailure(res, music.error);
    let details;
    try {
      details = await lookupPlaylist(spotifySession(scope.householdId, spotify, spotifyTokenStore), parsed.id);
    } catch (err) {
      return spotifyFailure(res, err);
    }
    if ("problem" in details) return playlistProblem(res, details.problem === "hidden" ? 404 : 502, "hidden");
    // One of the account's own already listed stays "own" (removing it later shouldn't drop its tags);
    // past the first page HomeHub lists, a link adds it like anyone else's.
    const own = music.playlists.some(playlist => playlist.id === details.playlistId);
    await saveAddedPlaylist(scope.householdId, details, !own);
    forgetPlaylistList(scope.householdId);
    res.json({ playlist: { id: details.playlistId, name: details.name, imageUrl: details.imageUrl, trackCount: details.trackCount, ownerName: details.ownerName, songsVisible: details.songsVisible } });
  } catch (err) {
    if (err instanceof HouseholdPlaylistsNeedMigration) return playlistProblem(res, 503, "migration");
    if (err instanceof TooManyPlaylists) return playlistProblem(res, 409, "limit");
    req.log.error({ errName: (err as Error)?.name }, "Failed to add a playlist");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/household/playlists/search?q= — playlists Spotify finds, to add one without its link. */
router.get("/household/playlists/search", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const query = typeof req.query.q === "string" ? req.query.q.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) : "";
    if (query.length < 2) {
      res.status(400).json({ error: "Type a playlist's name to search for it." });
      return;
    }
    const spotify = spotifyConfig();
    if (!spotify) {
      res.status(409).json({ problem: "not_connected", error: problemMessage("not_connected") });
      return;
    }
    if (!takePlaylistLookup(scope.householdId)) return playlistProblem(res, 429, "busy");
    try {
      res.json({ results: await searchPlaylistsForSettings(spotifySession(scope.householdId, spotify, spotifyTokenStore), query) });
    } catch (err) {
      spotifyFailure(res, err);
    }
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name }, "Failed to search playlists");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PATCH /api/household/playlists/:id {spokenNames?, forFamily?} — what it's called out loud, and whether it's the family's. */
router.patch("/household/playlists/:id", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const playlistId = req.params.id;
    const spokenNames = req.body?.spokenNames === undefined ? undefined : cleanSpokenNames(req.body.spokenNames);
    const forFamily = req.body?.forFamily;
    if (!isPlaylistId(playlistId) || spokenNames === null || (forFamily !== undefined && typeof forFamily !== "boolean")) {
      res.status(400).json({ error: "Spoken names are plain words, up to 5 per playlist and 40 letters each." });
      return;
    }
    const spotify = spotifyConfig();
    const music = spotify ? await getMusicState(scope.householdId, spotify, spotifyTokenStore).catch(() => null) : null;
    const playlist = music?.playlists.find(item => item.id === playlistId);
    if (!playlist) {
      res.status(404).json({ error: "That playlist isn't one of the household's." });
      return;
    }
    await saveSpokenDetails(scope.householdId, playlistId, { spokenNames, forFamily }, playlist);
    forgetPlaylistList(scope.householdId);
    res.json({ id: playlistId, spokenNames: spokenNames ?? playlist.aliases ?? [], forFamily: forFamily ?? playlist.people?.includes("Family") ?? false });
  } catch (err) {
    if (err instanceof HouseholdPlaylistsNeedMigration) return playlistProblem(res, 503, "migration");
    if (err instanceof TooManyPlaylists) return playlistProblem(res, 409, "limit");
    req.log.error({ errName: (err as Error)?.name }, "Failed to save a playlist's names");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** DELETE /api/household/playlists/:id — take an added playlist off (or clear an own playlist's names). */
router.delete("/household/playlists/:id", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    if (!isPlaylistId(req.params.id)) {
      res.status(400).json({ error: "Invalid playlist" });
      return;
    }
    await removeHouseholdPlaylist(scope.householdId, req.params.id);
    forgetPlaylistList(scope.householdId);
    res.json({ removed: req.params.id });
  } catch (err) {
    if (err instanceof HouseholdPlaylistsNeedMigration) return playlistProblem(res, 503, "migration");
    req.log.error({ errName: (err as Error)?.name }, "Failed to remove a playlist");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/playlists/order {ids} — the order the wall screen shows them in. */
router.put("/household/playlists/order", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || ids.length > MAX_HOUSEHOLD_PLAYLISTS * 2 || !ids.every(isPlaylistId) || new Set(ids).size !== ids.length) {
      res.status(400).json({ error: "Send { ids: [...] } in the order to show them." });
      return;
    }
    const spotify = spotifyConfig();
    const music = spotify ? await getMusicState(scope.householdId, spotify, spotifyTokenStore).catch(() => null) : null;
    const bases = new Map((music?.playlists ?? []).map(item => [item.id, { name: item.name, imageUrl: item.imageUrl, trackCount: item.trackCount }]));
    await saveHouseholdPlaylistOrder(scope.householdId, ids as string[], bases);
    forgetPlaylistList(scope.householdId);
    res.json({ ids });
  } catch (err) {
    if (err instanceof HouseholdPlaylistsNeedMigration) return playlistProblem(res, 503, "migration");
    if (err instanceof TooManyPlaylists) return playlistProblem(res, 409, "limit");
    req.log.error({ errName: (err as Error)?.name }, "Failed to save the playlist order");
    res.status(500).json({ error: "Internal server error" });
  }
});

// ── The wall screen's family message board (lib/kioskNotes.ts), household admins only ──
// Never log a note's text.

const NOTES_MIGRATION = "The message board needs a database update (migration 0091) first.";

async function notesBoardForApp(householdId: number) {
  return { enabled: await notesEnabled(householdId), notes: await listNotes(householdId) };
}

/** GET /api/household/kiosk-notes — the board's notes and whether it's on. */
router.get("/household/kiosk-notes", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    res.json(await notesBoardForApp(scope.householdId));
  } catch (err) {
    if (notesNeedMigration(err)) { res.json({ enabled: true, notes: [], needsMigration: true }); return; }
    req.log.error({ errName: (err as Error)?.name }, "Failed to load the message board");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/kiosk-notes {enabled} — switch the board on or off. */
router.put("/household/kiosk-notes", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    if (typeof req.body?.enabled !== "boolean") {
      res.status(400).json({ error: "Send { enabled: true or false }." });
      return;
    }
    await setNotesEnabled(scope.householdId, req.body.enabled);
    res.json(await notesBoardForApp(scope.householdId));
  } catch (err) {
    if (notesNeedMigration(err)) { res.status(503).json({ error: NOTES_MIGRATION }); return; }
    req.log.error({ errName: (err as Error)?.name }, "Failed to switch the message board");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** DELETE /api/household/kiosk-notes/:id — delete one note. */
router.delete("/household/kiosk-notes/:id", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "Invalid note" }); return; }
    if (!(await deleteNote(scope.householdId, id))) { res.status(404).json({ error: "That note is already gone." }); return; }
    res.json(await notesBoardForApp(scope.householdId));
  } catch (err) {
    if (notesNeedMigration(err)) { res.status(503).json({ error: NOTES_MIGRATION }); return; }
    req.log.error({ errName: (err as Error)?.name }, "Failed to delete a note");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** DELETE /api/household/kiosk-notes — clear the whole board. */
router.delete("/household/kiosk-notes", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    await clearNotes(scope.householdId);
    res.json(await notesBoardForApp(scope.householdId));
  } catch (err) {
    if (notesNeedMigration(err)) { res.status(503).json({ error: NOTES_MIGRATION }); return; }
    req.log.error({ errName: (err as Error)?.name }, "Failed to clear the message board");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/household/kiosk-voice — the wall screen's voice choices. */
router.get("/household/kiosk-voice", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    res.json({ ...(await getVoiceSettings(scope.householdId)), voices: SPEECH_VOICES, defaultPlace: await getDefaultPlace(scope.householdId) });
  } catch (err) {
    req.log.error({ err }, "Failed to load wall screen voice settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/kiosk-voice {generalQuestions?, webLookups?, guestArrivals?, speechVoice?, defaultPlace?} — the wall screen's voice choices (admin only). */
router.put("/household/kiosk-voice", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const generalQuestions = req.body?.generalQuestions;
    const speechVoice = req.body?.speechVoice;
    const hasGeneral = generalQuestions !== undefined;
    const webLookups = req.body?.webLookups;
    const hasWeb = webLookups !== undefined;
    const guestArrivals = req.body?.guestArrivals;
    const hasGuests = guestArrivals !== undefined;
    const hasVoice = speechVoice !== undefined;
    const hasPlace = req.body?.defaultPlace !== undefined;
    const defaultPlace = hasPlace ? cleanPlaceName(req.body.defaultPlace) : null;
    if ((!hasGeneral && !hasWeb && !hasGuests && !hasVoice && !hasPlace) || (hasGeneral && typeof generalQuestions !== "boolean") || (hasWeb && typeof webLookups !== "boolean") || (hasGuests && typeof guestArrivals !== "boolean") || (hasVoice && !isSpeechVoice(speechVoice)) || defaultPlace === undefined) {
      res.status(400).json({ error: "Send { generalQuestions: true or false }, { webLookups: true or false }, { guestArrivals: true or false }, { speechVoice: one of the listed voices } and/or { defaultPlace: a room name or null }." });
      return;
    }
    if (hasGeneral) await saveVoiceGeneralQuestions(scope.householdId, generalQuestions);
    if (hasWeb) await saveVoiceWebLookups(scope.householdId, webLookups);
    if (hasGuests) await saveVoiceGuestArrivals(scope.householdId, guestArrivals);
    if (hasVoice) await saveVoiceSpeechVoice(scope.householdId, speechVoice);
    if (hasPlace) await saveDefaultPlace(scope.householdId, defaultPlace);
    res.json({ ...(await getVoiceSettings(scope.householdId)), voices: SPEECH_VOICES, defaultPlace: await getDefaultPlace(scope.householdId) });
  } catch (err) {
    if (err instanceof DefaultPlaceNeedsMigration) {
      res.status(503).json({ error: "A default room needs a database update (migration 0062) first." });
      return;
    }
    if (err instanceof GuestArrivalsNeedMigration) {
      res.status(503).json({ error: "This switch needs a database update (migration 0117) first." });
      return;
    }
    if (err instanceof WebLookupsNeedMigration) {
      res.status(503).json({ error: "Looking things up online needs a database update (migration 0100) first." });
      return;
    }
    if (err instanceof VoiceSettingsNeedMigration) {
      res.status(503).json({ error: "Choosing a voice needs a database update (migration 0054) first." });
      return;
    }
    req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Failed to save wall screen voice settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * GET /api/household/kiosk-voice/places — the rooms and speakers a default
 * place can be (names only: Sonos rooms, then Spotify speakers), admin only.
 */
router.get("/household/kiosk-voice/places", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const spotify = spotifyConfig();
    const sonos = sonosConfig();
    const [music, rooms] = await Promise.all([
      spotify ? getMusicState(scope.householdId, spotify, spotifyTokenStore).catch(() => null) : null,
      sonos ? getSonosState(scope.householdId, sonos, sonosTokenStore).catch(() => null) : null,
    ]);
    const roomNames = rooms && !rooms.error ? rooms.rooms.map(room => room.name) : [];
    const seen = new Set(roomNames.map(name => name.toLowerCase()));
    const speakerNames = music && !music.error
      ? music.speakers.map(speaker => speaker.name).filter(name => !seen.has(name.replace(/\s*\+\s*\d+\s*$/, "").trim().toLowerCase()))
      : [];
    res.json({ places: [...(roomNames.length > 1 ? ["Everywhere"] : []), ...roomNames, ...speakerNames].slice(0, 60) });
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name }, "Failed to list wall screen places");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/household/kiosk-wake — the wall screen's wake word (admin only). */
router.get("/household/kiosk-wake", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const settings = await getWakeSettings(scope.householdId);
    res.json({ ...settings, advice: settings.wakeName ? wakeNameAdvice(settings.wakeName) : [] });
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Failed to load wall screen wake settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/kiosk-wake {enabled, wakeName, sensitivity, quietStart, quietEnd} — admin only. */
router.put("/household/kiosk-wake", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const body = req.body ?? {};
    const enabled = body.enabled;
    const rawName = body.wakeName;
    const sensitivity = body.sensitivity;
    if (typeof enabled !== "boolean" || !Number.isInteger(sensitivity) || sensitivity < 1 || sensitivity > WAKE_SENSITIVITY_EAGER) {
      res.status(400).json({ error: "Send { enabled, wakeName, sensitivity (1–11), quietStart, quietEnd }." });
      return;
    }
    const wakeName = rawName === null || rawName === "" ? null : normalizeWakeName(rawName);
    if (rawName !== null && rawName !== "" && !wakeName) {
      res.status(400).json({ error: "Use 3 to 32 letters (spaces, apostrophes and hyphens are fine), up to four words." });
      return;
    }
    if (enabled && !wakeName) {
      res.status(400).json({ error: "Type a wake name first." });
      return;
    }
    if (wakeName && !wakeKeywordLine(wakeName, sensitivity)) {
      res.status(400).json({ error: "That name has sounds the listener can't learn. Try plain English letters." });
      return;
    }
    const quietStart = body.quietStart == null || body.quietStart === "" ? null : normalizeClock(body.quietStart);
    const quietEnd = body.quietEnd == null || body.quietEnd === "" ? null : normalizeClock(body.quietEnd);
    if ((body.quietStart && !quietStart) || (body.quietEnd && !quietEnd) || (quietStart === null) !== (quietEnd === null) || (quietStart !== null && quietStart === quietEnd)) {
      res.status(400).json({ error: "Set both quiet-hours times (HH:MM), and make them different, or leave both empty." });
      return;
    }
    const settings = { enabled, wakeName, sensitivity, quietStart, quietEnd };
    await saveWakeSettings(scope.householdId, settings);
    res.json({ ...settings, advice: wakeName ? wakeNameAdvice(wakeName) : [] });
  } catch (err) {
    if (err instanceof WakeSettingsNeedMigration) {
      res.status(503).json({ error: "The wake word needs a database update (migration 0060) first." });
      return;
    }
    req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Failed to save wall screen wake settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** POST /api/household/kiosk-voice/sample {voice} — a fixed sample line in that voice, as WAV (admin only). */
router.post("/household/kiosk-voice/sample", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const voice = req.body?.voice;
    if (!isSpeechVoice(voice)) {
      res.status(400).json({ error: "Send { voice: one of the listed voices }." });
      return;
    }
    const outcome = await speakLine(scope.householdId, SAMPLE_LINE, voice, { checked: true, limits: SPEECH_SAMPLE_LIMITS });
    if (outcome.ok) req.log.info({ ms: outcome.ms, cached: outcome.cached, outputTokens: outcome.outputTokens }, "Wall screen voice sample");
    else req.log.warn({ ms: outcome.ms, reason: outcome.reason }, "Wall screen voice sample failed");
    sendSpeech(res, outcome);
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name }, "Failed to play a wall screen voice sample");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/household/kiosk-feeds — the wall screen's calendars and weather place. */
router.get("/household/kiosk-feeds", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const config = await getKioskFeedConfig(scope.householdId);
    res.json({
      calendars: config.calendars.map(describeCalendar),
      calendarsFromEnv: config.calendarsFromEnv,
      location: config.location ? { name: config.location.name } : null,
      locationFromEnv: config.locationFromEnv,
      maxCalendars: MAX_CALENDARS,
    });
  } catch (err) {
    req.log.error({ err }, "Failed to load wall screen feeds");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** POST /api/household/kiosk-calendars {label, url} — add a calendar after checking it reads. */
router.post("/household/kiosk-calendars", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const label = typeof req.body?.label === "string" ? req.body.label.trim().slice(0, 40) : "";
    const url = normalizeCalendarUrl(req.body?.url);
    const kind = req.body?.kind === undefined ? "mixed" : req.body.kind;
    if (!CALENDAR_KINDS.includes(kind)) {
      res.status(400).json({ error: "Choose Family, Work or Mixed for the calendar." });
      return;
    }
    if (!label) {
      res.status(400).json({ error: "Give the calendar a name, like Family or Soccer." });
      return;
    }
    if (!url) {
      res.status(400).json({ error: "Paste the calendar's iCal link (it starts with https:// or webcal://)." });
      return;
    }
    const config = await getKioskFeedConfig(scope.householdId);
    const current = config.calendarsFromEnv ? [] : config.calendars;
    if (current.length >= MAX_CALENDARS) {
      res.status(400).json({ error: `The wall screen shows at most ${MAX_CALENDARS} calendars.` });
      return;
    }
    if (current.some(source => source.url === url)) {
      res.status(400).json({ error: "That calendar is already on the wall screen." });
      return;
    }
    try {
      const now = Date.now();
      forgetCalendarFailure(url);
      await fetchCalendarEvents(label, url, new Date(now - 86_400_000), new Date(now + 14 * 86_400_000));
    } catch (err) {
      const problem = err instanceof CalendarFetchError ? err.problem : "failed";
      // Only the kind of problem is logged, never the link.
      req.log.warn({ problem }, "Wall screen calendar couldn't be read");
      res.status(400).json({ code: problem, error: CALENDAR_PROBLEM_MESSAGES[problem] });
      return;
    }
    await saveKioskCalendars(scope.householdId, [...current, { label, url, kind: kind as CalendarKind }]);
    res.status(201).json({ ok: true });
  } catch (err) {
    req.log.error({ err }, "Failed to add a wall screen calendar");
    res.status(500).json({ error: "Internal server error" });
  }
});

const LUNCH_PROBLEM_MESSAGES: Record<CalendarProblem, string> = {
  not_found: "Nutrislice doesn't have that menu. Open the school's lunch menu on Nutrislice and copy the link from the address bar.",
  denied: "Nutrislice refused to share that menu.",
  too_large: "That menu is too big to read.",
  timeout: "Nutrislice took too long to answer. Try again in a minute.",
  not_ical: "That link isn't a Nutrislice menu.",
  blocked: "Only Nutrislice menu links work here (like https://minnetonka.nutrislice.com/menu/clear-springs/lunch).",
  unreachable: "Couldn't reach Nutrislice. Try again in a minute.",
  failed: "Couldn't read that menu. Try again in a minute.",
};

/** The household's kids, oldest first (the same order as the wall screen). */
function householdKids(householdId: number) {
  return db.select({ id: familyMembersTable.id, name: familyMembersTable.name, color: familyMembersTable.color })
    .from(familyMembersTable)
    .where(and(eq(familyMembersTable.householdId, householdId), eq(familyMembersTable.role, "child")))
    .orderBy(...KIDS_BY_AGE);
}

function describeSchool(settings: SchoolSettings, kids: Array<{ id: number; name: string; color: string | null }>) {
  return {
    // Each kid's recess times; `inherited` means it's the household's older single time until someone saves.
    kidRecesses: kids.map(kid => ({ memberId: kid.id, name: kid.name, color: kid.color, ...recessTimesFor(settings, kid.id) })),
    maxRecesses: MAX_KID_RECESSES,
    lunchMenus: settings.lunchMenus.map(menu => {
      const parsed = parseNutrisliceUrl(menu.url);
      return { label: menu.label, url: parsed ? nutrisliceWebUrl(parsed) : menu.url, school: parsed?.school ?? null };
    }),
    maxLunchMenus: MAX_LUNCH_MENUS,
  };
}

/** GET /api/household/kiosk-school — each kid's recess times and the lunch menus the wall screen shows. */
router.get("/household/kiosk-school", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const [settings, kids] = await Promise.all([getSchoolSettings(scope.householdId), householdKids(scope.householdId)]);
    res.json(describeSchool(settings, kids));
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name }, "Failed to load wall screen school settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * PUT /api/household/kiosk-school/kid-recesses {kids: [{memberId, times: ["HH:MM", …]}]}
 * Every kid's recess times at once (at most two each; an empty list means no
 * recess line for that kid). Only the household's own kids.
 */
router.put("/household/kiosk-school/kid-recesses", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const asked: unknown = req.body?.kids;
    if (!Array.isArray(asked) || asked.length > 30) {
      res.status(400).json({ error: "Send each kid's recess times." });
      return;
    }
    const kidIds = new Set((await householdKids(scope.householdId)).map(kid => kid.id));
    const kidRecesses: Record<string, string[]> = {};
    for (const item of asked) {
      const { memberId, times } = (item ?? {}) as { memberId?: unknown; times?: unknown };
      if (typeof memberId !== "number" || !kidIds.has(memberId)) {
        res.status(400).json({ error: "That isn't one of the household's kids." });
        return;
      }
      if (!Array.isArray(times) || times.length > MAX_KID_RECESSES || times.some(time => typeof time !== "string" || !RECESS_TIME.test(time))) {
        res.status(400).json({ error: `Pick up to ${MAX_KID_RECESSES} recess times.` });
        return;
      }
      kidRecesses[String(memberId)] = cleanRecessTimes(times);
    }
    await saveKidRecesses(scope.householdId, kidRecesses);
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof KidRecessesNotReady) {
      res.status(503).json({ code: "not_ready", error: "Recess times per kid aren't switched on yet (a database update is needed)." });
      return;
    }
    req.log.error({ errName: (err as Error)?.name, code: (err as { code?: string })?.code }, "Failed to save recess times");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** POST /api/household/kiosk-school/lunch {label, url} — add a Nutrislice menu after checking it reads. */
router.post("/household/kiosk-school/lunch", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const label = typeof req.body?.label === "string" ? req.body.label.replace(/\s+/g, " ").trim().slice(0, 40) : "";
    const menu = parseNutrisliceUrl(req.body?.url);
    if (!label) {
      res.status(400).json({ error: "Give the menu a name, like Brody." });
      return;
    }
    if (!menu) {
      res.status(400).json({ code: "blocked", error: LUNCH_PROBLEM_MESSAGES.blocked });
      return;
    }
    const timeZone = resolveMaintenanceTimeZone(req.body?.timezone) ?? "UTC";
    // A breakfast (or other) menu has no main dishes the screen can show:
    // say so, and offer the same school's lunch menu if it reads.
    if (menu.menuType !== "lunch") {
      const lunch = lunchMenuOf(menu);
      const lunchUrl = nutrisliceWebUrl(lunch);
      const lunchReads = await fetchLunchWeek(lunch, dateInMaintenanceTimeZone(timeZone), { fresh: true }).then(() => true, () => false);
      const kind = menu.menuType.replace(/-/g, " ");
      res.status(400).json({
        code: "not_lunch",
        error: `That's the ${kind} menu. For lunch, use ${lunchUrl}`,
        suggestedUrl: lunchReads ? lunchUrl : null,
      });
      return;
    }
    const url = nutrisliceWebUrl(menu);
    const settings = await getSchoolSettings(scope.householdId);
    if (settings.lunchMenus.length >= MAX_LUNCH_MENUS) {
      res.status(400).json({ error: `The wall screen shows at most ${MAX_LUNCH_MENUS} lunch menus.` });
      return;
    }
    if (settings.lunchMenus.some(entry => entry.url === url)) {
      res.status(400).json({ error: "That menu is already on the wall screen." });
      return;
    }
    let days;
    try {
      days = await fetchLunchWeek(menu, dateInMaintenanceTimeZone(timeZone), { fresh: true });
    } catch (err) {
      const problem = err instanceof CalendarFetchError ? err.problem : "failed";
      req.log.warn({ problem }, "School lunch menu couldn't be read");
      res.status(400).json({ code: problem, error: LUNCH_PROBLEM_MESSAGES[problem] });
      return;
    }
    await saveLunchMenus(scope.householdId, [...settings.lunchMenus, { label, url }]);
    // What this week looks like, so Settings can show the parent it worked.
    const sample = days.find(day => day.entrees.length > 0) ?? null;
    // "mains", "no_mains" (read, but no main dishes found) or "empty" (nothing this week).
    res.status(201).json({ ok: true, sample, found: lunchWeekKind(days) });
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name, code: (err as { code?: string })?.code }, "Failed to add a school lunch menu");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** DELETE /api/household/kiosk-school/lunch/:index */
router.delete("/household/kiosk-school/lunch/:index", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const index = Number(req.params.index);
    const settings = await getSchoolSettings(scope.householdId);
    if (!Number.isInteger(index) || index < 0 || index >= settings.lunchMenus.length) {
      res.status(404).json({ error: "That menu isn't there anymore." });
      return;
    }
    await saveLunchMenus(scope.householdId, settings.lunchMenus.filter((_, i) => i !== index));
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name, code: (err as { code?: string })?.code }, "Failed to remove a school lunch menu");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** DELETE /api/household/kiosk-calendars/:index */
router.delete("/household/kiosk-calendars/:index", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const index = Number(req.params.index);
    const config = await getKioskFeedConfig(scope.householdId);
    if (config.calendarsFromEnv || !Number.isInteger(index) || index < 0 || index >= config.calendars.length) {
      res.status(404).json({ error: "That calendar isn't there anymore." });
      return;
    }
    await saveKioskCalendars(scope.householdId, config.calendars.filter((_, i) => i !== index));
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err }, "Failed to remove a wall screen calendar");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/kiosk-calendars/:index/kind {kind} — Family, Work or Mixed (the AI sorts each event). */
router.put("/household/kiosk-calendars/:index/kind", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const kind = req.body?.kind;
    if (!CALENDAR_KINDS.includes(kind)) {
      res.status(400).json({ error: "Choose Family, Work or Mixed for the calendar." });
      return;
    }
    const index = Number(req.params.index);
    const config = await getKioskFeedConfig(scope.householdId);
    if (config.calendarsFromEnv || !Number.isInteger(index) || index < 0 || index >= config.calendars.length) {
      res.status(404).json({ error: "That calendar isn't there anymore." });
      return;
    }
    await saveKioskCalendars(scope.householdId, config.calendars.map((source, i) => (i === index ? { ...source, kind: kind as CalendarKind } : source)));
    res.json({ kind });
  } catch (err) {
    req.log.error({ err }, "Failed to label a wall screen calendar");
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * GET /api/household/kiosk-calendar-sorting — the "family events only" switch
 * and how the next two weeks' events were sorted (titles are the household's
 * own; only signed-in admins see them, never the wall screen).
 */
router.get("/household/kiosk-calendar-sorting", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const [familyOnly, config] = await Promise.all([getFamilyOnly(scope.householdId), getKioskFeedConfig(scope.householdId)]);
    const [sorted, people] = await Promise.all([
      // The household's own day decides which all-day events are still to come; a missing or bad zone is UTC.
      listSortedEvents(scope.householdId, config.calendars, resolveMaintenanceTimeZone(req.query.timezone) ?? "UTC"),
      householdPeople(scope.householdId).catch(() => []),
    ]);
    res.setHeader("Cache-Control", "no-store");
    res.json({
      familyOnly, ...sorted,
      people: people.map(person => ({ id: person.id, name: person.name, color: person.color, initials: person.initials })),
      familyColor: await getFamilyColor(scope.householdId),
    });
  } catch (err) {
    req.log.error({ code: (err as { code?: string })?.code ?? (err as Error)?.name }, "Failed to load calendar sorting");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/kiosk-calendar-sorting {familyOnly} */
router.put("/household/kiosk-calendar-sorting", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const familyOnly = req.body?.familyOnly;
    if (typeof familyOnly !== "boolean") {
      res.status(400).json({ error: "familyOnly must be true or false" });
      return;
    }
    await saveFamilyOnly(scope.householdId, familyOnly);
    res.json({ familyOnly });
  } catch (err) {
    req.log.error({ code: (err as { code?: string })?.code ?? (err as Error)?.name }, "Failed to save the family events setting");
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * PUT /api/household/kiosk-calendar-sorting/events/:key {kind} — a parent's
 * correction ("family" or "work"), which always wins; null lets the AI decide
 * again. Only keys of the household's current events are accepted.
 */
router.put("/household/kiosk-calendar-sorting/events/:key", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const key = String(req.params.key);
    const kind = req.body?.kind;
    if (!SORT_KEY_PATTERN.test(key) || (kind !== "family" && kind !== "work" && kind !== null)) {
      res.status(400).json({ error: "Choose family or work." });
      return;
    }
    // Undoing always works, even for an event that's gone: it only deletes the row and its title.
    if (kind === null) {
      await calendarSorter.correct(scope.householdId, key, null);
      res.json({ kind });
      return;
    }
    const config = await getKioskFeedConfig(scope.householdId);
    const event = await findCurrentEvent(config.calendars, key);
    if (!event) {
      res.status(404).json({ error: "That event isn't on the calendar anymore." });
      return;
    }
    // A correction keeps the event's title so future sorting learns from it.
    await calendarSorter.correct(scope.householdId, key, kind, event);
    res.json({ kind });
  } catch (err) {
    // Never log `err` itself: it could carry the event's key in a query, and nothing more is needed.
    req.log.error({ code: (err as { code?: string; cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code ?? (err as Error)?.name },
      "Failed to save a calendar correction");
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * PUT /api/household/kiosk-calendar-series/:key {travelMinutes, countDown} —
 * a parent's travel time for an event series ("Leave by 3:40 for Hockey";
 * null = none, nothing is guessed) and "count down to this". Only current
 * events' series.
 */
router.put("/household/kiosk-calendar-series/:key", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const key = String(req.params.key);
    const travel = parseTravelMinutes(req.body?.travelMinutes);
    const countDown = req.body?.countDown ?? false;
    if (!PEOPLE_KEY_PATTERN.test(key) || !travel.ok || typeof countDown !== "boolean") {
      res.status(400).json({ error: travel.ok ? "Invalid request" : travel.error });
      return;
    }
    const config = await getKioskFeedConfig(scope.householdId);
    if (!(await isCurrentSeriesKey(config.calendars, key))) {
      res.status(404).json({ error: "That event isn't on the calendar anymore." });
      return;
    }
    await saveSeriesSettings(scope.householdId, key, { travelMinutes: travel.value, countDown });
    res.json({ travelMinutes: travel.value, countDown });
  } catch (err) {
    req.log.error({ code: (err as { code?: string; cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code ?? (err as Error)?.name },
      "Failed to save a calendar series setting");
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * PUT /api/household/kiosk-calendar-people/:key {memberIds} — a parent's
 * choice of who an event series is for, which always wins; null lets the AI
 * decide again. Only current events' series and the household's own people.
 */
router.put("/household/kiosk-calendar-people/:key", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const key = String(req.params.key);
    const raw = req.body?.memberIds;
    // FAMILY_ID (0) means the whole family, and then it's the only choice.
    const family = Array.isArray(raw) && raw.length === 1 && raw[0] === FAMILY_ID;
    const valid = raw === null || family || (Array.isArray(raw) && raw.length <= 8 && raw.every((id: unknown) => typeof id === "number" && Number.isInteger(id) && id > 0));
    if (!PEOPLE_KEY_PATTERN.test(key) || !valid) {
      res.status(400).json({ error: "Choose up to 8 people, or the whole family." });
      return;
    }
    const memberIds = raw as number[] | null;
    if (memberIds && !family) {
      const people = new Set((await householdPeople(scope.householdId)).map(person => person.id));
      if (!memberIds.every(id => people.has(id))) {
        res.status(400).json({ error: "Someone you picked isn't in this household." });
        return;
      }
    }
    const config = await getKioskFeedConfig(scope.householdId);
    if (!(await isCurrentSeriesKey(config.calendars, key))) {
      res.status(404).json({ error: "That event isn't on the calendar anymore." });
      return;
    }
    await peopleAssigner.correct(scope.householdId, key, memberIds);
    res.json({ memberIds });
  } catch (err) {
    req.log.error({ code: (err as { code?: string; cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code ?? (err as Error)?.name },
      "Failed to save who a calendar event is for");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/household/kiosk-places?q=… — find a town or zip code for the weather. */
router.get("/household/kiosk-places", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const query = typeof req.query.q === "string" ? req.query.q : "";
    res.json({ places: await searchPlaces(query) });
  } catch (err) {
    req.log.warn({ err }, "Place search failed");
    res.status(502).json({ error: "Couldn't search for places right now. Try again in a minute." });
  }
});

/** PUT /api/household/kiosk-location {name, latitude, longitude} | {clear: true} */
router.put("/household/kiosk-location", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    if (req.body?.clear === true) {
      await saveKioskLocation(scope.householdId, null);
      res.json({ ok: true });
      return;
    }
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 80) : "";
    const { latitude, longitude } = req.body ?? {};
    if (!name || !validLocation(latitude, longitude)) {
      res.status(400).json({ error: "Pick a place from the search results." });
      return;
    }
    await saveKioskLocation(scope.householdId, { name, latitude, longitude: longitude as number });
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err }, "Failed to save the wall screen location");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/household/kiosk-background — the wall screen's background choice */
router.get("/household/kiosk-background", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const [[settings], [photo]] = await Promise.all([
      db.select({ background: kioskSettingsTable.background }).from(kioskSettingsTable)
        .where(eq(kioskSettingsTable.householdId, scope.householdId)),
      db.select({ updatedAt: kioskPhotosTable.updatedAt }).from(kioskPhotosTable)
        .where(eq(kioskPhotosTable.householdId, scope.householdId)),
    ]);
    res.json({
      background: resolveKioskBackground(settings?.background, !!photo),
      photoVersion: photo ? String(photo.updatedAt.getTime()) : null,
    });
  } catch (err) {
    req.log.error({ err }, "Failed to load wall screen background");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/kiosk-background — pick a preset, or the uploaded photo (admin only). Body: { background } */
router.put("/household/kiosk-background", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family" || !scope.isAdmin) {
      res.status(403).json({ error: "Household administrator access required" });
      return;
    }
    const background = req.body?.background;
    if (!isKioskBackground(background)) {
      res.status(400).json({ error: "That background isn't one of the choices." });
      return;
    }
    if (background === "photo") {
      const [photo] = await db.select({ householdId: kioskPhotosTable.householdId }).from(kioskPhotosTable)
        .where(eq(kioskPhotosTable.householdId, scope.householdId));
      if (!photo) {
        res.status(400).json({ error: "Upload a photo first." });
        return;
      }
    }
    await saveKioskBackground(scope.householdId, background);
    res.json({ ok: true, background });
  } catch (err) {
    req.log.error({ err }, "Failed to save wall screen background");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/household/theme — the household's colour theme (everyone in the household sees it). */
router.get("/household/theme", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    res.json({ theme: await getHouseholdTheme(scope.householdId) });
  } catch (err) {
    req.log.error({ err }, "Failed to load the household theme");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/theme {theme} — household admins only; the app and the wall screen follow it. */
router.put("/household/theme", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family" || !scope.isAdmin) {
      res.status(403).json({ error: "Household administrator access required" });
      return;
    }
    const theme = (req.body as { theme?: unknown } | undefined)?.theme;
    if (!isThemeId(theme)) {
      res.status(400).json({ error: "Pick one of the themes." });
      return;
    }
    await saveHouseholdTheme(scope.householdId, theme);
    res.json({ ok: true, theme });
  } catch (err) {
    if (err instanceof HouseholdThemeNeedsMigration) {
      res.status(503).json({ error: "This needs a database update before it can be saved (migration 0073)." });
      return;
    }
    req.log.error({ err }, "Failed to save the household theme");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/household/kiosk-display — when the wall screen is light or dark. */
router.get("/household/kiosk-display", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family") {
      res.status(403).json({ error: "Family access required" });
      return;
    }
    res.json({ ...(await getDisplaySettings(scope.householdId)), customDefaults: CUSTOM_DEFAULTS });
  } catch (err) {
    req.log.error({ err }, "Failed to load wall screen display settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/kiosk-display {themeMode, darkFrom, darkUntil} — admin only. */
router.put("/household/kiosk-display", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family" || !scope.isAdmin) {
      res.status(403).json({ error: "Household administrator access required" });
      return;
    }
    const settings = parseDisplaySettings(req.body);
    if (!settings) {
      res.status(400).json({ error: "Pick Automatic, Always light, Always dark, or two different times." });
      return;
    }
    await saveDisplaySettings(scope.householdId, settings);
    res.json({ ok: true, ...settings });
  } catch (err) {
    if (err instanceof DisplaySettingsNeedMigration) {
      res.status(503).json({ error: "This needs a database update before it can be saved (migration 0067)." });
      return;
    }
    req.log.error({ err }, "Failed to save wall screen display settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/household/kiosk-timer-alarm — how the wall screen's timer-done alarm sounds. Admin only, like the other wall screen settings. */
router.get("/household/kiosk-timer-alarm", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family" || !scope.isAdmin) {
      res.status(403).json({ error: "Household administrator access required" });
      return;
    }
    res.json(await getTimerAlarmSettings(scope.householdId));
  } catch (err) {
    req.log.error({ err }, "Failed to load wall screen timer alarm settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/kiosk-timer-alarm {sound, volume, ringSeconds, sayDone} — admin only. */
router.put("/household/kiosk-timer-alarm", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family" || !scope.isAdmin) {
      res.status(403).json({ error: "Household administrator access required" });
      return;
    }
    const settings = parseTimerAlarmSettings(req.body);
    if (!settings) {
      res.status(400).json({ error: "Pick a sound, a volume and how long it rings." });
      return;
    }
    await saveTimerAlarmSettings(scope.householdId, settings);
    res.json({ ok: true, ...settings });
  } catch (err) {
    if (err instanceof TimerAlarmNeedsMigration) {
      res.status(503).json({ error: "This needs a database update before it can be saved (migration 0101)." });
      return;
    }
    req.log.error({ err }, "Failed to save wall screen timer alarm settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/household/kiosk-coloring — whether the wall screen makes coloring pages, and how many a day. Admin only. */
router.get("/household/kiosk-coloring", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family" || !scope.isAdmin) {
      res.status(403).json({ error: "Household administrator access required" });
      return;
    }
    res.json(await getColoringSettings(scope.householdId));
  } catch (err) {
    req.log.error({ err }, "Failed to load wall screen coloring settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/kiosk-coloring {enabled, dailyLimit} — admin only. */
router.put("/household/kiosk-coloring", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family" || !scope.isAdmin) {
      res.status(403).json({ error: "Household administrator access required" });
      return;
    }
    const settings = parseColoringSettings(req.body);
    if (!settings) {
      res.status(400).json({ error: `Pick on or off and a daily limit from 1 to ${COLORING_DAILY_MAX}.` });
      return;
    }
    await saveColoringSettings(scope.householdId, settings);
    res.json({ ok: true, ...settings });
  } catch (err) {
    if (err instanceof ColoringNeedsMigration) {
      res.status(503).json({ error: "This needs a database update before it can be saved (migration 0104)." });
      return;
    }
    req.log.error({ err }, "Failed to save wall screen coloring settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/household/kiosk-school-morning — whether the wall screen shows School morning, and its fallback start time. Admin only. */
router.get("/household/kiosk-school-morning", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family" || !scope.isAdmin) {
      res.status(403).json({ error: "Household administrator access required" });
      return;
    }
    res.json(await getSchoolMorningSettings(scope.householdId));
  } catch (err) {
    req.log.error({ err }, "Failed to load school morning settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/kiosk-school-morning {enabled, startLeadMin: 15–180 | null, startTime: "HH:MM" | null (older)} — admin only. */
router.put("/household/kiosk-school-morning", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family" || !scope.isAdmin) {
      res.status(403).json({ error: "Household administrator access required" });
      return;
    }
    const settings = parseSchoolMorningSettings(req.body);
    if (!settings) {
      res.status(400).json({ error: "Pick on or off, and a start of 15 to 180 minutes before the bus (or none)." });
      return;
    }
    await saveSchoolMorningSettings(scope.householdId, settings);
    res.json({ ok: true, ...settings });
  } catch (err) {
    if (err instanceof SchoolMorningNeedsMigration) {
      res.status(503).json({ error: `This needs a database update before it can be saved (migration ${err.migration}).` });
      return;
    }
    req.log.error({ err }, "Failed to save school morning settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/household/kiosk-weather-effects — whether snow and rain fall behind the wall screen's Home. Admin only. */
router.get("/household/kiosk-weather-effects", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family" || !scope.isAdmin) {
      res.status(403).json({ error: "Household administrator access required" });
      return;
    }
    res.json({ enabled: await getWeatherEffectsEnabled(scope.householdId) });
  } catch (err) {
    req.log.error({ err }, "Failed to load weather effect settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/kiosk-weather-effects {enabled} — admin only. */
router.put("/household/kiosk-weather-effects", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family" || !scope.isAdmin) {
      res.status(403).json({ error: "Household administrator access required" });
      return;
    }
    const enabled = (req.body as { enabled?: unknown } | undefined)?.enabled;
    if (typeof enabled !== "boolean") {
      res.status(400).json({ error: "Pick on or off." });
      return;
    }
    await saveWeatherEffectsEnabled(scope.householdId, enabled);
    res.json({ ok: true, enabled });
  } catch (err) {
    if (err instanceof WeatherEffectsNeedMigration) {
      res.status(503).json({ error: "This needs a database update before it can be saved (migration 0111)." });
      return;
    }
    req.log.error({ err }, "Failed to save weather effect settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/household/kiosk-night-dim — whether the wall tablet dims at night, and how far. Admin only. */
router.get("/household/kiosk-night-dim", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family" || !scope.isAdmin) {
      res.status(403).json({ error: "Household administrator access required" });
      return;
    }
    res.json(await getNightDim(scope.householdId));
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to load night dim settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/kiosk-night-dim {enabled, level} — admin only. */
router.put("/household/kiosk-night-dim", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family" || !scope.isAdmin) {
      res.status(403).json({ error: "Household administrator access required" });
      return;
    }
    const settings = parseNightDim(req.body);
    if (!settings) {
      res.status(400).json({ error: "Pick on or off and a brightness from 1 to 30%." });
      return;
    }
    await saveNightDim(scope.householdId, settings);
    res.json({ ok: true, ...settings });
  } catch (err) {
    if (err instanceof NightDimNeedsMigration) {
      res.status(503).json({ error: "This needs a database update before it can be saved (migration 0120)." });
      return;
    }
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to save night dim settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

const FRAME_NEEDS_MIGRATION = "This needs a database update before it can be saved (migration 0095).";

/** The picture frame is a wall-screen setting: household admins only, like the background. */
function frameAdmin(res: Response): ReturnType<typeof getApprovedHouseholdScope> | null {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Household administrator access required" });
    return null;
  }
  return scope;
}

/** GET /api/household/kiosk-frame — the picture frame: idle timing, schedule, and its photo's version. */
router.get("/household/kiosk-frame", async (req, res) => {
  try {
    const scope = frameAdmin(res);
    if (!scope) return;
    res.json({ ...(await getFrameSettings(scope.householdId)), choices: FRAME_IDLE_CHOICES });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to load wall screen frame settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/kiosk-frame {idleMinutes, schedule: {on, days, from, until}} — admin only. */
router.put("/household/kiosk-frame", async (req, res) => {
  try {
    const scope = frameAdmin(res);
    if (!scope) return;
    const idleMinutes = parseIdleMinutes(req.body?.idleMinutes);
    if (idleMinutes === null) {
      res.status(400).json({ error: `Pick one of ${FRAME_IDLE_CHOICES.filter(Boolean).join(", ")} minutes, or off.` });
      return;
    }
    const schedule = parseSchedule(req.body?.schedule);
    if (!schedule) {
      res.status(400).json({ error: "Pick at least one day and two different times." });
      return;
    }
    await saveFrameTiming(scope.householdId, idleMinutes, schedule);
    res.json({ ok: true, ...(await getFrameSettings(scope.householdId)) });
  } catch (err) {
    if (err instanceof FrameNeedsMigration) { res.status(503).json({ error: FRAME_NEEDS_MIGRATION }); return; }
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to save wall screen frame settings");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/household/kiosk-frame-photo — the frame's photo, for the Settings preview. */
router.get("/household/kiosk-frame-photo", async (req, res) => {
  try {
    const scope = frameAdmin(res);
    if (!scope) return;
    const found = await getFramePhoto(scope.householdId);
    if (!found) {
      res.status(404).json({ error: "No frame photo yet" });
      return;
    }
    res.set({ "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff" });
    res.type(found.mimeType).send(found.photo);
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to load wall screen frame photo");
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * PUT /api/household/kiosk-frame-photo {image: data URL} — admin only. Its
 * metadata (EXIF location and the like) is stripped before it's saved. The
 * first photo, with nothing set to bring the frame up yet, switches it on at 10 minutes idle.
 */
router.put("/household/kiosk-frame-photo", async (req, res) => {
  try {
    const scope = frameAdmin(res);
    if (!scope) return;
    const photo = parseKioskPhoto(req.body?.image);
    if (!photo.ok) {
      res.status(photo.status).json({ error: photo.error });
      return;
    }
    const stripped = stripPhotoMetadata(photo.mimeType, photo.bytes);
    if (!stripped) {
      res.status(400).json({ error: "That photo couldn't be read. Try another one." });
      return;
    }
    await saveFramePhoto(scope.householdId, photo.mimeType, stripped);
    res.json({ ok: true, ...(await getFrameSettings(scope.householdId)) });
  } catch (err) {
    if (err instanceof FrameNeedsMigration) { res.status(503).json({ error: FRAME_NEEDS_MIGRATION }); return; }
    // Never log the raw error: a database error's message can hold the photo's bytes.
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to save wall screen frame photo");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** DELETE /api/household/kiosk-frame-photo — admin only. Without a photo the frame never shows. */
router.delete("/household/kiosk-frame-photo", async (req, res) => {
  try {
    const scope = frameAdmin(res);
    if (!scope) return;
    await removeFramePhoto(scope.householdId);
    res.json({ ok: true, ...(await getFrameSettings(scope.householdId)) });
  } catch (err) {
    if (err instanceof FrameNeedsMigration) { res.status(503).json({ error: FRAME_NEEDS_MIGRATION }); return; }
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to remove wall screen frame photo");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/household/family-color — the colour of events for the whole family: {color, themeColor, chosen}. */
router.get("/household/family-color", async (_req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    res.json(await getFamilyColorSetting(scope.householdId));
  } catch (err) {
    _req.log.error({ err }, "Failed to read the family colour");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** PUT /api/household/family-color {color} — household admins only. {color: null} follows the theme again. */
router.put("/household/family-color", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    const color = req.body?.color;
    if (color === null) {
      await clearFamilyColor(scope.householdId);
    } else if (typeof color !== "string" || !HEX_COLOR.test(color)) {
      res.status(400).json({ error: "Pick a colour." });
      return;
    } else {
      await saveFamilyColor(scope.householdId, color);
    }
    res.json(await getFamilyColorSetting(scope.householdId));
  } catch (err) {
    if (err instanceof FamilyColorNeedsMigration) {
      res.status(503).json({ error: "The Family colour needs HomeHub's database update 0072 first." });
      return;
    }
    req.log.error({ err }, "Failed to save the family colour");
    res.status(500).json({ error: "Internal server error" });
  }
});

function requireMemberAdmin(res: Response) {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household admin can merge family members." });
    return null;
  }
  return scope;
}

function mergeIds(source: Record<string, unknown> | undefined): { keep: number; drop: number } | null {
  const keep = Number(source?.keep ?? source?.keepMemberId);
  const drop = Number(source?.drop ?? source?.dropMemberId);
  if (!Number.isInteger(keep) || !Number.isInteger(drop) || keep <= 0 || drop <= 0 || keep === drop) return null;
  return { keep, drop };
}

/** Whose sign-in stays when both copies have one: "keep" or "drop" (anything else: not chosen yet). */
function mergeOptions(source: Record<string, unknown> | undefined, clerkId: string): MergeOptions {
  const signIn = source?.signIn;
  return { actorClerkId: clerkId, signIn: signIn === "keep" || signIn === "drop" ? signIn : undefined };
}

// Admins only: the household's own sign-ins (the same details Household Roles & Access lists).
function describeSignIn(signIn: MergeSignIn | null) {
  return signIn && { email: signIn.email, hasPassword: signIn.hasPassword, isAdmin: signIn.isAdmin, lastSignIn: signIn.lastSignIn, isYou: signIn.isYou };
}

function describePlan(plan: MergePlan) {
  const person = (member: MergePlan["keep"]) => ({ id: member.id, name: member.name, role: member.role, color: member.color, hasSignIn: member.linked, signIn: describeSignIn(member.signIn) });
  return {
    keep: person(plan.keep), drop: person(plan.drop), moves: plan.moves, blockers: plan.blockers,
    needsSignInChoice: plan.needsSignInChoice, unlinks: describeSignIn(plan.unlinks),
  };
}

/** GET /api/household/members/duplicates — pairs that look like one person twice, for Settings to suggest. */
router.get("/household/members/duplicates", async (_req, res) => {
  try {
    const scope = requireMemberAdmin(res);
    if (!scope) return;
    const people = await householdPeople(scope.householdId);
    res.json({ pairs: likelyDuplicates(people).map(([a, b]) => ({ a, b })) });
  } catch (err) {
    _req.log.error({ err }, "Failed to look for duplicate family members");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** GET /api/household/members/merge-preview?keep=&drop= — what merging would move, and anything stopping it. */
router.get("/household/members/merge-preview", async (req, res) => {
  try {
    const scope = requireMemberAdmin(res);
    if (!scope) return;
    const ids = mergeIds(req.query as Record<string, unknown>);
    if (!ids) {
      res.status(400).json({ error: "Pick two different family members." });
      return;
    }
    const plan = await previewMemberMerge(scope.householdId, ids.keep, ids.drop, undefined, mergeOptions(req.query as Record<string, unknown>, scope.clerkId));
    if (!plan) {
      res.status(404).json({ error: "Both people must be in this household." });
      return;
    }
    res.json(describePlan(plan));
  } catch (err) {
    req.log.error({ err }, "Failed to preview a family member merge");
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * POST /api/household/members/merge {keep, drop, signIn?} — moves everything
 * from `drop` to `keep` and deletes `drop`, in one transaction. When both have
 * a sign-in, `signIn` ("keep" | "drop") says whose stays; the other is unlinked.
 */
router.post("/household/members/merge", async (req, res) => {
  let names: { keep: string; drop: string } = { keep: "The person you keep", drop: "the other copy" };
  try {
    const scope = requireMemberAdmin(res);
    if (!scope) return;
    const ids = mergeIds(req.body);
    if (!ids) {
      res.status(400).json({ error: "Pick two different family members." });
      return;
    }
    const options = mergeOptions(req.body, scope.clerkId);
    const before = await previewMemberMerge(scope.householdId, ids.keep, ids.drop, undefined, options).catch(() => null);
    if (before) names = { keep: before.keep.name, drop: before.drop.name };
    const result = await mergeMembers(scope.householdId, ids.keep, ids.drop, undefined, options);
    if (result.status === "missing") {
      res.status(404).json({ error: "Both people must be in this household." });
      return;
    }
    if (result.status === "blocked") {
      res.status(409).json({ error: result.plan.blockers[0], ...describePlan(result.plan) });
      return;
    }
    if (result.status === "choose_sign_in") {
      res.status(409).json({ error: `${result.plan.keep.name} and ${result.plan.drop.name} each have a sign-in. Choose whose sign-in stays.`, ...describePlan(result.plan) });
      return;
    }
    req.log.info({ householdId: scope.householdId, keep: ids.keep, drop: ids.drop, unlinkedSignIn: !!result.plan.unlinks }, "Merged duplicate family members");
    res.json({ merged: true, ...describePlan(result.plan) });
  } catch (err) {
    const e = err as { code?: string; table?: string; constraint?: string; message?: string; cause?: { code?: string; table?: string; constraint?: string } };
    // Codes and table/constraint names only: never row contents or names.
    req.log.error({
      code: e?.code ?? e?.cause?.code, table: e?.table ?? e?.cause?.table, constraint: e?.constraint ?? e?.cause?.constraint,
      leftover: /MEMBER_MERGE_[A-Z_]+(:[\w."]+)?/.exec(String(e?.message ?? ""))?.[0],
    }, "Family member merge rolled back");
    res.status(409).json({ error: explainMergeError(err, names.keep, names.drop) });
  }
});

export default router;

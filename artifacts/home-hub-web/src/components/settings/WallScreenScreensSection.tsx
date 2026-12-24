import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { Dumbbell, Eye, Home, Loader2, Lock, Music, Play, RefreshCw, Square, Trash2, Users, Volume2 } from "lucide-react";
import { useGetFamilyMembers, getGetFamilyMembersQueryKey } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { personStyle } from "@/lib/personColors";
import { duplicateNameIds, screenLabel, seenLabel } from "@/lib/screenLabels";
import { gymRoomsLabel, musicRoomsFailure } from "@/lib/gymScreen";
import { STYLE_LABELS, capitalize } from "./WallScreenVoiceSection";

type Role = "home" | "workout";
/** A Sonos room: its player id and Sonos's name for it. */
interface MusicRoom { id: string; name: string }
interface Screen {
  id: string; name: string; role: Role; memberIds: number[]; createdAt: string; lastSeenAt: string | null;
  /**
   * A workout screen's lock and music rooms (missing before migration 0148), and its own voice and
   * style (missing before 0152; null is "Same as the kitchen").
   */
  gym?: { pinSet: boolean; musicRooms: MusicRoom[]; voice?: string | null; style?: string | null };
}
/** What a workout screen's voice can be: the kitchen's lists (Settings → Voice) and what the kitchen has now. */
interface GymVoiceOptions { ready: boolean; voices: string[]; tabletVoice: string; styles: string[]; kitchen: { voice: string; style: string } }
interface ScreensReply { gymReady?: boolean; gymVoice?: GymVoiceOptions; screens?: Screen[]; error?: string }
type RoomList = { problem: string | null; rooms: MusicRoom[] } | { error: string };

/** Where the preview of the gym screen opens (pages/GymPreview.tsx). */
export function gymPreviewHref(screenId?: string): string {
  return screenId ? `/gym-preview?screen=${encodeURIComponent(screenId)}` : "/gym-preview";
}

/**
 * Settings → Wall screen → Screens. Every paired screen, its name and role:
 * Home (the kitchen wall screen) or Workout (a gym screen: today's workouts
 * for the people picked here, and music in the Sonos rooms ticked here). A
 * workout screen can have an unlock PIN, which guards only the workouts, and
 * its own voice for the kids' congratulations. Removing a screen un-pairs it.
 */
export function WallScreenScreensSection() {
  const [screens, setScreens] = useState<Screen[] | null>(null);
  const [gymReady, setGymReady] = useState(true);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [roomList, setRoomList] = useState<RoomList | null>(null);
  const [gymVoice, setGymVoice] = useState<GymVoiceOptions | null>(null);
  const { data: members } = useGetFamilyMembers({ query: { queryKey: getGetFamilyMembersQueryKey() } });
  const parents = (members ?? []).filter(member => member.role === "parent");
  // Older pairings could repeat a name ("Screen 9" twice): those say when each was last seen.
  const duplicates = duplicateNameIds(screens ?? []);
  const workoutScreens = (screens ?? []).filter(screen => screen.role === "workout");
  const needRooms = gymReady && workoutScreens.length > 0;

  const take = (body: ScreensReply) => {
    setScreens(body.screens ?? []);
    setGymReady(body.gymReady !== false);
    setGymVoice(body.gymVoice ?? null);
  };

  useEffect(() => {
    let cancelled = false;
    fetch("/api/household/kiosk-screens", { cache: "no-store" })
      .then(async response => {
        const body = await response.json().catch(() => null) as ScreensReply | null;
        if (!response.ok || !body?.screens) throw new Error(body?.error ?? "Couldn't load the screens.");
        return body;
      })
      .then(body => { if (!cancelled) take(body); })
      .catch(err => { if (!cancelled) setMessage({ error: true, text: (err as Error).message }); });
    return () => { cancelled = true; };
  }, []);

  const loadRooms = async () => {
    setRoomList(null);
    try {
      const response = await fetch("/api/household/kiosk-screens/music-rooms", { cache: "no-store" });
      const body = await response.json().catch(() => null) as { problem?: string | null; rooms?: MusicRoom[]; error?: string } | null;
      if (!response.ok || !body?.rooms) {
        setRoomList({ error: musicRoomsFailure(response.status, body?.error) });
        return;
      }
      setRoomList({ problem: body.problem ?? null, rooms: body.rooms });
    } catch {
      setRoomList({ error: musicRoomsFailure(null) });
    }
  };
  // The Sonos rooms to tick, once there's a workout screen to tick them for (Sonos is asked).
  useEffect(() => { if (needRooms) void loadRooms(); }, [needRooms]);

  const send = async (screen: Screen, path: string, init: RequestInit, done: string): Promise<boolean> => {
    setBusyId(screen.id);
    setMessage(null);
    try {
      const response = await fetch(`/api/household/kiosk-screens/${encodeURIComponent(screen.id)}${path}`, init);
      const body = await response.json().catch(() => null) as ScreensReply | null;
      if (!response.ok || !body?.screens) throw new Error(body?.error ?? "Couldn't save that. Please try again.");
      take(body);
      setMessage({ error: false, text: done });
      return true;
    } catch (err) {
      setMessage({ error: true, text: (err as Error).message });
      return false;
    } finally {
      setBusyId(null);
    }
  };
  const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const patch = (screen: Screen, changes: Partial<Pick<Screen, "name" | "role" | "memberIds">>, done: string) => send(screen, "", json("PATCH", changes), done);

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Every tablet paired with HomeHub. <strong>Home</strong> is the kitchen wall screen. <strong>Workout</strong> is for a tablet
        in the gym: today's workouts for the people you pick, and music in the rooms you tick. Pair it like the wall screen, then
        switch it to Workout here; it changes within a minute. Removing a screen un-pairs it.
      </p>
      <Link href={gymPreviewHref(workoutScreens[0]?.id)}
        className="inline-flex h-11 items-center gap-2 rounded-xl border border-border px-4 text-sm font-semibold hover:bg-muted md:h-10">
        <Eye className="h-4 w-4" /> Preview gym screen
      </Link>
      {screens === null && !message && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
      )}
      {screens?.length === 0 && <p className="text-sm text-muted-foreground">No screens yet. A wall screen shows up here the next time it opens.</p>}
      <ul className="space-y-3">
        {screens?.map(screen => {
          const busy = busyId === screen.id;
          const label = screenLabel(screen, duplicates);
          const draftName = names[screen.id] ?? screen.name;
          return (
            <li key={screen.id} className="rounded-2xl border border-border bg-card p-4 space-y-3" data-testid={`screen-${screen.id}`}>
              <div className="flex flex-wrap items-end gap-3">
                <label className="min-w-40 flex-1 space-y-1">
                  <span className="block text-xs font-semibold text-muted-foreground">Name</span>
                  <input
                    value={draftName}
                    maxLength={40}
                    onChange={event => setNames(current => ({ ...current, [screen.id]: event.target.value }))}
                    onBlur={() => {
                      const name = draftName.trim();
                      if (name && name !== screen.name) void patch(screen, { name }, "Name saved.");
                    }}
                    className="h-10 w-full rounded-xl border border-input bg-background px-3 text-sm"
                  />
                </label>
                <div className="flex items-center gap-3">
                  <div className="flex rounded-xl border border-border p-1" role="radiogroup" aria-label={`What ${label} shows`}>
                    {([["home", "Home", Home], ["workout", "Workout", Dumbbell]] as const).map(([role, label, Icon]) => (
                      <button
                        key={role}
                        type="button"
                        role="radio"
                        aria-checked={screen.role === role}
                        disabled={busy}
                        onClick={() => { if (screen.role !== role) void patch(screen, { role }, role === "workout" ? "Switched to Workout." : "Switched to Home."); }}
                        className={`flex h-11 items-center gap-1.5 rounded-lg px-3 text-xs font-bold md:h-8 ${screen.role === role ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}
                      >
                        <Icon className="h-3.5 w-3.5" /> {label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${label}`}
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm(`Remove ${label}? It will need pairing again.`)) void send(screen, "", { method: "DELETE" }, "Screen removed.");
                    }}
                    className="flex h-12 w-12 items-center justify-center rounded-xl border border-border text-muted-foreground hover:bg-muted hover:text-destructive md:h-10 md:w-10"
                  >
                    {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">{seenLabel(screen.lastSeenAt)} · paired {new Date(screen.createdAt).toLocaleDateString()}</p>
              {duplicates.has(screen.id) && (
                <p className="text-xs font-medium text-amber-800 dark:text-amber-300">Another screen has this name too. Rename one to tell them apart.</p>
              )}
              {screen.role === "workout" && (
                <div className="space-y-2 border-t border-border pt-3">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground"><Users className="h-3.5 w-3.5" /> Whose workouts it shows</p>
                  <div className="flex flex-wrap gap-2">
                    {parents.map(parent => {
                      const parentId = Number(parent.id);
                      const on = screen.memberIds.includes(parentId);
                      return (
                        <button
                          key={parent.id}
                          type="button"
                          aria-pressed={on}
                          disabled={busy}
                          onClick={() => void patch(screen, {
                            memberIds: on ? screen.memberIds.filter(id => id !== parentId) : [...screen.memberIds, parentId],
                          }, "Saved.")}
                          style={on ? personStyle(parent.color) : undefined}
                          className={`min-h-11 max-w-full break-words rounded-full border px-4 py-1.5 text-sm font-semibold md:min-h-9 ${on ? "border-transparent" : "border-border hover:bg-muted"}`}
                        >
                          {parent.name}
                        </button>
                      );
                    })}
                  </div>
                  {screen.memberIds.length === 0 && <p className="text-xs text-amber-700 dark:text-amber-300">Pick at least one person, or the screen has nothing to show.</p>}
                </div>
              )}
              {screen.role === "workout" && (gymReady && screen.gym ? (
                <>
                  <GymPin screen={screen} busy={busy} onSave={(pin, done) => send(screen, "/gym-pin", pin === null ? { method: "DELETE" } : json("PUT", { pin }), done)} />
                  <GymMusicRooms screen={screen} busy={busy} list={roomList} onRefresh={() => void loadRooms()}
                    onSave={(rooms: MusicRoom[]) => void send(screen, "/music-rooms", json("PUT", { roomIds: rooms.map(room => room.id) }),
                      rooms.length ? `Music plays in ${gymRoomsLabel(rooms.map(room => room.name))}.` : "No music rooms now.")} />
                  {gymVoice && (gymVoice.ready ? (
                    <GymVoice screen={screen} busy={busy} options={gymVoice}
                      onSave={change => send(screen, "/gym-voice", json("PUT", change), "Saved. The screen changes within a minute.")} />
                  ) : (
                    <p className="border-t border-border pt-3 text-xs text-muted-foreground">Its own voice needs a database update first (migration 0152).</p>
                  ))}
                </>
              ) : (
                <p className="text-xs text-muted-foreground">The unlock PIN and music rooms need a database update first (migration 0148).</p>
              ))}
            </li>
          );
        })}
      </ul>
      {message && <p role={message.error ? "alert" : "status"} className={`text-sm ${message.error ? "text-destructive" : "text-muted-foreground"}`}>{message.text}</p>}
    </div>
  );
}

/** The unlock PIN: set, change or remove. It guards only the workouts; with none, they're open. */
function GymPin({ screen, busy, onSave }: { screen: Screen; busy: boolean; onSave: (pin: string | null, done: string) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [pin, setPin] = useState("");
  const pinSet = !!screen.gym?.pinSet;
  const save = async () => {
    if (!/^\d{4}$/.test(pin)) return;
    if (await onSave(pin, pinSet ? "PIN changed." : "PIN set. The workouts lock after 10 minutes untouched.")) { setEditing(false); setPin(""); }
  };
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <p className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground"><Lock className="h-3.5 w-3.5" /> Unlock PIN</p>
      <p className="text-xs text-muted-foreground">
        Guards only the workouts: with a PIN they lock again after 10 minutes untouched. Without one they're always open. Music
        works for anyone at the screen either way.
      </p>
      {editing ? (
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={pin}
            onChange={event => setPin(event.target.value.replace(/\D/g, "").slice(0, 4))}
            onKeyDown={event => { if (event.key === "Enter") void save(); }}
            inputMode="numeric"
            autoComplete="off"
            aria-label={`New PIN for ${screen.name}`}
            placeholder="4 digits"
            className="h-11 w-28 rounded-xl border border-input bg-background px-3 text-center text-sm tracking-[0.3em] placeholder:tracking-normal md:h-10"
            autoFocus
          />
          <button type="button" disabled={busy || pin.length !== 4} onClick={() => void save()}
            className="h-11 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-50 md:h-10">Save</button>
          <button type="button" disabled={busy} onClick={() => { setEditing(false); setPin(""); }}
            className="h-11 rounded-xl border border-border px-4 text-sm font-semibold hover:bg-muted md:h-10">Cancel</button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm">{pinSet ? "A PIN is set." : "No PIN: the workouts are open."}</span>
          <button type="button" disabled={busy} onClick={() => setEditing(true)}
            className="h-11 rounded-xl border border-border px-3 text-sm font-semibold hover:bg-muted md:h-9">{pinSet ? "Change" : "Set a PIN"}</button>
          {pinSet && (
            <button type="button" disabled={busy}
              onClick={() => { if (window.confirm("Remove the PIN? The workouts will always be open.")) void onSave(null, "PIN removed. The workouts are open."); }}
              className="h-11 rounded-xl border border-border px-3 text-sm font-semibold text-destructive hover:bg-muted md:h-9">Remove</button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The voice and style this screen congratulates the kids in: its own, or "Same as the kitchen"
 * (Settings → Voice), which follows the kitchen's choice. Test plays the kitchen's sample line in what
 * this screen would use now (not the tablet's own voice, which only the tablet can play).
 */
function GymVoice({ screen, busy, options, onSave }: {
  screen: Screen; busy: boolean; options: GymVoiceOptions;
  onSave: (change: { voice: string | null } | { style: string | null }) => Promise<boolean>;
}) {
  const [sample, setSample] = useState<"loading" | "playing" | null>(null);
  const [sampleError, setSampleError] = useState<string | null>(null);
  const player = useRef<{ audio: HTMLAudioElement; url: string } | null>(null);
  // Bumped whenever a sample starts or stops, so a slow one that was cancelled never plays.
  const sampleRun = useRef(0);
  const releasePlayer = () => {
    if (!player.current) return;
    player.current.audio.pause();
    URL.revokeObjectURL(player.current.url);
    player.current = null;
  };
  const stopSample = () => {
    sampleRun.current += 1;
    releasePlayer();
    setSample(null);
  };
  useEffect(() => () => { sampleRun.current += 1; releasePlayer(); }, []);

  const voice = screen.gym?.voice ?? null;
  const style = screen.gym?.style ?? null;
  const voiceNow = voice ?? options.kitchen.voice;
  const styleNow = style ?? options.kitchen.style;
  const tablet = voiceNow === options.tabletVoice;
  const voiceName = (choice: string) => (choice === options.tabletVoice ? "Tablet's own voice" : capitalize(choice));
  const styleName = (choice: string) => STYLE_LABELS[choice] ?? capitalize(choice);
  const voices = [...options.voices, options.tabletVoice];
  // A saved choice the server no longer lists still shows, rather than the list pretending another is picked.
  if (voice && !voices.includes(voice)) voices.unshift(voice);
  const styles = style && !options.styles.includes(style) ? [style, ...options.styles] : options.styles;
  const voiceId = `gym-voice-${screen.id}`;
  const styleId = `gym-style-${screen.id}`;

  const choose = (change: { voice: string | null } | { style: string | null }) => {
    stopSample();
    setSampleError(null);
    void onSave(change);
  };
  const test = async () => {
    if (sample) return stopSample();
    stopSample();
    const run = sampleRun.current;
    setSample("loading");
    setSampleError(null);
    try {
      const response = await fetch("/api/household/kiosk-voice/sample", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ voice: voiceNow, style: styleNow }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(response.status === 429 ? "That's enough samples for today. Try again tomorrow." : body?.error ?? "Couldn't play that sample.");
      }
      const blob = await response.blob();
      if (run !== sampleRun.current) return; // cancelled, or another sample started
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      player.current = { audio, url };
      const done = () => {
        if (player.current?.audio !== audio) return;
        releasePlayer();
        setSample(null);
      };
      audio.onended = done;
      audio.onerror = done;
      setSample("playing");
      await audio.play();
    } catch (err) {
      if (run !== sampleRun.current) return;
      releasePlayer();
      setSample(null);
      setSampleError((err as Error).message);
    }
  };

  return (
    <div className="space-y-2 border-t border-border pt-3">
      <p className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground"><Volume2 className="h-3.5 w-3.5" /> Homie's voice</p>
      <p className="text-xs text-muted-foreground">
        {tablet
          ? "It congratulates the kids when they finish a workout. The tablet's own voice can't be tested here; it plays on the tablet only. It has no styles: Hype only changes the cheers' words."
          : "It congratulates the kids when they finish a workout."}
      </p>
      {/* Test plays the voice in the style, so it comes after both; each list keeps the width its choices need. */}
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-[1_1_16rem] space-y-1">
          <label htmlFor={voiceId} className="block text-xs font-semibold text-muted-foreground">Voice</label>
          <NativeSelect id={voiceId} className="w-full" value={voice ?? ""} disabled={busy}
            onChange={event => choose({ voice: event.target.value || null })}>
            <option value="">Same as kitchen ({voiceName(options.kitchen.voice)})</option>
            {voices.map(choice => (
              <option key={choice} value={choice}>{voiceName(choice)}{choice === options.voices[0] ? " (recommended)" : ""}</option>
            ))}
          </NativeSelect>
        </div>
        <div className="min-w-0 flex-[1_1_16rem] space-y-1">
          <label htmlFor={styleId} className="block text-xs font-semibold text-muted-foreground">Style</label>
          <NativeSelect id={styleId} className="w-full" value={style ?? ""} disabled={busy}
            onChange={event => choose({ style: event.target.value || null })}>
            <option value="">Same as kitchen ({styleName(options.kitchen.style)})</option>
            {styles.map(choice => <option key={choice} value={choice}>{styleName(choice)}</option>)}
          </NativeSelect>
        </div>
        <Button
          type="button"
          variant="outline"
          className="h-11 w-24 shrink-0 gap-1.5 px-3"
          disabled={tablet}
          onClick={() => void test()}
          aria-label={sample === "loading" ? "Cancel the sample" : sample === "playing" ? "Stop the sample"
            : tablet ? "Test (plays on the tablet only)" : `Test ${voiceName(voiceNow)}, ${styleName(styleNow)}`}
        >
          {sample === "loading" ? <Loader2 className="h-4 w-4 animate-spin" /> : sample === "playing" ? <Square className="h-3.5 w-3.5" /> : <Play className="h-4 w-4" />}
          {sample === "loading" ? "Cancel" : sample === "playing" ? "Stop" : "Test"}
        </Button>
      </div>
      {sampleError && <p role="alert" className="text-xs text-destructive">{sampleError}</p>}
    </div>
  );
}

const ROOMS_PROBLEM: Record<string, string> = {
  not_set_up: "Connect Sonos first: Settings → Music → Sonos speakers.",
  reconnect: "Sonos needs reconnecting: Settings → Music → Sonos speakers.",
  busy: "Sonos is busy right now. Try again in a few minutes.",
  none_found: "Sonos didn't list any rooms just now. Check the speakers are on, then refresh.",
};

/**
 * The Sonos rooms this screen's music plays in, together (a play groups them; the controls reach that
 * group). The screen can't pick others. A ticked room Sonos doesn't list just now stays, so it can be
 * unticked.
 */
function GymMusicRooms({ screen, busy, list, onSave, onRefresh }: {
  screen: Screen; busy: boolean; list: RoomList | null; onSave: (rooms: MusicRoom[]) => void; onRefresh: () => void;
}) {
  const saved = screen.gym?.musicRooms ?? [];
  const listed = list && "rooms" in list ? list.rooms : [];
  const options = [...listed, ...saved.filter(room => !listed.some(item => item.id === room.id))];
  const ticked = new Set(saved.map(room => room.id));
  const toggle = (room: MusicRoom) => {
    const next = ticked.has(room.id) ? saved.filter(item => item.id !== room.id) : [...saved, room];
    // In the list's order, as the server keeps them.
    onSave(options.filter(item => next.some(chosen => chosen.id === item.id)));
  };
  // Why no rooms are listed: beside the refresh button when there's nothing to tick, else under the rooms.
  const note = list && "error" in list
    ? <p role="alert" className="text-xs text-destructive">{list.error}</p>
    : list && "rooms" in list && list.problem
      ? <p className="text-xs text-amber-700 dark:text-amber-300">{ROOMS_PROBLEM[list.problem] ?? "No rooms found."}</p>
      : null;
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <p className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground"><Music className="h-3.5 w-3.5" /> Music rooms</p>
      <p className="text-xs text-muted-foreground">
        The Sonos rooms this screen's music plays in, together. Anyone at the screen can pick songs, but only for these rooms.
      </p>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={`Music rooms for ${screen.name}`}>
        {options.map(room => {
          const on = ticked.has(room.id);
          const away = list !== null && !listed.some(item => item.id === room.id);
          return (
            <label key={room.id}
              className={`flex min-h-11 max-w-full cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm font-semibold md:min-h-10 ${on ? "border-primary bg-primary/10" : "border-border hover:bg-muted"} ${busy ? "opacity-60" : ""}`}>
              <input type="checkbox" checked={on} disabled={busy || list === null} onChange={() => toggle(room)} className="h-4 w-4 shrink-0 accent-primary" />
              <span className="min-w-0 break-words">
                {room.name}
                {away && <span className="ml-1.5 text-xs font-normal text-muted-foreground">(not answering)</span>}
              </span>
            </label>
          );
        })}
        {list === null && options.length === 0 && (
          <span className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Finding rooms…</span>
        )}
        {options.length === 0 && note}
        <button type="button" onClick={onRefresh} disabled={list === null} aria-label="Look for rooms again"
          className="flex h-11 w-11 items-center justify-center rounded-xl border border-border text-muted-foreground hover:bg-muted md:h-10 md:w-10">
          {list === null ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
        </button>
      </div>
      {saved.length === 0 && list !== null && options.length > 0 && (
        <p className="text-xs text-amber-700 dark:text-amber-300">Tick at least one room, or the screen's music has nowhere to play.</p>
      )}
      {options.length > 0 && note}
    </div>
  );
}

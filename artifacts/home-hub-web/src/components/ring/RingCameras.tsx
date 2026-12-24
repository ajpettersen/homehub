import { useCallback, useEffect, useState } from "react";
import { BellRing, Cctv, Loader2, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { RingLiveView } from "@/components/ring/RingLiveView";

// The household's Ring cameras in the signed-in app (parents only): watch
// one live, and (household admins) choose which ones the wall screen may
// show and what the family calls them.

export interface RingCamera {
  key: string;
  name: string;
  kind: "doorbell" | "camera";
  spokenName: string | null;
  onWallScreen: boolean;
  /** Motion at it pops up on the wall screen (only while it's allowed there). */
  motionPopups?: boolean;
}

interface CameraList {
  ready: boolean;
  /** Motion pop-ups can be switched on (the server's table for them exists). */
  motionReady?: boolean;
  canManage: boolean;
  cameras: RingCamera[];
  stale: boolean;
  dailyViews: number;
  minDailyViews: number;
  maxDailyViews: number;
  viewSeconds: number;
}

export function useRingCameras(enabled = true) {
  const [list, setList] = useState<CameraList | null>(null);
  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/ring/cameras", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setList(await response.json() as CameraList);
    } catch {
      // Keep what was shown.
    }
  }, []);
  useEffect(() => { if (enabled) void load(); }, [enabled, load]);
  return { list, setList, reload: load };
}

const label = (camera: RingCamera) => camera.spokenName?.trim() || camera.name;

/** A camera's live video in a dialog. Closing it ends the view. */
export function RingWatchDialog({ camera, onClose }: { camera: RingCamera | null; onClose: () => void }) {
  return (
    <Dialog open={camera !== null} onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-w-3xl gap-3 p-4 sm:p-5">
        <DialogHeader>
          <DialogTitle>{camera ? label(camera) : "Camera"}</DialogTitle>
          <p className="text-sm text-muted-foreground">Live from Ring. Video only; nothing is recorded or saved by HomeHub.</p>
        </DialogHeader>
        <div className="aspect-video w-full overflow-hidden rounded-xl bg-black">
          {camera && <RingLiveView api="app" camera={{ key: camera.key, name: label(camera) }} />}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Home: a "Watch" button per camera. */
export function RingWatchButtons() {
  const { list } = useRingCameras();
  const [watching, setWatching] = useState<RingCamera | null>(null);
  if (!list?.ready || list.cameras.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2" data-testid="ring-watch-buttons">
      {list.cameras.map(camera => (
        // A long camera name wraps inside its button on a phone rather than ending in "…".
        <Button key={camera.key} type="button" variant="outline" className="h-auto min-h-11 max-w-full gap-2 whitespace-normal py-2 text-left" onClick={() => setWatching(camera)}>
          <Video className="h-4 w-4 shrink-0" /> <span className="min-w-0 break-words">{label(camera)}</span>
        </Button>
      ))}
      <RingWatchDialog camera={watching} onClose={() => setWatching(null)} />
    </div>
  );
}

function SpokenName({ camera, disabled, onSaved }: { camera: RingCamera; disabled: boolean; onSaved: (camera: RingCamera) => void }) {
  const [value, setValue] = useState(camera.spokenName ?? "");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setValue(camera.spokenName ?? ""); }, [camera.spokenName]);
  const save = async () => {
    const next = value.trim();
    if (next === (camera.spokenName ?? "")) return;
    setError(null);
    try {
      const response = await fetch(`/api/ring/cameras/${encodeURIComponent(camera.key)}`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ spokenName: next || null }),
      });
      const result = await response.json().catch(() => null) as { camera?: RingCamera; error?: string } | null;
      if (!response.ok || !result?.camera) throw new Error(result?.error ?? "Couldn't save that name.");
      onSaved(result.camera);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <label className="block text-sm">
      <span className="text-muted-foreground">What you call it out loud</span>
      <Input
        value={value}
        onChange={event => setValue(event.target.value)}
        onBlur={() => void save()}
        onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }}
        placeholder={camera.name}
        maxLength={30}
        disabled={disabled}
        className="mt-1"
        aria-label={`What you call ${camera.name}`}
      />
      {error && <span className="mt-1 block text-destructive" role="alert">{error}</span>}
    </label>
  );
}

/** Settings → Ring: watch a camera, and choose what the wall screen may show. */
export function RingCameraSettings() {
  const { list, setList, reload } = useRingCameras();
  const [watching, setWatching] = useState<RingCamera | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [views, setViews] = useState("");
  useEffect(() => { if (list) setViews(String(list.dailyViews)); }, [list?.dailyViews]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!list) return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading cameras…</p>;
  if (!list.ready) return <p className="text-sm text-muted-foreground">Live view isn't switched on for this HomeHub yet.</p>;
  if (list.cameras.length === 0) return <p className="text-sm text-muted-foreground">Ring didn't list any doorbell cameras or cameras on this account.</p>;

  const replace = (camera: RingCamera) => setList(current => current && { ...current, cameras: current.cameras.map(item => (item.key === camera.key ? camera : item)) });
  const toggle = async (camera: RingCamera, change: { onWallScreen: boolean } | { motionPopups: boolean }) => {
    setBusy(camera.key);
    setError(null);
    try {
      const response = await fetch(`/api/ring/cameras/${encodeURIComponent(camera.key)}`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change),
      });
      const result = await response.json().catch(() => null) as { camera?: RingCamera; error?: string } | null;
      if (!response.ok || !result?.camera) throw new Error(result?.error ?? "Couldn't save that.");
      replace(result.camera);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const saveViews = async () => {
    const dailyViews = Number(views);
    setError(null);
    if (dailyViews === list.dailyViews) return;
    try {
      const response = await fetch("/api/ring/wall-settings", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dailyViews }),
      });
      const result = await response.json().catch(() => null) as { dailyViews?: number; error?: string } | null;
      if (!response.ok || typeof result?.dailyViews !== "number") throw new Error(result?.error ?? "Couldn't save that.");
      await reload();
    } catch (err) {
      setError((err as Error).message);
      setViews(String(list.dailyViews));
    }
  };
  const anyOnWall = list.cameras.some(camera => camera.onWallScreen);

  return (
    <div className="space-y-3" data-testid="ring-cameras">
      <p className="text-sm text-muted-foreground">
        Watch a camera here any time. To see one on the wall screen, allow it below, then say
        “show me the {label(list.cameras.find(camera => camera.onWallScreen) ?? list.cameras[0]).toLowerCase()}”.
        The wall screen shows video only, for about {Math.round(list.viewSeconds / 15) * 15} seconds at a time, and every look is listed in Activity for parents.
        {list.motionReady && " An allowed camera can also pop up there when it sees motion: a quiet note, at most every 2 minutes, with no sound at night."}
      </p>
      {list.stale && <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">Ring isn't answering right now, so this list may be out of date.</p>}
      {error && <p className="text-sm font-semibold text-destructive" role="alert">{error}</p>}
      <ul className="divide-y divide-border rounded-xl border border-border bg-card">
        {list.cameras.map(camera => (
          <li key={camera.key} className="@container space-y-3 px-4 py-3">
            <div className="flex items-center gap-3">
              {camera.kind === "doorbell" ? <BellRing className="h-5 w-5 shrink-0 text-muted-foreground" /> : <Cctv className="h-5 w-5 shrink-0 text-muted-foreground" />}
              <p className="min-w-0 flex-1 break-words font-semibold text-foreground">{camera.name}</p>
              <Button type="button" variant="outline" className="min-h-11 shrink-0 gap-2" onClick={() => setWatching(camera)}>
                <Video className="h-4 w-4" /> Watch
              </Button>
            </div>
            {/* "Pop up on motion" sits right under "Allow on the wall screen" (it depends on it): one column on
                phones, and two only once the row is wide enough that neither label wraps, with the name on the right. */}
            <div className="grid gap-3 @lg:grid-cols-2 @lg:items-end">
              <label className="flex min-h-11 items-center justify-between gap-3 rounded-lg bg-muted/50 px-3 py-2 text-sm font-medium text-foreground @lg:col-start-1">
                <span>Allow on the wall screen</span>
                <Switch
                  checked={camera.onWallScreen}
                  disabled={!list.canManage || busy === camera.key}
                  onCheckedChange={checked => void toggle(camera, { onWallScreen: checked })}
                  aria-label={`Allow ${camera.name} on the wall screen`}
                />
              </label>
              {list.motionReady && camera.onWallScreen && (
                <label className="flex min-h-11 items-center justify-between gap-3 rounded-lg bg-muted/50 px-3 py-2 text-sm font-medium text-foreground @lg:col-start-1">
                  <span>Pop up on motion</span>
                  <Switch
                    checked={camera.motionPopups === true}
                    disabled={!list.canManage || busy === camera.key}
                    onCheckedChange={checked => void toggle(camera, { motionPopups: checked })}
                    aria-label={`Pop up on the wall screen when ${camera.name} sees motion`}
                  />
                </label>
              )}
              <div className="@lg:col-start-2 @lg:row-start-1">
                <SpokenName camera={camera} disabled={!list.canManage} onSaved={replace} />
              </div>
            </div>
          </li>
        ))}
      </ul>
      {anyOnWall && (
        <label className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span className="text-foreground">Wall screen looks a day, at most</span>
          <Input
            type="number" inputMode="numeric" min={list.minDailyViews} max={list.maxDailyViews} value={views}
            onChange={event => setViews(event.target.value)} onBlur={() => void saveViews()}
            onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }}
            disabled={!list.canManage} className="w-24" aria-label="Wall screen looks a day"
          />
          <span className="text-muted-foreground">({list.minDailyViews} to {list.maxDailyViews})</span>
        </label>
      )}
      {!list.canManage && <p className="text-xs text-muted-foreground">A household administrator chooses what the wall screen may show.</p>}
      <RingWatchDialog camera={watching} onClose={() => setWatching(null)} />
    </div>
  );
}

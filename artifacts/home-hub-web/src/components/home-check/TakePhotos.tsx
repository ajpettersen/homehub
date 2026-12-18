import { useMemo, useState, type ChangeEvent } from "react";
import { format, parseISO } from "date-fns";
import { Camera, Check, ImagePlus, Loader2, MapPin, Video, X } from "lucide-react";
import { ConfirmActionDialog } from "@/components/ui/confirm-action-dialog";
import { HomeCheckApiError, OTHER_SHOT, homeCheckApi, homePlanApi, photoUrl, preparePhoto, stillUrl, type HomeCheck, type Shot } from "@/lib/homeCheck";
import { areaTitle, listLabel, problemText } from "@/lib/homeCheckRules";

// Step one of a home check: walk through and photograph what you have.
// Each photo is shrunk and stripped of its location here, then sent.

interface Props {
  check: HomeCheck;
  /** Re-read the check after a photo is added or removed. */
  onChanged: () => Promise<void>;
  /** "Done": the first look begins. */
  onDone: () => Promise<void>;
}

export function TakePhotos({ check, onChanged, onDone }: Props) {
  // How many photos are being made ready or sent, per shot.
  const [busy, setBusy] = useState<Record<string, number>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [finishing, setFinishing] = useState(false);
  const [finishError, setFinishError] = useState("");

  const byShot = useMemo(() => {
    const map = new Map<string, HomeCheck["photos"]>();
    for (const photo of check.photos) map.set(photo.shot, [...(map.get(photo.shot) ?? []), photo]);
    return map;
  }, [check.photos]);
  const areas = useMemo(() => {
    const list: Array<{ area: string; shots: Shot[] }> = [];
    for (const shot of check.shots) {
      const last = list[list.length - 1];
      if (last?.area === shot.area) last.shots.push(shot); else list.push({ area: shot.area, shots: [shot] });
    }
    return list;
  }, [check.shots]);
  const sending = Object.values(busy).reduce((sum, n) => sum + n, 0);
  const total = check.photos.length;
  const full = total + sending >= check.limits.photos;

  const add = async (shot: string, files: File[]) => {
    const room = Math.max(0, Math.min(
      check.limits.photos - total,
      (shot === OTHER_SHOT ? check.limits.perOther : check.limits.perShot) - (byShot.get(shot)?.length ?? 0),
    ));
    const taking = files.slice(0, room);
    setErrors(current => ({ ...current, [shot]: files.length > room ? `Only ${room} more photo${room === 1 ? "" : "s"} fit${room === 1 ? "s" : ""} here.` : "" }));
    if (!taking.length) return;
    setBusy(current => ({ ...current, [shot]: (current[shot] ?? 0) + taking.length }));
    // One at a time: a phone has little memory to spare for big pictures.
    for (const file of taking) {
      try {
        const ready = await preparePhoto(file);
        await homeCheckApi(`/${check.id}/photos`, { method: "POST", body: { shot, ...ready } });
        await onChanged();
      } catch (err) {
        setErrors(current => ({ ...current, [shot]: err instanceof HomeCheckApiError ? err.message : "That photo didn't send. Try again." }));
      } finally {
        setBusy(current => ({ ...current, [shot]: Math.max(0, (current[shot] ?? 1) - 1) }));
      }
    }
  };
  const remove = async (shot: string, photoId: number) => {
    try {
      await homeCheckApi(`/${check.id}/photos/${photoId}`, { method: "DELETE" });
      await onChanged();
    } catch (err) {
      setErrors(current => ({ ...current, [shot]: err instanceof HomeCheckApiError ? err.message : "Couldn't remove that photo." }));
    }
  };
  const picked = (shot: string) => (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length) void add(shot, files);
  };
  const finish = async () => {
    setFinishing(true);
    setFinishError("");
    try {
      await onDone();
    } catch (err) {
      setFinishError(err instanceof HomeCheckApiError ? err.message : "Couldn't start. Try again.");
      setFinishing(false);
    }
  };

  // "Anything else" also holds photos whose spot has since left the list.
  const listed = new Set(check.shots.map(shot => shot.key));
  const others = check.photos.filter(photo => photo.shot === OTHER_SHOT || !listed.has(photo.shot));
  const { plan, property } = check;
  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-border bg-card p-4">
        {plan.hasList && (
          <div className="mb-3 border-b border-border pb-3">
            <p className="break-words text-xs font-bold uppercase tracking-wider text-muted-foreground">
              {property.name}'s own list · {listLabel(plan.spots, plan.ownSpots)}
            </p>
            {plan.summary && <p className="mt-1 break-words text-sm text-foreground">{plan.summary}</p>}
          </div>
        )}
        <p className="text-sm text-foreground">
          Photograph what you have and skip the rest. Get close: one thing per photo, flash on in dark spots.
        </p>
        <p className="mt-1 text-sm text-muted-foreground">About 15 minutes. You can stop and come back; your photos are kept.</p>
        <label className={`relative mt-3 inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border-2 border-primary/30 bg-primary/5 px-4 text-sm font-bold text-primary hover:bg-primary/10 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring ${full ? "pointer-events-none opacity-50" : ""}`}>
          <ImagePlus className="h-4 w-4" /> Add photos you already took
          <input type="file" accept="image/*" multiple className="sr-only" onChange={picked(OTHER_SHOT)} disabled={full} />
        </label>
        {!plan.hasList && plan.status !== "off" && (
          <div className="mt-3 border-t border-border pt-2">
            <FilmLink propertyId={property.id} onChanged={onChanged} label={`Film a walk-through to get ${property.name}'s own list`} />
          </div>
        )}
      </div>

      {check.problem && (
        <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-foreground" role="status">
          The first look didn't finish. {problemText(check.problem)} Your photos are safe: tap Done to try again.
        </p>
      )}

      {areas.map(({ area, shots }) => (
        <section key={area} aria-label={areaTitle(area)}>
          <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">{areaTitle(area)}</h2>
          <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card">
            {shots.map(shot => (
              <ShotRow key={shot.key} checkId={check.id} title={shot.title} how={shot.how} where={shot.where} own={shot.custom}
                still={shot.frameId ? stillUrl(property.id, shot.frameId) : undefined}
                photos={byShot.get(shot.key) ?? []} sending={busy[shot.key] ?? 0} error={errors[shot.key] ?? ""}
                canAdd={!full && (byShot.get(shot.key)?.length ?? 0) + (busy[shot.key] ?? 0) < check.limits.perShot}
                onPick={picked(shot.key)} onRemove={photoId => void remove(shot.key, photoId)} />
            ))}
          </ul>
        </section>
      ))}

      <section aria-label="Anything else">
        <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">Anything else</h2>
        <ul className="overflow-hidden rounded-2xl border border-border bg-card">
          <ShotRow checkId={check.id} title="Something you've wondered about" how="A stain, a crack, a noise-maker, a label. It works out what each one shows." many
            photos={others} sending={busy[OTHER_SHOT] ?? 0} error={errors[OTHER_SHOT] ?? ""}
            canAdd={!full && others.length + (busy[OTHER_SHOT] ?? 0) < check.limits.perOther}
            onPick={picked(OTHER_SHOT)} onRemove={photoId => void remove(OTHER_SHOT, photoId)} />
        </ul>
      </section>

      <ListTools check={check} onChanged={onChanged} />

      {/* On a phone it rides above the tab bar while you walk the list; on a wider screen it's simply the last thing. */}
      {/* The offset is the tab bar's own (Shell: 0.75rem or the safe area up, about 4.2rem tall) less the page's bottom padding, so the two bars sit 8px apart. */}
      <div className="sticky bottom-[calc(max(env(safe-area-inset-bottom),0.75rem)+3.75rem)] z-20 rounded-2xl border border-border bg-card/95 px-4 py-3 shadow-lg backdrop-blur md:static md:shadow-sm" data-testid="home-check-done-bar">
        <div className="flex w-full items-center justify-between gap-3">
          <div className="min-w-0 text-sm">
            <p className="font-bold text-foreground" aria-live="polite">
              {total} photo{total === 1 ? "" : "s"}{sending > 0 && <span className="font-medium text-muted-foreground"> · sending {sending}…</span>}
            </p>
            <p className={`text-xs ${finishError ? "font-medium text-destructive" : "text-muted-foreground"}`}>{finishError || "Sent to Anthropic's Claude to review. Location is removed first."}</p>
          </div>
          <button type="button" onClick={() => void finish()} disabled={!total || sending > 0 || finishing || !check.modelReady}
            className="inline-flex min-h-12 shrink-0 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
            {finishing && <Loader2 className="h-4 w-4 animate-spin" />} Done
          </button>
        </div>
      </div>
    </div>
  );
}

/** Starts a walk-through (or a new one): the page then shows the filming step. */
function FilmLink({ propertyId, label, onChanged }: { propertyId: string; label: string; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const start = async () => {
    setBusy(true);
    setError("");
    try {
      await homePlanApi(propertyId, "film");
      await onChanged();
    } catch (err) {
      setError(err instanceof HomeCheckApiError ? err.message : "Couldn't do that. Try again.");
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" onClick={() => void start()} disabled={busy}
        className="inline-flex min-h-11 items-center gap-1.5 text-left text-sm font-semibold text-primary underline-offset-2 hover:underline disabled:opacity-60">
        {busy ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : <Video className="h-4 w-4 shrink-0" />} <span className="min-w-0 break-words">{label}</span>
      </button>
      {error && <p className="text-sm font-medium text-destructive" role="alert">{error}</p>}
    </>
  );
}

/** Under a home's own list: spots the walk-through left out (each can come back), and changing the list. */
function ListTools({ check, onChanged }: { check: HomeCheck; onChanged: () => Promise<void> }) {
  const { plan, property } = check;
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  if (!plan.hasList) return null;
  const run = async (what: string, step: "skip" | "spots", body: Record<string, unknown> = {}) => {
    setBusy(what);
    setError("");
    try {
      await homePlanApi(property.id, step, body);
      await onChanged();
      setConfirming(false);
    } catch (err) {
      setError(err instanceof HomeCheckApiError ? err.message : "Couldn't do that. Try again.");
    } finally {
      setBusy("");
    }
  };
  return (
    <section aria-label="This home's list" className="space-y-3">
      {plan.leftOut.length > 0 && (
        <div>
          <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">Left off this home's list</h2>
          <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card">
            {plan.leftOut.map(spot => (
              // Like a spot's row: on a phone the reason runs under the button too.
              <li key={spot.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 p-3 sm:p-4">
                <p className="col-start-1 row-start-1 min-w-0 break-words font-bold leading-snug text-foreground">{spot.title}</p>
                <p className="col-start-1 col-end-3 row-start-2 min-w-0 break-words text-sm text-muted-foreground sm:col-end-2">{spot.reason}</p>
                <button type="button" onClick={() => void run(spot.key, "spots", { key: spot.key })} disabled={!!busy}
                  className="relative col-start-2 row-start-1 inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border-2 border-border bg-background px-3 text-sm font-bold text-foreground hover:border-primary/50 disabled:opacity-60 sm:row-end-3">
                  {busy === spot.key && <Loader2 className="h-4 w-4 animate-spin" />} Add back
                  <span className="sr-only"> {spot.title}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <p className="text-xs text-muted-foreground">
          This list was made from your walk-through{plan.madeAt ? ` on ${format(parseISO(plan.madeAt), "MMM d, yyyy")}` : ""}.
        </p>
        <div className="flex flex-wrap items-center gap-x-5">
          <FilmLink propertyId={property.id} onChanged={onChanged} label="Film a new walk-through" />
          <button type="button" onClick={() => setConfirming(true)} disabled={!!busy}
            className="inline-flex min-h-11 items-center text-sm font-semibold text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:opacity-60">
            Use the standard list
          </button>
        </div>
      </div>
      {error && !confirming && <p className="text-sm font-medium text-destructive" role="alert">{error}</p>}
      <ConfirmActionDialog open={confirming} onOpenChange={setConfirming} title="Use the standard list?"
        description={`${property.name}'s own list and the stills from its walk-through are removed. Photos you've taken stay. You can film a new walk-through any time.`}
        confirmLabel="Use the standard list" pending={busy === "skip"} error={confirming ? error || null : null} onConfirm={() => run("skip", "skip")} />
    </section>
  );
}

function ShotRow({ checkId, title, how, where, own, still, photos, sending, error, canAdd, many, onPick, onRemove }: {
  checkId: number; title: string; how: string; where?: string; own?: boolean; still?: string; photos: HomeCheck["photos"]; sending: number; error: string;
  canAdd: boolean; many?: boolean; onPick: (event: ChangeEvent<HTMLInputElement>) => void; onRemove: (photoId: number) => void;
}) {
  const taken = photos.length > 0;
  return (
    <li className="p-3 sm:p-4">
      {/* On a phone the how-to runs under the button too: beside it, it was a column four words wide. */}
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
        <span className={`col-start-1 row-start-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 ${taken ? "border-primary bg-primary text-primary-foreground" : "border-border text-transparent"}`} aria-hidden>
          <Check className="h-3.5 w-3.5" strokeWidth={3} />
        </span>
        <p className={`col-start-2 row-start-1 min-w-0 break-words font-bold leading-snug text-foreground ${canAdd ? "" : "col-end-4"}`}>{title}</p>
        {canAdd && (
          <label className="relative col-start-3 row-start-1 inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border-2 border-border bg-background px-3 text-sm font-bold text-foreground hover:border-primary/50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring sm:row-end-3">
            <Camera className="h-4 w-4" /> <span>{taken ? "Another" : "Photo"}</span>
            <span className="sr-only"> of {title}</span>
            <input type="file" accept="image/*" multiple={many} className="sr-only" onChange={onPick} />
          </label>
        )}
        <div className="col-start-2 col-end-4 row-start-2 min-w-0 sm:col-end-3">
          {/* Where it is, from the walk-through: tap for the whole still. It floats, so the words beside it are few and the rest run the full width under it. (No margin above or below: at 56px it stands beside exactly three lines.) */}
          {still && (
            <a href={still} target="_blank" rel="noreferrer" className="float-right ml-3 block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card">
              <img src={still} alt={`${title} in your walk-through`} loading="lazy" className="h-14 w-14 rounded-lg bg-muted object-cover ring-1 ring-border" />
            </a>
          )}
          {where && (
            <p className="flex items-start gap-1 break-words text-sm font-semibold text-foreground">
              <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden /> <span className="min-w-0">{where}</span>
            </p>
          )}
          <p className="break-words text-sm text-muted-foreground">{how}</p>
          {/* A spot the walk-through added: the header counts these, so the rows say which. */}
          {own && <p className="mt-1 text-xs font-semibold uppercase tracking-wide text-primary">Only at this home</p>}
        </div>
      </div>
      {(taken || sending > 0) && (
        <ul className="mt-3 flex flex-wrap gap-3 pl-9">
          {photos.map(photo => (
            <li key={photo.id} className="relative h-20 w-20">
              <img src={photoUrl(checkId, photo.id, "small")} alt={`${title}, photo`} className="h-20 w-20 rounded-xl bg-muted object-cover" loading="lazy" />
              {/* A 44px place to tap around the small round X. */}
              <button type="button" onClick={() => onRemove(photo.id)} aria-label={`Remove this photo of ${title}`}
                className="group absolute -right-4 -top-4 flex h-11 w-11 items-center justify-center">
                <span className="flex h-7 w-7 items-center justify-center rounded-full border border-border bg-background text-foreground shadow-sm group-hover:bg-muted">
                  <X className="h-4 w-4" />
                </span>
              </button>
            </li>
          ))}
          {Array.from({ length: sending }, (_, index) => (
            <li key={`sending-${index}`} className="flex h-20 w-20 items-center justify-center rounded-xl bg-muted" aria-label="Sending a photo">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </li>
          ))}
        </ul>
      )}
      {error && <p className="mt-2 pl-9 text-sm font-medium text-destructive" role="alert">{error}</p>}
    </li>
  );
}

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, ImagePlus, Loader2, Move, Plus, ScanFace, ShieldCheck, ZoomIn, ZoomOut,
} from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PersonAvatar } from "@/components/PersonAvatar";
import { assignFace, cropAtPoint, cropForFace, nudgeCrop, zoomCrop, type Crop } from "@/lib/avatarCrop";
import { avatarDataUrl, cropCanvas, photoCanvas, removeAvatar, uploadAvatar } from "@/lib/avatarImages";
import { useAvatarVersions, useRefreshAvatars } from "@/lib/memberAvatars";

// People → Your family → photos. A parent picks a family photo; faces are
// found on this device (lib/faceDetect.ts, loaded only here), each shows as a
// round crop, and the parent taps who it is. Saving uploads only those small
// crops (lib/avatarImages.ts), never the photo. With `forMember`, it's one
// person's "Change photo": the same steps, for them alone.

export interface PhotoMember { id: string; name: string; color: string; role?: string }

interface Face { crop: Crop; preview: string }

type Step = "pick" | "finding" | "faces" | "saving";

const PREVIEW_SIDE = 160;

function previewOf(photo: HTMLCanvasElement, crop: Crop): string {
  return cropCanvas(photo, crop, PREVIEW_SIDE).toDataURL("image/jpeg", 0.85);
}

export function FamilyPhotoDialog({ open, onOpenChange, members, forMember = null }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  members: PhotoMember[];
  forMember?: PhotoMember | null;
}) {
  const refreshAvatars = useRefreshAvatars();
  const { versions } = useAvatarVersions();
  const hasPhoto = !!forMember && versions.has(forMember.id);
  const [removing, setRemoving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>("pick");
  const [photo, setPhoto] = useState<HTMLCanvasElement | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string>("");
  const [faces, setFaces] = useState<Face[]>([]);
  const [who, setWho] = useState<Array<string | null>>([]);
  const [editing, setEditing] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [foundCount, setFoundCount] = useState(0);

  // A fresh start every time it opens; nothing of the photo is kept after it closes.
  useEffect(() => {
    if (open) return;
    setStep("pick"); setPhoto(null); setPhotoUrl(""); setFaces([]); setWho([]); setEditing(null); setAdding(false); setError(null);
  }, [open]);

  const choose = () => { setError(null); fileRef.current?.click(); };

  const onFile = async (file: File | undefined) => {
    if (fileRef.current) fileRef.current.value = "";
    if (!file) return;
    setError(null);
    setStep("finding");
    setEditing(null);
    setAdding(false);
    try {
      const canvas = await photoCanvas(file);
      setPhoto(canvas);
      setPhotoUrl(canvas.toDataURL("image/jpeg", 0.85));
      let found: Crop[] = [];
      try {
        const { findFaces } = await import("@/lib/faceDetect");
        found = (await findFaces(canvas)).map(face => cropForFace(face, canvas.width, canvas.height));
      } catch {
        // The detector couldn't load (an old browser, offline): faces can still be added by hand.
        setError("Couldn't look for faces on this device. Tap “Add a face”, then tap each face in the photo.");
      }
      setFoundCount(found.length);
      const next = found.map(crop => ({ crop, preview: previewOf(canvas, crop) }));
      setFaces(next);
      // Changing one person's photo and only one face: it's theirs.
      setWho(next.map((_, index) => (forMember && next.length === 1 && index === 0 ? forMember.id : null)));
      if (forMember && next.length === 1) setEditing(0);
      setStep("faces");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't open that photo.");
      setStep(photo ? "faces" : "pick");
    }
  };

  const setCrop = (index: number, crop: Crop) => {
    if (!photo) return;
    setFaces(current => current.map((face, i) => (i === index ? { crop, preview: previewOf(photo, crop) } : face)));
  };

  const addFaceAt = (clientX: number, clientY: number, box: DOMRect) => {
    if (!photo) return;
    const x = ((clientX - box.left) / box.width) * photo.width;
    const y = ((clientY - box.top) / box.height) * photo.height;
    const crop = cropAtPoint(x, y, photo.width, photo.height);
    setFaces(current => [...current, { crop, preview: previewOf(photo, crop) }]);
    setWho(current => [...current, forMember && !current.includes(forMember.id) ? forMember.id : null]);
    setEditing(faces.length);
    setAdding(false);
  };

  const pick = (faceIndex: number, memberId: string | null) => setWho(current => assignFace(current, faceIndex, memberId));

  const chosen = who.map((memberId, index) => ({ memberId, index })).filter((entry): entry is { memberId: string; index: number } => entry.memberId !== null);

  const save = async () => {
    if (!photo || chosen.length === 0) return;
    setStep("saving");
    setError(null);
    const failed: string[] = [];
    let lastError = "";
    for (const { memberId, index } of chosen) {
      try {
        await uploadAvatar(memberId, await avatarDataUrl(photo, faces[index].crop));
      } catch (err) {
        failed.push(members.find(member => member.id === memberId)?.name ?? "someone");
        lastError = err instanceof Error ? err.message : "";
      }
    }
    await refreshAvatars();
    if (failed.length === 0) {
      onOpenChange(false);
      return;
    }
    setError(`Couldn't save ${failed.join(", ")}'s photo. ${lastError}`.trim());
    setStep("faces");
  };

  const remove = async () => {
    if (!forMember) return;
    setRemoving(true);
    setError(null);
    try {
      await removeAvatar(forMember.id);
      await refreshAvatars();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't remove that photo.");
    } finally {
      setRemoving(false);
    }
  };

  const title = forMember ? `Photo for ${forMember.name}` : "Photos from a family photo";
  const editingFace = editing !== null ? faces[editing] : null;

  return (
    <Dialog open={open} onOpenChange={next => { if (step !== "saving") onOpenChange(next); }}>
      <DialogContent className="max-w-2xl" aria-describedby={undefined}>
        <DialogHeader className="pr-10 text-left">
          <DialogTitle className="flex items-center gap-2 text-xl"><ScanFace className="h-5 w-5 text-primary" aria-hidden /> {title}</DialogTitle>
        </DialogHeader>
        <input ref={fileRef} hidden type="file" accept="image/*" onChange={event => void onFile(event.target.files?.[0])} data-testid="input-family-photo" />

        {step === "pick" && (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {forMember
                ? `Pick a photo with ${forMember.name} in it. You'll be able to move and zoom the circle.`
                : "Pick a photo with everyone in it. HomeHub finds the faces, and you tap who each one is."}
            </p>
            <PrivacyNote />
            {error && <p role="alert" className="rounded-xl bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">{error}</p>}
            <button type="button" onClick={choose} data-testid="button-choose-family-photo"
              className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-primary-foreground shadow-md shadow-primary/20 hover:bg-primary/90 sm:w-auto">
              <ImagePlus className="h-4 w-4" aria-hidden /> Choose a photo
            </button>
            {hasPhoto && forMember && (
              <div className="flex items-center gap-3 border-t border-border pt-4">
                <PersonAvatar memberId={forMember.id} name={forMember.name} color={forMember.color} className="h-12 w-12 text-base font-bold" decorative />
                <p className="min-w-0 flex-1 text-sm text-muted-foreground">Or go back to {forMember.name}'s letter.</p>
                <button type="button" onClick={() => void remove()} disabled={removing} data-testid="button-remove-member-photo"
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-border px-3 text-sm font-semibold text-destructive hover:bg-destructive/10 disabled:opacity-50">
                  {removing && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Remove photo
                </button>
              </div>
            )}
          </div>
        )}

        {step === "finding" && (
          <div className="flex min-h-40 flex-col items-center justify-center gap-3 text-center" role="status">
            <Loader2 className="h-7 w-7 animate-spin text-primary" aria-hidden />
            <p className="font-semibold">Finding faces…</p>
            <p className="text-xs text-muted-foreground">On this device. The first time takes a few seconds.</p>
          </div>
        )}

        {(step === "faces" || step === "saving") && photo && (
          <div className="space-y-4">
            <div className="relative overflow-hidden rounded-xl border border-border bg-muted">
              <img src={photoUrl} alt="The photo you picked" className={`block h-auto max-h-[38dvh] w-full object-contain ${adding ? "cursor-crosshair" : ""}`}
                onClick={event => { if (adding) addFaceAt(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect()); }} />
              <FaceMarks photo={photo} faces={faces} editing={editing} adding={adding} onPick={index => { setEditing(index); setAdding(false); }} />
              {adding && (
                <p className="pointer-events-none absolute inset-x-2 bottom-2 rounded-lg bg-background/90 px-3 py-1.5 text-center text-sm font-semibold shadow">Tap a face in the photo</p>
              )}
            </div>

            <p className="text-sm text-muted-foreground" aria-live="polite">
              {faces.length === 0
                ? "No faces found. Tap “Add a face”, then tap a face in the photo."
                : forMember
                  ? `Tap the face that's ${forMember.name}.`
                  : `Found ${foundCount === 1 ? "1 face" : `${foundCount} faces`}${faces.length > foundCount ? ` (and ${faces.length - foundCount} you added)` : ""}. Pick who each one is, or skip it.`}
            </p>

            {editingFace && editing !== null ? (
              <CropEditor
                photo={photo}
                face={editingFace}
                onChange={crop => setCrop(editing, crop)}
                onDone={() => setEditing(null)}
              />
            ) : (
              <ul className="space-y-2.5">
                {faces.map((face, index) => (
                  <li key={index} className="flex flex-col gap-2.5 rounded-xl border border-border bg-card p-2.5 sm:flex-row sm:items-center" data-testid={`face-row-${index}`}>
                    <div className="flex items-center gap-3">
                      <span className="relative shrink-0">
                        <img src={face.preview} alt={`Face ${index + 1}`} className="h-16 w-16 rounded-full object-cover ring-2 ring-border" />
                        <span className="absolute -left-1 -top-1 flex h-6 w-6 items-center justify-center rounded-full bg-foreground text-xs font-bold text-background">{index + 1}</span>
                      </span>
                      <button type="button" onClick={() => setEditing(index)}
                        className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2.5 text-sm font-semibold text-primary hover:bg-primary/10 sm:hidden">
                        <Move className="h-4 w-4" aria-hidden /> Adjust
                      </button>
                    </div>
                    <div className="flex min-w-0 flex-1 flex-wrap gap-1.5" role="radiogroup" aria-label={`Who is face ${index + 1}?`}>
                      {(forMember ? [forMember] : members).map(member => {
                        const selected = who[index] === member.id;
                        return (
                          <button key={member.id} type="button" role="radio" aria-checked={selected}
                            onClick={() => pick(index, selected ? null : member.id)}
                            className={`inline-flex min-h-10 max-w-full items-center gap-1.5 rounded-full border py-1 pl-1 pr-3 text-left text-sm font-semibold transition-colors ${selected ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background hover:bg-muted"}`}>
                            <PersonAvatar memberId={member.id} name={member.name} color={member.color} className="h-7 w-7 text-xs font-bold" decorative />
                            {forMember ? `This is ${member.name}` : member.name}
                          </button>
                        );
                      })}
                      {!forMember && (
                        <button type="button" role="radio" aria-checked={who[index] === null} onClick={() => pick(index, null)}
                          className={`inline-flex min-h-10 items-center rounded-full border px-3 text-sm font-semibold transition-colors ${who[index] === null ? "border-foreground/40 bg-muted text-foreground" : "border-border bg-background text-muted-foreground hover:bg-muted"}`}>
                          Skip
                        </button>
                      )}
                    </div>
                    <button type="button" onClick={() => setEditing(index)}
                      className="hidden min-h-10 shrink-0 items-center gap-1.5 self-start rounded-lg px-2.5 text-sm font-semibold text-primary hover:bg-primary/10 sm:inline-flex sm:self-center">
                      <Move className="h-4 w-4" aria-hidden /> Adjust
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {error && <p role="alert" className="rounded-xl bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">{error}</p>}

            {editing === null && (
              // Sticks to the dialog's bottom edge while the face list scrolls, so Save is
              // always in reach (five faces run well past a phone or a 720 px laptop).
              <div className="sticky -bottom-4 z-10 -mx-4 flex flex-col-reverse gap-2 border-t border-border bg-background px-4 pb-4 pt-4 sm:-bottom-6 sm:-mx-6 sm:flex-row sm:items-center sm:px-6 sm:pb-6">
                <div className="flex gap-2">
                  <button type="button" onClick={() => setAdding(value => !value)} disabled={step === "saving"} aria-pressed={adding}
                    className={`inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 text-sm font-semibold sm:flex-none ${adding ? "border-primary bg-primary/10 text-primary" : "border-border hover:bg-muted"}`}>
                    <Plus className="h-4 w-4" aria-hidden /> {adding ? "Tap a face…" : "Add a face"}
                  </button>
                  <button type="button" onClick={choose} disabled={step === "saving"}
                    className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-border px-3 text-sm font-semibold hover:bg-muted sm:flex-none">
                    <ImagePlus className="h-4 w-4" aria-hidden /> Another photo
                  </button>
                </div>
                <button type="button" onClick={() => void save()} disabled={chosen.length === 0 || step === "saving"} data-testid="button-save-face-photos"
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground shadow-md shadow-primary/20 hover:bg-primary/90 disabled:opacity-50 sm:ml-auto">
                  {step === "saving" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}
                  {step === "saving" ? "Saving…" : chosen.length <= 1 ? "Save photo" : `Save ${chosen.length} photos`}
                </button>
              </div>
            )}
            <PrivacyNote compact />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PrivacyNote({ compact = false }: { compact?: boolean }) {
  return (
    <p className={`flex items-start gap-2 text-muted-foreground ${compact ? "text-xs" : "rounded-xl bg-muted/60 px-3 py-2.5 text-sm"}`}>
      <ShieldCheck className={`${compact ? "h-3.5 w-3.5" : "h-4 w-4"} mt-0.5 shrink-0 text-primary`} aria-hidden />
      <span>Faces are found on this device, and nothing tries to tell who anyone is. Only each person's small round photo is saved; the family photo isn't uploaded.</span>
    </p>
  );
}

/** The face circles over the photo, numbered like the list. */
function FaceMarks({ photo, faces, editing, adding, onPick }: {
  photo: HTMLCanvasElement; faces: Face[]; editing: number | null; adding: boolean; onPick: (index: number) => void;
}) {
  // The photo is drawn with object-contain inside a box that may be wider: place
  // the marks over the picture itself.
  const ref = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  useEffect(() => {
    const element = ref.current?.parentElement?.querySelector("img");
    if (!element) return;
    const measure = () => {
      const box = element.getBoundingClientRect();
      const parent = element.parentElement!.getBoundingClientRect();
      const scale = Math.min(box.width / photo.width, box.height / photo.height);
      const width = photo.width * scale;
      const height = photo.height * scale;
      setFrame({ left: box.left - parent.left + (box.width - width) / 2, top: box.top - parent.top + (box.height - height) / 2, width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    element.addEventListener("load", measure);
    return () => { observer.disconnect(); element.removeEventListener("load", measure); };
  }, [photo]);
  return (
    <div ref={ref} className={adding ? "pointer-events-none" : ""}>
      {frame && faces.map((face, index) => (
        <button key={index} type="button" onClick={() => onPick(index)} aria-label={`Adjust face ${index + 1}`}
          className={`absolute rounded-full transition-[border-color,opacity,box-shadow] ${
            editing === index
              // A thick primary ring with a white halo, so it reads on any photo in light or dark.
              ? "z-10 border-[3px] border-primary shadow-[0_0_0_2px_#fff,0_0_0_3px_rgba(0,0,0,0.45)]"
              : `border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.45)] hover:bg-white/10 ${editing !== null ? "opacity-60 hover:opacity-100" : ""}`
          }`}
          style={{
            left: frame.left + (face.crop.x / photo.width) * frame.width,
            top: frame.top + (face.crop.y / photo.height) * frame.height,
            width: (face.crop.size / photo.width) * frame.width,
            height: (face.crop.size / photo.height) * frame.height,
          }}>
          <span className={`absolute -left-1 -top-1 flex items-center justify-center rounded-full font-bold ${editing === index ? "h-6 w-6 bg-primary text-xs text-primary-foreground ring-2 ring-white" : "h-5 w-5 bg-foreground text-[11px] text-background"}`}>{index + 1}</span>
        </button>
      ))}
    </div>
  );
}

/** Move and zoom one face's circle: drag it, or use the buttons. */
function CropEditor({ photo, face, onChange, onDone }: {
  photo: HTMLCanvasElement; face: Face; onChange: (crop: Crop) => void; onDone: () => void;
}) {
  const drag = useRef<{ x: number; y: number; crop: Crop; side: number } | null>(null);
  const crop = face.crop;
  const nudge = (dx: number, dy: number) => onChange(nudgeCrop(crop, dx, dy, photo.width, photo.height));
  const zoom = (factor: number) => onChange(zoomCrop(crop, factor, photo.width, photo.height));
  const big = useMemo(() => cropCanvas(photo, crop, 320).toDataURL("image/jpeg", 0.88), [photo, crop]);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, crop, side: event.currentTarget.getBoundingClientRect().width };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start) return;
    // Dragging the picture: the circle moves the other way.
    const dx = -(event.clientX - start.x) / start.side;
    const dy = -(event.clientY - start.y) / start.side;
    onChange(nudgeCrop(start.crop, dx, dy, photo.width, photo.height));
  };
  const stop = () => { drag.current = null; };
  const iconButton = "flex h-11 w-11 items-center justify-center rounded-xl border border-border bg-background hover:bg-muted";

  return (
    <div className="flex flex-col items-center gap-4 rounded-xl border border-border bg-card p-4 sm:flex-row sm:items-center sm:justify-center sm:gap-8">
      <div
        className="relative h-40 w-40 shrink-0 cursor-grab sm:h-48 sm:w-48 touch-none select-none overflow-hidden rounded-full ring-4 ring-primary/30 active:cursor-grabbing"
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={stop} onPointerCancel={stop}
        onWheel={event => zoom(event.deltaY > 0 ? 1.08 : 1 / 1.08)}
        role="img" aria-label="The round photo as it will look"
      >
        <img src={big} alt="" draggable={false} className="h-full w-full object-cover" />
      </div>
      <div className="flex flex-col items-center gap-3">
        <p className="text-sm text-muted-foreground">Drag the photo, or use the buttons.</p>
        <div className="flex items-center gap-4">
          <div className="grid grid-cols-3 gap-1.5">
            <span />
            <button type="button" className={iconButton} onClick={() => nudge(0, -0.06)} aria-label="Move up"><ArrowUp className="h-4 w-4" /></button>
            <span />
            <button type="button" className={iconButton} onClick={() => nudge(-0.06, 0)} aria-label="Move left"><ArrowLeft className="h-4 w-4" /></button>
            <span />
            <button type="button" className={iconButton} onClick={() => nudge(0.06, 0)} aria-label="Move right"><ArrowRight className="h-4 w-4" /></button>
            <span />
            <button type="button" className={iconButton} onClick={() => nudge(0, 0.06)} aria-label="Move down"><ArrowDown className="h-4 w-4" /></button>
            <span />
          </div>
          <div className="flex flex-col gap-1.5">
            <button type="button" className={iconButton} onClick={() => zoom(1 / 1.15)} aria-label="Zoom in"><ZoomIn className="h-4 w-4" /></button>
            <button type="button" className={iconButton} onClick={() => zoom(1.15)} aria-label="Zoom out"><ZoomOut className="h-4 w-4" /></button>
          </div>
        </div>
        <button type="button" onClick={onDone}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground hover:bg-primary/90">
          <Check className="h-4 w-4" aria-hidden /> Done
        </button>
      </div>
    </div>
  );
}

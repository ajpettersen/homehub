import { useRef } from "react";
import { Camera, ImagePlus } from "lucide-react";

export type PickedImage = { dataUrl: string; name: string; size: number; originalSize?: number; shrinkMs?: number };

/**
 * The AI reads photos at about 768×1024 at most ("high" detail scales them
 * down), so a 12-megapixel phone photo is mostly upload time. Shrink to 1600
 * px on the long side as a JPEG before sending: about a tenth of the bytes,
 * nothing the model would have seen is lost. Falls back to the original if
 * the browser can't decode it.
 */
const MAX_SIDE = 1600;
const ORIGINAL_LIMIT = 25 * 1024 * 1024;
const SEND_LIMIT = 8 * 1024 * 1024;

async function shrink(file: File): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size < 700 * 1024 && file.type === "image/jpeg") { bitmap.close(); return null; }
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext("2d");
    if (!context) { bitmap.close(); return null; }
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.82));
    return blob && blob.size < file.size ? blob : null;
  } catch {
    return null;
  }
}

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read that image."));
    reader.readAsDataURL(blob);
  });
}

export async function readImage(file: File): Promise<PickedImage> {
  if (!file.type.startsWith("image/")) throw new Error("Please choose an image file.");
  if (file.size > ORIGINAL_LIMIT) throw new Error("That image is larger than 25 MB.");
  const started = performance.now();
  const small = await shrink(file);
  const shrinkMs = Math.round(performance.now() - started);
  const chosen: Blob = small ?? file;
  if (chosen.size > SEND_LIMIT) throw new Error("That image is larger than 8 MB.");
  return { dataUrl: await toDataUrl(chosen), name: file.name, size: chosen.size, originalSize: file.size, shrinkMs };
}

export function ImagePicker({ multiple = false, onPick, onStart }: { multiple?: boolean; onPick: (images: PickedImage[]) => void; onStart?: () => void }) {
  const cameraRef = useRef<HTMLInputElement>(null);
  const libraryRef = useRef<HTMLInputElement>(null);
  const handle = async (files: FileList | null) => {
    if (!files?.length) return;
    onStart?.();
    try {
      const picked = await Promise.all(Array.from(files).slice(0, multiple ? 6 : 1).map(readImage));
      onPick(picked);
    } catch (error) {
      onPick([{ dataUrl: "", name: error instanceof Error ? error.message : "Image selection failed", size: -1 }]);
    }
  };
  return (
    <div className="flex gap-2">
      <input ref={cameraRef} hidden type="file" accept="image/*" capture="environment" onChange={e => void handle(e.target.files)} />
      <input ref={libraryRef} hidden type="file" accept="image/*" multiple={multiple} onChange={e => void handle(e.target.files)} />
      <button type="button" data-testid="button-camera-image" onClick={() => cameraRef.current?.click()} className="min-h-11 flex-1 rounded-xl border border-primary/25 bg-primary/5 px-3 py-2 text-sm font-semibold text-primary">
        <Camera className="mr-2 inline h-4 w-4" /> Camera
      </button>
      <button type="button" data-testid="button-library-image" onClick={() => libraryRef.current?.click()} className="min-h-11 flex-1 rounded-xl border border-border bg-card px-3 py-2 text-sm font-semibold">
        <ImagePlus className="mr-2 inline h-4 w-4" /> Library
      </button>
    </div>
  );
}
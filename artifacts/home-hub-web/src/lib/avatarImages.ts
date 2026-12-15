// The browser side of photo avatars: open a photo the right way up, shrink
// it, and cut one person's round crop out as a small square image. Drawing on
// a canvas and encoding again leaves every bit of the original's metadata
// (EXIF, the GPS location a phone writes) behind; the server strips it again.

import { AVATAR_SIDE, shrunkSize, type Crop } from "@/lib/avatarCrop";

const ORIGINAL_LIMIT = 40 * 1024 * 1024;

/** The picked photo on a canvas, upright and at most PHOTO_MAX_SIDE on its longer side. */
export async function photoCanvas(file: File): Promise<HTMLCanvasElement> {
  if (!file.type.startsWith("image/") && file.type !== "") throw new Error("Please choose a photo.");
  if (file.size > ORIGINAL_LIMIT) throw new Error("That photo is larger than 40 MB.");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
  } catch {
    throw new Error("This browser can't open that photo. Try a JPEG or PNG (on an iPhone, Share → Save as JPEG, or pick it from Photos).");
  }
  const size = shrunkSize(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (!context || size.width === 0) { bitmap.close(); throw new Error("Couldn't open that photo."); }
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, size.width, size.height);
  bitmap.close();
  return canvas;
}

/** One crop as a square image, the size the server keeps. */
export function cropCanvas(photo: HTMLCanvasElement, crop: Crop, side = AVATAR_SIDE): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = side;
  canvas.height = side;
  const context = canvas.getContext("2d");
  if (context) {
    context.fillStyle = "#fff";
    context.fillRect(0, 0, side, side);
    context.imageSmoothingQuality = "high";
    context.drawImage(photo, crop.x, crop.y, crop.size, crop.size, 0, 0, side, side);
  }
  return canvas;
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise(resolve => canvas.toBlob(resolve, type, quality));
}

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Couldn't read the photo."));
    reader.readAsDataURL(blob);
  });
}

/** The crop to upload: a 256 px WebP (a JPEG where the browser can't make WebP), as a data URL. */
export async function avatarDataUrl(photo: HTMLCanvasElement, crop: Crop): Promise<string> {
  const canvas = cropCanvas(photo, crop);
  // Safari makes a PNG when asked for WebP; then use JPEG.
  const webp = await toBlob(canvas, "image/webp", 0.86);
  const blob = webp?.type === "image/webp" ? webp : await toBlob(canvas, "image/jpeg", 0.88);
  if (!blob || (blob.type !== "image/webp" && blob.type !== "image/jpeg")) throw new Error("This browser couldn't make the photo.");
  return toDataUrl(blob);
}

/** Saves one person's photo. Throws with the server's words when it says no. */
export async function uploadAvatar(memberId: string, image: string): Promise<void> {
  const response = await fetch(`/api/family-members/${encodeURIComponent(memberId)}/avatar`, {
    method: "PUT",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ image }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? "Couldn't save that photo.");
  }
}

/** Goes back to the letter. */
export async function removeAvatar(memberId: string): Promise<void> {
  const response = await fetch(`/api/family-members/${encodeURIComponent(memberId)}/avatar`, { method: "DELETE", credentials: "include" });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? "Couldn't remove that photo.");
  }
}

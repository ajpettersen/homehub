// Finding faces in a family photo, entirely in the browser (People → Your
// family → photos). MediaPipe's Face Detector (Apache-2.0) with its BlazeFace
// full-range model, both bundled with the app (never a CDN) and loaded only
// when a parent opens this screen. It finds where faces are; it never says
// whose they are (no recognition, no matching): the parent picks who's who.
// Nothing here sends the photo anywhere.
//
// The model sees a 192 px square, so a small face in a group photo would be a
// few pixels: the photo is also looked at in overlapping tiles
// (lib/avatarCrop.ts tilesFor), and the same face found twice is kept once.

import { mergeFaces, tilesFor, type FaceBox } from "@/lib/avatarCrop";
// The runtime and model are hashed assets, served with the app and cached for a year.
import wasmLoaderUrl from "../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js?url";
import wasmBinaryUrl from "../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm?url";
import modelUrl from "@/assets/face-detect/blaze_face_full_range.tflite?url";

type Detector = import("@mediapipe/tasks-vision").FaceDetector;

let loading: Promise<Detector> | null = null;

/** Loads the detector once (a few MB, the first time). */
export function loadFaceDetector(): Promise<Detector> {
  if (!loading) {
    loading = (async () => {
      const { FaceDetector } = await import("@mediapipe/tasks-vision");
      return FaceDetector.createFromOptions(
        { wasmLoaderPath: wasmLoaderUrl, wasmBinaryPath: wasmBinaryUrl },
        {
          // The CPU: the same answer on every device, and no WebGL context to lose on a phone.
          baseOptions: { modelAssetPath: modelUrl, delegate: "CPU" },
          runningMode: "IMAGE",
          minDetectionConfidence: 0.5,
          minSuppressionThreshold: 0.3,
        },
      );
    })();
    loading.catch(() => { loading = null; });
  }
  return loading;
}

function boxes(detector: Detector, image: HTMLCanvasElement, offsetX = 0, offsetY = 0, scale = 1): FaceBox[] {
  const result = detector.detect(image);
  return result.detections.flatMap(detection => {
    const box = detection.boundingBox;
    if (!box) return [];
    return [{
      x: offsetX + box.originX * scale,
      y: offsetY + box.originY * scale,
      width: box.width * scale,
      height: box.height * scale,
      score: detection.categories[0]?.score ?? 0,
    }];
  });
}

/** Faces in the photo (already shrunk, on a canvas), left to right. */
export async function findFaces(photo: HTMLCanvasElement): Promise<FaceBox[]> {
  const detector = await loadFaceDetector();
  const found = boxes(detector, photo);
  const tile = document.createElement("canvas");
  const context = tile.getContext("2d");
  if (context) {
    for (const area of tilesFor(photo.width, photo.height)) {
      // Each tile drawn at no more than 640 px: the detector shrinks it to 192 anyway.
      const scale = Math.max(1, Math.max(area.width, area.height) / 640);
      tile.width = Math.max(1, Math.round(area.width / scale));
      tile.height = Math.max(1, Math.round(area.height / scale));
      context.drawImage(photo, area.x, area.y, area.width, area.height, 0, 0, tile.width, tile.height);
      found.push(...boxes(detector, tile, area.x, area.y, scale));
      // Let the page paint between tiles on a slow phone.
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }
  return mergeFaces(found);
}

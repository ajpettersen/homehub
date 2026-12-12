// What a Ring camera is called, and what the wall screen is told about the
// cameras it may show. No database here, so tests can pin it down.

/** The name to show and say: the family's, else Ring's. */
export function cameraLabel(camera: { name: string; spokenName: string | null }): string {
  return camera.spokenName?.trim() || camera.name;
}

/** Everything the wall screen is told about a camera it may show: its random key and its name. */
export interface KioskCamera { key: string; name: string }

/** The wall screen's own list, for its Cameras tile: allowed cameras only, key and name only, by name. */
export function kioskCameraList(cameras: { key: string; name: string; spokenName: string | null; onWallScreen: boolean }[]): KioskCamera[] {
  return cameras
    .filter(camera => camera.onWallScreen)
    .map(camera => ({ key: camera.key, name: cameraLabel(camera) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
    .slice(0, 8);
}

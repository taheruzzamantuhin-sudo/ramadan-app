// Lock-screen live wallpaper bridge (Android APK only).
//
// The wallpaper itself is a native WallpaperService injected into the
// Android project at sync time (see scripts/ensure-lock-wallpaper.mjs
// and android-src/lockwall/). The web side talks to it two ways:
//   - shared files in the app-private files dir (Filesystem,
//     Directory.Data = the same filesDir the service reads):
//     lockwall/settings.json ({"enabled": bool}) and
//     lockwall/photo.jpg (the user's chosen background photo);
//   - a tiny native plugin for the two things only native code can
//     do: opening the system's live-wallpaper preview for our service
//     (so the user finishes with one "Set wallpaper" tap there) and
//     reporting whether our wallpaper is currently set.
// In a plain browser everything here is inert.

import { registerPlugin } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { isNativeShell } from "./native-notify";

interface LockWallpaperPlugin {
  openPicker(): Promise<void>;
  isActive(): Promise<{ active: boolean }>;
}

const LockWallpaper = registerPlugin<LockWallpaperPlugin>("LockWallpaper");

const DIR = "lockwall";
const SETTINGS_PATH = `${DIR}/settings.json`;
const PHOTO_PATH = `${DIR}/photo.jpg`;

export interface LockWallState {
  /** Show the names card on the wallpaper (default true). */
  enabled: boolean;
  /** A user photo is saved as the wallpaper background. */
  hasPhoto: boolean;
  /** Our live wallpaper is the currently set wallpaper. */
  active: boolean;
}

export async function loadLockWallState(): Promise<LockWallState> {
  const state: LockWallState = { enabled: true, hasPhoto: false, active: false };
  if (!isNativeShell()) return state;
  try {
    const r = await Filesystem.readFile({
      path: SETTINGS_PATH,
      directory: Directory.Data,
      encoding: Encoding.UTF8,
    });
    const parsed = JSON.parse(String(r.data)) as { enabled?: boolean };
    if (typeof parsed.enabled === "boolean") state.enabled = parsed.enabled;
  } catch {
    // no settings file yet — defaults apply
  }
  try {
    await Filesystem.stat({ path: PHOTO_PATH, directory: Directory.Data });
    state.hasPhoto = true;
  } catch {
    state.hasPhoto = false;
  }
  try {
    const r = await LockWallpaper.isActive();
    state.active = !!r.active;
  } catch {
    state.active = false;
  }
  return state;
}

export async function saveLockWallEnabled(enabled: boolean): Promise<void> {
  if (!isNativeShell()) return;
  await Filesystem.writeFile({
    path: SETTINGS_PATH,
    data: JSON.stringify({ enabled }),
    directory: Directory.Data,
    encoding: Encoding.UTF8,
    recursive: true,
  });
}

/** `base64` is the raw base64 of a JPEG (no data: prefix). */
export async function saveLockWallPhoto(base64: string): Promise<void> {
  if (!isNativeShell()) return;
  await Filesystem.writeFile({
    path: PHOTO_PATH,
    data: base64,
    directory: Directory.Data,
    recursive: true,
  });
}

export async function removeLockWallPhoto(): Promise<void> {
  if (!isNativeShell()) return;
  try {
    await Filesystem.deleteFile({ path: PHOTO_PATH, directory: Directory.Data });
  } catch {
    // already gone
  }
}

/**
 * Opens the system live-wallpaper preview for our service — the user
 * lands directly on this wallpaper's preview and finishes with one
 * "Set wallpaper" tap. Returns false when the native side could not
 * open any wallpaper settings screen.
 */
export async function openLockWallPicker(): Promise<boolean> {
  if (!isNativeShell()) return false;
  try {
    await LockWallpaper.openPicker();
    return true;
  } catch {
    return false;
  }
}

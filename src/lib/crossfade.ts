// Pure crossfade decision logic and audio-storage helpers: no runes or Tauri imports so
// `bun test` can exercise everything directly.
import { isApplePath } from "./apple";
import { trackAlbumKey } from "./history";
import type { AlbumTrackLike } from "./albums";

export const AUDIO_STORAGE_KEY = "audio";
export const CROSSFADE_MIN = 1;
export const CROSSFADE_MAX = 12;
export const CROSSFADE_DEFAULT = 6;
export const GAPLESS_LEAD_SECS = 5;
const CROSSFADE_LEAD_MARGIN_SECS = 3;

export type CrossfadeState = {
  enabled: boolean;
  secs: number;
};

export type CrossfadeTrack = Pick<AlbumTrackLike, "album" | "artist" | "album_artist"> & {
  path: string;
};

export type NextStep = "queue" | "list" | "wrap" | "same";

export type AudioStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function defaultCrossfadeState(): CrossfadeState {
  return { enabled: false, secs: CROSSFADE_DEFAULT };
}

export function clampCrossfadeSecs(value: number): number {
  if (!Number.isFinite(value)) return CROSSFADE_DEFAULT;
  return Math.min(CROSSFADE_MAX, Math.max(CROSSFADE_MIN, Math.round(value)));
}

export function parseCrossfade(raw: unknown): CrossfadeState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return defaultCrossfadeState();
  }
  const obj = raw as Record<string, unknown>;
  const enabled = typeof obj.enabled === "boolean" ? obj.enabled : false;
  const secs =
    typeof obj.secs === "number" && Number.isFinite(obj.secs)
      ? clampCrossfadeSecs(obj.secs)
      : CROSSFADE_DEFAULT;
  return { enabled, secs };
}

export function loadAudioObject(storage: Pick<Storage, "getItem" | "removeItem">): Record<string, unknown> | null {
  try {
    const raw = storage.getItem(AUDIO_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    // a broken save only resets audio preferences, never the app start
    storage.removeItem(AUDIO_STORAGE_KEY);
    return null;
  }
}

export function saveAudioObject(storage: Pick<Storage, "setItem">, payload: Record<string, unknown>): void {
  const normalized =
    "crossfade" in payload ? { ...payload, crossfade: parseCrossfade(payload.crossfade) } : payload;
  storage.setItem(AUDIO_STORAGE_KEY, JSON.stringify(normalized));
}

// How early before a track ends to stage the next one, leaving decoding headroom before a fade.
export function preloadLeadSecs(setting: CrossfadeState): number {
  if (!setting.enabled) return GAPLESS_LEAD_SECS;
  return Math.max(GAPLESS_LEAD_SECS, clampCrossfadeSecs(setting.secs) + CROSSFADE_LEAD_MARGIN_SECS);
}

// Decides the crossfade length in seconds (0 = gapless) for transitioning from `currentPath` to
// `nextPath`. Stays gapless when off, when either side is Apple Music, on repeat-one, or when two
// local songs share the same album key.
export function crossfadeSecsFor(
  currentPath: string | null | undefined,
  nextPath: string | null | undefined,
  currentTrack: CrossfadeTrack | null | undefined,
  nextTrack: CrossfadeTrack | null | undefined,
  step: string | null | undefined,
  setting: CrossfadeState,
): number {
  if (!setting.enabled) return 0;
  if (!currentPath || !nextPath) return 0;
  if (step === "same") return 0;
  if (isApplePath(currentPath) || isApplePath(nextPath)) return 0;
  const curAlbum = currentTrack ? trackAlbumKey(currentTrack) : null;
  const nextAlbum = nextTrack ? trackAlbumKey(nextTrack) : null;
  if (curAlbum !== null && curAlbum === nextAlbum) return 0;
  return clampCrossfadeSecs(setting.secs);
}

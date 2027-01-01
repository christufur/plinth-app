import { untrack } from "svelte";
import { invoke } from "@tauri-apps/api/core";
import { library, setAppleExtraTracks, setAppleTracks, type Track } from "$lib/library.svelte";
import {
  APPLE_REFRESH_MS,
  isApplePath,
  isApplePlaylistId,
  shouldRefreshOnFocus,
  updateFavoriteList,
  type ApplePlaylist,
  type ApplePlaylistsResult,
  type AppleStatus,
  type AppleStatusState,
} from "$lib/apple";

export {
  isApplePath,
  isApplePlaylistId,
  type ApplePlaylist,
  type AppleStatus,
  type AppleStatusState,
};

const STORAGE_KEY = "apple";

export const apple = $state({
  enabled: typeof localStorage !== "undefined" && localStorage.getItem(STORAGE_KEY) === "on",
  status: { state: "not_running", message: "" } as AppleStatus,
  loading: false,
  error: null as string | null,
  favorites: [] as string[],
  playlists: [] as ApplePlaylist[],
  count: 0,
});

let lastLoadedAt = 0;
let loadSeq = 0;

/** Optimistically updates `apple.favorites` in memory (used by `toggleFavorite` and rollback). */
export function setAppleFavoriteLocal(path: string, on: boolean): void {
  apple.favorites = updateFavoriteList(apple.favorites, path, on);
}

/** Queries `apple_status` without starting the Music app. */
export async function refreshStatus(): Promise<AppleStatus> {
  try {
    const st = await invoke<AppleStatus>("apple_status");
    apple.status = st;
    if (st.state === "ready" && apple.error && apple.error.includes("Permission")) {
      apple.error = null;
    }
    return st;
  } catch {
    const fallback: AppleStatus = { state: "unsupported", message: "Apple Music is not available." };
    apple.status = fallback;
    return fallback;
  }
}

/**
 * Loads the Apple Music library and merges it into `library.tracks`.
 * Playlists and favourites are loaded only after the library so songs appear first; an error in
 * either leaves the loaded songs in place.
 */
export async function loadApple(force = false): Promise<void> {
  if (!apple.enabled || apple.loading) return;
  const now = Date.now();
  if (!force && lastLoadedAt > 0 && now - lastLoadedAt < APPLE_REFRESH_MS) return;

  apple.loading = true;
  apple.error = null;
  const seq = ++loadSeq;
  // songs inside these folders are left out: the folder scan already lists them
  const folders = library.folders;
  try {
    const tracks = await invoke<Track[]>("apple_library", { folders });
    if (!apple.enabled || seq !== loadSeq) return;
    setAppleTracks(tracks);
    apple.count = tracks.length;
    lastLoadedAt = Date.now();
    // Strict sequence: songs first, then favourites, then playlists (never blocking playback).
    void invoke<string[]>("apple_favorites", { folders })
      .then((favs) => {
        if (apple.enabled && seq === loadSeq) apple.favorites = favs;
      })
      .catch(() => {})
      .then(() => {
        if (!apple.enabled || seq !== loadSeq) return;
        return invoke<ApplePlaylistsResult<Track>>("apple_playlists", { folders })
          .then((res) => {
            if (apple.enabled && seq === loadSeq) {
              apple.playlists = res.playlists;
              setAppleExtraTracks(res.songs);
            }
          })
          .catch(() => {});
      });
  } catch (e) {
    apple.error = String(e);
  } finally {
    apple.loading = false;
    await refreshStatus();
  }
  if (apple.enabled && folders !== library.folders) await loadApple(true);
}

export async function toggleApple(): Promise<void> {
  apple.enabled = !apple.enabled;
  localStorage.setItem(STORAGE_KEY, apple.enabled ? "on" : "off");
  if (apple.enabled) {
    await loadApple(true);
  } else {
    loadSeq++;
    apple.error = null;
    apple.count = 0;
    apple.favorites = [];
    apple.playlists = [];
    lastLoadedAt = 0;
    setAppleExtraTracks([]);
    setAppleTracks([]);
    await refreshStatus();
  }
}

if (typeof window !== "undefined") {
  void refreshStatus();
  // at start, and again when the user adds or removes a music folder
  $effect.root(() => {
    $effect(() => {
      void library.folders;
      untrack(() => void loadApple(true));
    });
  });
  window.addEventListener("focus", () => {
    void refreshStatus().then((st) => {
      if (
        shouldRefreshOnFocus(apple.enabled, apple.loading, lastLoadedAt, Date.now()) ||
        (apple.enabled && !apple.loading && apple.error !== null && st.state === "ready")
      ) {
        void loadApple(true);
      }
    });
  });
}

import { untrack } from "svelte";
import { invoke } from "@tauri-apps/api/core";
import { library, setAppleTracks, type Track } from "$lib/library.svelte";
import {
  APPLE_REFRESH_MS,
  isApplePath,
  shouldRefreshOnFocus,
  type AppleStatus,
  type AppleStatusState,
} from "$lib/apple";

export { isApplePath, type AppleStatus, type AppleStatusState };

const STORAGE_KEY = "apple";

export const apple = $state({
  enabled: typeof localStorage !== "undefined" && localStorage.getItem(STORAGE_KEY) === "on",
  status: { state: "not_running", message: "" } as AppleStatus,
  loading: false,
  error: null as string | null,
  favorites: [] as string[],
  count: 0,
});

let lastLoadedAt = 0;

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
 * A failed load records `apple.error` and never empties local tracks.
 */
export async function loadApple(force = false): Promise<void> {
  if (!apple.enabled || apple.loading) return;
  const now = Date.now();
  if (!force && lastLoadedAt > 0 && now - lastLoadedAt < APPLE_REFRESH_MS) return;

  apple.loading = true;
  apple.error = null;
  // songs inside this folder are left out: the folder scan already lists them
  const folder = library.folder;
  try {
    const tracks = await invoke<Track[]>("apple_library", { folder });
    if (!apple.enabled) return;
    setAppleTracks(tracks);
    apple.count = tracks.length;
    lastLoadedAt = Date.now();
    invoke<string[]>("apple_favorites", { folder })
      .then((favs) => {
        if (apple.enabled) apple.favorites = favs;
      })
      .catch(() => {});
  } catch (e) {
    apple.error = String(e);
  } finally {
    apple.loading = false;
    await refreshStatus();
  }
  if (apple.enabled && folder !== library.folder) await loadApple(true);
}

export async function toggleApple(): Promise<void> {
  apple.enabled = !apple.enabled;
  localStorage.setItem(STORAGE_KEY, apple.enabled ? "on" : "off");
  if (apple.enabled) {
    await loadApple(true);
  } else {
    apple.error = null;
    apple.count = 0;
    apple.favorites = [];
    lastLoadedAt = 0;
    setAppleTracks([]);
    await refreshStatus();
  }
}

if (typeof window !== "undefined") {
  void refreshStatus();
  // at start, and again when the user picks another music folder
  $effect.root(() => {
    $effect(() => {
      void library.folder;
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

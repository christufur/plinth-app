import { listen } from "@tauri-apps/api/event";
import { library } from "$lib/library.svelte";
import { formatPlayError } from "$lib/lyricsFollow";

// Tracks the latest play_failed event so both PlayerBar and NowPlaying can surface it
// without owning player.svelte.ts.
export const playbackError = $state({
  message: null as string | null,
  path: null as string | null,
});

// Keep an error visible briefly when player.svelte.ts immediately auto-skips to the next track.
let setAt = 0;
let specificAt = 0;

export function dismissPlaybackError() {
  playbackError.message = null;
  playbackError.path = null;
}

if (typeof window !== "undefined") {
  listen<{ path: string | null; message: string }>("playback_error", (e) => {
    playbackError.path = e.payload.path;
    playbackError.message = e.payload.message;
    setAt = Date.now();
    specificAt = setAt;
  });

  listen<string>("play_failed", (e) => {
    // Preserve a specific engine message (e.g. Apple Music unavailable/offline) sent just before.
    if (playbackError.path === e.payload && Date.now() - specificAt < 500) return;
    const t = library.tracks.find((x) => x.path === e.payload);
    playbackError.path = e.payload;
    playbackError.message = formatPlayError(e.payload, t?.title);
    setAt = Date.now();
  });

  listen<string>("track_changed", (e) => {
    if (!playbackError.message) return;
    // Clear once the user intentionally starts another track after the immediate skip window.
    if (e.payload !== playbackError.path && Date.now() - setAt > 1500) {
      dismissPlaybackError();
    }
  });
}

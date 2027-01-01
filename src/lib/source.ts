// Where a song comes from. Apple Music songs have a path of the form "apple:<id>"; all others are files.
import { isApplePath } from "./apple";
import type { Track } from "./library.svelte";

export type Source = "all" | "apple" | "files";

export const isApple = isApplePath;

/**
 * The library tracks of one source, excluding playlist-only (`extra: true`) songs.
 * Returns the exact same array reference for `"all"` when there are no extra songs, so downstream
 * derivations do not re-run unnecessarily.
 */
export const inSource = (tracks: Track[], source: Source): Track[] => {
  if (source === "all") {
    return tracks.some((t) => t.extra) ? tracks.filter((t) => !t.extra) : tracks;
  }
  return tracks.filter((t) => !t.extra && isApple(t.path) === (source === "apple"));
};

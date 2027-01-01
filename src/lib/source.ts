// Where a song comes from. Apple Music songs have a path of the form "apple:<id>"; all others are files.
import { isApplePath } from "./apple";
import type { Track } from "./library.svelte";

export type Source = "all" | "apple" | "files";

export const isApple = isApplePath;

export const pathInSource = (path: string, source: Source) => source === "all" || isApple(path) === (source === "apple");

/** A list shows with a source if it has a song from it. The user's own lists also show while empty, and smart ones always. */
export const listInSource = (p: { tracks: string[]; rules?: unknown; readonly?: boolean }, source: Source) =>
  source === "all" || !!p.rules || (p.tracks.length ? p.tracks.some((t) => pathInSource(t, source)) : !p.readonly);

/** A song the other engine reports after Plinth already moved on to this one: the report is late. */
export const fromOtherEngine = (path: string, now: string | null) => now !== null && isApple(path) !== isApple(now);

/** True if the song that ended is not the one asked for (`now`) or the one last heard: the report is late.
 *  No path means the engine did not say which song, so it counts. */
export const endedLate = (path: string | null, now: string | null, heard: string | null) =>
  path !== null && path !== now && path !== heard;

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

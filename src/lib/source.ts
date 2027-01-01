// Where a song comes from. Apple Music songs have a path of the form "apple:<id>"; all others are files.
import { isApplePath } from "./apple";
import type { Track } from "./library.svelte";

export type Source = "all" | "apple" | "files";

export const isApple = isApplePath;

/** A song the other engine reports after Plinth already moved on to this one: the report is late. */
export const fromOtherEngine = (path: string, now: string | null) => now !== null && isApple(path) !== isApple(now);

/** True if the song that ended is not the one asked for (`now`) or the one last heard: the report is late.
 *  No path means the engine did not say which song, so it counts. */
export const endedLate = (path: string | null, now: string | null, heard: string | null) =>
  path !== null && path !== now && path !== heard;

/** The tracks of one source. Returns the same list for "all", so nothing that depends on it runs again. */
export const inSource = (tracks: Track[], source: Source) =>
  source === "all" ? tracks : tracks.filter((t) => isApple(t.path) === (source === "apple"));

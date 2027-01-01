// Where a song comes from. Apple Music songs have a path of the form "apple:<id>"; all others are files.
import { isApplePath } from "./apple";
import type { Track } from "./library.svelte";

export type Source = "all" | "apple" | "files";

export const isApple = isApplePath;

/** The tracks of one source. Returns the same list for "all", so nothing that depends on it runs again. */
export const inSource = (tracks: Track[], source: Source) =>
  source === "all" ? tracks : tracks.filter((t) => isApple(t.path) === (source === "apple"));

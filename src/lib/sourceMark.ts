// Pure helpers for source indicators and cover grid sizing.
import { isApple } from "./source";

/** True only when the library holds at least one Apple Music song and at least one local file. */
export function hasBothSources(tracks: readonly { path: string }[]): boolean {
  let apple = false;
  let files = false;
  for (let i = 0; i < tracks.length; i++) {
    if (isApple(tracks[i].path)) apple = true;
    else files = true;
    if (apple && files) return true;
  }
  return false;
}

/** True when a collection contains at least one song from local files. */
export function hasLocalTrack(tracks: readonly { path: string }[]): boolean {
  for (let i = 0; i < tracks.length; i++) {
    if (!isApple(tracks[i].path)) return true;
  }
  return false;
}

export const MIN_COVER_TILE = 158;
export const COVER_COL_GAP = 18;

/** Column count that keeps every cover tile at least `minTile` px wide whenever the grid allows it. */
export function coverGridColumns(
  width: number,
  minTile = MIN_COVER_TILE,
  gap = COVER_COL_GAP,
): number {
  if (!Number.isFinite(width) || width <= 0) return 1;
  return Math.max(1, Math.floor((width + gap) / (minTile + gap)));
}

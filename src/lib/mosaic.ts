// Pure cover-selection helpers for mosaic playlist covers, artist avatars, and genre tiles.

export type CoverTrackLike = {
  path: string;
  album: string | null;
  artist: string | null;
  album_artist: string | null;
};

function albumIdentity(t: CoverTrackLike): string {
  const album = t.album?.trim();
  if (!album) return `track:${t.path}`;
  const artist = t.album_artist ?? t.artist ?? "Unknown Artist";
  return `album:${artist}\0${album}`;
}

/**
 * Picks cover paths for a 2x2 mosaic: returns the first 4 tracks from distinct albums,
 * or just the first track's path when fewer than 4 distinct albums exist, or [] when empty.
 */
export function mosaicPaths(tracks: readonly CoverTrackLike[]): string[] {
  if (!tracks.length) return [];
  const seen = new Set<string>();
  const picked: string[] = [];
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i];
    const id = albumIdentity(t);
    if (seen.has(id)) continue;
    seen.add(id);
    picked.push(t.path);
    if (picked.length === 4) return picked;
  }
  return [picked[0]];
}

/**
 * Picks the cover path of the album with the most songs for an artist.
 * Falls back to the first track when none have an album tag.
 */
export function artistCoverPath(tracks: readonly CoverTrackLike[]): string | null {
  if (!tracks.length) return null;
  const counts = new Map<string, { count: number; path: string }>();
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i];
    const album = t.album?.trim();
    if (!album) continue;
    const key = `${t.album_artist ?? t.artist ?? "Unknown Artist"}\0${album}`;
    const entry = counts.get(key);
    if (entry) entry.count++;
    else counts.set(key, { count: 1, path: t.path });
  }
  let bestPath: string | null = null;
  let bestCount = 0;
  for (const entry of counts.values()) {
    if (entry.count > bestCount) {
      bestCount = entry.count;
      bestPath = entry.path;
    }
  }
  return bestPath ?? tracks[0].path;
}

/**
 * Picks up to `max` (default 3) cover paths from distinct albums for a genre tile.
 */
export function genreCoverPaths(tracks: readonly CoverTrackLike[], max = 3): string[] {
  if (!tracks.length || max <= 0) return [];
  const seen = new Set<string>();
  const picked: string[] = [];
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i];
    const id = albumIdentity(t);
    if (seen.has(id)) continue;
    seen.add(id);
    picked.push(t.path);
    if (picked.length === max) break;
  }
  return picked;
}

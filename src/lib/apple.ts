export type AppleStatusState = "ready" | "not_installed" | "denied" | "not_running" | "unsupported";

export type AppleStatus = {
  state: AppleStatusState;
  message: string;
};

export type ApplePlaylist = {
  id: string;
  name: string;
  smart: boolean;
  tracks: string[];
};

export type ApplePlaylistsResult<T> = {
  playlists: ApplePlaylist[];
  songs: T[];
};

export const APPLE_PLAYLIST_PREFIX = "apple-pl:";
export const APPLE_REFRESH_MS = 60_000;

export function isApplePath(path: string): boolean {
  return path.startsWith("apple:");
}

export function isApplePlaylistId(id: string): boolean {
  return id.startsWith(APPLE_PLAYLIST_PREFIX);
}

/**
 * Merges Plinth's own favourites with Apple Music favourites: Plinth's hearts come first in their
 * existing order, followed by Apple favourites not already present. Never mutates inputs.
 */
export function mergeFavoriteTracks(
  plinthFavorites: readonly string[],
  appleFavorites: readonly string[],
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const path of plinthFavorites) {
    if (!seen.has(path)) {
      seen.add(path);
      out.push(path);
    }
  }
  for (const path of appleFavorites) {
    if (!seen.has(path)) {
      seen.add(path);
      out.push(path);
    }
  }
  return out;
}

/** Whether `path` has a heart in Plinth or (for an Apple song) in Apple Music. */
export function isMergedFavorite(
  path: string | null,
  plinthFavorites: readonly string[],
  appleFavorites: readonly string[],
): boolean {
  if (!path) return false;
  if (plinthFavorites.includes(path)) return true;
  return isApplePath(path) && appleFavorites.includes(path);
}

/** Pure helper for adding or removing one track from a favourites list without duplicates. */
export function updateFavoriteList(
  tracks: readonly string[],
  path: string,
  on: boolean,
): string[] {
  if (on) {
    return tracks.includes(path) ? [...tracks] : [...tracks, path];
  }
  return tracks.filter((t) => t !== path);
}

/** Removes any read-only / Apple Music playlist so `playlists.json` can never contain them. */
export function stripReadOnlyPlaylists<P extends { id: string; readonly?: boolean }>(
  list: readonly P[],
): P[] {
  return list.filter((p) => !isApplePlaylistId(p.id) && !p.readonly);
}

/**
 * Builds the combined sidebar/view playlist list: Plinth's own playlists first (with Apple
 * favourites merged into the Favorites list view without mutating `plinthPlaylists`), followed by
 * Apple Music playlists marked `readonly: true`.
 */
export function buildAllPlaylists<
  P extends { id: string; name: string; tracks: string[]; readonly?: boolean },
>(
  plinthPlaylists: readonly P[],
  applePlaylists: readonly ApplePlaylist[],
  appleFavorites: readonly string[],
  favoritesId = "favorites",
): (P & { readonly?: boolean })[] {
  const own = stripReadOnlyPlaylists(plinthPlaylists);
  let sawFavorites = false;
  const result: (P & { readonly?: boolean })[] = own.map((p) => {
    if (p.id === favoritesId) {
      sawFavorites = true;
      return {
        ...p,
        tracks: mergeFavoriteTracks(p.tracks, appleFavorites),
      };
    }
    return p;
  });

  if (!sawFavorites && appleFavorites.length > 0) {
    result.push({
      id: favoritesId,
      name: "Favorites",
      tracks: mergeFavoriteTracks([], appleFavorites),
    } as P);
  }

  for (const ap of applePlaylists) {
    const id = isApplePlaylistId(ap.id) ? ap.id : `${APPLE_PLAYLIST_PREFIX}${ap.id}`;
    result.push({
      id,
      name: ap.name,
      tracks: [...ap.tracks],
      readonly: true,
    } as P);
  }

  return result;
}

export function shouldRefreshOnFocus(
  enabled: boolean,
  loading: boolean,
  lastLoadedAt: number,
  now: number,
): boolean {
  if (!enabled || loading) return false;
  return lastLoadedAt === 0 || now - lastLoadedAt >= APPLE_REFRESH_MS;
}

type SortableTrack = {
  path: string;
  album_artist: string | null;
  artist: string | null;
  album: string | null;
  disc: number | null;
  track_no: number | null;
};

function cmpOptStr(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return a < b ? -1 : 1;
}

function cmpOptNum(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return a - b;
}

/**
 * Merges local, Apple Music library, and extra playlist-only track lists into one sorted array
 * matching Rust's `sort_tracks` order. Deduplicates by path with precedence: local > Apple library
 * (no `extra` flag) > Apple playlist-only (`extra: true`), so a song added to the library later
 * drops `extra` and never shows twice.
 */
export function mergeTracks<T extends SortableTrack>(
  local: T[],
  apple: T[],
  appleExtra: T[] = [],
): T[] {
  if (!apple.length && !appleExtra.length) return local;
  if (!local.length && !appleExtra.length) return apple;
  const seen = new Set<string>();
  const combined: T[] = [];
  for (const t of local) {
    if (!seen.has(t.path)) {
      seen.add(t.path);
      combined.push(t);
    }
  }
  for (const t of apple) {
    if (!seen.has(t.path)) {
      seen.add(t.path);
      combined.push(t);
    }
  }
  for (const t of appleExtra) {
    if (!seen.has(t.path)) {
      seen.add(t.path);
      combined.push(t);
    }
  }
  combined.sort((a, b) => {
    const aa = (a.album_artist ?? a.artist)?.toLowerCase() ?? null;
    const ba = (b.album_artist ?? b.artist)?.toLowerCase() ?? null;
    return (
      cmpOptStr(aa, ba) ||
      cmpOptStr(a.album?.toLowerCase() ?? null, b.album?.toLowerCase() ?? null) ||
      cmpOptNum(a.disc, b.disc) ||
      cmpOptNum(a.track_no, b.track_no) ||
      cmpOptStr(a.path.toLowerCase(), b.path.toLowerCase())
    );
  });
  return combined;
}

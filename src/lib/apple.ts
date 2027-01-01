export type AppleStatusState = "ready" | "not_installed" | "denied" | "not_running" | "unsupported";

export type AppleStatus = {
  state: AppleStatusState;
  message: string;
};

export const APPLE_REFRESH_MS = 60_000;

export function isApplePath(path: string): boolean {
  return path.startsWith("apple:");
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
 * Merges local and Apple Music track lists into one sorted library list matching Rust's
 * `sort_tracks` order, deduplicating by path with local files taking precedence.
 */
export function mergeTracks<T extends SortableTrack>(local: T[], apple: T[]): T[] {
  if (!apple.length) return local;
  if (!local.length) return apple;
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

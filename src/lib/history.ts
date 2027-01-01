// Pure play-history state machine, stats, recent tracks, relative time, and Home shelves.
// No runes or Tauri imports so `bun test` can exercise everything directly.
import type { AlbumItem, AlbumTrackLike } from "./albums";

export type Play = {
  // Opaque track id: a file path or "apple:<id>"
  path: string;
  // Unix seconds when the play was counted
  at: number;
};

export type PlayStats = {
  counts: Map<string, number>;
  lastPlayed: Map<string, number>;
};

export const MIN_TRACK_SECS = 30;
export const MAX_THRESHOLD_SECS = 240;
// Rust ticks ~every 100 ms; cap accepted forward deltas at 2 s so 5 s keyboard seeks and scrubs never count
export const MAX_POSITION_STEP_SECS = 2;

export const MIN_SHELF_ITEMS = 4;
export const QUICK_PICK_COOLDOWN_SECS = 3 * 86_400;
export const NOT_HEARD_AGE_SECS = 30 * 86_400;
export const OFTEN_PLAYED_MIN = 2;

export type PlayTracker = {
  path: string | null;
  playing: boolean;
  lastPos: number | null;
  heard: number;
  logged: boolean;
};

export type TrackerEvent =
  | { kind: "start"; path: string }
  | { kind: "state"; playing: boolean }
  | { kind: "position"; pos: number; duration: number; now: number }
  | { kind: "end" };

export function createPlayTracker(): PlayTracker {
  return {
    path: null,
    playing: false,
    lastPos: null,
    heard: 0,
    logged: false,
  };
}

// Half the track or 4 minutes, whichever comes first; tracks under 30 s never count.
export function playThreshold(duration: number): number | null {
  if (!Number.isFinite(duration) || duration < MIN_TRACK_SECS) return null;
  return Math.min(duration / 2, MAX_THRESHOLD_SECS);
}

export function stepPlayTracker(
  state: PlayTracker,
  event: TrackerEvent,
): { state: PlayTracker; play: Play | null } {
  if (event.kind === "start") {
    return {
      state: {
        path: event.path,
        // Keep playing flag so gapless hand-overs stay playing without waiting for state_changed
        playing: state.playing,
        // Anchor on the first position tick so restored-session startAt does not count as heard
        lastPos: null,
        heard: 0,
        logged: false,
      },
      play: null,
    };
  }

  if (event.kind === "state") {
    if (event.playing === state.playing) return { state, play: null };
    return {
      state: {
        ...state,
        playing: event.playing,
        // Drop anchor on pause so seeking while paused cannot leak into heard time on resume
        lastPos: event.playing ? state.lastPos : null,
      },
      play: null,
    };
  }

  if (event.kind === "end") {
    return {
      state: createPlayTracker(),
      play: null,
    };
  }

  // kind === "position"
  if (!state.path || !Number.isFinite(event.pos) || event.pos < 0) {
    return { state, play: null };
  }
  if (!state.playing) {
    return {
      state: state.lastPos === null ? state : { ...state, lastPos: null },
      play: null,
    };
  }
  if (state.lastPos === null) {
    return {
      state: { ...state, lastPos: event.pos },
      play: null,
    };
  }

  const delta = event.pos - state.lastPos;
  const heard = delta > 0 && delta <= MAX_POSITION_STEP_SECS ? state.heard + delta : state.heard;
  const threshold = playThreshold(event.duration);

  if (!state.logged && threshold !== null && heard + 1e-6 >= threshold) {
    return {
      state: { ...state, lastPos: event.pos, heard, logged: true },
      play: { path: state.path, at: Math.floor(event.now) },
    };
  }

  return {
    state: { ...state, lastPos: event.pos, heard },
    play: null,
  };
}

// One pass over the play log: counts and latest timestamp per opaque track id.
export function summarizePlays(plays: readonly Play[]): PlayStats {
  const counts = new Map<string, number>();
  const lastPlayed = new Map<string, number>();
  for (let i = 0; i < plays.length; i++) {
    const p = plays[i];
    counts.set(p.path, (counts.get(p.path) ?? 0) + 1);
    const prev = lastPlayed.get(p.path);
    if (prev === undefined || p.at > prev) lastPlayed.set(p.path, p.at);
  }
  return { counts, lastPlayed };
}

// Incremental O(1) update when a new play is logged in memory.
export function applyPlayStat(stats: PlayStats, play: Play): PlayStats {
  const counts = new Map(stats.counts);
  const lastPlayed = new Map(stats.lastPlayed);
  counts.set(play.path, (counts.get(play.path) ?? 0) + 1);
  const prev = lastPlayed.get(play.path);
  if (prev === undefined || play.at > prev) lastPlayed.set(play.path, play.at);
  return { counts, lastPlayed };
}

export type RecentTrack<T extends { path: string }> = {
  track: T;
  at: number;
};

// Newest first, no repeated tracks. Expects `plays` oldest first (matching Rust load_plays).
export function recentTracks<T extends { path: string }>(
  plays: readonly Play[],
  byPath: ReadonlyMap<string, T>,
  limit?: number,
): RecentTrack<T>[] {
  const seen = new Set<string>();
  const out: RecentTrack<T>[] = [];
  for (let i = plays.length - 1; i >= 0; i--) {
    const p = plays[i];
    if (seen.has(p.path)) continue;
    const track = byPath.get(p.path);
    if (!track) continue;
    seen.add(p.path);
    out.push({ track, at: p.at });
    if (limit !== undefined && out.length >= limit) break;
  }
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function formatRelativeTime(at: number, now: number): string {
  if (!at || !Number.isFinite(at)) return "—";
  const diff = Math.max(0, now - at);
  if (diff < 60) return "Just now";
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 6 * 3600) return `${Math.floor(diff / 3600)} h ago`;

  const dAt = new Date(at * 1000);
  const dNow = new Date(now * 1000);
  const startAt = Date.UTC(dAt.getFullYear(), dAt.getMonth(), dAt.getDate());
  const startNow = Date.UTC(dNow.getFullYear(), dNow.getMonth(), dNow.getDate());
  const dayDiff = Math.round((startNow - startAt) / 86_400_000);

  if (dayDiff <= 0) return `${Math.max(1, Math.floor(diff / 3600))} h ago`;
  if (dayDiff === 1) return "Yesterday";
  if (dayDiff < 7) return `${dayDiff} days ago`;

  const label = `${MONTHS[dAt.getMonth()]} ${dAt.getDate()}`;
  return dAt.getFullYear() === dNow.getFullYear() ? label : `${label}, ${dAt.getFullYear()}`;
}

export function trackAlbumKey(t: Pick<AlbumTrackLike, "album" | "artist" | "album_artist">): string | null {
  if (!t.album) return null;
  const artist = t.album_artist ?? t.artist ?? "Unknown Artist";
  return `${artist}\0${t.album}`;
}

// Local YYYYMMDD integer so Quick picks stay stable through the user's day and rotate at midnight.
export function daySeed(now: number): number {
  const d = new Date(now * 1000);
  return d.getFullYear() * 10_000 + (d.getMonth() + 1) * 100 + d.getDate();
}

// Deterministic [0, 1) rank from (day seed, opaque track id) so daily picks need no full shuffle.
export function seededRank(seed: number, key: string): number {
  let h = (2166136261 ^ (seed >>> 0)) >>> 0;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export type DustyTrack<T extends AlbumTrackLike> = {
  track: T;
  plays: number;
  lastPlayed: number;
};

export type HomeShelves<T extends AlbumTrackLike> = {
  jumpBackIn: AlbumItem<T>[];
  quickPicks: T[];
  recentlyAdded: AlbumItem<T>[];
  notHeard: DustyTrack<T>[];
};

export type HomeShelvesInput<T extends AlbumTrackLike> = {
  tracks: readonly T[];
  albums: readonly AlbumItem<T>[];
  byPath: ReadonlyMap<string, T>;
  plays: readonly Play[];
  stats: PlayStats;
  favorites: ReadonlySet<string>;
  now: number;
  limits?: {
    albums?: number;
    quickPicks?: number;
    notHeard?: number;
  };
};

// Keep Quick picks varied so one heavily played album does not crowd out the whole grid.
function pickVaried<T extends AlbumTrackLike>(
  primary: readonly T[],
  secondary: readonly T[],
  fallback: readonly T[],
  limit: number,
): T[] {
  const out: T[] = [];
  const usedPaths = new Set<string>();
  const albumHits = new Map<string, number>();

  const tryAdd = (t: T, maxPerAlbum: number): boolean => {
    if (out.length >= limit || usedPaths.has(t.path)) return false;
    const ak = trackAlbumKey(t);
    if (ak !== null && (albumHits.get(ak) ?? 0) >= maxPerAlbum) return false;
    usedPaths.add(t.path);
    if (ak !== null) albumHits.set(ak, (albumHits.get(ak) ?? 0) + 1);
    out.push(t);
    return true;
  };

  let pi = 0;
  let si = 0;
  while (out.length < limit && (pi < primary.length || si < secondary.length)) {
    let added = 0;
    while (added < 2 && pi < primary.length && out.length < limit) {
      if (tryAdd(primary[pi++], 2)) added++;
    }
    while (si < secondary.length && out.length < limit) {
      if (tryAdd(secondary[si++], 2)) break;
    }
  }

  for (let i = 0; i < fallback.length && out.length < limit; i++) {
    tryAdd(fallback[i], 2);
  }
  // If album diversity cap left room, relax cap so small libraries still fill the shelf.
  if (out.length < limit) {
    for (let i = 0; i < primary.length && out.length < limit; i++) tryAdd(primary[i], limit);
    for (let i = 0; i < secondary.length && out.length < limit; i++) tryAdd(secondary[i], limit);
    for (let i = 0; i < fallback.length && out.length < limit; i++) tryAdd(fallback[i], limit);
  }
  return out;
}

export function buildHomeShelves<T extends AlbumTrackLike>(
  input: HomeShelvesInput<T>,
): HomeShelves<T> {
  const { tracks, albums, byPath, plays, stats, favorites, now } = input;
  const albumLimit = input.limits?.albums ?? 16;
  const quickLimit = input.limits?.quickPicks ?? 15;
  const notHeardLimit = input.limits?.notHeard ?? 16;

  // Recently added albums (always computed even with no plays yet)
  const datedAlbums: AlbumItem<T>[] = [];
  for (let i = 0; i < albums.length; i++) {
    if (albums[i].added > 0) datedAlbums.push(albums[i]);
  }
  datedAlbums.sort(
    (a, b) => b.added - a.added || a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title),
  );
  const recentlyAdded =
    datedAlbums.length >= MIN_SHELF_ITEMS ? datedAlbums.slice(0, albumLimit) : [];

  if (plays.length === 0) {
    return {
      jumpBackIn: [],
      quickPicks: [],
      recentlyAdded,
      notHeard: [],
    };
  }

  // Jump back in: last albums played, newest first
  const albumByKey = new Map<string, AlbumItem<T>>();
  for (let i = 0; i < albums.length; i++) {
    albumByKey.set(albums[i].key, albums[i]);
  }
  const seenAlbums = new Set<string>();
  const recentAlbums: AlbumItem<T>[] = [];
  for (let i = plays.length - 1; i >= 0 && recentAlbums.length < albumLimit; i--) {
    const t = byPath.get(plays[i].path);
    if (!t) continue;
    const key = trackAlbumKey(t);
    if (!key || seenAlbums.has(key)) continue;
    const album = albumByKey.get(key);
    if (!album) continue;
    seenAlbums.add(key);
    recentAlbums.push(album);
  }
  const jumpBackIn = recentAlbums.length >= MIN_SHELF_ITEMS ? recentAlbums : [];

  // Single pass over tracks to gather Quick picks and Not heard for a while candidates
  const seed = daySeed(now);
  const cooldownCutoff = now - QUICK_PICK_COOLDOWN_SECS;
  const dustyCutoff = now - NOT_HEARD_AGE_SECS;

  const oftenPool: { track: T; score: number }[] = [];
  const favPool: { track: T; score: number }[] = [];
  const recentFavPool: { track: T; score: number }[] = [];
  const dustyPool: (DustyTrack<T> & { priority: number })[] = [];

  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i];
    const count = stats.counts.get(t.path) ?? 0;
    const last = stats.lastPlayed.get(t.path);
    const isFav = favorites.has(t.path);

    if (count >= OFTEN_PLAYED_MIN && last !== undefined && last <= cooldownCutoff) {
      oftenPool.push({
        track: t,
        score: Math.log2(count + 1) * 0.55 + seededRank(seed, t.path),
      });
    } else if (isFav) {
      const rank = seededRank(seed, t.path);
      if (last === undefined || last <= cooldownCutoff) {
        favPool.push({ track: t, score: rank });
      } else {
        recentFavPool.push({ track: t, score: rank });
      }
    }

    if (last !== undefined && last < dustyCutoff && (isFav || count >= OFTEN_PLAYED_MIN)) {
      dustyPool.push({
        track: t,
        plays: count,
        lastPlayed: last,
        priority: (isFav ? 4 : 0) + Math.min(count, 20),
      });
    }
  }

  oftenPool.sort((a, b) => b.score - a.score);
  favPool.sort((a, b) => b.score - a.score);
  recentFavPool.sort((a, b) => b.score - a.score);

  const picked = pickVaried(
    oftenPool.map((x) => x.track),
    favPool.map((x) => x.track),
    recentFavPool.map((x) => x.track),
    quickLimit,
  );
  const quickPicks = picked.length >= MIN_SHELF_ITEMS ? picked : [];

  dustyPool.sort(
    (a, b) =>
      b.priority - a.priority ||
      a.lastPlayed - b.lastPlayed ||
      a.track.title.localeCompare(b.track.title),
  );
  const notHeard =
    dustyPool.length >= MIN_SHELF_ITEMS
      ? dustyPool.slice(0, notHeardLimit).map(({ track, plays: c, lastPlayed }) => ({
          track,
          plays: c,
          lastPlayed,
        }))
      : [];

  return {
    jumpBackIn,
    quickPicks,
    recentlyAdded,
    notHeard,
  };
}

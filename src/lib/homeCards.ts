// Pure selection logic for the Home page greeting and hero cards.
import type { AlbumItem, AlbumTrackLike } from "./albums";
import { trackAlbumKey, type Play, type PlayStats } from "./history";

export const NOT_HEARD_CARD_AGE_SECS = 60 * 86_400;
export const NOT_HEARD_CARD_MIN_PLAYS = 3;

export function greetingForHour(hour: number): string {
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 18) return "Good afternoon";
  return "Good evening";
}

export function greetingForTime(nowSecs: number): string {
  return greetingForHour(new Date(nowSecs * 1000).getHours());
}

/** Local Monday 00:00:00 of the calendar week containing `nowSecs`, as Unix seconds. */
export function mondayStart(nowSecs: number): number {
  const d = new Date(nowSecs * 1000);
  const sinceMonday = (d.getDay() + 6) % 7;
  return Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate() - sinceMonday).getTime() / 1000);
}

export type ContinueCard<T extends AlbumTrackLike> = {
  kind: "continue";
  title: string;
  subtitle: string;
  coverPath: string;
  album: AlbumItem<T>;
  nextIndex: number;
  remaining: number;
};

export type WeekCard<T extends AlbumTrackLike> = {
  kind: "week";
  title: string;
  subtitle: string;
  coverPath: string;
  tracks: T[];
};

export type NotHeardCard<T extends AlbumTrackLike> = {
  kind: "notHeard";
  title: string;
  subtitle: string;
  coverPath: string;
  tracks: T[];
};

export type HomeCard<T extends AlbumTrackLike> =
  | ContinueCard<T>
  | WeekCard<T>
  | NotHeardCard<T>;

export type HomeCardsInput<T extends AlbumTrackLike> = {
  tracks: readonly T[];
  albums: readonly AlbumItem<T>[];
  byPath: ReadonlyMap<string, T>;
  plays: readonly Play[];
  stats: PlayStats;
  favorites: ReadonlySet<string>;
  now: number;
  limit?: number;
};

export function buildHomeCards<T extends AlbumTrackLike>(
  input: HomeCardsInput<T>,
): HomeCard<T>[] {
  const { tracks, albums, byPath, plays, stats, favorites, now } = input;
  const limit = input.limit ?? 25;
  if (plays.length === 0) return [];

  const cards: HomeCard<T>[] = [];

  // 1. Continue: most recently played album that is not finished, resuming from the next song
  const albumByKey = new Map<string, AlbumItem<T>>();
  for (let i = 0; i < albums.length; i++) {
    albumByKey.set(albums[i].key, albums[i]);
  }
  const checkedAlbums = new Set<string>();
  for (let i = plays.length - 1; i >= 0; i--) {
    const t = byPath.get(plays[i].path);
    if (!t) continue;
    const key = trackAlbumKey(t);
    if (!key || checkedAlbums.has(key)) continue;
    checkedAlbums.add(key);
    const album = albumByKey.get(key);
    if (!album || album.tracks.length < 2) continue;
    const idx = album.tracks.findIndex((x) => x.path === t.path);
    if (idx < 0 || idx >= album.tracks.length - 1) continue;
    const nextIndex = idx + 1;
    const remaining = album.tracks.length - nextIndex;
    cards.push({
      kind: "continue",
      title: `Continue: ${album.title}`,
      subtitle: `${album.artist}, ${remaining} ${remaining === 1 ? "song" : "songs"} left`,
      coverPath: album.coverPath,
      album,
      nextIndex,
      remaining,
    });
    break;
  }

  // 2. Your week so far: most played songs since Monday
  const since = mondayStart(now);
  const weekCounts = new Map<string, { track: T; count: number; lastAt: number }>();
  for (let i = plays.length - 1; i >= 0; i--) {
    const p = plays[i];
    if (p.at < since) continue;
    const t = byPath.get(p.path);
    if (!t) continue;
    const entry = weekCounts.get(p.path);
    if (entry) {
      entry.count++;
      if (p.at > entry.lastAt) entry.lastAt = p.at;
    } else {
      weekCounts.set(p.path, { track: t, count: 1, lastAt: p.at });
    }
  }
  if (weekCounts.size > 0) {
    const weekSorted = [...weekCounts.values()]
      .sort(
        (a, b) =>
          b.count - a.count ||
          b.lastAt - a.lastAt ||
          a.track.title.localeCompare(b.track.title),
      )
      .slice(0, limit)
      .map((x) => x.track);
    cards.push({
      kind: "week",
      title: "Your week so far",
      subtitle:
        weekSorted.length === 1
          ? `${weekSorted[0].title} since Monday`
          : "Songs you played most since Monday",
      coverPath: weekSorted[0].path,
      tracks: weekSorted,
    });
  }

  // 3. Not heard for a while: songs with many plays and no play for 60 days
  const cutoff = now - NOT_HEARD_CARD_AGE_SECS;
  const dusty: { track: T; plays: number; lastPlayed: number; priority: number }[] = [];
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i];
    const count = stats.counts.get(t.path) ?? 0;
    const last = stats.lastPlayed.get(t.path);
    if (last === undefined || last > cutoff) continue;
    const isFav = favorites.has(t.path);
    if (count < NOT_HEARD_CARD_MIN_PLAYS && !(isFav && count >= 2)) continue;
    dusty.push({
      track: t,
      plays: count,
      lastPlayed: last,
      priority: (isFav ? 4 : 0) + count,
    });
  }
  if (dusty.length > 0) {
    dusty.sort(
      (a, b) =>
        b.priority - a.priority ||
        a.lastPlayed - b.lastPlayed ||
        a.track.title.localeCompare(b.track.title),
    );
    const notHeardTracks = dusty.slice(0, limit).map((x) => x.track);
    cards.push({
      kind: "notHeard",
      title: "Not heard for a while",
      subtitle:
        notHeardTracks.length === 1
          ? `${notHeardTracks[0].title}, 60+ days ago`
          : `${notHeardTracks.length} favourites not played in 60+ days`,
      coverPath: notHeardTracks[0].path,
      tracks: notHeardTracks,
    });
  }

  return cards;
}

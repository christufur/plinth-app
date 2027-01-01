// Pure listening stats over the play log. No runes or Tauri imports so `bun test` can run it.
import { trackAlbumKey, type Play } from "./history";

export type Period = "week" | "month" | "year" | "all";

export const PERIODS: readonly { id: Period; label: string }[] = [
  { id: "week", label: "This week" },
  { id: "month", label: "This month" },
  { id: "year", label: "This year" },
  { id: "all", label: "All time" },
];

export const parsePeriod = (raw: string | null): Period => PERIODS.find((p) => p.id === raw)?.id ?? "week";

export type StatTrack = {
  path: string;
  title: string;
  artist: string | null;
  album_artist: string | null;
  album: string | null;
  secs: number;
};

// 1 = Monday … 7 = Sunday, as Intl counts. Monday where the engine cannot say.
export function firstWeekday(locale: string | undefined): number {
  try {
    const l = new Intl.Locale(locale ?? "") as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    return (l.getWeekInfo?.() ?? l.weekInfo)?.firstDay ?? 1;
  } catch {
    return 1;
  }
}

export type Top<T> = { key: string; name: string; count: number; lastAt: number; tracks: T[] };

export type Bucket = { start: Date; plays: number };

export type Stats<T> = {
  // local midnight the period starts on; for "all", the month of the first play
  start: Date;
  plays: number;
  secs: number;
  songs: number;
  artists: number;
  // one per day (week, month) or per month (year, all), also the empty and coming ones
  buckets: Bucket[];
  per: "day" | "month";
  // 0–23, local; null without plays
  topHour: number | null;
  topSongs: Top<T>[];
  topArtists: Top<T>[];
  topAlbums: Top<T>[];
};

const DAY_MS = 86_400_000;
// a calendar date as a day number, so a 23 or 25 hour day still counts as one
const dayNo = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS;
const monthNo = (d: Date) => d.getFullYear() * 12 + d.getMonth();

function periodStart(period: Period, now: Date, weekStart: number): Date | null {
  const y = now.getFullYear();
  const m = now.getMonth();
  if (period === "week") return new Date(y, m, now.getDate() - ((now.getDay() - (weekStart % 7) + 7) % 7));
  if (period === "month") return new Date(y, m, 1);
  if (period === "year") return new Date(y, 0, 1);
  return null;
}

/**
 * `byPath` holds the songs on show (library and source switch). A play of any other path is skipped:
 * the log keeps only path and time, so a removed song has no known artist or title.
 */
export function listeningStats<T extends StatTrack>(
  plays: readonly Play[],
  byPath: ReadonlyMap<string, T>,
  period: Period,
  now: number,
  weekStart = 1,
): Stats<T> {
  const today = new Date(now * 1000);
  let start = periodStart(period, today, weekStart);
  const from = start ? start.getTime() / 1000 : 0;

  const songs = new Map<string, Top<T>>();
  const hours = new Array<number>(24).fill(0);
  const times: Date[] = [];
  let secs = 0;
  let first = now;
  for (const p of plays) {
    if (p.at < from || p.at > now) continue;
    const t = byPath.get(p.path);
    if (!t) continue;
    const at = new Date(p.at * 1000);
    times.push(at);
    hours[at.getHours()]++;
    secs += t.secs;
    if (p.at < first) first = p.at;
    const song = songs.get(p.path);
    if (song) {
      song.count++;
      if (p.at > song.lastAt) song.lastAt = p.at;
    } else songs.set(p.path, { key: p.path, name: t.title, count: 1, lastAt: p.at, tracks: [t] });
  }

  const per = period === "week" || period === "month" ? "day" : "month";
  if (!start) {
    const d = new Date(first * 1000);
    start = new Date(d.getFullYear(), d.getMonth(), 1);
  }
  const s = start;
  const length =
    period === "week"
      ? 7
      : period === "month"
        ? new Date(s.getFullYear(), s.getMonth() + 1, 0).getDate()
        : period === "year"
          ? 12
          : monthNo(today) - monthNo(s) + 1;
  const buckets: Bucket[] = Array.from({ length }, (_, i) => ({
    start:
      per === "day"
        ? new Date(s.getFullYear(), s.getMonth(), s.getDate() + i)
        : new Date(s.getFullYear(), s.getMonth() + i, 1),
    plays: 0,
  }));
  const index = per === "day" ? dayNo : monthNo;
  const base = index(s);
  for (const at of times) buckets[index(at) - base].plays++;

  // artists and albums are summed from the songs, so the library keys are built once per song
  const artists = new Map<string, Top<T>>();
  const albums = new Map<string, Top<T>>();
  const into = (map: Map<string, Top<T>>, key: string, name: string, song: Top<T>) => {
    const top = map.get(key);
    if (!top) return void map.set(key, { key, name, count: song.count, lastAt: song.lastAt, tracks: [...song.tracks] });
    top.count += song.count;
    top.lastAt = Math.max(top.lastAt, song.lastAt);
    top.tracks.push(...song.tracks);
  };
  for (const song of songs.values()) {
    const t = song.tracks[0];
    // the same name as artistOf in the library
    const artist = t.album_artist ?? t.artist ?? "Unknown Artist";
    into(artists, artist, artist, song);
    const album = trackAlbumKey(t);
    if (album) into(albums, album, t.album!, song);
  }

  const best = (map: Map<string, Top<T>>, n: number) =>
    [...map.values()]
      .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt || a.name.localeCompare(b.name))
      .slice(0, n);

  return {
    start,
    plays: times.length,
    secs,
    songs: songs.size,
    artists: artists.size,
    buckets,
    per,
    topHour: times.length ? hours.indexOf(Math.max(...hours)) : null,
    topSongs: best(songs, 10),
    topArtists: best(artists, 5),
    topAlbums: best(albums, 5),
  };
}

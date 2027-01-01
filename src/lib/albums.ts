// Pure helpers for album sorting, responsive cover grids, virtualized rows, and album disc sections.

export type AlbumTrackLike = {
  path: string;
  title: string;
  artist: string | null;
  album_artist: string | null;
  album: string | null;
  track_no: number | null;
  disc: number | null;
  year: number | null;
  secs: number;
  added: number;
};

export type AlbumSort = "artist" | "title" | "year" | "added";

export const ALBUM_SORTS: readonly { id: AlbumSort; label: string }[] = [
  { id: "artist", label: "Artist" },
  { id: "title", label: "Title" },
  { id: "year", label: "Year" },
  { id: "added", label: "Recently added" },
];

export type AlbumItem<T extends AlbumTrackLike = AlbumTrackLike> = {
  key: string;
  title: string;
  artist: string;
  year: number | null;
  added: number;
  secs: number;
  trackCount: number;
  coverPath: string;
  tracks: T[];
};

export function parseAlbumSort(raw: string | null | undefined): AlbumSort {
  if (raw === "artist" || raw === "title" || raw === "year" || raw === "added") return raw;
  return "artist";
}

// the record's order: disc, then track number. No disc tag counts as disc 1, and a song without a
// number comes after the numbered ones of its disc, keeping the library's order among themselves
export function albumOrder<T extends { disc: number | null; track_no: number | null }>(tracks: T[]): T[] {
  return [...tracks].sort((a, b) => (a.disc || 1) - (b.disc || 1) || cmpNullableAsc(a.track_no, b.track_no));
}

export function buildAlbums<T extends AlbumTrackLike>(grouped: [string, T[]][]): AlbumItem<T>[] {
  return grouped.map(([key, unordered]) => {
    const tracks = albumOrder(unordered);
    const sep = key.indexOf("\0");
    const artist = sep >= 0 ? key.slice(0, sep) : "";
    const title = sep >= 0 ? key.slice(sep + 1) : key;
    let year: number | null = null;
    let added = 0;
    let secs = 0;
    for (const t of tracks) {
      if (year === null && t.year !== null) year = t.year;
      if (t.added > added) added = t.added;
      secs += t.secs;
    }
    return {
      key,
      title,
      artist,
      year,
      added,
      secs,
      trackCount: tracks.length,
      coverPath: tracks[0]?.path ?? "",
      tracks,
    };
  });
}

function cmpNullableDesc(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

function cmpNullableAsc(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

export function sortAlbums<T extends AlbumTrackLike>(items: AlbumItem<T>[], sort: AlbumSort): AlbumItem<T>[] {
  return [...items].sort((a, b) => {
    if (sort === "title") {
      return a.title.localeCompare(b.title) || a.artist.localeCompare(b.artist) || cmpNullableAsc(a.year, b.year);
    }
    if (sort === "year") {
      return cmpNullableDesc(a.year, b.year) || a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title);
    }
    if (sort === "added") {
      const aa = a.added > 0 ? a.added : null;
      const ba = b.added > 0 ? b.added : null;
      return cmpNullableDesc(aa, ba) || a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title);
    }
    // Default: artist ascending, then chronological year, then album title.
    return a.artist.localeCompare(b.artist) || cmpNullableAsc(a.year, b.year) || a.title.localeCompare(b.title);
  });
}

// Responsive column count for the cover grid: 5 at 1280px window (~1000px content), fewer as the pane narrows.
export function gridColumns(width: number): number {
  if (width >= 900) return 5;
  if (width >= 680) return 4;
  if (width >= 460) return 3;
  if (width >= 260) return 2;
  return 1;
}

export type GridKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "Home" | "End";

export function stepGrid(index: number, count: number, cols: number, key: GridKey): number {
  if (count <= 0) return -1;
  const stepCols = Math.max(1, cols);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (index < 0) return key === "ArrowUp" || key === "ArrowLeft" ? count - 1 : 0;
  if (key === "ArrowRight") return Math.min(count - 1, index + 1);
  if (key === "ArrowLeft") return Math.max(0, index - 1);
  if (key === "ArrowDown") return Math.min(count - 1, index + stepCols);
  return Math.max(0, index - stepCols);
}

export function visibleRowRange(
  scrollTop: number,
  viewportHeight: number,
  offsetTop: number,
  rowHeight: number,
  totalRows: number,
  overscan = 2,
): { firstRow: number; lastRow: number } {
  if (totalRows <= 0) return { firstRow: 0, lastRow: 0 };
  const h = Math.max(1, rowHeight);
  const relTop = scrollTop - offsetTop;
  const firstRow = Math.min(totalRows, Math.max(0, Math.floor(relTop / h) - overscan));
  const lastRow = Math.min(totalRows, Math.max(firstRow, Math.ceil((relTop + viewportHeight) / h) + overscan));
  return { firstRow, lastRow };
}

export type TrackListEntry<T> =
  | { kind: "disc"; key: string; disc: number }
  | { kind: "track"; key: string; track: T; index: number };

// Adds disc heading rows for multi-disc albums when shown in natural album order.
export function buildTrackEntries<T extends { path: string; disc: number | null }>(
  tracks: T[],
  showDiscs: boolean,
  keyByIndex: boolean,
): TrackListEntry<T>[] {
  // a read-only Apple playlist is keyed by path too, and can hold the same song twice
  const seen = new Map<string, number>();
  const keyOf = (path: string, index: number) => {
    if (keyByIndex) return String(index);
    const n = seen.get(path) ?? 0;
    seen.set(path, n + 1);
    return n ? `${n}:${path}` : path;
  };
  if (!showDiscs || tracks.length === 0) {
    return tracks.map((track, index) => ({
      kind: "track",
      key: keyOf(track.path, index),
      track,
      index,
    }));
  }

  const discs = new Set<number>();
  for (const t of tracks) {
    if (t.disc !== null && t.disc > 0) discs.add(t.disc);
  }
  if (discs.size <= 1) {
    return tracks.map((track, index) => ({
      kind: "track",
      key: keyOf(track.path, index),
      track,
      index,
    }));
  }

  const out: TrackListEntry<T>[] = [];
  let currentDisc: number | null = null;
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i];
    const d = t.disc && t.disc > 0 ? t.disc : null;
    if (d !== null && d !== currentDisc) {
      currentDisc = d;
      out.push({ kind: "disc", key: `disc:${d}:${i}`, disc: d });
    }
    out.push({
      kind: "track",
      key: keyOf(t.path, i),
      track: t,
      index: i,
    });
  }
  return out;
}

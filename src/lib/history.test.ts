// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import { buildAlbums, type AlbumTrackLike } from "./albums";
import {
  applyPlayStat,
  buildHomeShelves,
  createPlayTracker,
  formatRelativeTime,
  playThreshold,
  recentTracks,
  stepPlayTracker,
  summarizePlays,
  trackAlbumKey,
  type Play,
  type PlayTracker,
} from "./history";

declare const process: { env: Record<string, string> };

function makeTrack(id: number, extra: Partial<AlbumTrackLike> = {}): AlbumTrackLike {
  return {
    path: `/music/track_${id}.flac`,
    title: `Track ${id}`,
    artist: `Artist ${id % 10}`,
    album_artist: `Artist ${id % 10}`,
    album: `Album ${id % 12}`,
    track_no: (id % 10) + 1,
    disc: 1,
    year: 2020,
    secs: 200,
    added: 1_700_000_000 + id * 100,
    ...extra,
  };
}

function groupByAlbum<T extends AlbumTrackLike>(tracks: T[]) {
  const m = new Map<string, T[]>();
  for (const t of tracks) {
    const k = trackAlbumKey(t);
    if (!k) continue;
    let list = m.get(k);
    if (!list) {
      list = [];
      m.set(k, list);
    }
    list.push(t);
  }
  return buildAlbums([...m]);
}

function advance(
  state: PlayTracker,
  from: number,
  to: number,
  step: number,
  duration: number,
  now: number,
): { state: PlayTracker; plays: Play[] } {
  const plays: Play[] = [];
  let s = state;
  for (let pos = from; pos <= to + 1e-9; pos += step) {
    const res = stepPlayTracker(s, { kind: "position", pos, duration, now });
    s = res.state;
    if (res.play) plays.push(res.play);
  }
  return { state: s, plays };
}

describe("playThreshold", () => {
  test("never counts tracks under 30 s", () => {
    expect(playThreshold(0)).toBeNull();
    expect(playThreshold(29.9)).toBeNull();
    expect(playThreshold(Number.NaN)).toBeNull();
  });
  test("counts half of track up to 4 minutes", () => {
    expect(playThreshold(30)).toBe(15);
    expect(playThreshold(200)).toBe(100);
    expect(playThreshold(480)).toBe(240);
    expect(playThreshold(3600)).toBe(240);
  });
});

describe("play tracker state machine", () => {
  const NOW = 1_750_000_000;

  test("counts once per start at half duration", () => {
    let s = createPlayTracker();
    s = stepPlayTracker(s, { kind: "start", path: "/music/song.flac" }).state;
    s = stepPlayTracker(s, { kind: "state", playing: true }).state;

    // 200 s track needs 100 s heard
    const first = advance(s, 0, 99, 0.5, 200, NOW);
    expect(first.plays).toHaveLength(0);

    const second = advance(first.state, 99.5, 199, 0.5, 200, NOW + 10);
    expect(second.plays).toEqual([{ path: "/music/song.flac", at: NOW + 10 }]);
  });

  test("counts at 4 minutes for long tracks", () => {
    let s = createPlayTracker();
    s = stepPlayTracker(s, { kind: "start", path: "apple:999123" }).state;
    s = stepPlayTracker(s, { kind: "state", playing: true }).state;

    const before = advance(s, 0, 239, 1, 900, NOW);
    expect(before.plays).toHaveLength(0);

    const after = advance(before.state, 240, 300, 1, 900, NOW + 5);
    expect(after.plays).toEqual([{ path: "apple:999123", at: NOW + 5 }]);
  });

  test("never counts tracks under 30 seconds", () => {
    let s = createPlayTracker();
    s = stepPlayTracker(s, { kind: "start", path: "/music/interlude.mp3" }).state;
    s = stepPlayTracker(s, { kind: "state", playing: true }).state;

    const res = advance(s, 0, 29, 0.5, 29, NOW);
    expect(res.plays).toHaveLength(0);
  });

  test("seeking forward does not count as listening", () => {
    let s = createPlayTracker();
    s = stepPlayTracker(s, { kind: "start", path: "/music/song.flac" }).state;
    s = stepPlayTracker(s, { kind: "state", playing: true }).state;

    // Hear 10 s, then seek forward to 150 s (200 s track)
    let r = advance(s, 0, 10, 0.5, 200, NOW);
    expect(r.plays).toHaveLength(0);
    // Big jump from 10 to 150 must not add 140 s
    r = advance(r.state, 150, 199, 0.5, 200, NOW + 60);
    // Total heard is only 10 + 49 = 59 s (< 100 s)
    expect(r.plays).toHaveLength(0);
  });

  test("paused time and seeks while paused do not count", () => {
    let s = createPlayTracker();
    s = stepPlayTracker(s, { kind: "start", path: "/music/song.flac" }).state;
    s = stepPlayTracker(s, { kind: "state", playing: true }).state;

    let r = advance(s, 0, 20, 1, 100, NOW);
    expect(r.plays).toHaveLength(0);

    // Pause, emit position ticks while paused, seek to 80 s, resume
    s = stepPlayTracker(r.state, { kind: "state", playing: false }).state;
    s = stepPlayTracker(s, { kind: "position", pos: 21, duration: 100, now: NOW + 100 }).state;
    s = stepPlayTracker(s, { kind: "position", pos: 80, duration: 100, now: NOW + 200 }).state;
    s = stepPlayTracker(s, { kind: "state", playing: true }).state;

    // Hear 19 more seconds (80 -> 99) = 39 s total (< 50 s)
    r = advance(s, 80, 99, 1, 100, NOW + 220);
    expect(r.plays).toHaveLength(0);
  });

  test("repeat-one and restarts of the same track count each round", () => {
    let s = createPlayTracker();
    s = stepPlayTracker(s, { kind: "start", path: "/music/loop.flac" }).state;
    s = stepPlayTracker(s, { kind: "state", playing: true }).state;

    const round1 = advance(s, 0, 50, 1, 100, NOW);
    expect(round1.plays).toHaveLength(1);

    // Gapless repeat-one emits start with the same path while still playing
    const s2 = stepPlayTracker(round1.state, { kind: "start", path: "/music/loop.flac" }).state;
    const round2 = advance(s2, 0, 50, 1, 100, NOW + 100);
    expect(round2.plays).toEqual([{ path: "/music/loop.flac", at: NOW + 100 }]);
  });

  test("gapless hand-over starts a fresh track without needing state_changed", () => {
    let s = createPlayTracker();
    s = stepPlayTracker(s, { kind: "start", path: "/music/a.flac" }).state;
    s = stepPlayTracker(s, { kind: "state", playing: true }).state;

    const r1 = advance(s, 0, 60, 1, 100, NOW);
    expect(r1.plays).toHaveLength(1);

    const s2 = stepPlayTracker(r1.state, { kind: "start", path: "apple:track-b" }).state;
    const r2 = advance(s2, 0, 40, 1, 80, NOW + 60);
    expect(r2.plays).toEqual([{ path: "apple:track-b", at: NOW + 60 }]);
  });

  test("restored session starting mid-track does not count skipped startAt", () => {
    let s = createPlayTracker();
    s = stepPlayTracker(s, { kind: "start", path: "/music/resumed.flac" }).state;
    s = stepPlayTracker(s, { kind: "state", playing: true }).state;

    // Resumed at 95 s of a 120 s track: only 25 s remain, threshold is 60 s
    const r = advance(s, 95, 120, 1, 120, NOW);
    expect(r.plays).toHaveLength(0);
  });
});

describe("summarizePlays and recentTracks", () => {
  test("counts and last played in one pass, including opaque apple ids", () => {
    const plays: Play[] = [
      { path: "/music/a.flac", at: 100 },
      { path: "apple:42", at: 200 },
      { path: "/music/a.flac", at: 350 },
    ];
    const stats = summarizePlays(plays);
    expect(stats.counts.get("/music/a.flac")).toBe(2);
    expect(stats.counts.get("apple:42")).toBe(1);
    expect(stats.lastPlayed.get("/music/a.flac")).toBe(350);
    expect(stats.lastPlayed.get("apple:42")).toBe(200);

    const updated = applyPlayStat(stats, { path: "apple:42", at: 500 });
    expect(updated.counts.get("apple:42")).toBe(2);
    expect(updated.lastPlayed.get("apple:42")).toBe(500);
  });

  test("recentTracks is newest first with no repeats and skips missing tracks", () => {
    const a = makeTrack(1, { path: "apple:1" });
    const b = makeTrack(2, { path: "/music/2.flac" });
    const c = makeTrack(3, { path: "/music/3.flac" });
    const byPath = new Map([a, b, c].map((t) => [t.path, t]));
    const plays: Play[] = [
      { path: a.path, at: 10 },
      { path: b.path, at: 20 },
      { path: "/music/deleted.flac", at: 25 },
      { path: a.path, at: 30 },
      { path: c.path, at: 40 },
    ];

    expect(recentTracks(plays, byPath).map((r) => [r.track.path, r.at])).toEqual([
      [c.path, 40],
      [a.path, 30],
      [b.path, 20],
    ]);
    expect(recentTracks(plays, byPath, 2).map((r) => r.track.path)).toEqual([c.path, a.path]);
  });
});

describe("formatRelativeTime", () => {
  // Use a midday local time so calendar-day tests stay well clear of midnight
  const NOW = Math.floor(new Date(2027, 3, 15, 14, 30, 0).getTime() / 1000);

  test("formats seconds, minutes, hours, yesterday, days, and dates", () => {
    expect(formatRelativeTime(NOW - 10, NOW)).toBe("Just now");
    expect(formatRelativeTime(NOW - 12 * 60, NOW)).toBe("12 min ago");
    expect(formatRelativeTime(NOW - 3 * 3600, NOW)).toBe("3 h ago");
    expect(formatRelativeTime(NOW - 24 * 3600, NOW)).toBe("Yesterday");
    expect(formatRelativeTime(NOW - 4 * 86_400, NOW)).toBe("4 days ago");
    expect(formatRelativeTime(NOW - 40 * 86_400, NOW)).toBe("Mar 6");
    expect(formatRelativeTime(Math.floor(new Date(2025, 10, 2, 12, 0, 0).getTime() / 1000), NOW)).toBe("Nov 2, 2025");
  });
});

describe("buildHomeShelves", () => {
  const NOW = Math.floor(new Date(2027, 4, 10, 12, 0, 0).getTime() / 1000);
  const daysAgo = (d: number) => NOW - d * 86_400;

  test("with no plays shows only Recently added (when >= 4) and hides play shelves", () => {
    const tracks = Array.from({ length: 24 }, (_, i) =>
      makeTrack(i, {
        album: `Album ${i % 6}`,
        artist: `Artist ${i % 6}`,
        album_artist: `Artist ${i % 6}`,
        added: daysAgo(i % 6),
      }),
    );
    const albums = groupByAlbum(tracks);
    const byPath = new Map(tracks.map((t) => [t.path, t]));
    const shelves = buildHomeShelves({
      tracks,
      albums,
      byPath,
      plays: [],
      stats: summarizePlays([]),
      favorites: new Set(tracks.slice(0, 8).map((t) => t.path)),
      now: NOW,
    });

    expect(shelves.jumpBackIn).toHaveLength(0);
    expect(shelves.quickPicks).toHaveLength(0);
    expect(shelves.notHeard).toHaveLength(0);
    expect(shelves.recentlyAdded.length).toBe(6);
  });

  test("hides any shelf with fewer than 4 items", () => {
    const tracks = Array.from({ length: 3 }, (_, i) =>
      makeTrack(i, {
        album: `Album ${i}`,
        artist: `Artist ${i}`,
        album_artist: `Artist ${i}`,
        added: daysAgo(i + 1),
      }),
    );
    const albums = groupByAlbum(tracks);
    const byPath = new Map(tracks.map((t) => [t.path, t]));
    const plays: Play[] = tracks.flatMap((t) => [
      { path: t.path, at: daysAgo(45) },
      { path: t.path, at: daysAgo(40) },
    ]);
    const shelves = buildHomeShelves({
      tracks,
      albums,
      byPath,
      plays,
      stats: summarizePlays(plays),
      favorites: new Set(tracks.map((t) => t.path)),
      now: NOW,
    });

    expect(shelves.jumpBackIn).toHaveLength(0);
    expect(shelves.quickPicks).toHaveLength(0);
    expect(shelves.recentlyAdded).toHaveLength(0);
    expect(shelves.notHeard).toHaveLength(0);
  });

  test("builds all four shelves and keeps Quick picks stable within a day", () => {
    const tracks = Array.from({ length: 40 }, (_, i) =>
      makeTrack(i, {
        path: i % 5 === 0 ? `apple:${i}` : `/music/t_${i}.flac`,
        album: `Album ${Math.floor(i / 4)}`,
        artist: `Artist ${Math.floor(i / 4)}`,
        album_artist: `Artist ${Math.floor(i / 4)}`,
        added: daysAgo(i),
      }),
    );
    const albums = groupByAlbum(tracks);
    const byPath = new Map(tracks.map((t) => [t.path, t]));
    const plays: Play[] = [];
    // Tracks 0..11: played 3 times over 40 days ago (qualify for Quick picks AND Not heard)
    for (let i = 0; i < 12; i++) {
      plays.push({ path: tracks[i].path, at: daysAgo(50) });
      plays.push({ path: tracks[i].path, at: daysAgo(45) });
      plays.push({ path: tracks[i].path, at: daysAgo(40) });
    }
    // Tracks 12..19: played 3 times 10 days ago (qualify for Quick picks, NOT Not heard)
    for (let i = 12; i < 20; i++) {
      plays.push({ path: tracks[i].path, at: daysAgo(15) });
      plays.push({ path: tracks[i].path, at: daysAgo(12) });
      plays.push({ path: tracks[i].path, at: daysAgo(10) });
    }
    // Tracks 20..27: played today (excluded from Quick picks cooldown, top of Jump back in)
    for (let i = 20; i < 28; i += 4) {
      plays.push({ path: tracks[i].path, at: NOW - 3600 + i * 10 });
    }
    plays.sort((a, b) => a.at - b.at);

    const favs = new Set([tracks[30].path, tracks[31].path, tracks[32].path, tracks[33].path]);
    const stats = summarizePlays(plays);

    const morning = buildHomeShelves({
      tracks,
      albums,
      byPath,
      plays,
      stats,
      favorites: favs,
      now: NOW - 3 * 3600,
    });
    const evening = buildHomeShelves({
      tracks,
      albums,
      byPath,
      plays,
      stats,
      favorites: favs,
      now: NOW + 5 * 3600,
    });
    const nextDay = buildHomeShelves({
      tracks,
      albums,
      byPath,
      plays,
      stats,
      favorites: favs,
      now: NOW + 86_400,
    });

    expect(morning.jumpBackIn.length).toBeGreaterThanOrEqual(4);
    expect(morning.jumpBackIn[0].title).toBe("Album 6");
    expect(morning.quickPicks.length).toBeGreaterThanOrEqual(4);
    // Favorites should be mixed in and today's tracks excluded
    expect(morning.quickPicks.some((t) => favs.has(t.path))).toBe(true);
    expect(morning.quickPicks.some((t) => t.path === tracks[20].path)).toBe(false);
    // Stable within the same calendar day
    expect(morning.quickPicks.map((t) => t.path)).toEqual(evening.quickPicks.map((t) => t.path));
    // Changes on a different day
    expect(morning.quickPicks.map((t) => t.path)).not.toEqual(nextDay.quickPicks.map((t) => t.path));
    // Not heard only contains tracks last played > 30 days ago
    expect(morning.notHeard.length).toBeGreaterThanOrEqual(4);
    expect(morning.notHeard.every((d) => NOW - 3 * 3600 - d.lastPlayed > 30 * 86_400)).toBe(true);
  });

  test("stays fast with 50,000 tracks and 100,000 plays", () => {
    const TRACK_COUNT = 50_000;
    const PLAY_COUNT = 100_000;
    const tracks: AlbumTrackLike[] = new Array(TRACK_COUNT);
    const byPath = new Map<string, AlbumTrackLike>();
    for (let i = 0; i < TRACK_COUNT; i++) {
      const a = i % 4000;
      const t = makeTrack(i, {
        path: i % 10 === 0 ? `apple:${i}` : `/music/a${a}/t${i}.flac`,
        album: `Album ${a}`,
        artist: `Artist ${a % 500}`,
        album_artist: `Artist ${a % 500}`,
        added: NOW - (a % 365) * 86_400,
      });
      tracks[i] = t;
      byPath.set(t.path, t);
    }
    const albums = groupByAlbum(tracks);
    const plays: Play[] = new Array(PLAY_COUNT);
    for (let i = 0; i < PLAY_COUNT; i++) {
      // Older half covers 10,000 tracks; the newer half only the first 5,000, so tracks
      // 5,000–9,999 stay often played with a last play older than 30 days.
      const pool = i < PLAY_COUNT / 2 ? 10_000 : 5_000;
      const t = tracks[(i * 7) % pool];
      const ageDays =
        i < PLAY_COUNT / 2
          ? 40 + ((PLAY_COUNT / 2 - i) / (PLAY_COUNT / 2)) * 80
          : ((PLAY_COUNT - i) / (PLAY_COUNT / 2)) * 40;
      plays[i] = { path: t.path, at: NOW - Math.floor(ageDays * 86_400) };
    }
    const favorites = new Set<string>();
    for (let i = 0; i < 500; i++) favorites.add(tracks[i * 50].path);

    const t0 = performance.now();
    const stats = summarizePlays(plays);
    const recents = recentTracks(plays, byPath, 500);
    const shelves = buildHomeShelves({
      tracks,
      albums,
      byPath,
      plays,
      stats,
      favorites,
      now: NOW,
    });
    const elapsed = performance.now() - t0;

    expect(stats.counts.size).toBe(10_000);
    expect(recents).toHaveLength(500);
    expect(shelves.jumpBackIn.length).toBe(16);
    expect(shelves.quickPicks.length).toBe(15);
    expect(shelves.recentlyAdded.length).toBe(16);
    expect(shelves.notHeard.length).toBe(16);
    expect(elapsed).toBeLessThan(process.env.CI ? Infinity : 500);
  });
});

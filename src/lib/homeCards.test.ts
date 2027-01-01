// @ts-expect-error bun's built-in test module; run with `bun test` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import { buildAlbums, type AlbumTrackLike } from "./albums";
import { summarizePlays, trackAlbumKey, type Play } from "./history";
import {
  buildHomeCards,
  greetingForHour,
  mondayStart,
  NOT_HEARD_CARD_AGE_SECS,
} from "./homeCards";

declare const process: { env: Record<string, string> };

function makeTrack(id: number, extra: Partial<AlbumTrackLike> = {}): AlbumTrackLike {
  const albumIdx = Math.floor(id / 4);
  return {
    path: `/music/t_${id}.flac`,
    title: `Song ${id}`,
    artist: `Artist ${albumIdx}`,
    album_artist: `Artist ${albumIdx}`,
    album: `Album ${albumIdx}`,
    track_no: (id % 4) + 1,
    disc: 1,
    year: 2024,
    secs: 200,
    added: 1_700_000_000 + id * 100,
    ...extra,
  };
}

function groupAlbums<T extends AlbumTrackLike>(tracks: T[]) {
  const m = new Map<string, T[]>();
  for (const t of tracks) {
    const k = trackAlbumKey(t);
    if (!k) continue;
    const list = m.get(k);
    if (list) list.push(t);
    else m.set(k, [t]);
  }
  return buildAlbums([...m]);
}

describe("greetingForHour", () => {
  test("picks morning, afternoon, and evening across the 24-hour clock", () => {
    expect(greetingForHour(5)).toBe("Good morning");
    expect(greetingForHour(11)).toBe("Good morning");
    expect(greetingForHour(12)).toBe("Good afternoon");
    expect(greetingForHour(17)).toBe("Good afternoon");
    expect(greetingForHour(18)).toBe("Good evening");
    expect(greetingForHour(23)).toBe("Good evening");
    expect(greetingForHour(0)).toBe("Good evening");
    expect(greetingForHour(4)).toBe("Good evening");
  });
});

describe("mondayStart", () => {
  test("lands on local Monday 00:00:00 for any day of the week including Sunday", () => {
    // 2027-01-01 is Friday
    const fri = Math.floor(new Date(2027, 0, 1, 15, 30, 0).getTime() / 1000);
    const mon = Math.floor(new Date(2026, 11, 28, 0, 0, 0).getTime() / 1000);
    expect(mondayStart(fri)).toBe(mon);

    // Sunday 2027-01-03 still belongs to the week starting Mon 2026-12-28
    const sun = Math.floor(new Date(2027, 0, 3, 22, 0, 0).getTime() / 1000);
    expect(mondayStart(sun)).toBe(mon);

    // Next Monday 2027-01-04 starts a fresh week
    const nextMon = Math.floor(new Date(2027, 0, 4, 8, 0, 0).getTime() / 1000);
    expect(mondayStart(nextMon)).toBe(Math.floor(new Date(2027, 0, 4, 0, 0, 0).getTime() / 1000));
  });
});

describe("buildHomeCards", () => {
  // Friday 2027-01-01 18:00 local
  const NOW = Math.floor(new Date(2027, 0, 1, 18, 0, 0).getTime() / 1000);
  const daysAgo = (d: number) => NOW - d * 86_400;

  test("returns empty array when there is no play history", () => {
    const tracks = Array.from({ length: 8 }, (_, i) => makeTrack(i));
    const albums = groupAlbums(tracks);
    const byPath = new Map(tracks.map((t) => [t.path, t]));
    expect(
      buildHomeCards({
        tracks,
        albums,
        byPath,
        plays: [],
        stats: summarizePlays([]),
        favorites: new Set(),
        now: NOW,
      }),
    ).toEqual([]);
  });

  test("Continue skips finished albums and resumes the latest unfinished album from the next song", () => {
    const tracks = Array.from({ length: 12 }, (_, i) => makeTrack(i));
    const albums = groupAlbums(tracks);
    const byPath = new Map(tracks.map((t) => [t.path, t]));
    // Album 0 (tracks 0..3): stopped on track 1 (index 1 -> next is index 2, 2 songs left)
    // Album 1 (tracks 4..7): finished on track 7 (last song -> skip!)
    const plays: Play[] = [
      { path: tracks[0].path, at: NOW - 4000 },
      { path: tracks[1].path, at: NOW - 3000 },
      { path: tracks[6].path, at: NOW - 2000 },
      { path: tracks[7].path, at: NOW - 1000 },
    ];
    const cards = buildHomeCards({
      tracks,
      albums,
      byPath,
      plays,
      stats: summarizePlays(plays),
      favorites: new Set(),
      now: NOW,
    });
    const cont = cards.find((c) => c.kind === "continue");
    expect(cont).toBeDefined();
    if (cont?.kind === "continue") {
      expect(cont.album.title).toBe("Album 0");
      expect(cont.nextIndex).toBe(2);
      expect(cont.remaining).toBe(2);
      expect(cont.subtitle).toContain("2 songs left");
    }
  });

  test("Your week so far ranks songs played since Monday and hides when none played this week", () => {
    const tracks = Array.from({ length: 8 }, (_, i) => makeTrack(i));
    const albums = groupAlbums(tracks);
    const byPath = new Map(tracks.map((t) => [t.path, t]));

    // Only plays from 2 weeks ago: no week card
    const oldPlays: Play[] = [{ path: tracks[0].path, at: daysAgo(14) }];
    const oldCards = buildHomeCards({
      tracks,
      albums,
      byPath,
      plays: oldPlays,
      stats: summarizePlays(oldPlays),
      favorites: new Set(),
      now: NOW,
    });
    expect(oldCards.some((c) => c.kind === "week")).toBe(false);

    // Plays since Monday (track 2 played 3x, track 1 played 1x; track 0 played last Sunday -> excluded)
    const plays: Play[] = [
      { path: tracks[0].path, at: mondayStart(NOW) - 60 },
      { path: tracks[0].path, at: mondayStart(NOW) - 30 },
      { path: tracks[1].path, at: mondayStart(NOW) + 100 },
      { path: tracks[2].path, at: mondayStart(NOW) + 200 },
      { path: tracks[2].path, at: mondayStart(NOW) + 300 },
      { path: tracks[2].path, at: mondayStart(NOW) + 400 },
    ];
    const cards = buildHomeCards({
      tracks,
      albums,
      byPath,
      plays,
      stats: summarizePlays(plays),
      favorites: new Set(),
      now: NOW,
    });
    const week = cards.find((c) => c.kind === "week");
    expect(week?.kind).toBe("week");
    if (week?.kind === "week") {
      expect(week.tracks.map((t) => t.path)).toEqual([tracks[2].path, tracks[1].path]);
    }
  });

  test("Not heard for a while requires many plays and 60+ days without a play", () => {
    const tracks = Array.from({ length: 8 }, (_, i) => makeTrack(i));
    const albums = groupAlbums(tracks);
    const byPath = new Map(tracks.map((t) => [t.path, t]));
    const plays: Play[] = [
      // track 0: 3 plays, last played 70 days ago -> qualifies
      { path: tracks[0].path, at: daysAgo(90) },
      { path: tracks[0].path, at: daysAgo(80) },
      { path: tracks[0].path, at: daysAgo(70) },
      // track 1: 4 plays, last played 45 days ago -> too recent (< 60 days)
      { path: tracks[1].path, at: daysAgo(75) },
      { path: tracks[1].path, at: daysAgo(65) },
      { path: tracks[1].path, at: daysAgo(55) },
      { path: tracks[1].path, at: daysAgo(45) },
      // track 2: 1 play, 80 days ago -> too few plays
      { path: tracks[2].path, at: daysAgo(80) },
    ];
    const stats = summarizePlays(plays);
    const cards = buildHomeCards({
      tracks,
      albums,
      byPath,
      plays,
      stats,
      favorites: new Set(),
      now: NOW,
    });
    const dusty = cards.find((c) => c.kind === "notHeard");
    expect(dusty?.kind).toBe("notHeard");
    if (dusty?.kind === "notHeard") {
      expect(dusty.tracks.map((t) => t.path)).toEqual([tracks[0].path]);
      expect(NOW - (stats.lastPlayed.get(dusty.tracks[0].path) ?? NOW)).toBeGreaterThanOrEqual(
        NOT_HEARD_CARD_AGE_SECS,
      );
    }
  });

  test("stays fast on 50,000 tracks and 100,000 plays", () => {
    const tracks: AlbumTrackLike[] = new Array(50_000);
    const byPath = new Map<string, AlbumTrackLike>();
    for (let i = 0; i < 50_000; i++) {
      const a = i % 4000;
      const t = makeTrack(i, {
        path: i % 10 === 0 ? `apple:${i.toString(16).padStart(16, "0")}` : `/music/a${a}/t${i}.flac`,
        album: `Album ${a}`,
        artist: `Artist ${a % 500}`,
        album_artist: `Artist ${a % 500}`,
      });
      tracks[i] = t;
      byPath.set(t.path, t);
    }
    const albums = groupAlbums(tracks);
    const plays: Play[] = new Array(100_000);
    for (let i = 0; i < 100_000; i++) {
      const t = tracks[(i * 13) % 10_000];
      const at = i < 50_000 ? daysAgo(90) + i : NOW - (100_000 - i);
      plays[i] = { path: t.path, at };
    }
    const stats = summarizePlays(plays);

    const t0 = performance.now();
    const cards = buildHomeCards({
      tracks,
      albums,
      byPath,
      plays,
      stats,
      favorites: new Set(),
      now: NOW,
    });
    expect(performance.now() - t0).toBeLessThan(process.env.CI ? Infinity : 250);
    expect(cards.length).toBeGreaterThanOrEqual(2);
  });
});

// no @types/node or @types/bun installed
declare const process: { env: Record<string, string> };
// a zone with daylight saving, set before any Date is made
process.env.TZ = "America/New_York";

// @ts-expect-error bun's built-in test module; run with `bun test src/lib`
import { describe, expect, test } from "bun:test";
import { firstWeekday, listeningStats, parsePeriod, type StatTrack } from "./stats";

const track = (path: string, over: Partial<StatTrack> = {}): StatTrack => ({
  path,
  title: path,
  artist: "A",
  album_artist: null,
  album: "X",
  secs: 180,
  ...over,
});
const lib = (...ts: StatTrack[]) => new Map(ts.map((t) => [t.path, t]));
const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime() / 1000;

describe("week start", () => {
  test("follows the locale and falls back to Monday", () => {
    expect(firstWeekday("en-US")).toBe(7);
    expect(firstWeekday("de-DE")).toBe(1);
    expect(firstWeekday("not a locale")).toBe(1);
    expect(firstWeekday(undefined)).toBe(1);
  });

  test("moves the week", () => {
    const now = at(2026, 12, 30); // Wednesday
    expect(listeningStats([], lib(), "week", now, 1).start).toEqual(new Date(2026, 11, 28));
    expect(listeningStats([], lib(), "week", now, 7).start).toEqual(new Date(2026, 11, 27));
    // on the first day itself
    expect(listeningStats([], lib(), "week", at(2026, 12, 27), 7).start).toEqual(new Date(2026, 11, 27));
  });
});

test("days are local days across a daylight saving change", () => {
  // clocks go forward on 8 March 2026
  const plays = [at(2026, 3, 7, 23, 59), at(2026, 3, 8, 0, 1), at(2026, 3, 8, 23, 59), at(2026, 3, 9, 0, 1)].map(
    (a) => ({ path: "s", at: a }),
  );
  const s = listeningStats(plays, lib(track("s")), "month", at(2026, 3, 20));
  expect(s.buckets).toHaveLength(31);
  expect(s.buckets.slice(6, 9).map((b) => b.plays)).toEqual([1, 2, 1]);
  const week = listeningStats(plays, lib(track("s")), "week", at(2026, 3, 11), 7);
  expect(week.buckets.map((b) => b.plays)).toEqual([2, 1, 0, 0, 0, 0, 0]);
});

test("periods, totals, tops and the busiest hour", () => {
  const byPath = lib(track("a", { secs: 100 }), track("b", { album: null }), track("c", { artist: null }));
  const plays = [
    { path: "a", at: at(2025, 11, 3, 9) },
    { path: "b", at: at(2026, 2, 1, 21) },
    { path: "a", at: at(2026, 12, 29, 21, 30) },
    { path: "a", at: at(2026, 12, 30, 9) },
    { path: "c", at: at(2026, 12, 30, 21) },
    { path: "a", at: at(2027, 1, 1) }, // after now
  ];
  const now = at(2026, 12, 31);
  const week = listeningStats(plays, byPath, "week", now);
  expect([week.plays, week.secs, week.songs, week.artists, week.topHour]).toEqual([3, 380, 2, 2, 21]);
  expect(week.topSongs.map((t) => [t.key, t.count])).toEqual([["a", 2], ["c", 1]]);
  expect(week.topArtists.map((t) => t.name)).toEqual(["A", "Unknown Artist"]);

  const year = listeningStats(plays, byPath, "year", now);
  expect([year.plays, year.buckets.length, year.buckets[11].plays]).toEqual([4, 12, 3]);
  const all = listeningStats(plays, byPath, "all", now);
  expect([all.plays, all.buckets.length, all.buckets[0].plays]).toEqual([5, 14, 1]);
  expect(all.start).toEqual(new Date(2025, 10, 1));
  // no album, no album row
  expect(all.topAlbums.map((t) => t.name)).toEqual(["X", "X"]);
});

test("songs that left the library, or are hidden by the source, are not counted", () => {
  const plays = [{ path: "gone", at: at(2026, 12, 30) }];
  const s = listeningStats(plays, lib(track("a")), "all", at(2026, 12, 31));
  expect([s.plays, s.artists, s.topHour, s.topSongs.length, s.buckets.length]).toEqual([0, 0, null, 0, 1]);
});

test("artists group by the library's rule: album artist first, spelling kept", () => {
  const byPath = lib(
    track("a", { artist: "Guest", album_artist: "Band" }),
    track("b", { artist: "Band" }),
    track("c", { artist: "band" }),
  );
  const plays = ["a", "b", "c"].map((path) => ({ path, at: at(2026, 12, 30) }));
  const s = listeningStats(plays, byPath, "week", at(2026, 12, 31));
  expect(s.topArtists.map((t) => [t.name, t.count])).toContainEqual(["Band", 2]);
  expect(s.artists).toBe(2);
  expect(s.topAlbums).toHaveLength(2);
});

test("50,000 plays take under 50 ms", () => {
  const tracks = Array.from({ length: 5000 }, (_, i) =>
    track(`p${i}`, { artist: `Artist ${i % 400}`, album: `Album ${i % 900}` }),
  );
  const byPath = lib(...tracks);
  const now = at(2026, 12, 31);
  const plays = Array.from({ length: 50_000 }, (_, i) => ({ path: `p${(i * 7) % 5000}`, at: now - (50_000 - i) * 600 }));
  listeningStats(plays, byPath, "all", now);
  const t0 = performance.now();
  const s = listeningStats(plays, byPath, "all", now);
  expect(performance.now() - t0).toBeLessThan(50);
  expect(s.plays).toBe(50_000);
});

test("a saved period that is not one falls back to the week", () => {
  expect(parsePeriod("year")).toBe("year");
  expect(parsePeriod("nope")).toBe("week");
  expect(parsePeriod(null)).toBe("week");
});

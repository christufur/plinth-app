// @ts-expect-error bun's built-in test module; run with `bun test` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import { APPLE_REFRESH_MS, isApplePath, mergeTracks, shouldRefreshOnFocus } from "./apple";
import type { Track } from "./library.svelte";

function makeTrack(overrides: Partial<Track> & { path: string; title: string }): Track {
  return {
    artist: null,
    album_artist: null,
    album: null,
    track_no: null,
    disc: null,
    year: null,
    isrc: null,
    genre: null,
    secs: 180,
    added: 0,
    ...overrides,
  };
}

describe("apple helpers", () => {
  test("isApplePath distinguishes apple: ids from local paths", () => {
    expect(isApplePath("apple:0123456789ABCDEF")).toBe(true);
    expect(isApplePath("/Users/me/Music/song.flac")).toBe(false);
    expect(isApplePath("C:\\Music\\apple.mp3")).toBe(false);
  });

  test("shouldRefreshOnFocus refreshes at most once per minute when enabled", () => {
    expect(shouldRefreshOnFocus(false, false, 0, 100_000)).toBe(false);
    expect(shouldRefreshOnFocus(true, true, 0, 100_000)).toBe(false);
    expect(shouldRefreshOnFocus(true, false, 0, 100_000)).toBe(true);
    expect(shouldRefreshOnFocus(true, false, 100_000, 100_000 + APPLE_REFRESH_MS - 1)).toBe(false);
    expect(shouldRefreshOnFocus(true, false, 100_000, 100_000 + APPLE_REFRESH_MS)).toBe(true);
  });

  test("mergeTracks combines and sorts local and apple tracks and survives local rescans", () => {
    const local = [
      makeTrack({ path: "/music/b.flac", title: "B", artist: "Beta", album: "Record", track_no: 2 }),
      makeTrack({ path: "/music/a.flac", title: "A", artist: "Alpha", album: "First", track_no: 1 }),
    ];
    const apple = [
      makeTrack({ path: "apple:0123456789ABCDEF", title: "Sub", artist: "Alpha", album: "First", track_no: 2 }),
    ];

    const merged = mergeTracks(local, apple);
    expect(merged.map((t) => t.path)).toEqual([
      "/music/a.flac",
      "apple:0123456789ABCDEF",
      "/music/b.flac",
    ]);

    // Rescanning local folder keeps apple tracks intact.
    const rescanned = mergeTracks([local[0]], apple);
    expect(rescanned.map((t) => t.path)).toEqual(["apple:0123456789ABCDEF", "/music/b.flac"]);

    // Empty apple list leaves local list untouched.
    expect(mergeTracks(local, [])).toEqual(local);
  });
});

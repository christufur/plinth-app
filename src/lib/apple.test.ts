// @ts-expect-error bun's built-in test module; run with `bun test` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import { entry, rank } from "./find";
import {
  APPLE_REFRESH_MS,
  buildAllPlaylists,
  isApplePath,
  isApplePlaylistId,
  isMergedFavorite,
  mergeFavoriteTracks,
  mergeTracks,
  shouldRefreshOnFocus,
  stripReadOnlyPlaylists,
  updateFavoriteList,
} from "./apple";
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

  test("mergeTracks promotes an extra playlist song to library without duplicating it", () => {
    const extraSong = makeTrack({
      path: "apple:FEDCBA9876543210",
      title: "Catalogue",
      artist: "Artist",
      extra: true,
    });
    const libSong = makeTrack({
      path: "apple:FEDCBA9876543210",
      title: "Catalogue",
      artist: "Artist",
    });

    const before = mergeTracks([], [], [extraSong]);
    expect(before).toHaveLength(1);
    expect(before[0].extra).toBe(true);

    // Once added to the user's Apple library, it loses `extra` and never appears twice.
    const after = mergeTracks([], [libSong], [extraSong]);
    expect(after).toHaveLength(1);
    expect(after[0].extra).toBeUndefined();
  });

  test("quick search ranks playlist-only extra songs after library songs of the same score", () => {
    const extraSong = makeTrack({
      path: "apple:1111222233334444",
      title: "Midnight",
      artist: "Band",
      extra: true,
    });
    const libSong = makeTrack({
      path: "/music/midnight.flac",
      title: "Midnight",
      artist: "Other",
    });
    const plays = new Map<string, number>([[extraSong.path, 50]]);
    const tieBreak = (t: Track) => (t.extra ? -1_000_000 + (plays.get(t.path) ?? 0) : plays.get(t.path) ?? 0);
    const hits = rank(
      [entry(extraSong, extraSong.title, extraSong.artist), entry(libSong, libSong.title, libSong.artist)],
      "midnight",
      5,
      tieBreak,
    );
    expect(hits.map((h) => h.item.path)).toEqual([libSong.path, extraSong.path]);
  });

  test("error states (permission refused / Music closed) leave local tracks intact", () => {
    const local = [
      makeTrack({ path: "/music/local.flac", title: "Local", artist: "Artist", album: "Album", track_no: 1 }),
    ];
    const deniedStatus = {
      state: "denied" as const,
      message: "Permission to control Apple Music was denied. Allow Plinth in System Settings → Privacy & Security → Automation.",
    };
    const closedStatus = {
      state: "not_running" as const,
      message: "Apple Music is not running. Turn this on to start it in the background.",
    };
    expect(deniedStatus.message).toContain("System Settings");
    expect(deniedStatus.message).toContain("Automation");
    expect(closedStatus.message).toContain("not running");
    // A failed Apple load passes no new apple rows and must never empty the local list.
    expect(mergeTracks(local, [])).toHaveLength(1);
    expect(mergeTracks(local, [])[0].path).toBe("/music/local.flac");
  });

  test("mergeFavoriteTracks puts Plinth hearts first then new Apple favourites without duplicates", () => {
    const plinth = ["/music/a.flac", "apple:0123456789ABCDEF", "/music/b.flac"];
    const appleFavs = ["apple:0123456789ABCDEF", "apple:FEDCBA9876543210", "apple:FEDCBA9876543210"];
    const merged = mergeFavoriteTracks(plinth, appleFavs);
    expect(merged).toEqual([
      "/music/a.flac",
      "apple:0123456789ABCDEF",
      "/music/b.flac",
      "apple:FEDCBA9876543210",
    ]);
    // Inputs remain untouched so nothing is copied into playlists.json.
    expect(plinth).toHaveLength(3);
    expect(appleFavs).toHaveLength(3);
  });

  test("isMergedFavorite checks Plinth hearts and Apple Music favourites", () => {
    const plinth = ["/music/local.flac", "apple:0123456789ABCDEF"];
    const appleFavs = ["apple:FEDCBA9876543210"];
    expect(isMergedFavorite("/music/local.flac", plinth, appleFavs)).toBe(true);
    expect(isMergedFavorite("apple:0123456789ABCDEF", plinth, appleFavs)).toBe(true);
    expect(isMergedFavorite("apple:FEDCBA9876543210", plinth, appleFavs)).toBe(true);
    expect(isMergedFavorite("apple:1111222233334444", plinth, appleFavs)).toBe(false);
    expect(isMergedFavorite(null, plinth, appleFavs)).toBe(false);
  });

  test("buildAllPlaylists merges Favorites view and appends readonly Apple playlists", () => {
    const own = [
      { id: "favorites", name: "Favorites", tracks: ["/music/a.flac"] },
      { id: "u1", name: "My Mix", tracks: ["/music/b.flac"] },
    ];
    const applePls = [
      {
        id: "apple-pl:AAAABBBBCCCCDDDD",
        name: "Apple Mix",
        smart: false,
        tracks: ["apple:0123456789ABCDEF", "/music/a.flac"],
      },
    ];
    const appleFavs = ["apple:0123456789ABCDEF"];

    const combined = buildAllPlaylists(own, applePls, appleFavs);
    expect(combined.map((p) => p.id)).toEqual(["favorites", "u1", "apple-pl:AAAABBBBCCCCDDDD"]);
    expect(combined[0].tracks).toEqual(["/music/a.flac", "apple:0123456789ABCDEF"]);
    expect(combined[0].readonly).toBeUndefined();
    expect(combined[2].readonly).toBe(true);
    expect(combined[2].tracks).toEqual(["apple:0123456789ABCDEF", "/music/a.flac"]);
    // Original Plinth Favorites playlist is never mutated.
    expect(own[0].tracks).toEqual(["/music/a.flac"]);

    // When Plinth has no Favorites list yet, Apple favourites still surface a Favorites view.
    const noFavYet = buildAllPlaylists([{ id: "u1", name: "My Mix", tracks: [] }], applePls, appleFavs);
    expect(noFavYet.map((p) => p.id)).toEqual(["u1", "favorites", "apple-pl:AAAABBBBCCCCDDDD"]);
    expect(noFavYet[1].tracks).toEqual(["apple:0123456789ABCDEF"]);

    // stripReadOnlyPlaylists keeps apple-pl: out of playlists.json.
    expect(isApplePlaylistId("apple-pl:AAAABBBBCCCCDDDD")).toBe(true);
    expect(stripReadOnlyPlaylists(combined).map((p) => p.id)).toEqual(["favorites", "u1"]);
  });

  test("updateFavoriteList supports optimistic toggle and clean rollback", () => {
    const start = ["/music/a.flac"];
    const added = updateFavoriteList(start, "apple:0123456789ABCDEF", true);
    expect(added).toEqual(["/music/a.flac", "apple:0123456789ABCDEF"]);
    expect(updateFavoriteList(added, "apple:0123456789ABCDEF", true)).toEqual(added);
    const rolledBack = updateFavoriteList(added, "apple:0123456789ABCDEF", false);
    expect(rolledBack).toEqual(["/music/a.flac"]);
  });
});

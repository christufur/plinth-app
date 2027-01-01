// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import {
  appleMusicUrl,
  countryFromLocale,
  errorKind,
  groupResults,
  indexLibrary,
  matchLibrary,
  type CatalogItem, moreAlbums } from "./catalog";
import type { Track } from "./library.svelte";

const item = (extra: Partial<CatalogItem> = {}): CatalogItem => ({
  kind: "song",
  id: "1",
  title: "Static Bloom",
  artist: "North Hall",
  album: "Glass Field",
  cover: null,
  released: null,
  secs: 201,
  explicit: false,
  url: "https://music.apple.com/us/album/static-bloom/2000?i=2001",
  ...extra,
});

const track = (extra: Partial<Track> = {}): Track => ({
  path: "/music/static.flac",
  title: "Static Bloom",
  artist: "North Hall",
  album_artist: null,
  album: "Glass Field",
  track_no: 1,
  disc: 1,
  year: 2026,
  isrc: null,
  genre: null,
  secs: 201,
  added: 0,
  ...extra,
});

describe("matchLibrary", () => {
  test("matches same normalised title and artist", () => {
    expect(matchLibrary(item(), indexLibrary([track()]))?.path).toBe("/music/static.flac");
    expect(matchLibrary(item({ title: "Static Bloom (feat. Guest)" }), indexLibrary([track()]))?.path).toBe("/music/static.flac");
  });

  test("rejects a length more than 3 seconds off", () => {
    expect(matchLibrary(item({ secs: 210 }), indexLibrary([track({ secs: 201 })]))).toBeNull();
    expect(matchLibrary(item({ secs: 203 }), indexLibrary([track({ secs: 201 })]))?.path).toBe("/music/static.flac");
  });

  test("finds a song on a compilation by its own artist", () => {
    const t = track({ album_artist: "Various Artists" });
    expect(matchLibrary(item(), indexLibrary([t]))).toBe(t);
  });

  test("skips length when either side is unknown", () => {
    expect(matchLibrary(item({ secs: null }), indexLibrary([track({ secs: 90 })]))?.path).toBe("/music/static.flac");
    expect(matchLibrary(item({ secs: 201 }), indexLibrary([track({ secs: 0 })]))?.path).toBe("/music/static.flac");
  });

  test("matches an album by album title and artist", () => {
    const album = item({ kind: "album", title: "Glass Field", album: "Glass Field", secs: null });
    expect(matchLibrary(album, indexLibrary([track()]))?.path).toBe("/music/static.flac");
    expect(matchLibrary(album, indexLibrary([track({ album: "Other" })]))).toBeNull();
  });
});

describe("appleMusicUrl", () => {
  test("keeps https music.apple.com and itunes.apple.com", () => {
    expect(appleMusicUrl("https://music.apple.com/us/album/x/1")).toContain("music.apple.com");
    expect(appleMusicUrl("https://itunes.apple.com/us/album/x/1")).toContain("itunes.apple.com");
  });

  test("rejects other hosts and schemes", () => {
    expect(appleMusicUrl("http://music.apple.com/us/album/x/1")).toBeNull();
    expect(appleMusicUrl("https://evil.example/music.apple.com")).toBeNull();
    expect(appleMusicUrl("javascript:alert(1)")).toBeNull();
  });
});

describe("countryFromLocale", () => {
  test("reads the region, else us", () => {
    expect(countryFromLocale("en-GB")).toBe("gb");
    expect(countryFromLocale("ja-JP")).toBe("jp");
    expect(countryFromLocale("en")).toBe("us");
    expect(countryFromLocale("")).toBe("us");
  });
});

describe("groupResults and errorKind", () => {
  test("splits songs, albums and artists", () => {
    const g = groupResults([item(), item({ kind: "album", id: "2" }), item({ kind: "artist", id: "3" })]);
    expect(g.songs).toHaveLength(1);
    expect(g.albums).toHaveLength(1);
    expect(g.artists).toHaveLength(1);
  });

  test("maps Apple refusals and offline errors", () => {
    expect(errorKind("Apple refused (429)")).toBe("wait");
    expect(errorKind("Apple refused (403)")).toBe("wait");
    expect(errorKind("Could not reach Apple: timed out")).toBe("offline");
  });
});

test("more albums: not owned, newest first, no repeat singles", () => {
  const index = indexLibrary([
    { path: "1", title: "Rain", artist: "North Hall", album_artist: null, album: "Glass Field", secs: 100 } as Track,
  ]);
  const album = (title: string, released: string) =>
    ({ kind: "album", id: title, title, artist: "North Hall", album: title, cover: null, released, secs: null, explicit: false, url: "" });
  const got = moreAlbums(
    [album("Glass Field", "2020-01-01"), album("Old", "2001-01-01"), album("Rain - Single", "2024-01-01"), album("New - Single", "2025-01-01"), album("Old", "2000-01-01")],
    index,
    "North Hall",
  );
  expect(got.map((i) => i.title)).toEqual(["New - Single", "Old"]);
});

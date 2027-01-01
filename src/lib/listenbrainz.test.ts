// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import { listenMetaOf, tokenInputError } from "./listenbrainz";

describe("listenMetaOf", () => {
  test("extracts title, track artist, album and length without paths or ids", () => {
    const track = {
      path: "/music/secret/01.flac",
      title: "  Midnight Signal ",
      artist: "Boreal Drift",
      album_artist: "Various Artists",
      album: " Northern Atlas ",
      isrc: "USRC17607839",
      secs: 215.4,
    };
    const meta = listenMetaOf(track);
    expect(meta).toEqual({
      title: "Midnight Signal",
      artist: "Boreal Drift",
      album: "Northern Atlas",
      secs: 215.4,
    });
    expect(Object.keys(meta!)).toEqual(["title", "artist", "album", "secs"]);
  });

  test("works for Apple Music tracks and falls back to album_artist", () => {
    const meta = listenMetaOf({
      title: "Harbor Glass",
      artist: null,
      album_artist: "Klara Lindqvist",
      album: "   ",
      secs: 0,
    });
    expect(meta).toEqual({
      title: "Harbor Glass",
      artist: "Klara Lindqvist",
      album: null,
      secs: null,
    });
  });

  test("skips tracks missing title or artist", () => {
    expect(listenMetaOf(undefined)).toBeNull();
    expect(
      listenMetaOf({ title: "  ", artist: "Artist", album_artist: null, album: null, secs: 180 }),
    ).toBeNull();
    expect(
      listenMetaOf({ title: "Song", artist: null, album_artist: " ", album: "Album", secs: 180 }),
    ).toBeNull();
  });
});

describe("tokenInputError", () => {
  test("checks empty token and offline switch", () => {
    expect(tokenInputError("   ", true)).toContain("listenbrainz.org/settings");
    expect(tokenInputError("tok", false)).toContain("Online lookups");
    expect(tokenInputError("tok", true)).toBeNull();
  });
});

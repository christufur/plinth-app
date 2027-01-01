// @ts-expect-error bun's built-in test module; run with `bun test` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import { artistCoverPath, genreCoverPaths, mosaicPaths, type CoverTrackLike } from "./mosaic";

const t = (path: string, album: string | null, artist: string | null = "Artist", album_artist: string | null = null): CoverTrackLike => ({
  path,
  album,
  artist,
  album_artist,
});

describe("mosaicPaths", () => {
  test("returns empty for empty tracks", () => {
    expect(mosaicPaths([])).toEqual([]);
  });

  test("returns one cover when fewer than 4 distinct albums exist", () => {
    expect(mosaicPaths([t("/a1", "A"), t("/a2", "A")])).toEqual(["/a1"]);
    expect(mosaicPaths([t("/a1", "A"), t("/b1", "B"), t("/c1", "C")])).toEqual(["/a1"]);
  });

  test("returns first 4 tracks from distinct albums when 4 or more exist", () => {
    const tracks = [
      t("/a1", "A"),
      t("/a2", "A"),
      t("/b1", "B"),
      t("/c1", "C"),
      t("/b2", "B"),
      t("/d1", "D"),
      t("/e1", "E"),
    ];
    expect(mosaicPaths(tracks)).toEqual(["/a1", "/b1", "/c1", "/d1"]);
  });

  test("treats same album name by different artists as distinct", () => {
    const tracks = [
      t("/1", "Greatest Hits", "Alpha"),
      t("/2", "Greatest Hits", "Beta"),
      t("/3", "Greatest Hits", "Gamma"),
      t("/4", "Greatest Hits", "Delta"),
    ];
    expect(mosaicPaths(tracks)).toEqual(["/1", "/2", "/3", "/4"]);
  });

  test("treats untagged singles as distinct covers by path", () => {
    const tracks = [t("/s1", null), t("/s2", null), t("/s3", null), t("/s4", null)];
    expect(mosaicPaths(tracks)).toEqual(["/s1", "/s2", "/s3", "/s4"]);
  });
});

describe("artistCoverPath", () => {
  test("returns null for empty tracks", () => {
    expect(artistCoverPath([])).toBeNull();
  });

  test("picks the album with the most songs", () => {
    const tracks = [
      t("/a1", "Short EP", "Akira"),
      t("/b1", "Long LP", "Akira"),
      t("/b2", "Long LP", "Akira"),
      t("/b3", "Long LP", "Akira"),
      t("/a2", "Short EP", "Akira"),
    ];
    expect(artistCoverPath(tracks)).toBe("/b1");
  });

  test("falls back to first track when no tracks have an album tag", () => {
    expect(artistCoverPath([t("/demo1", null, "Akira"), t("/demo2", null, "Akira")])).toBe("/demo1");
  });
});

describe("genreCoverPaths", () => {
  test("returns up to 3 distinct album covers in order", () => {
    const tracks = [
      t("/a1", "A"),
      t("/a2", "A"),
      t("/b1", "B"),
      t("/c1", "C"),
      t("/d1", "D"),
    ];
    expect(genreCoverPaths(tracks)).toEqual(["/a1", "/b1", "/c1"]);
    expect(genreCoverPaths([t("/a1", "A"), t("/b1", "B")])).toEqual(["/a1", "/b1"]);
    expect(genreCoverPaths([])).toEqual([]);
  });
});

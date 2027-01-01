// @ts-expect-error bun's built-in test module; run with `bun test` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import {
  albumOrder,
  buildAlbums,
  buildTrackEntries,
  gridColumns,
  parseAlbumSort,
  sortAlbums,
  stepGrid,
  visibleRowRange,
  type AlbumTrackLike,
} from "./albums";

const track = (overrides: Partial<AlbumTrackLike>): AlbumTrackLike => ({
  path: "/music/a.flac",
  title: "Track",
  artist: "Artist",
  album_artist: null,
  album: "Album",
  track_no: 1,
  disc: 1,
  year: 2020,
  secs: 200,
  added: 1000,
  ...overrides,
});

describe("buildAlbums and sortAlbums", () => {
  const items = buildAlbums([
    [
      "Boreal\0Zeta",
      [
        track({ path: "/b/1.flac", year: null, added: 500, secs: 180 }),
        track({ path: "/b/2.flac", year: 2019, added: 900, secs: 220 }),
      ],
    ],
    [
      "Akira\0Alpha",
      [
        track({ path: "/a/1.flac", year: 2024, added: 100, secs: 300 }),
      ],
    ],
    [
      "Akira\0No Year",
      [
        track({ path: "/a/2.flac", year: null, added: 0, secs: 120 }),
      ],
    ],
  ]);

  test("extracts artist, title, first non-null year, max added, and total duration", () => {
    const boreal = items.find((a) => a.title === "Zeta")!;
    expect(boreal.artist).toBe("Boreal");
    expect(boreal.year).toBe(2019);
    expect(boreal.added).toBe(900);
    expect(boreal.secs).toBe(400);
    expect(boreal.trackCount).toBe(2);
    expect(boreal.coverPath).toBe("/b/1.flac");
  });

  test("sorts by artist with year tie-breaker and null years last", () => {
    expect(sortAlbums(items, "artist").map((a) => a.title)).toEqual(["Alpha", "No Year", "Zeta"]);
  });

  test("sorts by title ascending", () => {
    expect(sortAlbums(items, "title").map((a) => a.title)).toEqual(["Alpha", "No Year", "Zeta"]);
  });

  test("sorts by year descending with missing years last", () => {
    expect(sortAlbums(items, "year").map((a) => a.title)).toEqual(["Alpha", "Zeta", "No Year"]);
  });

  test("sorts by recently added descending with unknown added (0) last", () => {
    expect(sortAlbums(items, "added").map((a) => a.title)).toEqual(["Zeta", "Alpha", "No Year"]);
  });

  test("parseAlbumSort validates stored values", () => {
    expect(parseAlbumSort("year")).toBe("year");
    expect(parseAlbumSort("added")).toBe("added");
    expect(parseAlbumSort("bogus")).toBe("artist");
    expect(parseAlbumSort(null)).toBe("artist");
  });
});

describe("gridColumns and stepGrid", () => {
  test("picks 5 columns at 1280 layout width and scales down smoothly", () => {
    expect(gridColumns(1004)).toBe(5);
    expect(gridColumns(724)).toBe(4);
    expect(gridColumns(480)).toBe(3);
    expect(gridColumns(340)).toBe(2);
    expect(gridColumns(200)).toBe(1);
  });

  test("moves across columns and rows and clamps at boundaries", () => {
    expect(stepGrid(0, 12, 5, "ArrowRight")).toBe(1);
    expect(stepGrid(0, 12, 5, "ArrowLeft")).toBe(0);
    expect(stepGrid(1, 12, 5, "ArrowDown")).toBe(6);
    expect(stepGrid(8, 12, 5, "ArrowDown")).toBe(11);
    expect(stepGrid(6, 12, 5, "ArrowUp")).toBe(1);
    expect(stepGrid(2, 12, 5, "ArrowUp")).toBe(0);
    expect(stepGrid(7, 12, 5, "Home")).toBe(0);
    expect(stepGrid(7, 12, 5, "End")).toBe(11);
    expect(stepGrid(-1, 12, 5, "ArrowDown")).toBe(0);
    expect(stepGrid(0, 0, 5, "ArrowRight")).toBe(-1);
  });
});

describe("visibleRowRange", () => {
  test("computes overscanned slice of rows within viewport", () => {
    expect(visibleRowRange(0, 600, 100, 200, 100, 1)).toEqual({ firstRow: 0, lastRow: 4 });
    expect(visibleRowRange(2000, 600, 100, 200, 100, 2)).toEqual({ firstRow: 7, lastRow: 15 });
    expect(visibleRowRange(0, 600, 0, 200, 0, 2)).toEqual({ firstRow: 0, lastRow: 0 });
  });
});

describe("buildTrackEntries", () => {
  test("inserts disc headings only when an album has more than one disc", () => {
    const singleDisc = [
      track({ path: "/1.flac", disc: 1 }),
      track({ path: "/2.flac", disc: 1 }),
    ];
    expect(buildTrackEntries(singleDisc, true, false).map((e) => e.kind)).toEqual(["track", "track"]);

    const multiDisc = [
      track({ path: "/1.flac", disc: 1 }),
      track({ path: "/2.flac", disc: 1 }),
      track({ path: "/3.flac", disc: 2 }),
      track({ path: "/4.flac", disc: 2 }),
    ];
    const entries = buildTrackEntries(multiDisc, true, false);
    expect(entries.map((e) => (e.kind === "disc" ? `D${e.disc}` : e.index))).toEqual(["D1", 0, 1, "D2", 2, 3]);
    expect(buildTrackEntries(multiDisc, false, false).map((e) => e.kind)).toEqual(["track", "track", "track", "track"]);
  });

  test("gives each row its own key when a list holds the same song twice", () => {
    const twice = [track({ path: "/1.flac" }), track({ path: "/2.flac" }), track({ path: "/1.flac" }), track({ path: "/1.flac" })];
    const keys = buildTrackEntries(twice, false, false).map((e) => e.key);
    expect(new Set(keys).size).toBe(4);
    expect(keys[0]).toBe("/1.flac");
  });
});

test("an album is ordered by disc, then number; unnumbered songs end their disc", () => {
  const t = (id: string, disc: number | null, track_no: number | null) => ({ id, disc, track_no });
  const got = albumOrder([t("x", null, null), t("d2-1", 2, 1), t("b", 1, 2), t("d2-x", 2, null), t("a", null, 1), t("y", 1, null)]);
  expect(got.map((s) => s.id)).toEqual(["a", "b", "x", "y", "d2-1", "d2-x"]);
});

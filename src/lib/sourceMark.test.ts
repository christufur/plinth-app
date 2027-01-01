// @ts-expect-error bun's built-in test module; run with `bun test` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import { COVER_COL_GAP, MIN_COVER_TILE, coverGridColumns, hasBothSources, hasLocalTrack } from "./sourceMark";

describe("hasBothSources and hasLocalTrack", () => {
  test("returns false for empty, files-only, and Apple-only libraries", () => {
    expect(hasBothSources([])).toBe(false);
    expect(hasBothSources([{ path: "/music/a.flac" }, { path: "/music/b.mp3" }])).toBe(false);
    expect(hasBothSources([{ path: "apple:0123456789abcdef" }])).toBe(false);
  });

  test("returns true when both local files and Apple Music songs exist", () => {
    expect(
      hasBothSources([
        { path: "/music/a.flac" },
        { path: "apple:0123456789abcdef" },
      ]),
    ).toBe(true);
  });

  test("hasLocalTrack detects any non-Apple song in a collection", () => {
    expect(hasLocalTrack([])).toBe(false);
    expect(hasLocalTrack([{ path: "apple:0123456789abcdef" }])).toBe(false);
    expect(hasLocalTrack([{ path: "apple:0123456789abcdef" }, { path: "/music/a.flac" }])).toBe(true);
  });
});

describe("coverGridColumns", () => {
  test("keeps covers at least 158 px wide across desktop and compact widths", () => {
    for (const w of [1200, 1004, 900, 740, 680, 520, 460, 340, 200]) {
      const cols = coverGridColumns(w);
      const tile = (w - (cols - 1) * COVER_COL_GAP) / cols;
      expect(cols).toBeGreaterThanOrEqual(1);
      expect(tile).toBeGreaterThanOrEqual(MIN_COVER_TILE);
    }
    expect(coverGridColumns(1004)).toBe(5);
    expect(coverGridColumns(720)).toBe(4);
    expect(coverGridColumns(492)).toBe(2);
    expect(coverGridColumns(100)).toBe(1);
    expect(coverGridColumns(0)).toBe(1);
  });
});

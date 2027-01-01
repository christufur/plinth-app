// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import { centeredScrollTop, formatPlayError, isManualScroll } from "./lyricsFollow";

describe("centeredScrollTop", () => {
  test("centers a line vertically and never returns negative scroll", () => {
    expect(centeredScrollTop(400, 40, 300)).toBe(270);
    expect(centeredScrollTop(20, 40, 300)).toBe(0);
  });
});

describe("isManualScroll", () => {
  test("ignores scrolls within the programmatic window and flags scrolls after it", () => {
    expect(isManualScroll(1000, 1500)).toBe(false);
    expect(isManualScroll(1500, 1500)).toBe(true);
    expect(isManualScroll(1600, 1500)).toBe(true);
  });
});

describe("formatPlayError", () => {
  test("prefers track title and falls back to filename", () => {
    expect(formatPlayError("/music/a/01.flac", "Signal at Dusk")).toBe("Couldn’t play Signal at Dusk");
    expect(formatPlayError("/music/a/missing_song.flac")).toBe("Couldn’t play missing_song.flac");
    expect(formatPlayError("C:\\Music\\track.mp3", "")).toBe("Couldn’t play track.mp3");
    expect(formatPlayError("")).toBe("Couldn’t play this track");
  });
});

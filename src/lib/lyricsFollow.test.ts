// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import {
  centeredScrollTop,
  formatPlayError,
  gapWindow,
  hasWordTimes,
  interpPos,
  isManualScroll,
  lineOpacity,
  wordFill,
} from "./lyricsFollow";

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

describe("wordFill", () => {
  test("fills a word across its own span", () => {
    expect(wordFill(1, 2, 4)).toBe(0);
    expect(wordFill(3, 2, 4)).toBe(0.5);
    expect(wordFill(4, 2, 4)).toBe(1);
  });
});

describe("lineOpacity", () => {
  test("dims with distance from the sung line", () => {
    expect(lineOpacity(0)).toBe(1);
    expect(lineOpacity(1)).toBeGreaterThan(lineOpacity(3));
    expect(lineOpacity(-4)).toBe(lineOpacity(4));
  });
});

describe("gapWindow", () => {
  const lines = [
    { time: 1, end: 3 },
    { time: 10, end: 12 },
  ];
  test("opens a gap only when the rest is over 5 s", () => {
    expect(gapWindow(lines, 0)).toEqual({ start: 3, end: 10 });
    expect(gapWindow([{ time: 1, end: 4 }, { time: 8 }], 0)).toBeNull();
    expect(gapWindow([{ time: 6 }], -1)).toEqual({ start: 0, end: 6 });
  });
});

describe("hasWordTimes", () => {
  test("is true only when a line carries words", () => {
    expect(hasWordTimes([{ time: 1 }])).toBe(false);
    expect(hasWordTimes([{ time: 1, words: [{ time: 1, end: 2, text: "a" }] }])).toBe(true);
  });
});

describe("interpPos", () => {
  test("advances while playing and holds while paused", () => {
    expect(interpPos(10, 1000, 1250, true)).toBeCloseTo(10.25, 5);
    expect(interpPos(10, 1000, 1250, false)).toBe(10);
  });
});

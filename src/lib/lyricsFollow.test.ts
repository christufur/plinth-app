// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import {
  ANCHOR_RATIO,
  anchorScrollTop,
  applyTimingShift,
  centeredScrollTop,
  createSmoother,
  flipDelay,
  formatPlayError,
  formatTimingShift,
  gapState,
  gapWindow,
  hasWordTimes,
  interpPos,
  isHeldWord,
  isManualScroll,
  isRtlLine,
  lineBlur,
  lineOpacity,
  loadTextSize,
  loadTimingShift,
  pushEnginePos,
  saveTextSize,
  saveTimingShift,
  seekTimeForLine,
  stepSmoother,
  stepTimingShift,
  wordFill,
  wordGlow,
  wordLift,
  type Store,
} from "./lyricsFollow";

function memStore(): Store {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
  };
}

describe("anchorScrollTop and centeredScrollTop", () => {
  test("places the line center at 38% of the sheet height and clamps at 0", () => {
    expect(ANCHOR_RATIO).toBeCloseTo(0.38, 3);
    expect(anchorScrollTop(400, 40, 500)).toBeCloseTo(400 - 190 + 20, 5);
    expect(anchorScrollTop(50, 40, 500)).toBe(0);
  });

  test("centeredScrollTop centers vertically and never returns negative scroll", () => {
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

describe("wordFill, wordLift, wordGlow, and isRtlLine", () => {
  test("fills a single word across its own span", () => {
    expect(wordFill(1, 2, 4)).toBe(0);
    expect(wordFill(3, 2, 4)).toBe(0.5);
    expect(wordFill(4, 2, 4)).toBe(1);
  });

  test("fills multi-syllable words piecewise without seams", () => {
    const parts = [
      { time: 1.0, end: 1.2, text: "Hel" },
      { time: 1.2, end: 2.0, text: "lo" },
    ];
    expect(wordFill(1.0, 1.0, 2.0, parts)).toBe(0);
    // "Hel" (3/5 chars) finished at 1.2s
    expect(wordFill(1.2, 1.0, 2.0, parts)).toBeCloseTo(0.6, 5);
    // "lo" (2/5 chars) halfway at 1.6s -> 0.6 + 0.2 = 0.8
    expect(wordFill(1.6, 1.0, 2.0, parts)).toBeCloseTo(0.8, 5);
    expect(wordFill(2.0, 1.0, 2.0, parts)).toBe(1);
  });

  test("lifts while sung and settles after the word ends", () => {
    expect(wordLift(0.9, 1, 2)).toBe(0);
    expect(wordLift(1.5, 1, 2)).toBe(1);
    expect(wordLift(2.09, 1, 2)).toBeGreaterThan(0);
    expect(wordLift(2.09, 1, 2)).toBeLessThan(1);
    expect(wordLift(2.25, 1, 2)).toBe(0);
  });

  test("glows only for words held longer than 1 s", () => {
    expect(isHeldWord(1, 1.8)).toBe(false);
    expect(wordGlow(1.4, 1, 1.8)).toBe(0);
    expect(isHeldWord(1, 2.5)).toBe(true);
    expect(wordGlow(1.75, 1, 2.5)).toBeCloseTo(1, 3);
    expect(wordGlow(2.5, 1, 2.5)).toBe(0);
  });

  test("detects right-to-left lines from the first strong character", () => {
    expect(isRtlLine("ضوء القمر على البحر")).toBe(true);
    expect(isRtlLine("123 שלום עולם")).toBe(true);
    expect(isRtlLine("Paper boats drift slowly")).toBe(false);
    expect(isRtlLine("夜明けのシルエット")).toBe(false);
  });
});

describe("distance steps: lineOpacity and lineBlur", () => {
  test("dims with distance while following and lifts all lines while reading", () => {
    expect(lineOpacity(0)).toBe(1);
    expect(lineOpacity(1)).toBeGreaterThan(lineOpacity(2));
    expect(lineOpacity(2)).toBeGreaterThan(lineOpacity(3));
    expect(lineOpacity(3)).toBeGreaterThan(lineOpacity(4));
    expect(lineOpacity(-4)).toBe(lineOpacity(4));
    // next two lines stay >= 0.52 (3:1 contrast floor across every built-in theme & cover)
    expect(lineOpacity(1)).toBeGreaterThanOrEqual(0.52);
    expect(lineOpacity(2)).toBeGreaterThanOrEqual(0.52);
    // reading lifts distant lines to >= 0.72 (4.5:1 floor)
    expect(lineOpacity(5, true)).toBeGreaterThanOrEqual(0.72);
  });

  test("blurs by distance only in stage mode while following with motion enabled", () => {
    expect(lineBlur(0, true, false, false)).toBe(0);
    expect(lineBlur(1, true, false, false)).toBeGreaterThan(0);
    expect(lineBlur(4, true, false, false)).toBeGreaterThan(lineBlur(1, true, false, false));
    expect(lineBlur(3, false, false, false)).toBe(0);
    expect(lineBlur(3, true, true, false)).toBe(0);
    expect(lineBlur(3, true, false, true)).toBe(0);
  });
});

describe("flipDelay", () => {
  test("cascades forward down the sheet and caps delay", () => {
    expect(flipDelay(3, 5, 1)).toBe(0);
    expect(flipDelay(5, 5, 1)).toBe(0);
    expect(flipDelay(6, 5, 1)).toBeGreaterThan(0);
    expect(flipDelay(8, 5, 1)).toBeGreaterThan(flipDelay(6, 5, 1));
    expect(flipDelay(40, 5, 1)).toBeLessThanOrEqual(210);
  });

  test("mirrors direction when moving up", () => {
    expect(flipDelay(5, 5, -1)).toBe(0);
    expect(flipDelay(3, 5, -1)).toBeGreaterThan(0);
    expect(flipDelay(7, 5, -1)).toBe(0);
  });
});

describe("position smoothing", () => {
  test("smooths uneven 100-250 ms ticks without ever stepping backwards", () => {
    const s = createSmoother();
    expect(pushEnginePos(s, 10.0, 1000, true).jumped).toBe(true);
    let prev = s.pos;
    // advance smoothly over 180 ms
    for (let now = 1016; now <= 1180; now += 16) {
      const p = stepSmoother(s, now, true);
      expect(p).toBeGreaterThanOrEqual(prev);
      prev = p;
    }
    // jittered late tick arrives slightly behind our smoothed position
    const res = pushEnginePos(s, prev - 0.08, 1180, true);
    expect(res.jumped).toBe(false);
    const next = stepSmoother(s, 1196, true);
    expect(next).toBeGreaterThanOrEqual(prev);
  });

  test("snaps immediately on a seek backwards or large jump forwards", () => {
    const s = createSmoother();
    pushEnginePos(s, 20.0, 1000, true);
    const back = pushEnginePos(s, 5.0, 1100, true);
    expect(back.jumped).toBe(true);
    expect(back.pos).toBe(5.0);

    const fwd = pushEnginePos(s, 45.0, 1200, true);
    expect(fwd.jumped).toBe(true);
    expect(fwd.pos).toBe(45.0);
  });
});

describe("gapWindow and gapState", () => {
  const lines = [
    { time: 1, end: 3 },
    { time: 10, end: 12 },
  ];
  test("opens a gap only when the rest is over 5 s", () => {
    expect(gapWindow(lines, 0)).toEqual({ start: 3, end: 10 });
    expect(gapWindow([{ time: 1, end: 4 }, { time: 8 }], 0)).toBeNull();
    expect(gapWindow([{ time: 6 }], -1)).toEqual({ start: 0, end: 6 });
  });

  test("fills three dots sequentially and closes just before the next line", () => {
    expect(gapState(2.5, 3, 10).active).toBe(false);
    const early = gapState(4.0, 3, 10);
    expect(early.active).toBe(true);
    expect(early.dots[0]).toBeGreaterThan(0);
    expect(early.dots[2]).toBe(0);
    expect(early.closing).toBe(0);

    const nearEnd = gapState(9.8, 3, 10);
    expect(nearEnd.active).toBe(true);
    expect(nearEnd.dots).toEqual([1, 1, 1]);
    expect(nearEnd.closing).toBeGreaterThan(0);
    expect(nearEnd.closing).toBeLessThan(1);

    expect(gapState(10.0, 3, 10).active).toBe(false);
  });
});

describe("timing shift and preferences", () => {
  test("shifts lookup and seek times cleanly in 0.25 s steps", () => {
    expect(stepTimingShift(0, -0.25)).toBe(-0.25);
    expect(stepTimingShift(-0.25, 0.25)).toBe(0);
    expect(formatTimingShift(0)).toBe("0.00 s");
    expect(formatTimingShift(-0.5)).toBe("-0.50 s");
    expect(formatTimingShift(0.25)).toBe("+0.25 s");
    // -0.5 s (earlier) looks ahead +0.5 s in the lyric sheet, and clicking a line seeks 0.5 s earlier
    expect(applyTimingShift(10, -0.5)).toBe(10.5);
    expect(seekTimeForLine(10.5, -0.5)).toBe(10);
  });

  test("persists timing shifts per song and caps at newest 300 songs", () => {
    const store = memStore();
    for (let i = 0; i < 305; i++) {
      saveTimingShift(`song-${i}`, 0.25, store, 300);
    }
    expect(loadTimingShift("song-0", store)).toBe(0);
    expect(loadTimingShift("song-4", store)).toBe(0);
    expect(loadTimingShift("song-5", store)).toBe(0.25);
    expect(loadTimingShift("song-304", store)).toBe(0.25);
    // resetting to 0 removes the entry
    saveTimingShift("song-304", 0, store, 300);
    expect(loadTimingShift("song-304", store)).toBe(0);
  });

  test("loads and saves text size preference", () => {
    const store = memStore();
    expect(loadTextSize(store)).toBe("m");
    saveTextSize("l", store);
    expect(loadTextSize(store)).toBe("l");
  });
});

describe("hasWordTimes and interpPos", () => {
  test("is true only when a line carries words", () => {
    expect(hasWordTimes([{ time: 1 }])).toBe(false);
    expect(hasWordTimes([{ time: 1, words: [{ time: 1, end: 2, text: "a" }] }])).toBe(true);
  });

  test("advances while playing and holds while paused", () => {
    expect(interpPos(10, 1000, 1250, true)).toBeCloseTo(10.25, 5);
    expect(interpPos(10, 1000, 1250, false)).toBe(10);
  });
});

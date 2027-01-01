// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import { lineAt, parseLrc, parseSynced } from "./lrc";

describe("parseLrc", () => {
  test("reads times and text, in order", () => {
    const got = parseLrc("[00:12.34]second\n[00:01.00]first");
    expect(got).toEqual([
      { time: 1, text: "first" },
      { time: 12.34, text: "second" },
    ]);
  });

  test("one line with several times appears at each of them", () => {
    const got = parseLrc("[00:10.00][01:10.50]chorus");
    expect(got).toEqual([
      { time: 10, text: "chorus" },
      { time: 70.5, text: "chorus" },
    ]);
  });

  test("takes milliseconds as well as hundredths, and minutes past ten", () => {
    expect(parseLrc("[10:05.123]late")[0].time).toBeCloseTo(605.123, 3);
    expect(parseLrc("[00:05.5]half")[0].time).toBeCloseTo(5.5, 3);
    expect(parseLrc("[00:05]whole")[0].time).toBe(5);
  });

  test("drops metadata, blank lines and stray text", () => {
    const sheet = "[ar:Band]\n[ti:Song]\n[offset:+200]\nplain words\n[00:01.00]\n\n[00:02.00]real line\n";
    expect(parseLrc(sheet)).toEqual([{ time: 2, text: "real line" }]);
  });

  test("an empty or unsynced sheet has no lines", () => {
    expect(parseLrc("")).toEqual([]);
    expect(parseLrc("just plain lyrics\nno times at all")).toEqual([]);
  });

  test("enhanced LRC keeps word times and still reads the line text", () => {
    const got = parseLrc("[00:12.00]<00:12.00>Hello <00:12.50>world<00:13.20>");
    expect(got).toHaveLength(1);
    expect(got[0].time).toBe(12);
    expect(got[0].text).toBe("Hello world");
    expect(got[0].words).toEqual([
      { time: 12, end: 12.5, text: "Hello" },
      { time: 12.5, end: 13.2, text: "world" },
    ]);
  });

  test("enhanced LRC joins syllables without spaces and preserves syllable timings", () => {
    const got = parseLrc("[00:12.00]<00:12.00>Hel<00:12.20>lo <00:12.50>world<00:13.20>");
    expect(got[0].text).toBe("Hello world");
    expect(got[0].words).toEqual([
      {
        time: 12,
        end: 12.5,
        text: "Hello",
        parts: [
          { time: 12, end: 12.2, text: "Hel" },
          { time: 12.2, end: 12.5, text: "lo" },
        ],
      },
      { time: 12.5, end: 13.2, text: "world" },
    ]);
  });

  test("plain LRC stays line-only even when a later sheet is enhanced", () => {
    expect(parseLrc("[00:01.00]only a line")).toEqual([{ time: 1, text: "only a line" }]);
  });
});

describe("parseSynced", () => {
  test("sends a sheet that starts with < to the TTML parser", () => {
    const ttml = `<tt><body><div><p begin="1.0s" end="2.0s">Hi</p></div></body></tt>`;
    expect(parseSynced(ttml)[0]?.text).toBe("Hi");
  });

  test("plain LRC still goes through parseLrc", () => {
    expect(parseSynced("[00:01.00]a")).toEqual([{ time: 1, text: "a" }]);
  });
});

describe("lineAt", () => {
  const lines = parseLrc("[00:01.00]a\n[00:05.00]b\n[00:09.50]c");

  test("finds the line playing now", () => {
    // before the first line
    expect(lineAt(lines, 0.5)).toBe(-1);
    expect(lineAt(lines, 1)).toBe(0);
    expect(lineAt(lines, 4.99)).toBe(0);
    expect(lineAt(lines, 5)).toBe(1);
    // the last line holds to the end
    expect(lineAt(lines, 100)).toBe(2);
    expect(lineAt([], 3)).toBe(-1);
  });

  test("a background line does not become the sung line", () => {
    const lines = [
      { time: 1, text: "main" },
      { time: 2.4, text: "mmm", background: true },
      { time: 12, text: "next" },
    ];
    expect(lineAt(lines, 2.5)).toBe(0);
    expect(lineAt(lines, 12)).toBe(2);
  });
});

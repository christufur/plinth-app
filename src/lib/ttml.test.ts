// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import { joinWords, linesFromTtmlTree, parseClock, parseTtml, parseXml, type XmlNode } from "./ttml";

describe("parseClock", () => {
  test("reads h:mm:ss.mmm, mm:ss.mmm and 12.3s", () => {
    expect(parseClock("0:01:02.500")).toBeCloseTo(62.5, 3);
    expect(parseClock("01:02.250")).toBeCloseTo(62.25, 3);
    expect(parseClock("12.3s")).toBeCloseTo(12.3, 3);
  });

  test("rejects junk", () => {
    expect(parseClock("soon")).toBeNull();
    expect(parseClock("")).toBeNull();
  });
});

describe("parseXml", () => {
  test("builds a tree and decodes text, never treating markup as HTML", () => {
    const tree = parseXml(`<tt><p begin="1s">A &amp; B</p></tt>`);
    expect(tree?.tag).toBe("tt");
    const p = tree?.children.find((c) => typeof c !== "string") as XmlNode;
    expect(p.attrs.begin).toBe("1s");
    expect(p.children[0]).toBe("A & B");
  });

  test("bad input gives null", () => {
    expect(parseXml("<tt><p>unclosed")).toBeNull();
    expect(parseXml("")).toBeNull();
  });
});

describe("joinWords", () => {
  test("syllables with no space between them join to one seamless word with parts", () => {
    expect(
      joinWords([
        { time: 1, end: 1.2, text: "Hel" },
        { time: 1.2, end: 1.5, text: "lo" },
        { time: 1.5, end: 1.6, text: " " },
        { time: 1.6, end: 2, text: "world" },
      ]),
    ).toEqual([
      {
        time: 1,
        end: 1.5,
        text: "Hello",
        parts: [
          { time: 1, end: 1.2, text: "Hel" },
          { time: 1.2, end: 1.5, text: "lo" },
        ],
      },
      { time: 1.6, end: 2, text: "world" },
    ]);
  });
});

describe("parseTtml", () => {
  const sheet = `<?xml version="1.0"?>
<tt xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
  <head><metadata>
    <ttm:agent xml:id="v1" type="person"/>
    <ttm:agent xml:id="v2" type="person"/>
  </metadata></head>
  <body><div>
    <p begin="00:00:01.000" end="00:00:03.000" ttm:agent="v1">
      <span begin="00:00:01.000" end="00:00:01.200">Hel</span><span begin="00:00:01.200" end="00:00:01.500">lo</span>
      <span begin="00:00:01.600" end="00:00:02.400">there</span>
    </p>
    <p begin="00:00:04.000" end="00:00:06.000" ttm:agent="v2">
      <span begin="00:00:04.000" end="00:00:05.000">Reply</span>
      <span ttm:role="x-bg" begin="00:00:04.200" end="00:00:05.500">
        <span begin="00:00:04.200" end="00:00:05.500">ooh</span>
      </span>
    </p>
    <p begin="12.3s" end="14s">Seconds form</p>
  </div></body>
</tt>`;

  test("sets singers apart only in a real duet", () => {
    const song = (agents: string, singers: string[]) =>
      parseTtml(
        `<tt><head><metadata>${agents}</metadata></head><body>${singers
          .map((id, i) => `<p begin="${i}s" end="${i + 1}s" agent="${id}">la</p>`)
          .join("")}</body></tt>`,
      ).map((l) => l.agent);
    const v1 = `<agent id="v1" type="person"/>`, v2 = `<agent id="v2" type="person"/>`, all = `<agent id="v3" type="group"/>`;
    expect(song(v1 + v2, ["v1", "v2"])).toEqual(["first", "second"]);
    expect(song(v1 + all, ["v1", "v3"])).toEqual([undefined, undefined]);
    expect(song(v1 + all + v2, ["v1", "v3", "v2"])).toEqual(["first", "first", "second"]);
    expect(song(v1 + v2, ["v2", "v2"])).toEqual([undefined, undefined]);
  });

  test("reads words, duet agents, background vocals and clock forms", () => {
    const lines = parseTtml(sheet);
    expect(lines.length).toBe(4);
    expect(lines[0].text).toBe("Hello there");
    expect(lines[0].agent).toBe("first");
    expect(lines[0].words?.map((w) => w.text)).toEqual(["Hello", "there"]);
    expect(lines[1].text).toBe("Reply");
    expect(lines[1].agent).toBe("second");
    expect(lines[2].background).toBe(true);
    expect(lines[2].text).toBe("ooh");
    expect(lines[3].time).toBeCloseTo(12.3, 3);
    expect(lines[3].text).toBe("Seconds form");
    expect(lines[3].words).toBeUndefined();
  });

  test("walks a fake tree without DOMParser", () => {
    const tree: XmlNode = {
      tag: "tt",
      attrs: {},
      children: [
        {
          tag: "p",
          attrs: { begin: "00:01.000", end: "00:02.000" },
          children: [{ tag: "span", attrs: { begin: "00:01.000", end: "00:02.000" }, children: ["Fake"] }],
        },
      ],
    };
    expect(linesFromTtmlTree(tree)).toEqual([
      { time: 1, end: 2, text: "Fake", words: [{ time: 1, end: 2, text: "Fake" }] },
    ]);
  });

  test("a hostile sheet is capped, and a bad code point does not lose it", () => {
    expect(parseTtml(`<tt><body>${'<p begin="1s">a</p>'.repeat(3000)}</body></tt>`).length).toBe(2000);
    expect(parseTtml('<tt><p begin="1s">a &#1114112;</p></tt>').map((l) => l.text)).toEqual(["a &#1114112;"]);
  });

  test("bad input gives no lines, not an exception", () => {
    expect(parseTtml("<not ttml")).toEqual([]);
    expect(parseTtml("")).toEqual([]);
    expect(parseTtml("<tt><script>alert(1)</script></tt>")).toEqual([]);
  });
});

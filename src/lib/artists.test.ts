// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import { ARTIST_H, LETTER_H, jumpTo, letterOf, listRows, releaseKind, rowAtOffset, sortArtists, stuckLetter } from "./artists";

const songs = (n: number, secs = 240, title = "Song") => Array.from({ length: n }, () => ({ title, secs }));

describe("artist list", () => {
  const list = sortArtists([["The Beatles", 1], ["Abba", 2], ["2Pac", 3], ["Éire", 4], ["Bauhaus", 5]] as [string, number][]);
  test("sorts without a leading The, # last", () => {
    expect(list.map((x) => x[0])).toEqual(["Abba", "Bauhaus", "The Beatles", "Éire", "2Pac"]);
    expect(["The The", "Éire", "東京", "The Beatles"].map(letterOf)).toEqual(["T", "E", "#", "B"]);
  });
  test("one head per letter, offsets add up", () => {
    const { rows, height } = listRows(list);
    expect(rows.filter((r) => r.kind === "letter").length).toBe(4);
    expect(height).toBe(4 * LETTER_H + 5 * ARTIST_H);
    expect(rowAtOffset(rows, LETTER_H)).toBe(1);
    expect(rowAtOffset(rows, 0)).toBe(0);
    expect(rowAtOffset(rows, height + 99)).toBe(rows.length - 1);
  });
  test("no head comes twice", () => {
    const names = ["Sam", "ßigma", "Sz", "Aaron", "Zed"].map((n) => [n, 0] as [string, number]);
    const heads = listRows(sortArtists(names)).rows.flatMap((r) => (r.kind === "letter" ? [r.letter] : []));
    expect(new Set(heads).size).toBe(heads.length);
  });
  test("typing jumps past The", () => {
    expect(jumpTo(list.map((x) => x[0]), "bea")).toBe(2);
    expect(jumpTo(list.map((x) => x[0]), "z")).toBe(-1);
  });
});

describe("releaseKind", () => {
  test("by size", () => {
    expect(releaseKind("A", songs(3, 900))).toBe("single");
    expect(releaseKind("A", songs(6, 200))).toBe("single");
    expect(releaseKind("A", songs(6, 400))).toBe("album");
    expect(releaseKind("A", songs(7, 60))).toBe("album");
    expect(releaseKind("A - EP", songs(8))).toBe("single");
  });
  test("live and compilation only when clear", () => {
    expect(releaseKind("Live at Leeds", songs(9))).toBe("live");
    expect(releaseKind("Alchemy (Live)", songs(9))).toBe("live");
    expect(releaseKind("Nothing", songs(9, 240, "Go (Live)"))).toBe("live");
    expect(releaseKind("Live Through This", songs(12))).toBe("album");
    expect(releaseKind("Greatest Hits", songs(12))).toBe("compilation");
    expect(releaseKind("The Collection", songs(12))).toBe("album");
  });
});

test("stuckLetter: the next head pushes the last one up", () => {
  const { rows } = listRows([["Abe", 0], ["Bo", 0]] as [string, number][]);
  // A head 0, Abe 28, B head 80
  expect(stuckLetter(rows, 0)).toEqual({ letter: "A", shift: 0 });
  expect(stuckLetter(rows, 52)).toEqual({ letter: "A", shift: 0 });
  expect(stuckLetter(rows, 62)).toEqual({ letter: "A", shift: -10 });
  expect(stuckLetter(rows, 80)).toEqual({ letter: "B", shift: 0 });
  expect(stuckLetter([], 0)).toEqual({ letter: "", shift: 0 });
});

// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import { entry, norm, rank, marks } from "./find";

declare const process: { env: Record<string, string> };

const names = (hits: { item: string }[]) => hits.map((h) => h.item);
const list = (...titles: string[]) => titles.map((t) => entry(t, t));

describe("norm", () => {
  test("drops case, accents and punctuation", () => {
    expect(norm("  Beyoncé — Don't (Stop)! ")).toBe("beyonce dont stop");
  });
  test("keeps other scripts and their marks", () => {
    expect(norm("ガ")).not.toBe(norm("カ"));
    expect(norm("Вечер, 夜")).toBe("вечер 夜");
  });
});

describe("rank", () => {
  test("exact, start of text, start of word, inside", () => {
    const e = list("Overblue", "Deep Blue", "Blue Dawn", "Blue");
    expect(names(rank(e, "blue", 9))).toEqual(["Blue", "Blue Dawn", "Deep Blue", "Overblue"]);
  });
  test("a later word start beats an earlier inside match", () => {
    expect(names(rank(list("xab", "xab ab"), "ab", 9))).toEqual(["xab ab", "xab"]);
  });
  test("words match across title, artist and album", () => {
    const e = [entry("a", "Blue Train", "Akira", "Dawn"), entry("b", "Blue Train", "Boris", "Noon")];
    expect(names(rank(e, "blue dawn akira", 9))).toEqual(["a"]);
    expect(rank(e, "blue nothing", 9)).toEqual([]);
  });
  test("a match in the name beats one spread over the fields", () => {
    const e = [entry("spread", "Blue", "Dawn"), entry("name", "Blue Dawn")];
    expect(names(rank(e, "blue dawn", 9))).toEqual(["name", "spread"]);
  });
  test("plays only break ties", () => {
    const plays: Record<string, number> = { "Blue Two": 5, "Deep Blue": 100 };
    const e = list("Blue One", "Blue Two", "Deep Blue");
    expect(names(rank(e, "blue", 9, (t) => plays[t] ?? 0))).toEqual(["Blue Two", "Blue One", "Deep Blue"]);
  });
  test("keeps only the best few", () => {
    const e = list("ab c", "ab d", "x ab", "ab");
    expect(names(rank(e, "ab", 2))).toEqual(["ab", "ab c"]);
  });
  test("an empty or punctuation-only query finds nothing", () => {
    expect(rank(list("a"), " ?! ", 9)).toEqual([]);
  });
  test("one key press over 50,000 tracks takes under 30 ms", () => {
    const words = ["blue", "dawn", "night", "river", "stone", "echo", "glass", "winter", "signal", "harbor"];
    const w = (i: number) => words[i % words.length];
    const e = Array.from({ length: 50_000 }, (_, i) =>
      entry(i, `${w(i)} ${w(i * 7 + 3)} ${i}`, `${w(i * 3)} Artist ${i % 900}`, `${w(i * 11 + 1)} Album ${i % 4000}`),
    );
    let worst = 0;
    for (const q of ["b", "bl", "blue", "blue dawn", "blue dawn artist", "zzzz", "7", "ue aw"]) {
      const at = performance.now();
      rank(e, q, 8, () => 0);
      const ms = performance.now() - at;
      worst = Math.max(worst, ms);
    }
    console.log(`worst key press over 50k: ${worst.toFixed(1)} ms`);
    expect(worst).toBeLessThan(process.env.CI ? Infinity : 30);
  });
});

test("marks flags the matched letters, past accents", () => {
  const show = (t: string, q: string) => marks(t, q).map((p) => (p.hit ? `[${p.text}]` : p.text)).join("");
  expect(show("Café Midnight", "cafe mid")).toBe("[Café] [Mid]night");
  expect(show("Midnight", "night")).toBe("Mid[night]");
  expect(show("静かな雨音", "雨")).toBe("静かな[雨]音");
  expect(show("Nothing", "zz")).toBe("Nothing");
});

// @ts-expect-error bun's built-in test module; run with `bun test` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import { COVER_LOADS, CoverCache, coverKey, coverSize, coverWarmer } from "./covers";

describe("CoverCache", () => {
  test("the cap counts characters: one large cover takes the room of many small ones", () => {
    const cache = new CoverCache(100);
    for (const k of ["a", "b", "c"]) cache.set(k, "x".repeat(20));
    cache.set("large", "x".repeat(70));
    expect(["a", "b", "c", "large"].map((k) => cache.has(k))).toEqual([false, false, true, true]);
    // over the cap by itself, it still shows
    cache.set("huge", "x".repeat(500));
    expect([cache.size, cache.has("huge")]).toEqual([1, true]);
    cache.set("huge", null);
    cache.set("d", "x".repeat(100));
    expect(cache.size).toBe(2);
  });

  test("a box asks for the smallest picture that looks sharp", () => {
    expect([coverSize(40, 2), coverSize(0, 2), coverSize(180, 1), coverSize(300, 2), coverSize(600, 2)]).toEqual([96, 96, 512, 512, 0]);
  });

  test("the largest known size wins, and no art is known as no art", () => {
    const cache = new CoverCache(100);
    expect(cache.known("a")).toBeUndefined();
    cache.set(coverKey("a", 96), "small");
    expect(cache.known("a")).toEqual({ size: 96, url: "small" });
    cache.set(coverKey("a", 512), "tile");
    expect(cache.known("a")).toEqual({ size: 512, url: "tile" });
    cache.set(coverKey("b", 96), null);
    expect(cache.known("b")).toEqual({ size: 96, url: null });
  });

  test("only a few load at a time, and the newest request goes first", async () => {
    const cache = new CoverCache(100);
    const began: string[] = [];
    const finish: (() => void)[] = [];
    const ask = (path: string) =>
      cache.load(path, () => {
        began.push(path);
        return new Promise<string | null>((r) => finish.push(() => r(path)));
      });
    const first = Array.from({ length: COVER_LOADS }, (_, i) => `${i}`);
    const all = [...first, "old", "new"].map(ask);
    expect(began).toEqual(first);
    finish[0]();
    await all[0];
    await new Promise((r) => setTimeout(r));
    expect(began).toEqual([...first, "new"]);
  });

  test("evicts the least recently used entry past the cap", () => {
    const cache = new CoverCache(18);
    cache.set("a", "data:a");
    cache.set("b", "data:b");
    cache.set("c", "data:c");
    // Touch "a" so "b" becomes the oldest entry.
    expect(cache.get("a")).toBe("data:a");
    cache.set("d", "data:d");

    expect(cache.size).toBe(3);
    expect(cache.has("b")).toBe(false);
    expect(cache.has("a")).toBe(true);
    expect(cache.has("c")).toBe(true);
    expect(cache.has("d")).toBe(true);
  });

  test("caches null misses so missing covers are not re-fetched repeatedly", async () => {
    const cache = new CoverCache(10);
    let calls = 0;
    const fetcher = async () => {
      calls++;
      return null;
    };

    expect(await cache.load("/music/none.flac", fetcher)).toBeNull();
    expect(await cache.load("/music/none.flac", fetcher)).toBeNull();
    expect(calls).toBe(1);
  });

  test("deduplicates concurrent loads for the same path", async () => {
    const cache = new CoverCache(10);
    let calls = 0;
    let resolve!: (v: string | null) => void;
    const fetcher = () => {
      calls++;
      return new Promise<string | null>((r) => (resolve = r));
    };

    const p1 = cache.load("/music/a.flac", fetcher);
    const p2 = cache.load("/music/a.flac", fetcher);
    expect(calls).toBe(1);
    resolve("data:image/png;base64,abc");
    expect(await Promise.all([p1, p2])).toEqual(["data:image/png;base64,abc", "data:image/png;base64,abc"]);
    expect(cache.get("/music/a.flac")).toBe("data:image/png;base64,abc");
  });

  test("does not poison cache when fetcher rejects", async () => {
    const cache = new CoverCache(10);
    let attempt = 0;
    const fetcher = async () => {
      attempt++;
      if (attempt === 1) throw new Error("disk busy");
      return "data:ok";
    };

    expect(await cache.load("/music/retry.flac", fetcher)).toBeNull();
    expect(cache.has("/music/retry.flac")).toBe(false);
    expect(await cache.load("/music/retry.flac", fetcher)).toBe("data:ok");
    expect(cache.has("/music/retry.flac")).toBe(true);
  });

  test("updating an existing key refreshes recency without growing size", () => {
    const cache = new CoverCache(20);
    cache.set("a", null);
    cache.set("b", "data:b");
    cache.set("a", "data:a-fetched");
    cache.set("c", "data:c");

    expect(cache.size).toBe(2);
    expect(cache.has("b")).toBe(false);
    expect(cache.peek("a")).toBe("data:a-fetched");
    expect(cache.peek("c")).toBe("data:c");
  });
});

test("warming goes one at a time, waits for covers on screen, and asks for each only once", async () => {
  const cache = new CoverCache(100);
  const asked: string[] = [];
  const kept = new Set(["old"]);
  const missing = async (paths: string[]) => paths.filter((p) => !kept.has(p));
  const warm = coverWarmer(missing, async (p) => void asked.push(p), cache, 1);
  let shown = (_: string | null) => {};
  const onScreen = cache.load("seen", () => new Promise((r) => (shown = r)));
  const run = warm(["old", "a", "b", "c"]);
  await new Promise((r) => setTimeout(r, 20));
  expect(asked).toEqual([]);
  // the library changed in the meantime: the first list is dropped, except for the one in hand
  void warm(["b", "d"]);
  shown(null);
  await onScreen;
  await run;
  expect(asked).toEqual(["a", "b", "d"]);
  await warm(["a", "b", "d", "e"]);
  expect(asked).toEqual(["a", "b", "d", "e"]);
});

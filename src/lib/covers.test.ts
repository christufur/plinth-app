// @ts-expect-error bun's built-in test module; run with `bun test` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import { COVER_CACHE_LIMIT, CoverCache } from "./covers";

describe("CoverCache", () => {
  test("exports a bounded default limit", () => {
    expect(COVER_CACHE_LIMIT).toBeGreaterThan(0);
    expect(COVER_CACHE_LIMIT).toBeLessThanOrEqual(300);
  });

  test("evicts the least recently used entry past the cap", () => {
    const cache = new CoverCache(3);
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
    const cache = new CoverCache(2);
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

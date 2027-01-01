// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { expect, test } from "bun:test";
import { endedLate, fromOtherEngine, inSource, listInSource } from "./source";
import type { Track } from "./library.svelte";

test("inSource splits Apple Music songs from files", () => {
  const list = [{ path: "apple:00ff" }, { path: "/music/apple:1.mp3" }] as Track[];
  expect(inSource(list, "all")).toBe(list);
  expect(inSource(list, "apple")).toEqual([list[0]]);
  expect(inSource(list, "files")).toEqual([list[1]]);
});

test("late reports about the song before are told apart", () => {
  expect(fromOtherEngine("/a.mp3", "apple:00ff")).toBe(true);
  expect(fromOtherEngine("apple:00ff", "/a.mp3")).toBe(true);
  expect(fromOtherEngine("/b.mp3", "/a.mp3")).toBe(false);
  expect(fromOtherEngine("/a.mp3", null)).toBe(false);

  expect(endedLate("/a.mp3", "/a.mp3", null)).toBe(false);
  // the pick came first, then the end of the old song
  expect(endedLate("/a.mp3", "/b.mp3", null)).toBe(true);
  // a hand-over beat a change of the queue: the song really played, so its end counts
  expect(endedLate("/c.mp3", "/b.mp3", "/c.mp3")).toBe(false);
  expect(endedLate(null, "/b.mp3", null)).toBe(false);
});

test("inSource drops extra playlist-only songs in every source mode", () => {
  const libApple = { path: "apple:00ff" } as Track;
  const localFile = { path: "/music/a.mp3" } as Track;
  const extraApple = { path: "apple:11aa", extra: true } as Track;
  const mixed = [libApple, localFile, extraApple];

  expect(inSource(mixed, "all")).toEqual([libApple, localFile]);
  expect(inSource(mixed, "apple")).toEqual([libApple]);
  expect(inSource(mixed, "files")).toEqual([localFile]);
});

test("a list shows with a source only if it has something for it", () => {
  const mix = { tracks: ["/a.mp3", "apple:00ff"] };
  for (const s of ["all", "apple", "files"] as const) expect(listInSource(mix, s)).toBe(true);
  expect(listInSource({ tracks: ["/a.mp3"] }, "apple")).toBe(false);
  expect(listInSource({ tracks: ["apple:00ff"], readonly: true }, "files")).toBe(false);
  // a new list of the user must not vanish at once; an empty one from Apple Music may
  expect(listInSource({ tracks: [] }, "files")).toBe(true);
  expect(listInSource({ tracks: [], readonly: true }, "files")).toBe(false);
  expect(listInSource({ tracks: [], rules: {} }, "apple")).toBe(true);
});

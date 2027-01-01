// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { expect, test } from "bun:test";
import { inSource } from "./source";
import type { Track } from "./library.svelte";

test("inSource splits Apple Music songs from files", () => {
  const list = [{ path: "apple:00ff" }, { path: "/music/apple:1.mp3" }] as Track[];
  expect(inSource(list, "all")).toBe(list);
  expect(inSource(list, "apple")).toEqual([list[0]]);
  expect(inSource(list, "files")).toEqual([list[1]]);
});

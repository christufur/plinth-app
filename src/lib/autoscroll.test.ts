// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { expect, test } from "bun:test";
import { edgeSpeed } from "./autoscroll";

test("edgeSpeed: still in the middle, faster near and past an edge", () => {
  expect(edgeSpeed(300, 100, 500)).toBe(0);
  expect(edgeSpeed(100, 100, 500)).toBe(-16);
  expect(edgeSpeed(40, 100, 500)).toBe(-16);
  expect(edgeSpeed(500, 100, 500)).toBe(16);
  expect(edgeSpeed(128, 100, 500)).toBe(-8);
  expect(edgeSpeed(472, 100, 500)).toBe(8);
  // a short box: the zone shrinks, so its middle still rests
  expect(edgeSpeed(140, 100, 180)).toBe(0);
  expect(edgeSpeed(0, 0, 0)).toBe(0);
});

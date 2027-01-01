// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { expect, test } from "bun:test";
import { BINS, VISUALIZER_KEY, band, follow, setVisualizerEnabled, smooth, visualizerEnabled } from "./visualizer";

const full = new Array(BINS).fill(255);
const zero = new Array(BINS).fill(0);

test("levels rise fast and fall slowly, then reach nothing", () => {
  const shown = new Float32Array(BINS);
  expect(follow(shown, full, 50)).toBeGreaterThan(0.6);
  const top = shown[0];
  expect(follow(shown, zero, 50)).toBeGreaterThan(top * 0.8);
  expect(follow(shown, zero, 5000)).toBeLessThan(0.001);
});

test("spatial smoothing spreads a single peak and preserves silence and full level", () => {
  const src = new Float32Array(BINS);
  const dst = new Float32Array(BINS);
  const tmp = new Float32Array(BINS);
  smooth(src, dst, tmp);
  expect(Math.max(...dst)).toBe(0);

  src[8] = 1;
  smooth(src, dst, tmp);
  expect(dst[8]).toBeLessThan(0.5);
  expect(dst[7]).toBeGreaterThan(0.15);
  expect(dst[9]).toBeGreaterThan(0.15);

  src.fill(1);
  smooth(src, dst, tmp);
  expect(Math.min(...dst)).toBeCloseTo(1, 5);
  expect(band(dst, 0, 4)).toBeCloseTo(1, 5);
});

test("single visualizer switch starts off and persists", () => {
  const map = new Map<string, string>();
  const store = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
  expect(visualizerEnabled(VISUALIZER_KEY, store)).toBe(false);
  setVisualizerEnabled(VISUALIZER_KEY, true, store);
  expect(visualizerEnabled(VISUALIZER_KEY, store)).toBe(true);
  setVisualizerEnabled(VISUALIZER_KEY, false, store);
  expect(visualizerEnabled(VISUALIZER_KEY, store)).toBe(false);
});

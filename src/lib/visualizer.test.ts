// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { expect, test } from "bun:test";
import { BINS, VISUALIZER_KEY, VISUALIZER_MINI_KEY, bass, follow, pickColours, setVisualizerEnabled, visualizerEnabled } from "./visualizer";

const full = new Array(BINS).fill(255);
const zero = new Array(BINS).fill(0);

test("levels rise fast and fall slowly, then reach nothing", () => {
  const shown = new Float32Array(BINS);
  expect(follow(shown, full, 50)).toBeGreaterThan(0.6);
  const top = shown[0];
  expect(follow(shown, zero, 50)).toBeGreaterThan(top * 0.8);
  expect(follow(shown, zero, 5000)).toBeLessThan(0.001);
});

test("bass reads the low bins only", () => {
  const shown = new Float32Array(BINS);
  shown.fill(1, 6);
  expect(bass(shown)).toBe(0);
  shown.fill(1, 0, 6);
  expect(bass(shown)).toBe(1);
});

test("colours come from the cover and differ", () => {
  const [a, b, c] = pickColours([...Array(20).fill([220, 30, 40]), ...Array(10).fill([20, 140, 200])]);
  expect(a[0]).toBeGreaterThan(a[2]);
  expect(b[2]).toBeGreaterThan(b[0]);
  expect(new Set([a, b, c].map(String)).size).toBe(3);
});

test("grey, black, white and missing covers still give three soft colours", () => {
  for (const samples of [[], Array(64).fill([128, 128, 128]), Array(64).fill([0, 0, 0]), Array(64).fill([255, 255, 255])]) {
    const colours = pickColours(samples);
    expect(new Set(colours.map(String)).size).toBe(3);
    for (const [r, g, b] of colours) expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(90);
  }
});

test("both switches start off and stay apart", () => {
  const map = new Map<string, string>();
  const store = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
  expect(visualizerEnabled(VISUALIZER_KEY, store)).toBe(false);
  setVisualizerEnabled(VISUALIZER_MINI_KEY, true, store);
  expect(visualizerEnabled(VISUALIZER_MINI_KEY, store)).toBe(true);
  expect(visualizerEnabled(VISUALIZER_KEY, store)).toBe(false);
});

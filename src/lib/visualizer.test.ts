// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { expect, test } from "bun:test";
import { BINS, Pulse, VISUALIZER_KEY, VISUALIZER_MINI_KEY, follow, setVisualizerEnabled, visualizerEnabled } from "./visualizer";

const full = new Array(BINS).fill(255);
const zero = new Array(BINS).fill(0);

test("levels rise fast and fall slowly, then reach nothing", () => {
  const shown = new Float32Array(BINS);
  expect(follow(shown, full, 50)).toBeGreaterThan(0.6);
  const top = shown[0];
  expect(follow(shown, zero, 50)).toBeGreaterThan(top * 0.8);
  expect(follow(shown, zero, 5000)).toBeLessThan(0.001);
});

// a level for all low bands at each 16 ms frame; returns the ring as it leaves the middle
function feed(low: (frame: number) => number, frames: number) {
  const pulse = new Pulse();
  const levels = new Float32Array(BINS);
  const out: number[] = [];
  for (let i = 0; i < frames; i++) {
    levels.fill(low(i), 0, 6);
    pulse.step(levels, 26);
    out.push(pulse.ring[0]);
  }
  return out;
}
const rings = (out: number[]) => out.filter((v, i) => v > 0.2 && !(out[i - 1] > 0.2)).length;

test("one beat gives one ring", () => {
  const out = feed((i) => (i >= 20 && i < 25 ? 0.9 : 0.2), 80);
  expect(rings(out)).toBe(1);
  expect(out[79]).toBeLessThan(0.01);
});

test("a held bass gives no ring", () => {
  expect(Math.max(...feed(() => 0.9, 80))).toBe(0);
});

test("silence gives zeros", () => {
  expect(Math.max(...feed(() => 0, 80))).toBe(0);
});

test("both switches start off and stay apart", () => {
  const map = new Map<string, string>();
  const store = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
  expect(visualizerEnabled(VISUALIZER_KEY, store)).toBe(false);
  setVisualizerEnabled(VISUALIZER_MINI_KEY, true, store);
  expect(visualizerEnabled(VISUALIZER_MINI_KEY, store)).toBe(true);
  expect(visualizerEnabled(VISUALIZER_KEY, store)).toBe(false);
});

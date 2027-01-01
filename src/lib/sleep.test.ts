// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import { newTimer, tickSleep, type Timer } from "./sleep";

const start = newTimer(15, 0);
const end = start.until;
const run = (t: Timer, ms: number, volume: number, playing = true) => tickSleep(t, end - ms, volume, playing);

describe("sleep timer", () => {
  test("does nothing before the last 10 seconds", () => {
    expect(run(start, 10_001, 0.8)).toEqual({ timer: start });
  });
  test("fades, pauses and puts the volume back", () => {
    const a = run(start, 5_000, 0.8);
    expect(a.volume).toBeCloseTo(0.4);
    const b = run(a.timer!, 0, a.volume!);
    expect(b).toEqual({ timer: null, pause: true, volume: 0.8 });
  });
  test("a volume change in the fade is kept, and it still pauses", () => {
    const a = run(start, 5_000, 0.8);
    const b = run(a.timer!, 4_000, 0.9);
    expect(b.volume).toBeUndefined();
    expect(run(b.timer!, 0, 0.9)).toEqual({ timer: null, pause: true, volume: undefined });
  });
  test("a pause in the fade ends the timer and restores the level", () => {
    const a = run(start, 5_000, 0.8);
    expect(run(a.timer!, 4_000, a.volume!, false)).toEqual({ timer: null, volume: 0.8 });
  });
  test("a computer that slept through the end pauses at once, volume untouched", () => {
    expect(tickSleep(start, end + 3_600_000, 0.8, true)).toEqual({ timer: null, pause: true, volume: undefined });
  });
  test("pausing early keeps the timer; it ends quietly", () => {
    expect(run(start, 60_000, 0.8, false)).toEqual({ timer: start });
    expect(run(start, -1, 0.8, false)).toEqual({ timer: null, volume: undefined });
  });
});

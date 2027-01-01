// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import {
  SEEK_SETTLE_MS,
  clampTime,
  clampTooltipX,
  percentOf,
  resolveSeekPos,
  stepKey,
  timeFromPointer,
} from "./seek";

describe("clampTime", () => {
  test("clamps inside [0, duration] and guards invalid values", () => {
    expect(clampTime(-5, 200)).toBe(0);
    expect(clampTime(250, 200)).toBe(200);
    expect(clampTime(42.5, 200)).toBe(42.5);
    expect(clampTime(10, 0)).toBe(0);
    expect(clampTime(Number.NaN, 200)).toBe(0);
  });
});

describe("timeFromPointer", () => {
  test("maps pointer X across the rail and clamps outside bounds", () => {
    expect(timeFromPointer(150, 100, 200, 100)).toBe(25);
    expect(timeFromPointer(50, 100, 200, 100)).toBe(0);
    expect(timeFromPointer(400, 100, 200, 100)).toBe(100);
    expect(timeFromPointer(150, 100, 0, 100)).toBe(0);
  });
});

describe("percentOf", () => {
  test("returns percentage clamped to [0, 100]", () => {
    expect(percentOf(60, 240)).toBe(25);
    expect(percentOf(0, 0)).toBe(0);
    expect(percentOf(300, 240)).toBe(100);
  });
});

describe("stepKey", () => {
  test("steps 5s on arrows, 15s on shift+arrow or page keys, and jumps on Home/End", () => {
    expect(stepKey("ArrowRight", false, 30, 180)).toBe(35);
    expect(stepKey("ArrowLeft", false, 30, 180)).toBe(25);
    expect(stepKey("ArrowUp", false, 30, 180)).toBe(35);
    expect(stepKey("ArrowDown", false, 30, 180)).toBe(25);
    expect(stepKey("ArrowRight", true, 30, 180)).toBe(45);
    expect(stepKey("ArrowLeft", true, 30, 180)).toBe(15);
    expect(stepKey("PageUp", false, 30, 180)).toBe(45);
    expect(stepKey("PageDown", false, 10, 180)).toBe(0);
    expect(stepKey("Home", false, 90, 180)).toBe(0);
    expect(stepKey("End", false, 90, 180)).toBe(180);
    expect(stepKey("Enter", false, 90, 180)).toBeNull();
    expect(stepKey("ArrowRight", false, 0, 0)).toBeNull();
  });
});

describe("resolveSeekPos", () => {
  test("holds optimistic target when a stale tick arrives right after release", () => {
    const pending = { target: 120, until: 1000 + SEEK_SETTLE_MS };
    const stale = resolveSeekPos(42.3, false, 0, pending, 1100);
    expect(stale.shown).toBe(120);
    expect(stale.pending).toEqual(pending);
  });

  test("clears pending lock as soon as the backend confirms near the target", () => {
    const pending = { target: 120, until: 1000 + SEEK_SETTLE_MS };
    const confirmed = resolveSeekPos(120.4, false, 0, pending, 1150);
    expect(confirmed.shown).toBe(120.4);
    expect(confirmed.pending).toBeNull();
  });

  test("clears pending lock once the settle window expires", () => {
    const pending = { target: 120, until: 1000 + SEEK_SETTLE_MS };
    const expired = resolveSeekPos(42.3, false, 0, pending, 1000 + SEEK_SETTLE_MS);
    expect(expired.shown).toBe(42.3);
    expect(expired.pending).toBeNull();
  });

  test("always shows live scrub position while dragging", () => {
    const res = resolveSeekPos(42.3, true, 88.5, null, 1000);
    expect(res.shown).toBe(88.5);
  });
});

describe("clampTooltipX", () => {
  test("keeps tooltip centered within the rail bounds", () => {
    expect(clampTooltipX(0, 300, 24)).toBe(24);
    expect(clampTooltipX(300, 300, 24)).toBe(276);
    expect(clampTooltipX(150, 300, 24)).toBe(150);
    expect(clampTooltipX(10, 30, 24)).toBe(15);
  });
});

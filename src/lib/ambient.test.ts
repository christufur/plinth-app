// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import {
  contrastRatio,
  mix,
  parseCssColor,
  saturate,
  scrimStrength,
  tintForTheme,
  type Rgb,
} from "./ambient";

const white: Rgb = [255, 255, 255];
const black: Rgb = [0, 0, 0];
const neon: Rgb = [57, 255, 20];
const darkText: Rgb = [240, 240, 240];
const lightText: Rgb = [17, 19, 21];
const darkScrim: Rgb = [18, 18, 18];
const lightScrim: Rgb = [255, 255, 255];
const darkMuted: Rgb = [178, 178, 178];
const lightMuted: Rgb = [78, 83, 90];
const darkFaint: Rgb = [143, 143, 143];
const lightFaint: Rgb = [98, 103, 111];

function assertReadable(samples: Rgb[], inks: Rgb[], scrim: Rgb) {
  const s = scrimStrength(samples, inks, scrim);
  expect(s).toBeGreaterThanOrEqual(0);
  expect(s).toBeLessThanOrEqual(1);
  for (const sample of samples) {
    const bg = mix(sample, scrim, s);
    for (const ink of inks) {
      expect(contrastRatio(ink, bg)).toBeGreaterThanOrEqual(4.5);
    }
  }
}

describe("parseCssColor", () => {
  test("reads hex and rgb", () => {
    expect(parseCssColor("#fff")).toEqual([255, 255, 255]);
    expect(parseCssColor("#121212")).toEqual([18, 18, 18]);
    expect(parseCssColor("rgb(1, 2, 3)")).toEqual([1, 2, 3]);
    expect(parseCssColor("color(srgb 1 0 0.2)")).toEqual([255, 0, 51]);
  });
});

test("saturate leaves greys alone and pushes colours apart", () => {
  expect(saturate([90, 90, 90]).map(Math.round)).toEqual([90, 90, 90]);
  const [r, g] = saturate([200, 100, 100]);
  expect(r).toBeGreaterThan(200);
  expect(g).toBeLessThan(100);
});

describe("scrimStrength", () => {
  test("dark theme holds 4.5:1 on white, black and neon covers", () => {
    const inks = [darkText, darkMuted, darkFaint];
    assertReadable([white], inks, darkScrim);
    assertReadable([black], inks, darkScrim);
    assertReadable([neon], inks, darkScrim);
    assertReadable([white, black, neon], inks, darkScrim);
  });

  test("light theme holds 4.5:1 on white, black and neon covers", () => {
    const inks = [lightText, lightMuted, lightFaint];
    const samples = tintForTheme([white, black, neon], true);
    assertReadable(samples, inks, lightScrim);
    assertReadable(tintForTheme([white], true), inks, lightScrim);
    assertReadable(tintForTheme([neon], true), inks, lightScrim);
  });

  test("a cover that already contrasts needs little scrim", () => {
    expect(scrimStrength([black], [darkText], darkScrim)).toBeLessThan(0.2);
  });
});

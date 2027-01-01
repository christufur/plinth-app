// @ts-expect-error bun's built-in test module; run with `bun test` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import builtinIndex from "../../themes/index.json";
import { contrastRatio, parseCssColor, type Rgb } from "./ambient";
import { dominantColor, heroTitleSize, rgbCss, safeWashColor } from "./wash";

describe("heroTitleSize", () => {
  test("scales down for long and very long titles", () => {
    expect(heroTitleSize("Violet Static")).toBe("normal");
    expect(heroTitleSize("A Somewhat Longer Album Title Here")).toBe("long");
    expect(
      heroTitleSize(
        "The Extremely Long Album Title That Keeps Going Past Forty-Eight Characters Without Stopping",
      ),
    ).toBe("very-long");
  });
});

describe("dominantColor", () => {
  test("returns null for empty or fully transparent pixel buffers", () => {
    expect(dominantColor([])).toBeNull();
    expect(dominantColor([255, 0, 0, 0, 0, 255, 0, 10])).toBeNull();
  });

  test("prefers vivid cover colour over grey border pixels", () => {
    const pixels = [
      40, 40, 40, 255,
      40, 40, 40, 255,
      200, 30, 140, 255,
      200, 30, 140, 255,
    ];
    const c = dominantColor(pixels);
    expect(c).not.toBeNull();
    expect(c![0]).toBeGreaterThan(150);
    expect(c![2]).toBeGreaterThan(100);
  });
});

describe("safeWashColor", () => {
  const covers: Rgb[] = [
    [255, 255, 255],
    [0, 0, 0],
    [224, 69, 123],
    [57, 255, 20],
    [255, 220, 40],
    [90, 40, 180],
  ];

  test("keeps text, muted, and accent at >= 4.5:1 across every built-in theme in light and dark", () => {
    for (const theme of builtinIndex.themes) {
      for (const mode of ["light", "dark"] as const) {
        const ground = parseCssColor(theme.colors.ground[mode])!;
        const inks = [
          parseCssColor(theme.colors.text[mode])!,
          parseCssColor(theme.colors.muted[mode])!,
          parseCssColor(theme.colors.accent[mode])!,
        ];
        for (const cover of covers) {
          const wash = safeWashColor(cover, inks, ground, mode === "light");
          for (const ink of inks) {
            expect(contrastRatio(ink, wash)).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }
  });

  test("formats rgb CSS string cleanly", () => {
    expect(rgbCss([59.4, 31.6, 77.1])).toBe("rgb(59 32 77)");
  });
});

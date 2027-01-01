// @ts-expect-error bun's built-in test module; run with `bun test` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import builtinIndex from "../../themes/index.json";
import { parseTheme, type Theme } from "./themes";
import {
  EQ_BANDS,
  EQ_PRESETS,
  KEYBOARD_SHORTCUTS,
  REPLAYGAIN_MODES,
  buildContrastWarning,
  clampDb,
  defaultEqState,
  errorMessage,
  failingContrast,
  filterThemes,
  formatDb,
  matchEqPreset,
  normalizeGains,
  recommendedPreamp,
  themeStatus,
  themeStyleAttr,
} from "./settings";

// a fixed few: a new theme in the gallery must not change what these searches find
const BUILTIN: Theme[] = builtinIndex.themes.map((t) => parseTheme(t)).filter((t) => ["plinth", "petal", "vellum", "walnut"].includes(t.id));
const PLINTH = BUILTIN.find((t) => t.id === "plinth")!;

describe("theme helpers", () => {
  test("filterThemes matches by name, author, description, id, and tag", () => {
    expect(filterThemes(BUILTIN, "vellum", null).map((t) => t.id)).toEqual(["vellum"]);
    expect(filterThemes(BUILTIN, "terracotta", null).map((t) => t.id)).toEqual(["vellum"]);
    expect(filterThemes(BUILTIN, "retro", null).map((t) => t.id)).toEqual(["walnut"]);
    expect(filterThemes(BUILTIN, "", "warm").map((t) => t.id)).toEqual(["petal", "vellum", "walnut"]);
    expect(filterThemes(BUILTIN, "petal", "warm").map((t) => t.id)).toEqual(["petal"]);
    expect(filterThemes(BUILTIN, "vellum", "cool")).toEqual([]);
  });

  test("themeStatus detects installed, built-in, and updatable versions", () => {
    const customV1: Theme = { ...structuredClone(PLINTH), id: "nordic", name: "Nordic", version: "1.0.0" };
    const customV2: Theme = { ...customV1, version: "1.2.0" };
    const customV0: Theme = { ...customV1, version: "0.9.0" };
    const isBuiltin = (id: string) => id === "plinth";

    expect(themeStatus(PLINTH, [PLINTH, customV1], isBuiltin)).toEqual({
      installed: true,
      builtin: true,
      updatable: false,
      installedVersion: PLINTH.version,
    });

    // built-in themes cannot be overwritten by gallery updates
    const newerBuiltin: Theme = { ...PLINTH, version: "2.0.0" };
    expect(themeStatus(newerBuiltin, [PLINTH], isBuiltin).updatable).toBe(false);

    expect(themeStatus(customV2, [PLINTH, customV1], isBuiltin)).toEqual({
      installed: true,
      builtin: false,
      updatable: true,
      installedVersion: "1.0.0",
    });
    expect(themeStatus(customV0, [PLINTH, customV1], isBuiltin).updatable).toBe(false);
    expect(themeStatus(customV1, [PLINTH], isBuiltin)).toEqual({
      installed: false,
      builtin: false,
      updatable: false,
      installedVersion: null,
    });
  });

  test("themeStyleAttr renders cssVars and optional color-scheme", () => {
    const attr = themeStyleAttr(PLINTH, "dark");
    expect(attr).toContain("--ground:light-dark(#ffffff, #121212)");
    expect(attr).toContain("--accent:light-dark(#005ec4, #3399ff)");
    expect(attr).toContain("--font:system-ui, -apple-system, sans-serif");
    expect(attr).toContain("color-scheme:dark");
  });

  test("buildContrastWarning returns null for valid themes and names failing pairs otherwise", () => {
    expect(failingContrast(PLINTH)).toEqual([]);
    expect(buildContrastWarning(PLINTH)).toBeNull();

    const broken: Theme = structuredClone(PLINTH);
    broken.name = "Low Ink";
    broken.colors.text.light = "#eeeeee";
    broken.colors.muted.dark = "#181818";

    const warn = buildContrastWarning(broken);
    expect(warn).not.toBeNull();
    expect(warn!.themeName).toBe("Low Ink");
    expect(warn!.count).toBeGreaterThanOrEqual(2);
    expect(warn!.pairs.some((p) => p.includes("text on ground (light"))).toBe(true);
    expect(warn!.pairs.some((p) => p.includes("muted on ground (dark"))).toBe(true);

    const capped = buildContrastWarning(broken, 1);
    expect(capped!.pairs).toHaveLength(1);
    expect(capped!.more).toBe(warn!.count - 1);
  });
});

describe("sound helpers", () => {
  test("clampDb clamps to -12..12 in 0.5 dB steps and removes -0", () => {
    expect(clampDb(20)).toBe(12);
    expect(clampDb(-25)).toBe(-12);
    expect(clampDb(3.26)).toBe(3.5);
    expect(clampDb(-0)).toBe(0);
    expect(Object.is(clampDb(-0), 0)).toBe(true);
    expect(clampDb(Number.NaN)).toBe(0);
  });

  test("normalizeGains returns 10 clamped bands", () => {
    expect(normalizeGains([15, -14, 1.2])).toEqual([12, -12, 1, 0, 0, 0, 0, 0, 0, 0]);
    expect(defaultEqState().gains).toHaveLength(EQ_BANDS.length);
  });

  test("recommendedPreamp offsets the highest point of all bands together", () => {
    expect(recommendedPreamp([0, 0, 0])).toBe(0);
    expect(recommendedPreamp([-4, -2, 0])).toBe(0);
    expect(recommendedPreamp([0, 0, 0, 0, 0, 6])).toBe(-6);
    // overlapping bands go above the largest slider
    expect(recommendedPreamp(EQ_PRESETS.find((p) => p.id === "vocal")!.gains)).toBe(-5.5);
    expect(recommendedPreamp(EQ_BANDS.map(() => 12))).toBe(-18.5);
    expect(formatDb(-18.5)).toBe("-18.5 dB");
  });

  test("matchEqPreset identifies exact preset curves", () => {
    for (const preset of EQ_PRESETS) {
      expect(matchEqPreset(preset.gains)).toBe(preset.id);
    }
    expect(matchEqPreset([1, 0, 0, 0, 0, 0, 0, 0, 0, 0])).toBeNull();
  });

  test("formatDb formats standard and compact values", () => {
    expect(formatDb(0)).toBe("0.0 dB");
    expect(formatDb(4.5)).toBe("+4.5 dB");
    expect(formatDb(-3)).toBe("-3.0 dB");
    expect(formatDb(0, true)).toBe("0");
    expect(formatDb(4, true)).toBe("+4");
    expect(formatDb(-3.5, true)).toBe("-3.5");
  });

  test("replaygain modes and keyboard shortcuts cover required entries", () => {
    expect(REPLAYGAIN_MODES.map((m) => m.id)).toEqual(["off", "track", "album"]);
    expect(KEYBOARD_SHORTCUTS.some((s) => s.keys.includes("Ctrl/⌘+Shift+0"))).toBe(true);
    expect(KEYBOARD_SHORTCUTS.some((s) => s.keys.includes("Space"))).toBe(true);
  });

  test("errorMessage handles strings, Errors, and unknown values", () => {
    expect(errorMessage("Device busy", "Fallback")).toBe("Device busy");
    expect(errorMessage(new Error("Command failed"), "Fallback")).toBe("Command failed");
    expect(errorMessage("", "Fallback")).toBe("Fallback");
    expect(errorMessage(null, "Fallback")).toBe("Fallback");
  });
});

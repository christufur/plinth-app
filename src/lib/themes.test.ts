// @ts-expect-error bun's built-in test module; run with `bun test` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
// @ts-expect-error node built-in for reading themes/ in tests (no @types/node installed)
import { readdirSync, readFileSync } from "node:fs";
// @ts-expect-error node built-in for resolving paths in tests (no @types/node installed)
import { basename, join } from "node:path";
// @ts-expect-error node built-in for cross-platform file URL paths (no @types/node installed)
import { fileURLToPath } from "node:url";
import { cmpVersion, contrast, cssVars, FONTS, FONT_LABEL, FONT_VAR, fontVars, isFontChoice, parseTheme, type Theme } from "./themes";
import { buildIndex } from "../../scripts/themes";

const THEMES_DIR = fileURLToPath(new URL("../../themes", import.meta.url));
const readJson = (file: string) => JSON.parse(readFileSync(join(THEMES_DIR, file), "utf8")) as unknown;
const plinth = (): Record<string, unknown> => structuredClone(readJson("plinth.json") as Record<string, unknown>);

describe("parseTheme", () => {
  test("parses the default theme and fills optional defaults", () => {
    const raw = plinth();
    delete raw.radius;
    delete raw.density;
    delete raw.font;
    delete raw.display;
    delete raw.description;
    delete raw.tags;
    const t = parseTheme(raw);
    expect(t.id).toBe("plinth");
    expect(t.radius).toBe("soft");
    expect(t.density).toBe("normal");
    expect(t.font).toBe("system");
    expect(t.display).toBe("system");
    expect(t.colors.ground).toEqual({ light: "#ffffff", dark: "#121212" });
  });

  test("defaults display to font for old theme files without display", () => {
    const raw = plinth();
    raw.font = "serif";
    delete raw.display;
    const t = parseTheme(raw);
    expect(t.font).toBe("serif");
    expect(t.display).toBe("serif");
  });

  test("accepts all bundled and legacy font names for font and display", () => {
    for (const f of FONTS) {
      const t = parseTheme({ ...plinth(), font: f, display: f });
      expect(t.font).toBe(f);
      expect(t.display).toBe(f);
      expect(FONT_LABEL[f].length).toBeGreaterThan(0);
      expect(FONT_VAR[f]).toMatch(/(sans-serif|serif|monospace)$/);
      expect(FONT_VAR[f]).not.toMatch(/url\(/i);
    }
    expect(isFontChoice("bricolage")).toBe(true);
    expect(isFontChoice("evil")).toBe(false);
    expect(isFontChoice(null)).toBe(false);
  });

  test("normalizes hex colours to lowercase and drops $schema", () => {
    const raw = plinth();
    raw.$schema = "https://example.com/theme.schema.json";
    (raw.colors as Record<string, { light: string; dark: string }>).accent = { light: "#0066CC", dark: "#0088FF" };
    const t = parseTheme(raw);
    expect(t.colors.accent).toEqual({ light: "#0066cc", dark: "#0088ff" });
    expect("$schema" in t).toBe(false);
  });

  test("returns a fresh object decoupled from the input", () => {
    const raw = plinth();
    const t = parseTheme(raw);
    (raw.colors as Record<string, { light: string; dark: string }>).ground.light = "#000000";
    expect(t.colors.ground.light).toBe("#ffffff");
  });

  test("rejects unknown keys at root, colors, and pair level", () => {
    expect(() => parseTheme({ ...plinth(), css: "body{color:red}" })).toThrow(/Unknown key "css"/);
    const badColor = plinth();
    (badColor.colors as Record<string, unknown>).extra = { light: "#ffffff", dark: "#000000" };
    expect(() => parseTheme(badColor)).toThrow(/Unknown key "extra"/);
    const badPair = plinth();
    (badPair.colors as Record<string, Record<string, unknown>>).ground.alpha = 0.5;
    expect(() => parseTheme(badPair)).toThrow(/Unknown key "alpha"/);
  });

  test("rejects CSS injection, url(), named colours, and short/alpha hex", () => {
    for (const bad of ["url(https://evil.example/x)", "red", "#fff", "#ffffff80", "#121212; background:url(x)"]) {
      const raw = plinth();
      (raw.colors as Record<string, { light: string; dark: string }>).ground.light = bad;
      expect(() => parseTheme(raw)).toThrow(/6-digit hex/);
    }
  });

  test("rejects wrong choices, bad ids, bad versions, and over-long text", () => {
    expect(() => parseTheme({ ...plinth(), format: 2 })).toThrow(/format/);
    expect(() => parseTheme({ ...plinth(), id: "../evil" })).toThrow(/id/);
    expect(() => parseTheme({ ...plinth(), id: "Bad_ID" })).toThrow(/id/);
    expect(() => parseTheme({ ...plinth(), name: " ".repeat(5) })).toThrow(/name/);
    expect(() => parseTheme({ ...plinth(), name: "x".repeat(41) })).toThrow(/40 characters/);
    expect(() => parseTheme({ ...plinth(), description: "x".repeat(141) })).toThrow(/140 characters/);
    expect(() => parseTheme({ ...plinth(), version: "1.0" })).toThrow(/version/);
    expect(() => parseTheme({ ...plinth(), license: "GPL-3.0" })).toThrow(/license/);
    expect(() => parseTheme({ ...plinth(), radius: "pill" })).toThrow(/radius/);
    expect(() => parseTheme({ ...plinth(), density: "tiny" })).toThrow(/density/);
    expect(() => parseTheme({ ...plinth(), font: "https://evil.example/font.woff2" })).toThrow(/font/);
    expect(() => parseTheme({ ...plinth(), display: "Comic Sans; color: red" })).toThrow(/display/);
    expect(() => parseTheme({ ...plinth(), tags: ["warm", "warm"] })).toThrow(/Duplicate tag/);
    expect(() => parseTheme({ ...plinth(), tags: ["unknown"] })).toThrow(/Unknown tag/);
  });

  test("rejects missing colour tokens and non-objects", () => {
    const raw = plinth();
    delete (raw.colors as Record<string, unknown>).overlay;
    expect(() => parseTheme(raw)).toThrow(/colors\.overlay/);
    expect(() => parseTheme(null)).toThrow(/JSON object/);
    expect(() => parseTheme([])).toThrow(/JSON object/);
  });
});

describe("contrast", () => {
  test("returns 36 checks and passes for default plinth", () => {
    const t = parseTheme(plinth());
    const checks = contrast(t);
    expect(checks).toHaveLength(36);
    expect(checks.every((c) => c.ok)).toBe(true);
  });

  test("fails when text colour matches ground", () => {
    const raw = plinth();
    (raw.colors as Record<string, { light: string; dark: string }>).text.light = "#ffffff";
    const checks = contrast(parseTheme(raw));
    expect(checks.some((c) => !c.ok && c.mode === "light" && c.pair === "text on ground")).toBe(true);
  });
});

describe("cssVars", () => {
  test("maps colours to light-dark() and sets radius, density, and font", () => {
    const t = parseTheme(plinth());
    const vars = cssVars(t);
    expect(vars["--ground"]).toBe("light-dark(#ffffff, #121212)");
    expect(vars["--overlay"]).toBe("light-dark(#ffffff, #242424)");
    expect(vars["--on-primary"]).toBe("light-dark(#ffffff, #111315)");
    expect(vars["--radius-small"]).toBe("4px");
    expect(vars["--radius-control"]).toBe("6px");
    expect(vars["--radius-row"]).toBe("8px");
    expect(vars["--radius-dialog"]).toBe("16px");
    expect(vars["--radius-pill"]).toBe("999px");
    expect(vars["--row-h"]).toBe("36px");
    expect(vars["--pad"]).toBe("28px");
    expect(vars["--font"]).toBe("system-ui, -apple-system, sans-serif");
    expect(vars["--font-display"]).toBe('"Bricolage Grotesque", system-ui, -apple-system, sans-serif');
    expect(vars["--display-tracking"]).toBe("-0.025em");
    expect(vars["--display-weight"]).toBe("700");
  });

  test("maps square/round radii, compact/roomy density, and other font choices", () => {
    const t: Theme = { ...parseTheme(plinth()), radius: "square", density: "compact", font: "serif", display: "fraunces" };
    const vars = cssVars(t);
    expect(vars["--radius-dialog"]).toBe("0px");
    expect(vars["--radius-pill"]).toBe("0px");
    expect(vars["--row-h"]).toBe("28px");
    expect(vars["--pad"]).toBe("20px");
    expect(vars["--font"]).toBe("ui-serif, Georgia, serif");
    expect(vars["--font-display"]).toBe('"Fraunces", ui-serif, Georgia, system-ui, serif');
    expect(vars["--display-weight"]).toBe("600");
  });

  test("fontVars computes independent text and display stacks", () => {
    const vars = fontVars("atkinson", "newsreader");
    expect(vars["--font"]).toBe('"Atkinson Hyperlegible Next", system-ui, -apple-system, sans-serif');
    expect(vars["--font-display"]).toBe('"Newsreader", ui-serif, Georgia, system-ui, serif');
    expect(vars["--display-weight"]).toBe("600");
  });
});

describe("cmpVersion", () => {
  test("compares semver triples numerically", () => {
    expect(cmpVersion("1.0.0", "1.0.0")).toBe(0);
    expect(cmpVersion("1.0.0", "1.0.1")).toBe(-1);
    expect(cmpVersion("1.2.0", "1.10.0")).toBe(-1);
    expect(cmpVersion("2.0.0", "1.9.9")).toBe(1);
  });
});

describe("themes gallery", () => {
  const files = (readdirSync(THEMES_DIR) as string[])
    .filter((f: string) => f.endsWith(".json") && f !== "index.json")
    .sort();

  test("contains at least 8 themes including plinth", () => {
    expect(files.length).toBeGreaterThanOrEqual(8);
    expect(files).toContain("plinth.json");
  });

  test("every theme parses, passes all contrast checks, and matches its filename", () => {
    const ids = new Set<string>();
    for (const file of files) {
      const theme = parseTheme(readJson(file));
      expect(theme.id).toBe(basename(file, ".json"));
      expect(ids.has(theme.id)).toBe(false);
      ids.add(theme.id);
      const failed = contrast(theme).filter((c) => !c.ok);
      expect(failed).toEqual([]);
    }
  });

  test("themes/index.json is up to date", () => {
    const actual = readFileSync(join(THEMES_DIR, "index.json"), "utf8");
    const expected = `${JSON.stringify(buildIndex(THEMES_DIR), null, 2)}\n`;
    expect(actual).toBe(expected);
  });
});

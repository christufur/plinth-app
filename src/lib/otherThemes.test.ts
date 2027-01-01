// @ts-expect-error bun's built-in test module; run with `bun test` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import plinth from "../../themes/plinth.json";
import { readColor, readTheme } from "./otherThemes";
import { contrast } from "./themes";

const near = (a: number[] | undefined, b: number[]) => a!.every((x, i) => Math.abs(x - b[i]) < 1.5);
const failing = (text: string) => contrast(readTheme(text).theme).filter((c) => !c.ok && !c.pair.startsWith("yt"));

describe("readColor", () => {
  test("reads hex, rgb and oklch, and lays a see-through colour over its ground", () => {
    expect(readColor("#f80", [0, 0, 0])).toEqual([255, 136, 0]);
    expect(readColor("#ffffff80", [0, 0, 0])!.map(Math.round)).toEqual([128, 128, 128]);
    expect(readColor("rgba(255, 0, 0, 0.5)", [0, 0, 0])!.map(Math.round)).toEqual([128, 0, 0]);
    expect(near(readColor("oklch(0.627955 0.257683 29.234)", [0, 0, 0]), [255, 0, 0])).toBe(true);
    expect(near(readColor("oklch(100% 0 none / 50%)", [0, 0, 0]), [127.5, 127.5, 127.5])).toBe(true);
  });

  test("refuses everything else", () => {
    for (const bad of ["red", "url(https://x.example)", "var(--x)", "rgb(1)", "#12", "oklch(a b c)", 7, null]) {
      expect(readColor(bad, [0, 0, 0])).toBeUndefined();
    }
  });
});

describe("T3 Code themes", () => {
  const night = {
    version: 1,
    name: "Nightfall",
    appearance: "dark",
    canvas: "#1a1b26",
    accent: "#7aa2f7",
    colors: { error: "#f7768e" },
  };

  test("two colours make a full theme with both sides", () => {
    const { theme, notes } = readTheme(JSON.stringify(night));
    expect(theme.id).toBe("nightfall-t3");
    expect(theme.license).toBe("unknown");
    expect(theme.colors.ground.dark).toBe("#1a1b26");
    expect(theme.colors.accent.dark).toBe("#7aa2f7");
    expect(theme.colors.negative.dark).toBe("#f7768e");
    expect(theme.colors.ground.light).not.toBe(theme.colors.ground.dark);
    expect(notes.join()).toContain("only a dark side");
    expect(failing(JSON.stringify(night))).toEqual([]);
  });

  test("uses the other side when the file has one, and leaves CSS out", () => {
    const raw = { ...night, css: "body{background:url(https://evil.example)}", variants: { light: { canvas: "#fdf6e3", text: "#657b83" } } };
    const { theme, notes } = readTheme(JSON.stringify(raw));
    expect(theme.colors.ground.light).toBe("#fdf6e3");
    expect(JSON.stringify(theme)).not.toContain("evil");
    expect(notes).toEqual(["Its custom CSS is made for T3 Code and was left out."]);
    expect(failing(JSON.stringify(raw))).toEqual([]);
  });

  test("makes text readable when the source is not", () => {
    const grey = "#777777";
    const raw = { ...night, canvas: "#101010", colors: { text: grey, textMuted: "#222222", accent: "#151515", surfaceOverlay: "#8888ff", sidebarRowActive: "#cccccc" } };
    expect(failing(JSON.stringify(raw))).toEqual([]);
  });

  test("names in other scripts do not replace each other", () => {
    const ids = ["夜", "海"].map((name) => readTheme(JSON.stringify({ ...night, name })).theme.id);
    expect(new Set(ids).size).toBe(2);
  });
});

describe("VS Code themes", () => {
  const file = `\uFEFF{
    // a comment with "quotes"
    "type": "dark",
    "colors": {
      "editor.background": "#282A36", /* ground */
      "editor.foreground": "#F8F8F2",
      "button.background": "#44475A",
      "activityBarBadge.background": "#FF79C6",
      "list.activeSelectionBackground": "#44475A99",
    },
    "tokenColors": [{ "scope": "url", "settings": { "foreground": "#fff // no comment" } },],
  }`;

  test("reads comments and extra commas, and takes the colourful accent", () => {
    const { theme } = readTheme(file, "dracula-color-theme.json");
    expect(theme.name).toBe("dracula");
    expect(theme.id).toBe("dracula-vscode");
    expect(theme.colors.ground.dark).toBe("#282a36");
    expect(theme.colors.accent.dark).toBe("#ff79c6");
    expect(failing(file)).toEqual([]);
  });

  test("says what is wrong with a part of a theme and with other files", () => {
    expect(() => readTheme('{"include":"./dark.json","tokenColors":[]}')).toThrow(/only a part of another theme/);
    expect(() => readTheme('{"a":1}')).toThrow(/not a Plinth, T3 Code or VS Code theme/);
    expect(() => readTheme("nope")).toThrow(/not valid JSON/);
  });
});

test("a Plinth theme passes through unchanged", () => {
  expect(readTheme(JSON.stringify(plinth)).theme.colors).toEqual(plinth.colors);
});
